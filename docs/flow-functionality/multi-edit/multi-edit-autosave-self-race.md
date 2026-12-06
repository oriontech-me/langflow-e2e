# Multi-edit safety — the editor's own saves never refuse each other

**File:** `tests/tests-automations/regression/flow-functionality/multi-edit/multi-edit-autosave-self-race.spec.ts`

**Last validated:** Langflow 1.14.x (`1.14.0.dev49`)

Owning issue: #2220 (follow-up of #2215).
Upstream feature: multi-edit safety, `langflow-ai/langflow#14903`, follow-up `#15824`.
Related specs:
- `multi-edit-conflict-review.spec.ts` (#2342) pins that a flow only the viewer edits never
  shows the banner, through several ordinary autosaves.
- `multi-edit-run-and-draft.spec.ts` (#2345) pins the local draft this spec's known defect
  falls back on.

Every flow save is a conditional write: it carries the token of the last save the editor
applied in `If-Match`, and the server refuses a stale one with
`409 flow_version_conflict`. With one person in one tab, that refusal can only come from
the editor racing itself: a second save sent before the first one's answer, carrying the
token the first is about to rotate. This spec covers the two ways the editor sends a second
save while one is in flight.

---

## What this test validates *(required)*

**A second edit while a save is in flight (staying on the canvas).** Autosaves are queued
per flow: the next save leaves only after the previous one answers, and carries the token
that answer returned. The queue predates multi-edit safety (it is in
`use-autosave-flow.ts` by 2026-08-20) and `#15824` moved it from the canvas to module level
(`saveQueueTails`), so it outlives the canvas. Since every save became conditional, the
queue is what keeps two autosaves of one person from refusing each other. The risk this
spec guards against is that queue being removed or bypassed by another autosave path.

**Leaving the flow while a save is in flight.** Leaving the editor with unsaved changes
(here, opening Settings from the account menu) makes the route blocker save the canvas on
the way out (`saveBeforeLeaving`). That save calls `saveFlow` directly, **not** through the
per-flow queue, so when an autosave is still in flight it carries the pre-save token. When
the canvas changed after the in-flight save's payload was built, the server refuses it, the
editor navigates away anyway, and the last edit is not saved. This is a known product
defect, declared with `test.fail()` (see *Known product defect*).

**What #2220 saw.** The issue read its `409` on `1.13.0.dev35` as two autosaves racing on the
canvas, and a later count credited the save queue of `release-1.14.0` for the drop from 4 of
5 runs to 1 of 30. Measured here, neither holds: test 1 **passes** on `1.13.0.dev35` (that
image already queued autosaves) and test 2 fails there exactly as on `1.14.0.dev49`. The
MCP test in #2220 opens Settings right after adding the server, so its `409` is this
leave-time save. It fires only when the autosave before it is still in flight, which is
why it followed how long a save took (11.7 s in #2220's trace) rather than a version.

Measured on `1.14.0.dev49`, one worker, one tab, before any assertion was written. The
first `PATCH`'s **response** is held (the server has already committed it), which is what
a slow backend looks like from the browser:

| Case | Measured |
|---|---|
| **Edit, then edit again while the first save is in flight, stay on the canvas** | The second `PATCH` leaves only after the first answers, with `If-Match` = the token the first returned. Both `200`. The server holds the second edit. |
| **Edit, then edit again while the first save is in flight, then open Settings** | The leave-time `PATCH` leaves at once, during the hold, with the **same** `If-Match` as the in-flight one, and carries the second edit. It is refused `409 flow_version_conflict`. The page reaches `/settings/general` anyway. No banner. About 4.6 s after the click, one autosave debounce after the last edit, a toast reads *"This flow is too large to keep a local copy of your unsaved changes. Resolve the conflict before reloading, or they will be lost."*. That is false: the flow has two nodes and its draft **was** kept. The server holds only the first edit. 3 of 3 with the response held; the toast 4 of 4. |
| **Same, with no route at all** (backend at 0.25 CPU) | Same shape, 3 of 5: the leave-time save sent with the stale token, `409`, server holds only the first edit, and the same false toast whenever it was sampled (1 of 1). In the other two the first save answered before the leave-time save was sent, which then carried the rotated token and was accepted, with *"Flow saved successfully!"*. |
| **Open Settings while a save is in flight, with no edit after it** | The leave-time `PATCH` also carries the stale token, but its payload equals what the server holds and the server answers `200`. Nothing is lost. This is why the defect needs both a save in flight **and** a later change. |
| **The same two tests on `1.13.0.dev35`** | Test 1 passes: the second autosave waits for the first. Test 2 fails the same way: `409`, the server holds only the first edit. |
| **What the person gets back** | The refused save left a local draft. Reopening the flow shows the first edit and the *restore* offer. *Restore* puts the second edit back on the canvas and raises *"A newer version of this flow is available"* — the "newer version" being the person's own first save — and nothing is saved until they resolve it in *Review Changes*. |

### Facts that shape the design

- **The response is held, not the request.** Holding the request reverses the order the
  server sees the two saves in, and the leave-time save then wins (measured): a test that
  holds the request reproduces nothing a real slow backend does. The route answers with
  `route.fetch()` at once and fulfils the browser later.
- **Only the first `PATCH` of the flow is held**, and the test releases it itself. Every
  other `PATCH` passes through untouched.
- **"No second save during the hold" is an absence**, so it needs a window. The window is
  `pendingSaveQuietMs()` from the second edit (the run's autosave debounce + 1.5 s), the
  longest an editor that ignores the queue could take to send it. It is read from the
  instance in `globalSetup`, never a pasted number.
- **The leave is requested while the save is held, by construction.** Test 2 clicks
  Settings before it releases the hold. It does **not** wait for the page to reach Settings
  first: an editor that queued the leave-time save would keep the route blocked until the
  in-flight save answers, and waiting for the URL would then deadlock. The hold is released
  when a second `PATCH` is seen or 3 s after the click (`saveBeforeLeaving` waits 1.2 s
  before it navigates), whichever comes first.
- **The outcome is asserted on the server.** The person-facing harm is a lost edit, so the
  first assertion is the flow's stored Chat Input text, polled after the release; the
  `PATCH` statuses come after it.
- **Test 2 declares its `409` with `allowHttpErrors()`, not `expectKnownHttpError()`.**
  Under `test.fail()` a declaration that does not fire fails the test, and a failing test is
  what `test.fail()` expects: the day upstream fixes the defect, the body would pass, the
  stale declaration would fail it, and the run would stay green — hiding the fix. With
  `allowHttpErrors()` the body's own assertions decide, and a fixed product is an
  unexpected pass that turns the run red. Test 1 declares nothing: any error there is
  reported.
- **Test 2 declares `test.fail()` mid-body**, after the race is staged: the first save
  held carrying `edit A`, the second edit made, Settings clicked and reached. A failure
  before that point (no autosave, a missing menu) is a real failure, never an expected one.
  The same shape as `manage-providers-panel.spec.ts` (#2421).
- **LLM-free.** Chat Input → Chat Output, built over the API from the live catalog. Nothing
  is run.

### Known product defect — the leave-time save bypasses the save queue

`saveBeforeLeaving` (`src/frontend/src/pages/FlowPage/save-before-leaving.ts`) is called by
the route blocker in `src/frontend/src/pages/FlowPage/index.tsx` with the `saveFlow` of
`useSaveFlow()`, not with the autosave's `enqueue`/`flush`
(`src/frontend/src/hooks/flows/use-autosave-flow.ts`). `useSaveFlow` builds `If-Match` from
the last applied server response (`src/frontend/src/hooks/flows/use-save-flow.ts`), which
the in-flight save has not updated yet. Identical on `release-1.14.0` and `main` as of
2026-12-06; no upstream report found.

Test 2 asserts the **correct** behaviour and is marked `test.fail()`, citing #2220. When
upstream fixes it, Playwright reports an unexpected pass, which turns the run red: that is
the signal to remove `test.fail()`. When an upstream ticket is filed, cite it in the
`test.fail()` description, here, in the QA-CHECKLIST bullet and in `REGRESSIONS.md`.

---

## Tags *(required)*

`@stable` `@workspace` `@database` `@ui-ux`

Both tests carry `@stable`. Test 2 is declared failing, so the daily runs it to see the day
it starts passing.

---

## Step by step *(required)*

Every test builds its flow over the API from the live catalog: Chat Input
(`ChatInput-ci001`, `base text`) wired to Chat Output. An id-scoped `afterEach` deletes it.
The first `PATCH /api/v1/flows/{id}` is committed on the server at once and its response is
held until the test releases it. Every `PATCH` of the flow is recorded with its `If-Match`,
its Chat Input text, its status and the `version_token` it returned.

1. **A second edit made while a save is in flight is sent after it, on the token it
   returned, and is saved.**
   - Open the flow. Type `edit A` into Chat Input. The autosave's `PATCH` leaves carrying
     `edit A`, and its response is held.
   - Type `edit A then B`. For `pendingSaveQuietMs()` no other `PATCH` of the flow is sent.
   - Release the hold. The first `PATCH` answers `200` with a new token.
   - The next `PATCH` carries `edit A then B` and `If-Match` equal to that new token, and
     answers `200`.
   - The server's Chat Input reads `edit A then B`, and no conflict banner is shown.

2. **Leaving the flow while a save is in flight does not refuse the last edit**
   *(known defect, `test.fail()`)*.
   - Open the flow. Type `edit A`; the autosave's `PATCH` leaves carrying `edit A`, and its
     response is held. Type `edit A then B`.
   - Open the account menu (`user_menu_button`) and click Settings
     (`menu_settings_button`).
   - Release the hold when a second `PATCH` of the flow is sent, or 3 s after the click.
   - The page reaches `/settings`. From here on the test is declared failing.
   - Within `SAVE_COMPLETION_BUDGET_MS` the server's Chat Input reads `edit A then B`.
     *(Fails today: it reads `edit A`.)*
   - Every `PATCH` of the flow answered `200`; none answered `409`.

---

## Validation criterion *(required)*

- Test 1 passes and test 2 fails as declared, three consecutive times at
  `--retries=0 --workers=1` on the current nightly, and once at `--workers=4`.
- Force-fail, each run in isolation:
  - test 1 with a save sent outside the queue during the hold (account menu → Settings)
    must fail on the absence check. No image without the queue is usable for this: the
    queue predates multi-edit safety, and `1.13.0.dev35` passes test 1;
  - test 1 with the expected `If-Match` set to the first save's own `If-Match` must fail;
  - test 2 with the hold released **before** the second edit (no save in flight when
    leaving) must pass its body, which `test.fail()` reports as an unexpected pass: proof
    that a fixed product turns the run red;
  - test 2 without `test.fail()` must fail on the server's text (the defect is live).
- Zero flows left behind, and zero undeclared `🚨 Backend Error` lines.

---

## External dependencies *(required)*

- A running Langflow OSS instance at `PLAYWRIGHT_BASE_URL`, with auto-login or the superuser.
- `src/frontend/src/hooks/flows/use-autosave-flow.ts`: the debounced autosave, the per-flow
  queue (`saveQueueTails`, `enqueueSave`) and its `maxWait`.
- `src/frontend/src/hooks/flows/use-save-flow.ts`: the `PATCH` payload, its `If-Match` taken
  from the last applied response, and the `409` handler that registers the conflict.
- `src/frontend/src/pages/FlowPage/index.tsx`: the route blocker (`useBlocker`) and
  `handleSave`, which calls `saveBeforeLeaving` with an unqueued `saveFlow`.
- `src/frontend/src/pages/FlowPage/save-before-leaving.ts`: the leave-time save and its
  1.2 s delay; navigation proceeds on a refused save when autosave is on. The known defect
  in test 2 lives between this file and the route blocker.
- `src/frontend/src/components/core/appHeaderComponent/components/HeaderMenu/index.tsx`:
  `user_menu_button`.
- `src/frontend/src/customization/components/custom-account-menu-navigation-items.tsx`:
  `menu_settings_button`.
- `GET /api/v1/config`: `auto_saving_interval`, read in `globalSetup`.
- No provider key, no model, no network egress.
