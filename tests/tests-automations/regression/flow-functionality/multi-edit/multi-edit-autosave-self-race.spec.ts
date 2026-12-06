import type { APIRequestContext, Page, Request } from "@playwright/test";
import { expect, type PageWithErrorHooks, test } from "../../../../fixtures/fixtures";
import { getAuthToken } from "../../../../helpers/auth/get-auth-token";
import {
  pendingSaveQuietMs,
  SAVE_COMPLETION_BUDGET_MS,
  saveScheduledDeadlineMs,
} from "../../../../helpers/flows/autosave-interval";
import { buildCatalogFlow, fetchComponentCatalog } from "../../../../helpers/flows/build-catalog-flow";
import { createFlow } from "../../../../helpers/flows/create-flow";
import { deleteFlow } from "../../../../helpers/flows/delete-flow";
import { openFlowById } from "../../../../helpers/flows/open-flow-by-id";

// Multi-edit safety (upstream #14903): every save carries the last applied token in
// If-Match, so with one person in one tab a 409 can only be the editor racing itself.
// Autosaves are queued per flow (test 1); the leave-time save bypasses the queue and is
// the 409 #2220 logged, on 1.13.0.dev35 and still on 1.14.0.dev49 (test 2).
// Spec doc: docs/flow-functionality/multi-edit/multi-edit-autosave-self-race.md
test.describe("Multi-edit safety — the editor's own saves never refuse each other", () => {
  const CI = "ChatInput-ci001";
  const CO = "ChatOutput-co001";
  const BASE_TEXT = "base text";
  const EDIT_A = "edit A";
  const EDIT_B = "edit A then B";
  // `saveBeforeLeaving` waits 1200 ms before it navigates; a queued leave-time save
  // would send nothing until the hold is released, so the release cannot wait for it.
  const LEAVE_GRACE_MS = 3000;

  const createdFlowIds: string[] = [];

  test.afterEach(async ({ page, request }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const authToken = await getAuthToken(request);
    for (const id of createdFlowIds) {
      await deleteFlow(request, id, {
        headers: { Authorization: authToken },
      }).catch((error) => {
        console.warn(`⚠️ Orphan flow left behind (${id}): ${error}`);
      });
    }
    createdFlowIds.length = 0;
  });

  type Ctx = { headers: Record<string, string>; flowId: string };

  async function setup(request: APIRequestContext): Promise<Ctx> {
    const headers = { Authorization: await getAuthToken(request) };
    const catalog = await fetchComponentCatalog(request, headers);
    const data = buildCatalogFlow(catalog, {
      nodes: [
        { id: CI, type: "ChatInput", values: { input_value: BASE_TEXT } },
        { id: CO, type: "ChatOutput" },
      ],
      edges: [{ source: CI, output: "message", target: CO, field: "input_value" }],
    });
    const name = `multi-edit-autosave-self-race ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const flowId = await createFlow(request, { name, data, is_component: false }, { headers });
    createdFlowIds.push(flowId);
    return { headers, flowId };
  }

  type ChatInputNode = {
    id: string;
    data?: { node?: { template?: { input_value?: { value?: unknown } } } };
  };

  const chatInputText = (data: { nodes?: ChatInputNode[] } | undefined): unknown =>
    data?.nodes?.find((n) => n.id === CI)?.data?.node?.template?.input_value?.value;

  async function serverText(request: APIRequestContext, ctx: Ctx): Promise<unknown> {
    const res = await request.get(`/api/v1/flows/${ctx.flowId}`, { headers: ctx.headers });
    expect(res.status()).toBe(200);
    return chatInputText((await res.json()).data);
  }

  const isFlowPatch = (flowId: string) => (r: Request) =>
    r.method() === "PATCH" && new URL(r.url()).pathname === `/api/v1/flows/${flowId}`;

  type Save = { ifMatch?: string; text: unknown; status?: number; token?: string };

  /** Every PATCH of the flow, in send order, with its If-Match, Chat Input text and answer. */
  function recordSaves(page: Page, flowId: string): Save[] {
    const saves: Save[] = [];
    const byRequest = new Map<Request, Save>();
    page.on("request", (r) => {
      if (!isFlowPatch(flowId)(r)) return;
      let body: { data?: { nodes?: ChatInputNode[] } } | undefined;
      try {
        body = r.postDataJSON();
      } catch {
        body = undefined;
      }
      const save: Save = { ifMatch: r.headers()["if-match"], text: chatInputText(body?.data) };
      saves.push(save);
      byRequest.set(r, save);
    });
    page.on("response", async (res) => {
      const save = byRequest.get(res.request());
      if (!save) return;
      if (res.ok()) {
        const body = await res.json().catch(() => ({}));
        save.token = body.version_token;
      }
      save.status = res.status();
    });
    return saves;
  }

  /**
   * Commits the flow's FIRST PATCH on the server at once and holds its response until
   * `release()`. Holding the request instead reverses the order the server sees the two
   * saves in (measured), which is not what a slow backend does.
   */
  async function holdFirstSaveResponse(page: Page, flowId: string) {
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markCommitted: () => void = () => {};
    const committed = new Promise<void>((resolve) => {
      markCommitted = resolve;
    });
    let held = false;
    await page.route(
      (url) => url.pathname === `/api/v1/flows/${flowId}`,
      async (route) => {
        if (route.request().method() !== "PATCH" || held) return route.fallback();
        held = true;
        const response = await route.fetch();
        markCommitted();
        await released;
        await route.fulfill({ response });
      },
    );
    return { committed, release };
  }

  async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const chatInput = (page: Page) =>
    page.locator(`[data-id="${CI}"] [data-testid="textarea_str_input_value"]`);
  const conflictBanner = (page: Page) => page.getByTestId("flow-conflict-banner");

  /** Types EDIT_A and waits until its autosave is committed on the server with the answer held. */
  async function firstSaveHeld(page: Page, saves: Save[], committed: Promise<void>) {
    await test.step("the first edit's save is committed and its answer held", async () => {
      await chatInput(page).fill(EDIT_A);
      await within(
        committed,
        saveScheduledDeadlineMs() + SAVE_COMPLETION_BUDGET_MS,
        "the autosave of the first edit",
      );
      expect(saves.map((s) => s.text), "the held save is the first edit's").toEqual([EDIT_A]);
    });
  }

  test(
    "a second edit made while a save is in flight is sent after it, on the token it returned, and is saved",
    { tag: ["@stable", "@workspace", "@database", "@ui-ux"] },
    async ({ page, request }) => {
      const ctx = await setup(request);
      await openFlowById(page, ctx.flowId);
      const saves = recordSaves(page, ctx.flowId);
      const hold = await holdFirstSaveResponse(page, ctx.flowId);

      try {
        await firstSaveHeld(page, saves, hold.committed);

        await test.step("a second edit sends nothing while the first save is in flight", async () => {
          await chatInput(page).fill(EDIT_B);
          // An absence needs a window: the longest an editor that ignored the queue could
          // take to send the second edit's autosave (debounce + 1.5 s, read from the instance).
          const early = await page
            .waitForRequest(isFlowPatch(ctx.flowId), { timeout: pendingSaveQuietMs() })
            .catch(() => null);
          expect(early?.headers()["if-match"], "no save may leave while one is in flight").toBeUndefined();
          expect(saves.map((s) => s.text)).toEqual([EDIT_A]);
        });
      } finally {
        hold.release();
      }

      await test.step("released, the next save carries the token the first one returned", async () => {
        await expect
          .poll(() => saves[1]?.status, {
            timeout: SAVE_COMPLETION_BUDGET_MS,
            message: "the second edit's save answers after the release",
          })
          .toBeDefined();
        expect(saves[0].status).toBe(200);
        expect(saves[0].token, "the first save returned a token").toBeTruthy();
        expect(saves[1].text).toBe(EDIT_B);
        expect(saves[1].ifMatch, "the second save is conditional on the first save's answer").toBe(
          saves[0].token,
        );
        expect(saves[1].status).toBe(200);
      });

      await test.step("the server holds the second edit, and no conflict is raised", async () => {
        await expect
          .poll(() => serverText(request, ctx), { timeout: SAVE_COMPLETION_BUDGET_MS })
          .toBe(EDIT_B);
        await expect(conflictBanner(page)).toHaveCount(0);
        expect(saves.map((s) => s.status)).not.toContain(409);
      });
    },
  );

  test(
    "leaving the flow while a save is in flight does not refuse the last edit",
    { tag: ["@stable", "@workspace", "@database", "@ui-ux"] },
    async ({ page, request }) => {
      // The leave-time save's 409 IS the defect. Not declared with expectKnownHttpError():
      // under test.fail() an unfired declaration fails the test, which test.fail() counts
      // as expected, so the day upstream fixes this the run would stay green.
      (page as PageWithErrorHooks).allowHttpErrors();
      const ctx = await setup(request);
      await openFlowById(page, ctx.flowId);
      const saves = recordSaves(page, ctx.flowId);
      const hold = await holdFirstSaveResponse(page, ctx.flowId);

      try {
        await firstSaveHeld(page, saves, hold.committed);

        await test.step("a second edit, then Settings, while the first save is in flight", async () => {
          await chatInput(page).fill(EDIT_B);
          await page.getByTestId("user_menu_button").click();
          const leaveSave = page
            .waitForRequest(isFlowPatch(ctx.flowId), { timeout: LEAVE_GRACE_MS })
            .catch(() => null);
          await page.getByTestId("menu_settings_button").click();
          // Released on the leave-time save, or after the grace when the editor queues it.
          await leaveSave;
        });
      } finally {
        hold.release();
      }

      await test.step("the page reaches Settings", async () => {
        await expect(page).toHaveURL(/\/settings/, { timeout: 30_000 });
      });

      // From here the defect decides. `saveBeforeLeaving` calls `saveFlow` outside the
      // per-flow save queue, so it carries the in-flight save's If-Match and is refused
      // 409 once that save has committed; the editor navigates anyway and the last edit
      // is not saved (measured on 1.14.0.dev49, spec doc › Known product defect).
      // When this starts passing, upstream fixed it: drop test.fail() and allowHttpErrors().
      test.fail(
        true,
        "Known defect, no upstream report yet (#2220): the leave-time save bypasses the save queue, is refused 409, and the last edit is not saved",
      );

      await test.step("the server holds the last edit", async () => {
        await expect
          .poll(() => serverText(request, ctx), {
            timeout: SAVE_COMPLETION_BUDGET_MS,
            message: "the edit made before leaving is saved",
          })
          .toBe(EDIT_B);
      });

      await test.step("no save of the flow was refused", async () => {
        await expect
          .poll(() => saves.every((s) => s.status !== undefined), { timeout: SAVE_COMPLETION_BUDGET_MS })
          .toBe(true);
        expect(saves.map((s) => s.status)).not.toContain(409);
      });
    },
  );
});
