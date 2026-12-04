import type { APIRequestContext, Page } from "@playwright/test";
import { readFileSync } from "fs";
import { expect, test } from "../../../fixtures/fixtures";
import { getAuthToken } from "../../../helpers/auth/get-auth-token";
import { addComponentFromSidebar } from "../../../helpers/flows/add-component-from-sidebar";
import { adjustScreenView } from "../../../helpers/ui/adjust-screen-view";
import { awaitBootstrapTest } from "../../../helpers/other/await-bootstrap-test";
import { createFlow } from "../../../helpers/flows/create-flow";
import { deleteFlow } from "../../../helpers/flows/delete-flow";
import { setupLanguageModelOpenAI } from "../../../helpers/provider-setup/setup-language-model-openai";
import { providerSkipGate } from "../../../helpers/provider-setup/provider-health";

// Run tests serially to avoid "flow must be unique" 400 errors from parallel autosaves
test.describe.configure({ mode: "serial" });

// Ids of the flows each test creates; teardown deletes only these via the API
// (scoped) — never a global cleanAllFlows, which wipes flows other parallel
// workers are actively building mid-run (#515).
const createdFlowIds: string[] = [];

test.afterEach(async ({ page }) => {
  const ids = createdFlowIds.splice(0);
  if (ids.length === 0) return;
  // Delete ONLY the flows this test created (scoped teardown, #515). Navigate
  // off the editor first so the unmounted flow page stops polling a flow we are
  // about to delete, then pass an explicit auth header — page.request is
  // unauthenticated under AUTO_LOGIN and would 401 otherwise. Not swallowed: a
  // failed cleanup surfaces instead of silently leaking the flow (#547).
  await page.goto("/");
  const authHeader = await getAuthToken(page.request);
  const opts = authHeader
    ? { headers: { Authorization: authHeader } }
    : undefined;
  for (const id of ids) {
    await deleteFlow(page.request, id, opts);
  }
});

// Helper: create a blank flow and add the Loop component to the canvas.
// After this call the component node is visible and the inspector is open.
async function addLoopComponent(page: Page) {
  await awaitBootstrapTest(page);
  // Capture the id from the flow-creation POST, NOT from the canvas URL: the URL
  // id is a transient client-side handle on this Langflow version and does not
  // match the persisted flow (deleting it 404s and silently leaks the real one).
  const flowCreation = page.waitForResponse(
    (resp) =>
      resp.url().includes("/api/v1/flows") &&
      resp.request().method() === "POST" &&
      resp.status() === 201,
    { timeout: 30000 },
  );
  await page.getByTestId("blank-flow").click();
  const created = (await (await flowCreation).json()) as { id?: string };
  if (!created.id) {
    throw new Error("blank-flow creation returned no flow id");
  }
  createdFlowIds.push(created.id);
  await page.waitForURL(/\/flow\//, { timeout: 30000 });
  // Routed through the shared primitive for #1518: the hand-rolled sequence this
  // replaces filled the sidebar search and then waited 10 s for
  // `add-component-button-loop` to attach, which is exactly the wait that fails
  // when the flow page mount clears the input — the term is gone, no filter is
  // ever applied, and the entry never arrives. The helper reads the term back and
  // re-types it, and also covers the swallowed click one layer later (#1304).
  await addComponentFromSidebar(page, "Loop", "add-component-button-loop");
  await adjustScreenView(page);
  await page.waitForSelector('[data-testid="title-Loop"]', {
    timeout: 15000,
  });
}

// =============================================================================
// UI / Canvas — rendering, handles and output inspection in a single test
// =============================================================================

test(
  "Loop component — renders correctly with all handles and output inspection buttons",
  { tag: ["@stable", "@release", "@components"] },
  async ({ page }) => {
    await addLoopComponent(page);

    // Node must be visible on the canvas with its run button
    await expect(page.getByTestId("title-Loop")).toBeVisible();
    await expect(page.getByTestId("button_run_loop")).toBeVisible();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);

    // Input handles (left side)
    // inputs — receives the DataFrame to iterate over
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-inputs-left"),
    ).toBeVisible();
    // item — feedback port: receives the processed item to advance the loop
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-item-left"),
    ).toBeVisible();

    // Output handles (right side)
    // item — emits the current item in each iteration
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-item-right"),
    ).toBeVisible();
    // done — emits aggregated DataFrame when all items are processed
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-done-right"),
    ).toBeVisible();

    // Output inspection buttons must be present in the node footer
    await expect(
      page.getByTestId("output-inspection-item-loopcomponent"),
    ).toBeVisible();
    await expect(
      page.getByTestId("output-inspection-done-loopcomponent"),
    ).toBeVisible();
  },
);

// =============================================================================
// Error path — run without connections
// =============================================================================

test(
  "Loop component — run without connections shows build failed notification",
  { tag: ["@stable", "@release", "@components"] },
  async ({ page }) => {
    // The Loop component requires at least an `inputs` connection to execute.
    // Running it standalone (no connections) is an expected error path —
    // the component must show a build-failed notification and NOT crash.
    (page as any).allowFlowErrors();

    await addLoopComponent(page);

    // DECLARED FAILING from here on: LE-3587, owned by #2625 (hand-off of #2622). A component error
    // is reported as langflow.warning + RUN_FINISHED, so the run never fails. Everything above runs
    // undeclared, so a broken setup still reddens the test. The day the fix ships this body passes,
    // Playwright reports "expected to fail, but passed": #2625 then deletes this line and the block.
    test.fail(true, "Langflow regression LE-3587 (#2625): a component error is reported as langflow.warning + RUN_FINISHED, with no RUN_ERROR and no build-failure notice");

    await page.getByTestId("button_run_loop").click();

    // Standalone execution → build fails; the notification must appear
    await page.waitForSelector("text=Flow build failed", { timeout: 30000 });
    await expect(page.getByText("Flow build failed")).toBeVisible();

    // The run button must still be accessible after the failure
    await expect(page.getByTestId("button_run_loop")).toBeVisible();

    // The node must remain intact on the canvas
    await expect(page.getByTestId("title-Loop")).toBeVisible();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);
  },
);


// =============================================================================
// Wiring + Iteration — Research Translation Loop template: wiring and real execution
// =============================================================================

// Quarantined for #1234 — the template this test loads does not exist in the
// image. The nightly refuses to register it on startup:
//
//   [warning] Skipping starter project 'Research Translation Loop';
//   unavailable components: ArXivComponent
//
// so `template-research-translation-loop` never renders in the all-templates
// sidebar and the 10s wait at the top of the body cannot pass. Deterministic:
// 3/3 attempts on the 2026-08-03 daily (run 30809091241) and again on the
// 2026-08-04 PR lane, plus a control run at `origin/main` on 1.12.0.dev15.
// `@stable` was already auto-removed by the workflow (`32ac9a1`); `test.fixme`
// is added here because the impacted-specs gate selects by import graph, not by
// tag (#871/#1054), so tag removal alone left this reddening every PR that
// touches a helper it imports — it did exactly that to #1279.
//
// Still true on nightly 1.13.0.dev5 (re-measured for #1504): the warning above is
// in the startup log, `ArXivComponent` is absent from `GET /api/v1/all`, and
// `GET /api/v1/flows/basic_examples/` lists 26 starter projects without this one.
//
// RETIRED rather than pending, as of 2026-09-30 — #1744 established which of its
// two forks this is and closed. The absence is a PACKAGING decision: ArXivComponent
// ships as the separate `lfx-arxiv` distribution (upstream `src/bundles/arxiv/`,
// its own pyproject.toml and extension.json) and the tested image does not install
// it, so `filter_starter_projects_by_available_components` drops the starter project
// at startup. Measured on 1.13.0.dev26: zero occurrences of `arxiv` anywhere in
// GET /api/v1/all, the template absent from the 26 registered projects although its
// JSON is one of the 27 on disk, and NO `lfx/components/arxiv` directory at all —
// under the bundle layout there is no shim, which is why this surfaced through
// template registration instead of a ModuleNotFoundError. Recorded in
// docs/component-distribution-policy.md and declared in
// scripts/lib/stable-orphan-exemptions.json (#1746 verifies it in both directions).
//
// The lift is still gated on the image, never on a test-side change here — and the
// signal is mechanical rather than a reminder: templates-registration.spec.ts
// (@stable) fails the moment the template comes back, naming the declaration to
// delete. Do not unmute this on that signal alone: it runs two real completions
// under an 8-minute budget and needs the re-validation CONTRIBUTING.md requires.
//
// The file is `mode: "serial"` (line 14). Benign while this declaration is inert,
// but a lift makes the @stable sibling below collateral of any failure here — see
// #963 for what that masking costs. #1234, which this comment used to name, was closed on
// 2026-08-04 by its own quarantine commit while the lift was still outstanding;
// #1744 is the live owner (#1504).
test.fixme(
  "Loop component — Research Translation Loop template: full wiring and iterates over 2 ArXiv papers",
  { tag: ["@release", "@components", "@templates", "@playground"] },
  async ({ page }) => {
    // Two sequential real completions run below (one per ArXiv paper, under an
    // 8-minute budget), so gate on provider HEALTH rather than on the mere
    // presence of the env var: a key that exists but is drained blocks the
    // backend past gunicorn's 300s timeout and kills the shard's Langflow
    // worker (#1029).
    const gate = providerSkipGate("openai");
    test.skip(gate.skip, gate.reason);

    // Override the global 5-minute cap: this flow makes 2 sequential LLM calls
    // (one per ArXiv paper) which can take 3-4 minutes on CI infrastructure.
    test.setTimeout(8 * 60 * 1000);

    // The template loads with an unconfigured Language Model which triggers a
    // background auto-build that immediately fails with "A model selection is
    // required". Allow those pre-setup flow errors so the fixture doesn't kill
    // the test before we have a chance to configure the provider.
    (page as any).allowFlowErrors();

    await awaitBootstrapTest(page);

    // Load the Research Translation Loop template
    await page.getByTestId("side_nav_options_all-templates").click();
    await page.waitForSelector('[data-testid="template-research-translation-loop"]', {
      timeout: 10000,
    });
    // Capture the id from the template-instantiation POST so teardown can delete
    // only this flow (scoped, #515).
    const flowCreation = page.waitForResponse(
      (resp) =>
        resp.url().includes("/api/v1/flows") &&
        resp.request().method() === "POST" &&
        resp.status() === 201,
      { timeout: 30000 },
    );
    await page.getByTestId("template-research-translation-loop").click();
    const createdTemplate = (await (await flowCreation).json()) as { id?: string };
    if (!createdTemplate.id) {
      throw new Error("template instantiation returned no flow id");
    }
    createdFlowIds.push(createdTemplate.id);
    await page.waitForSelector('[data-testid="title-Loop"]', { timeout: 15000 });
    await adjustScreenView(page);

    // --- Wiring checks ---
    await expect(page.getByTestId("title-Loop")).toBeVisible();
    await expect(page.getByTestId("button_run_loop")).toBeVisible();

    // At least one edge must exist (the template wires Loop in a cycle)
    await expect(page.locator(".react-flow__edge").first()).toBeVisible({
      timeout: 8000,
    });

    // Input handles: inputs (DataFrame from ArXiv) and item (LLM feedback)
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-inputs-left"),
    ).toBeVisible();
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-item-left"),
    ).toBeVisible();

    // Output handles: item (current iteration) and done (aggregated result)
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-item-right"),
    ).toBeVisible();
    await expect(
      page.getByTestId("handle-loopcomponent-shownode-done-right"),
    ).toBeVisible();

    // --- Setup before any node interaction ---
    // Configure the Language Model with OpenAI BEFORE touching other nodes.
    // Any interaction (e.g., editing int_int_max_results) can trigger a background
    // auto-build; if the provider is not yet configured that build fails with
    // "A model selection is required" and the fixture would abort the test.
    await page.getByTestId("title-Language Model").click();
    await setupLanguageModelOpenAI(page);

    // --- Iteration execution ---
    // Limit ArXiv to 2 results so the loop runs exactly 2 iterations.
    // The template default is 3; we reduce to 2 to keep the test fast (2 LLM calls).
    await page.getByTestId("int_int_max_results").click({ clickCount: 3 });
    await page.getByTestId("int_int_max_results").fill("2");

    // Open the Playground and send a query — ArXiv is a public API, no key needed
    await page.getByTestId("playground-btn-flow-io").click();
    await page.waitForSelector('[data-testid="input-chat-playground"]', {
      timeout: 10000,
    });
    await page.getByTestId("input-chat-playground").fill("transformer neural networks");
    await page.getByTestId("button-send").click();

    // The AI response streams into a "chat-message-AI-{content}" element. Wait for
    // it to appear (the ArXiv fetch + first LLM call can take a while), then poll
    // its text until the aggregated output mentions "title".
    //
    // `toContainText` RE-EVALUATES as tokens stream in, so it never samples a
    // partially-streamed response — the root cause of the flake tracked in #356.
    // Previously the test read `textContent()` once, right after the message first
    // became non-empty (i.e. on the first streamed token), and intermittently saw
    // 0 occurrences of "title" before the rest of the response had arrived. The
    // 240s budget covers 2 sequential LLM calls plus live ArXiv fetches; `.last()`
    // re-resolves on each poll, so it tracks the final aggregated message.
    //
    // The Parser feeds "Title: {title}\nSummary: {summary}" into the LLM; finding
    // "title" at least once confirms a full iteration completed (Parser → LLM →
    // Loop done). We match >= 1 occurrence (not >= 2) because the LLM response is
    // free-form and may echo "title" in only one of the N responses — the
    // deterministic per-iteration count is covered by the exit-condition test below.
    // 360s (not the former 240s): under parallel CI saturation the two sequential
    // LLM calls + live ArXiv fetches can exceed a 240s message-resolution budget,
    // which is what recurred as a hard failure on load-degraded dailies (#722).
    // Still well within the 8-min test.setTimeout above.
    const botMessage = page.locator('[data-testid^="chat-message-AI-"]').last();
    await expect(botMessage).toBeVisible({ timeout: 360000 });
    await expect(botMessage).toContainText(/title/i, { timeout: 360000 });
  },
);

// =============================================================================
// Exit condition — Loop terminates after the input DataFrame is exhausted
// =============================================================================

const LOOP_FLOW_PATH = "tests/assets/flows/loop-exit-condition.json";

// Builds a fresh flow body from the asset, sets Create List `texts` to control
// N, and randomizes the name so re-runs do not clash on the unique constraint.
function buildFlowBody(texts: string[]): {
  flow: Record<string, unknown>;
  name: string;
} {
  const flow = JSON.parse(readFileSync(LOOP_FLOW_PATH, "utf-8"));
  for (const node of flow.data.nodes) {
    const t = node?.data?.node?.template;
    if (t && "texts" in t) {
      t.texts.value = texts;
    }
  }
  const name = `loop-exit-condition-${Math.random().toString(36).slice(2, 10)}`;
  flow.name = name;
  return { flow, name };
}

// Creates the flow server-side via POST /api/v1/flows/ using Playwright's
// request context. Avoids the drag-drop upload race observed with
// simulateDragAndDrop and aligns with the pattern used by the api/flows specs
// (request context + getAuthToken). Delegates to the shared createFlow helper,
// which retries the transient concurrent-creation 500 (#588). Returns the new
// flow id so callers can target scoped cleanup or deep-link if needed.
async function createFlowFromAsset(
  request: APIRequestContext,
  flow: Record<string, unknown>,
): Promise<string> {
  const authToken = await getAuthToken(request);
  return createFlow(
    request,
    flow,
    authToken ? { headers: { Authorization: authToken } } : undefined,
  );
}

async function runFlowAndReadDoneCount(
  page: Page,
  request: APIRequestContext,
  texts: string[],
): Promise<number> {
  const { flow } = buildFlowBody(texts);
  const flowId = await createFlowFromAsset(request, flow);
  createdFlowIds.push(flowId);

  // Open the flow from the home page (deep-linking /flow/{id} intermittently
  // redirects to the flows list when the React owned-flows cache is stale at boot).
  // Target the exact card by flow id and open it with a dispatched click: a plain
  // name click (or .first()) is intercepted when residual cards left by other
  // specs/workers on the shared home grid overlap the target's absolute-inset
  // open button (#580 watch-list), and dispatchEvent bypasses that hit-test
  // interception.
  await page.goto("/");
  const openButton = page.locator(
    `[data-testid="list-card-open-button"][aria-labelledby*="${flowId}"]`,
  );
  await openButton.waitFor({ state: "visible", timeout: 30000 });
  await openButton.dispatchEvent("click");
  await page.waitForURL(/\/flow\//, { timeout: 30000 });
  await page.waitForSelector('[data-testid="title-Loop"]', { timeout: 30000 });
  await adjustScreenView(page);

  await page.getByTestId("button_run_loop").click();
  await page.waitForSelector("text=built successfully", { timeout: 60000 });

  // The done output renders as a paginated treegrid (DataFrame view). Read
  // the pagination summary "1 to N of N. Page 1 of 1" — robust to row sorting
  // and avoids brittle DOM-row counting under virtualization.
  await page.getByTestId("output-inspection-done-loopcomponent").click();
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });

  const dialog = page.locator('[role="dialog"]');
  const summaryText = await dialog
    .locator("text=/\\d+ to \\d+ of \\d+\\. Page \\d+ of \\d+/")
    .first()
    .textContent();
  await page.keyboard.press("Escape");

  const match = summaryText?.match(/of (\d+)\./);
  if (!match) {
    throw new Error(
      `Could not parse row count from done output dialog summary: ${summaryText}`,
    );
  }
  return Number(match[1]);
}

test(
  "Loop component — stops after exhausting input DataFrame and emits aggregated done",
  { tag: ["@stable", "@regression", "@components"] },
  async ({ page, request }) => {
    test.setTimeout(2 * 60 * 1000);

    let count: number | undefined;

    await test.step("N=3: loop iterates 3 times and done aggregates 3 items", async () => {
      await awaitBootstrapTest(page, { skipModal: true });
      count = await runFlowAndReadDoneCount(page, request, ["a", "b", "c"]);
      expect(count).toBe(3);
    });

    await test.step("N=1: edge case — single iteration aggregates 1 item", async () => {
      count = await runFlowAndReadDoneCount(page, request, ["only"]);
      expect(count).toBe(1);
    });
  },
);
