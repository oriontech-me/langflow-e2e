# API Request Component — Rendering, Inspector, HTTP Methods, cURL Mode and Error Paths

**Last validated:** Langflow 1.14.x (nightly `1.14.0.dev44`, #2599 — the table tests after langflow#16706; earlier: `1.12.0.dev32`, #1488, and the cURL test on `1.11.1`, which already carries langflow#14312)

---

## What this test validates *(required)*

Validates the **API Request** component end-to-end via 15 scenarios grouped into five categories:

1. **Canvas rendering and inspector fields** — the node renders with the correct URL/API Response handles, and the inspector accepts URL + HTTP method input.
2. **Execution per HTTP verb** — GET, POST, PUT, PATCH, DELETE each round-trip to an echo endpoint that **only** accepts that verb (any other verb returns a non-2xx — `404` on postman-echo, `405` on httpbin; either way it is not `200`, which is what the verb tests assert). The output Data is asserted to contain `200`, the echoed URL host, and the expected structural keys (`source`, `status_code`, `response_headers`, `result`). The endpoint defaults to `postman-echo.com` (overridable via `ECHO_BASE_URL`); a transient upstream 5xx is absorbed by a retry in `runAndOpenOutput` so it does not fail the suite — see "Validation criterion" and issues #383, #407.
3. **Error and edge paths** — invalid URL shows the build-error notification, non-2xx responses (404) propagate as `status_code` without raising, query parameters embedded in the URL are sent and echoed back.
4. **Inspector tables and cURL mode** — the headers key-value table accepts both key and value cell entries (the key through the View Text editor, the value through the cell's inline global-variable input since langflow#16706); the body key-value table is accessed through the Controls modal (the body field is `advanced=True`) and accepts both key and value cell entries the same way; the cURL tab switches mode and the cURL parser auto-populates the URL field with the URL extracted from the cURL command, after which the run executes the GET successfully.
5. **Persistence to flow JSON** — configuring URL, method and a headers row triggers an autosave that persists into the flow's saved state (verified by polling `GET /api/v1/flows/{id}`), and a full page reload rehydrates the inspector with the same values.

If any of these tests fails, the API Request component is broken in the product — either in canvas rendering, inspector input, execution per verb, error propagation, table-input editing, cURL parsing, or autosave persistence.

---

## Tags *(required)*

All 15 tests: `@stable` `@regression` `@components`
8 of them additionally carry `@release` (the canvas/inspector/GET/POST/PUT/PATCH/DELETE happy paths).

The **GET request returns 200** test (#4 below) had `@stable` removed in the #461 daily-triage PR while it depended on the public `postman-echo` endpoint (which hard-failed the daily on external outages). It was **restored** in #462: the daily workflow now self-hosts a `go-httpbin` service and points `ECHO_BASE_URL` at its container IP, so the echo-dependent tests run against a reliable in-CI endpoint.

---

## Step by step *(required)*

Every test starts with `addApiRequestComponent(page)`, which returns the created flow's id and:
1. Creates the blank flow **over the REST API** and navigates to it (`setupBlankFlow`) — it never enters through home page → "New Flow" → templates modal → `blank-flow`, so the welcome overlay is never opened (issue #1147; see "Notes")
2. Waits for write permission to have resolved (`menu_bar_display` enabled) — `useAddComponent` bails out silently while the flow is still read-only
3. Waits for `sidebar-search-input` to be **visible** and fills it with `API Request`, then waits for the sidebar item to be attached
4. Hovers the sidebar card (the add button reveals on hover) and clicks `add-component-button-api-request`
5. Calls `adjustScreenView(page)` to fit the canvas
6. Asserts `title-API Request` is visible

### 1. `renders on canvas with correct output and URL handles`
- Asserts `title-API Request`, the right-side `handle-apirequest-shownode-api response-right`, and the left-side `handle-apirequest-shownode-url-left` are all visible.
- Asserts exactly one node on the canvas (`react-flow__node` count === 1).

### 2. `inspector fields accept configured values`
- Fills `popover-anchor-input-url_input` with `https://postman-echo.com/get` and asserts the value.
- Opens the method dropdown, selects "POST" and asserts the displayed value matches.

### 3. `invalid URL is accepted by field and run shows error notification`
- Calls `(page as any).allowFlowErrors()` (the run is expected to fail).
- Fills `not-a-url`, asserts canvas integrity, runs, then asserts an error notification surfaces and is specifically a URL-validation error. The header wording is matched with a tolerant regex (`/error building component|flow build failed/i`) because it changed across versions — `Error building Component API Request:` (≤1.10) became `Flow build failed` (1.11+) — while the URL-specific detail is matched via `/invalid url/i`. The exact header is volatile; the URL-validation detail is the meaningful assertion that proves the invalid URL was rejected rather than silently accepted.

### 4–8. `<METHOD> method executes <METHOD> verb and returns 200`
For each of GET, POST, PUT, PATCH, DELETE:
- Fills the URL with `https://postman-echo.com/<verb>` (an endpoint that **only** accepts that verb)
- Selects the matching method in the dropdown
- Runs the component and asserts the output Data contains `200`, the echoed URL, and the structural keys.

### 9. `non-2xx HTTP response propagates status_code without crashing`
- Fills `https://postman-echo.com/status/404`, runs, asserts the output Data contains `404` (not `200`, not `500`) and **does not** contain an `"error"` field (which only appears on httpx transport exceptions).

### 10. `query parameters embedded in URL are sent and echoed`
- Fills `https://postman-echo.com/get?e2e_param=functional_test_value`, runs, asserts the parameter key/value appear in the parsed response and the response status is `200`.

### 11. `inspector headers table accepts key + value cell entries`
- dev46: `headers` is an advanced field, so it is added to the node body first
  via the inspector (`addTableFieldToBody(page, "headers")`: select node →
  `parameters-button` → `inspector-add-headers` → `inspection-panel-close`). The
  `div-table_headers` widget then renders on the node body.
- Opens `div-table_headers` → its trigger button (`tableFieldTrigger`, role-only inside the field container — **not** matched by accessible name, see Notes) → table dialog opens.
- Adds a row, then fills BOTH the `[col-id="key"]` cell with `X-E2E-Header` and the `[col-id="value"]` cell with `test-header-value` via the shared `fillTableCell` helper (`tests/helpers/ui/table-cell.ts`). The helper asserts each value landed in its own cell — the key as a button after the View Text Save, the value in the cell's inline input. The inline check proves the value cell accepts input, not that the row data took it (the input shows its own local state); the commit of a value cell is proven by tests 14 and 15, which Save and read the flow back (this is the in-session validation; the test does not assert table-modal-level persistence — see "What this test does not cover").
- Like test 15, the value cell is filled on the row **re-anchored by the key just written**, with a `toHaveCount(2)` guard on either side of the add. `headers` ships with a default `User-Agent` row, so a late `real_time_refresh` landing between the two edits would re-sync `tempValue` and make a `.last()` locator resolve to that default row — both edits would land on it, both cell-scoped assertions inside `fillTableCell` would still pass, and the test would report green having asserted nothing about the added row. The data-row locator is scoped with `[row-id]` for the same reason: unscoped, the grid's own header row is in the set and a total drop resolves `.last()` onto it instead of resolving empty (#1488).
- Closes the dialog with `btn-cancel-modal` and asserts canvas integrity.

### 12. `cURL tab switches mode and field accepts a cURL command`
- Asserts `tab_0_url` and `tab_1_curl` are visible.
- Switches to the cURL tab, asserts `textarea_str_curl_input` is visible, fills a valid cURL string, asserts the value, and asserts `handle-apirequest-shownode-curl-left` is present.

### 13. `cURL mode parses command, auto-fills URL, executes GET and returns 200`
- Switches to the cURL tab **before** touching the URL field (pre-filling `url_input` would mask a regression in the cURL parser by letting the run fall back to the URL-tab path).
- Fills the cURL command and waits for the parser to auto-populate `url_input` with `https://postman-echo.com/get`. Asserting that value directly proves the parser ran. The field is reached with `getByTestId("popover-anchor-input-url_input")` and asserted with the web-first `toHaveValue` — **never** by DOM `id`: langflow#14312 (LE-2037) scopes node-parameter DOM ids by `nodeId` (`<id>-<nodeId>`) while deliberately leaving `data-testid` unscoped, so a `document.getElementById` read here resolves to nothing on any build carrying that fix, and reports a bare timeout instead of the value it saw.
- Runs the component and asserts the output Data contains `200`, the echoed URL, and the structural keys.

### 14. `body table accepts key + value cell entries when method is POST`
- The body field is marked `advanced=True` AND is hidden whenever `method.value === "GET"`. The test switches the method dropdown to `POST` first so `body` becomes available in the inspector. dev46: `body` is then added to the node body via `addTableFieldToBody(page, "body")` (select node → `parameters-button` → `inspector-add-body` → `inspection-panel-close`), which makes the `div-table_body` widget render on the node body.
- The method switch triggers a `real_time_refresh` round-trip (`POST /api/v1/custom_component/update`). The test waits for that response BEFORE opening the body table so the `[value]` useEffect in `TableNodeComponent` finishes resetting `tempValue`. Without this wait, a click on `add-row-button` can land during the reset window and the new row is immediately wiped. **One response is not enough** — one method switch is answered by TWO round-trips on 1.12.0.dev32 (request +228 ms after the click, answered +286 ms; a second at +565 ms, answered +610 ms, with no interaction in between), so `addTableFieldToBody` watches that traffic from its first line and waits for it to go QUIET (`watchNodeRefresh(page)` → `refresh.untilQuiet()`) before the caller opens the modal (#1488).
- Finds `div-table_body`, clicks its trigger via `tableFieldTrigger` (role-only inside the field container — see Notes), adds a row, then fills BOTH the `[col-id="key"]` cell with `payload` and the `[col-id="value"]` cell with `e2e-body-value` via the shared `fillTableCell` helper. The helper asserts each value INSIDE that specific cell (cell-scoped — not dialog-wide). It then clicks the dialog's **Save** and polls `GET /api/v1/flows/{id}` until `template.body.value` holds `{ key: "payload", value: "e2e-body-value" }`: the inline value cell echoes what was typed whether or not the row data took it, so the saved flow is the observable that proves the commit (#2599).
- Unlike tests 11 and 15, this one keeps `.last()` for both cell edits with no re-anchor and no row-count guard, and that is deliberate: `body` ships with **zero** default rows (`body value = []` in the catalog), so a dropped row leaves `.last()` resolving to nothing and the fill fails loudly. The re-anchor exists to stop a dropped row from silently redirecting an edit onto a surviving DEFAULT row — a state `body` does not have.
- Closes the dialog with **Save** and polls the saved flow for the body row (see above) — the body row's commit to the flow JSON is covered; its rehydration through a page reload is intentionally NOT covered (see "What this test does not cover").

### 15. `flow state persists in database after autosave (URL, method, headers)`
- Configures URL (`https://postman-echo.com/get?persist=true`), method (`POST`) and a headers row (`X-Persist-Header` / `persisted-value`) on a freshly created flow; the `flowId` is the one `setupBlankFlow` returned (it created the flow), and the test asserts the editor URL carries that same id before polling it.
- Like test 14, waits for the `POST /api/v1/custom_component/update` response after the method switch, and then for the refresh traffic to go quiet (`watchNodeRefresh`, inside `addTableFieldToBody`), so the headers `[value]` useEffect settles before adding a new row.
- The value cell is filled on the row **re-anchored by the key just written**, not on `.last()`: that locator is live, and a refresh landing between the two edits makes it resolve to the DEFAULT header row, so both edits would land there and the persistence assertion below would still pass — on an overwritten default row. A `toHaveCount(2)` check right before Save asserts the added row sits alongside the default one (#1488).
- Clicks the dialog-level **Save** button (not Cancel, which discards `tempValue` via `handleCancel` in `TableNodeComponent`) so the row commits before autosave fires.
- Polls `GET /api/v1/flows/{id}` (using `page.request` which inherits the session cookie) until the autosave has written the URL, method and matching header row into the saved flow JSON. Polling the API directly proves the autosave reached the database — not just in-memory React state. The match key is `node.data.type === "APIRequest"` (Python class name, not the `"API Request"` display name).
- Reloads the page and re-asserts: URL field still holds the saved URL, method dropdown still reads `POST`, and reopening the headers table still shows the saved key, with the saved value in that same row's value cell (read through `expectTableCellValue`: an inline input since langflow#16706, #2599). dev46: the headers field added to the node body in step 1 persists across the reload, so `div-table_headers` renders directly (no inspector re-open needed); the test just clicks the canvas node to focus it. The reload check covers UI rehydration end-to-end.

---

## Validation criterion *(required)*

The suite must:

- Use `getByTestId("popover-anchor-input-url_input")`, `getByTestId("dropdown_str_method")`, `getByTestId("button_run_api request")`, `getByTestId("node_duration_api request")` (the success badge used as the build-completion anchor), the `output-inspection-api response-apirequest` testid and (for reading the full output) `copy-output-button` — i18n-proof.
- Read execution output via the dialog's copy button + clipboard, not the Monaco editor's `textContent`: the editor is virtualized, so `textContent` only returns lines in the viewport and silently truncates fields below the fold for a verbose response. The helper clears the clipboard first (it persists across the serial tests) and polls until the fresh output lands rather than waiting on the transient "Copied to clipboard" toast.
- Retry past transient upstream outages: `runAndOpenOutput` re-runs the component (up to 3 attempts) when its own top-level `status_code` is `5xx` or when a run produces no readable output (build error / timeout). Each attempt anchors build completion on the node's own success indicator — the `node_duration_api request` badge going hidden (a fresh build started, so `conditionSuccess` is momentarily false) then visible again (build finished successfully) — not on the inspect button (which stays enabled across re-runs and would re-read stale output) and not on any build endpoint URL. This is deliberately decoupled from the internal build endpoint, which moved from `/api/v1/build/{id}/events` to `/api/v1/flows/{id}/events` in 1.11.x and silently broke the previous `waitForResponse` anchor even though the build itself still succeeded (issue #478). No test here expects a 5xx, so retrying on one never masks a real assertion; once retries are exhausted on a still-5xx output it **throws loudly** rather than returning the 5xx, so a sustained outage or a regression surfacing as a 5xx fails clearly instead of slipping past a weak substring assertion (issue #383).
- Run **serially** (`test.describe.configure({ mode: "serial" })`) — parallel autosaves on flow create cause `400 "flow must be unique"` errors that flag as backend errors in the fixture.
- Enter the blank flow through **`setupBlankFlow`** (API create + navigate), never through home page → "New Flow" → templates modal → `blank-flow`. That UI path leaves the welcome overlay open behind the modal, and `FlowPage` mounts the whole `FlowSidebarComponent` inside a `display: none` wrapper while it is open — so `sidebar-search-input` is in the DOM with an empty bounding box and the fill races a `hidden` element (issue #1147, root-caused on #1063).
- Gate the component add on write permission having **resolved** (`menu_bar_display` enabled) before touching the sidebar: `useAddComponent` returns early and **silently** while `useIsFlowReadOnly` is true, which it is for as long as the effective-permissions query is in flight. Without the gate an add that lands in that window registers nothing and the `react-flow__node` count assertion fails without naming the cause.
- Delete the flow in `afterEach` with an **explicit `Authorization` bearer** (`getAuthToken`): under `AUTO_LOGIN` a bare `request` context is unauthenticated, so an unheadered `DELETE` returns `401` and silently leaks the flow.
- For each verb test, hit an endpoint that returns a non-2xx for any other verb (postman-echo returns `404`; httpbin returned `405`) — this guarantees the test fails if the wrong verb is sent (e.g. POST sent as GET), because the assertion requires `200`.
- For the cURL execution test, switch to the cURL tab *before* configuring the URL — and assert the parser auto-populates `url_input`. Asserting only the run output would let the test pass even if cURL parsing was broken.
- For the headers and body table tests, fill both KEY and VALUE cells (not key only) — filling only the key cell would still pass even if the value column was non-functional or rejected entries.
- For the body table test, switch method to POST before searching for `div-table_body` — `body` is hidden while method is GET. dev46: after the switch, add `body` to the node body via the inspector (`inspector-add-body`) so the `div-table_body` widget renders — an advanced field is not on the node body until added.
- For tests 14 and 15, wait for the `POST /api/v1/custom_component/update` response after the method switch so the `[value]` useEffect in `TableNodeComponent` settles before adding a row. Without the wait, `add-row-button` can race the refresh that re-pushes the table's `value` (the freshly-added row is wiped by the useEffect reset).
- `fillTableCell`'s assertion is **cell-scoped** (`expectTableCellValue`: the cell's own inline input `popover-anchor-string-reader-global` holds the value, or a button named after it inside the cell for a View Text column) — a dialog-wide match would pass even if the value landed on the wrong row.
- Choose the cell's editor from what the cell renders, not per column: since langflow#16706 (`1.14.0.dev44`) the VALUE column of the headers/body tables is `load_from_db` and renders an inline `InputGlobalComponent` (`popover-anchor-string-reader-global`) instead of opening the View Text dialog, while KEY cells still open the dialog; released versions before #16706 open the dialog for every cell, and the suite runs against those too (#2599).
- For the persistence test, poll `GET /api/v1/flows/{id}` directly through `page.request` and *also* reload the page to verify the UI rehydrates URL, method AND the saved header row via the reopened table. Verifying only the in-memory state would let the test pass even if autosave was broken.
- For the persistence test, click the dialog-level Save button after editing the headers table — the existing `btn-cancel-modal` pattern (used in test 11) intentionally exercises in-session state only and discards `tempValue` on close.
- For the invalid URL test, call `allowFlowErrors()` so the fixture's `🚨 Backend Error` monitor does not flag the expected `400`/`422`.

---

## External dependencies *(required)*

- `tests/helpers/flows/setup-blank-flow.ts` — creates the blank flow over the REST API and navigates to it, returning its id (replaces the `awaitBootstrapTest` + `blank-flow` entry, issue #1147)
- `tests/helpers/auth/get-auth-token.ts` + `tests/helpers/flows/delete-flow.ts` — id-scoped `afterEach` cleanup with an explicit bearer
- `tests/helpers/ui/adjust-screen-view.ts` — fits the canvas after adding the component
- `tests/fixtures/fixtures.ts` — provides `(page as any).allowFlowErrors()` (the cast is required because the helper is injected via the fixture without a typed augmentation; see "Notes")
- `src/lfx/src/lfx/components/data_source/api_request.py` — owns the field schema (URL, method, headers/body table inputs, cURL textarea); the test would need updating if a field is renamed, removed, or its `advanced` flag changes
- `tests/helpers/ui/table-cell.ts` — `fillTableCell` / `expectTableCellValue`, the table cell editor shared with `parameters-panel-field-types.spec.ts` (#2599)
- `src/frontend/src/components/core/parameterRenderComponent/components/tableComponent/components/tableAutoCellRender/index.tsx` — picks the cell editor: a `colDef.context.globalVariable` column (the value column since langflow#16706) renders `InputGlobalComponent` with `id="string-reader-global"`, any other string cell the View Text `StringReader`
- `src/frontend/src/components/core/parameterRenderComponent/components/inputGlobalComponent/index.tsx`, `src/frontend/src/components/core/parameterRenderComponent/components/inputComponent/index.tsx` and `src/frontend/src/components/core/parameterRenderComponent/components/inputComponent/components/popover/index.tsx` — the inline cell editor: `InputComponent` passes `popover-anchor-<id>` to `CustomInputPopover`, whose `<input>` carries it as `data-testid` (`popover-anchor-string-reader-global`)
- `src/frontend/src/CustomNodes/GenericNode/index.tsx` — owns the inspector layout that exposes `popover-anchor-input-url_input`, `dropdown_str_method`, `div-table_headers`, `tab_0_url`, `tab_1_curl`, etc.
- `src/frontend/src/pages/FlowPage/components/InspectionPanel/components/InspectionPanelFields.tsx` — owns the `APIRequest` + `body` + GET filter that test 14 navigates around by switching method to POST
- `src/frontend/src/components/core/parameterRenderComponent/components/TableNodeComponent/index.tsx` — owns the `[value]` useEffect that drives the `real_time_refresh` race in the body table (test 14's force+retry)
- **Echo endpoint** (`ECHO_BASE_URL`, default `https://postman-echo.com`; the legacy `HTTPBIN_BASE_URL` is still honored as a fallback) — external test target for the 5 verb tests, the 404 test, the query-parameter test and the cURL-execute test. The request is made **by the Langflow backend**, so the URL must be reachable by Langflow, not by the Playwright runner. A transient upstream 5xx no longer hard-fails the suite: `runAndOpenOutput` retries on any 5xx output (issue #383). The default moved from `httpbin.org` to `postman-echo.com` after `httpbin.org` returned `503` (AWS ELB) on all retry attempts in three separate weekly runs (#383, #407) — postman-echo is a more reliable public echo with the same path surface; its only behavioral difference is returning `404` (not `405`) for a wrong verb, which is immaterial since the verb tests assert `200`. The spec derives `ECHO_HOST` from the same base URL, so the echoed-host assertions hold for any configured endpoint. **The daily workflow self-hosts the endpoint** (issue #462): a `go-httpbin` service container runs alongside Langflow, and a workflow step resolves its container IP and exports `ECHO_BASE_URL=http://<ip>:8080`. The IP form is required because the component's `validators.url()` rejects the single-label service hostname (`http://go-httpbin:8080`) that a GitHub Actions service is reachable by — it accepts a raw IP. Langflow's SSRF block on the private IP is bypassed by pre-authorizing the RFC-1918 CIDRs (`172.16.0.0/12,10.0.0.0/8,192.168.0.0/16`) in `LANGFLOW_SSRF_ALLOWED_HOSTS`, so no exact IP has to be known in advance. The step is fail-soft: if go-httpbin does not come up, `ECHO_BASE_URL` is left unset and the specs fall back to `postman-echo.com`. To self-host locally, do the same — point `ECHO_BASE_URL` at a dotted host or IP and add it to `LANGFLOW_SSRF_ALLOWED_HOSTS` on the Langflow process.

---

## What this test does not cover *(optional)*

- **`include_httpx_metadata=true`** — this advanced toggle adds the outgoing request headers to the output as a **top-level `headers` key**. Covered by `tests/tests-automations/regression/api/flows/api-component-regression.spec.ts` (legacy spec scheduled for retirement; see "Notes"). The *top-level* qualifier is the whole assertion: the echo service's own response body, nested under `result`, carries a `headers` object of its own, so a substring match on the rendered output passes with the flag **off** — which is how that test silently stopped testing its feature until #1107. The observable is the key's presence at the top level, on the success path only (both exception branches upstream attach `headers` regardless of the flag).
- **Timeout error path** — covered by the same legacy spec, which asserts a top-level `status_code` of `500` plus an `error` key. Only the exception branches emit `error`, so an upstream 5xx cannot be mistaken for the timeout.

  Both of those two tests are **`@stable`** as of #1107, so `daily-stable.yml` reads them as release signal. They consequently share this spec's external-dependency contract: they build their URLs from **`ECHO_BASE_URL`** (default `https://postman-echo.com`, legacy `HTTPBIN_BASE_URL` honored), using `/get` and `/delay/5`, and they carry their own retry over a transient echo failure — necessary because the daily's `ECHO_BASE_URL` export is fail-soft, so a run where go-httpbin never answers puts them on the public endpoint. Their delay path is `/delay/5` rather than `/delay/10` on purpose: 10 s sits exactly on go-httpbin's default `-max-duration`, where the endpoint would answer `400` instantly instead of delaying and the timeout assertion would fail looking like a product regression.
- **cURL with POST + JSON body and parser-driven body fill** — covered by the legacy spec; not yet migrated to this consolidated suite.
- **Body rehydration through reload** — test 14 proves the body row reaches the saved flow (#2599), but only the persistence test reloads the page, and it exercises URL, method and headers, not the body table. The body and headers tables share the same `TableInput` widget and persistence path, so headers coverage is treated as representative for table autosave.
- **Anonymous / multi-tenant access** — runs as `LANGFLOW_SUPERUSER`.

---

## Preconditions *(optional)*

- Langflow running at `PLAYWRIGHT_BASE_URL`
- An echo endpoint reachable **by Langflow** at `ECHO_BASE_URL` (defaults to outbound HTTPS to `postman-echo.com`); transient 5xx outages are absorbed by the retry in `runAndOpenOutput`
- No LLM required

---

## When to review this test *(optional)*

- The API Request field schema changes in `api_request.py` (URL, method, headers, body, curl_input field names)
- The inspector layout changes such that `popover-anchor-input-url_input`, `dropdown_str_method`, or `tab_0_url`/`tab_1_curl` testids are renamed or restructured
- The cURL parser changes its auto-fill behavior (e.g., it stops auto-populating `url_input` from the cURL command, or moves to a different field)
- The default echo endpoint needs to change — set `ECHO_BASE_URL` (no code change; the legacy `HTTPBIN_BASE_URL` is still honored). Any httpbin-/postman-echo-compatible echo server works (the spec relies only on the `/get`, `/post`, `/put`, `/patch`, `/delete`, `/status/{code}` paths, a non-2xx on the wrong verb, and the Host-echoing behavior). A self-hosted host on a private IP must be added to `LANGFLOW_SSRF_ALLOWED_HOSTS`, and the component's URL validator rejects single-label hostnames (use a dotted host or an IP)
- `InspectionPanelFields.tsx` drops the `APIRequest` + `body` + GET filter (or makes it conditional on a different field) — at that point test 14 can drop the method-switch step and mirror the headers test directly
- The `POST /api/v1/custom_component/update` endpoint is renamed or restructured — tests 14 and 15 both use `page.waitForResponse(...)` keyed on that URL substring
- The node success badge testid `node_duration_api request` is renamed or the success state stops rendering it (see `NodeStatus/index.tsx`) — the verb tests use it as the build-completion anchor, chosen over a build-endpoint `waitForResponse` precisely so a backend endpoint move cannot silently break the wait again (issue #478)
- The autosave debounce interval is increased substantially — bump the persistence test's polling timeout (currently 20s) to match
- The fixture is refactored to type `allowFlowErrors` properly — the `(page as any)` cast can be dropped

---

## Notes *(optional)*

- **Sidebar entry moved off the welcome overlay (issue #1147, root-caused on #1063).**
  The setup used to enter the canvas through home page → "New Flow" → templates
  modal → `blank-flow`, then fill `sidebar-search-input` with **no wait at all**
  (relying on `fill`'s auto-wait). That window is not safe:
  - "New Flow" (`useStartNewFlow`) creates a flow **and calls `openWelcome()` before
    navigating**, deliberately, so the overlay paints on the first frame.
  - `openNewFlowTemplatesModal` dismisses the overlay visually via "Browse more
    templates", but `handleBrowseMore` only calls `setIsTemplatesOpen(true)` — it
    never calls `close()`. The welcome stays **open behind the modal**.
  - Clicking `blank-flow` then creates a **second** flow and navigates to it; the
    welcome only closes once `FlowBuilderWelcomeMount` observes
    `currentFlowId !== openedForFlowId` — a multi-hop settle (navigate → flow load →
    store update → placeholder delete → re-render) that **nothing in the test drives**.
  - While it is open, `FlowPage` mounts the whole `FlowSidebarComponent` inside a
    `<div style={{ display: isWelcomeOpen ? "none" : "contents" }}>`, so
    `sidebar-search-input` is in the DOM with an **empty bounding box** — exactly what
    Playwright reports as `hidden`. Confirmed in the served `1.12.0.dev10` bundle, so
    it is not a clone/skew artifact.

  Under parallel CI load that settle can exceed the wait budget and the fill fails;
  it always recovers on retry, which is why it reads as a flake. It is a **test
  wait-strategy defect, not a Langflow regression** — the product behaviour is
  intentional and documented in its own code comments. `setupBlankFlow` sidesteps it
  entirely: the flow is created over the API and opened from the dashboard, so the
  welcome overlay is never opened and the sidebar is never hidden. The helper also
  returns the flow id, which replaced this spec's `POST /api/v1/flows` response
  interception (the id is now known before the page is even touched) and the URL-regex
  capture in test 15.

  The same migration carried over two corrections from #1063: the add is gated on
  `menu_bar_display` being enabled (silent `useAddComponent` bail-out while the flow
  is read-only), and the `afterEach` `DELETE` now passes an explicit bearer (it
  `401`ed unheadered under `AUTO_LOGIN` and leaked the flow — this file's cleanup had
  the same defect).
- **dev46 inspector migration (issue #818).** The nightly removed the always-on
  inspect-panel toggle (`canvas_controls_dropdown_toggle_inspector`) and made the
  `headers` / `body` table fields **advanced** — their `div-table_<field>` widget
  is no longer on the node body by default. The `addTableFieldToBody` helper now
  adds the field via the inspector (select node → `parameters-button` →
  `inspector-add-<field>` → `inspection-panel-close`) before tests 11, 14 and 15
  touch the table; the add persists across the reload in test 15, so the old
  `enableInspectPanel` re-open step there was dropped. Also added id-scoped
  `afterEach` flow cleanup (the 15-test serial file previously had none).
  Re-validated on `1.11.0.dev46`.
- **Duplicate coverage with legacy specs.** `api/flows/api-request-component-ui.spec.ts` (4 tests: canvas render, URL field, method dropdown, headers field) was fully superseded by tests 1, 2, 4 and 11 of this spec and was **deleted in #1907** (Wave 9 T2 triage), together with `api/flows/api-request-execute.spec.ts`, whose three tests on the same subjects could not fail (an early `return` when the component was not found, and OR-ed visibility probes one of which matched the page's own `app-header`). The one claim that had no explicit twin here — *the method defaults to GET* — is held by test 4, which never touches the method and whose `/get` answers 200 only to GET (see *Why one verb per endpoint* below); measured on `1.13.0.dev16` against go-httpbin by switching the method to POST before test 4's run: it goes red on `expect(output).toContain("200")`. `tests/tests-automations/regression/api/flows/api-component-regression.spec.ts` (5 tests: GET, cURL POST + JSON body with auto-fill URL, `include_httpx_metadata`, timeout 500, URL-mode POST via dropdown) is partially duplicated by tests 4, 5, and 13 here, but contains 3 unique tests (`include_httpx_metadata`, timeout, cURL POST + body). A follow-up PR should migrate those 3 unique tests here and retire it. **That migration is now more expensive than when this note was written:** #1107 promoted 2 of those 3 (`include_httpx_metadata`, timeout) to `@stable` in place, so moving them also moves `QA-CHECKLIST.md` Part II bullets and churns the generated `Phase 0 — Validated` block. The promotion was still the right call — the two were failing on every run and had no coverage anywhere else — but whoever picks the migration up should expect to touch the checklist, and should carry over the guards those tests gained rather than assuming this spec's `runAndOpenOutput` is a drop-in (it retries on any 5xx, which would fight the timeout test's expected `500`).
- **`(page as any).allowFlowErrors()` cast.** The fixture injects `allowFlowErrors` onto the page object via `(page as any).allowFlowErrors = () => {...}`, without extending the `Page` type. Removing the cast at the call site requires extending the type signature in `fixtures.ts`. The pattern is project-wide (`loop-component-regression.spec.ts` uses the same cast).
- **Why one verb per endpoint.** `/get`, `/post`, `/put`, `/patch`, `/delete` each reject any other verb with a non-2xx (`404` on postman-echo, `405` on httpbin/go-httpbin). Since the verb tests assert the output contains `200`, the test fails if the component sends the wrong method — there's no way to silently pass with a misconfigured verb.
- **Echo endpoint resilience (issue #383).** The verb/404/query/cURL tests originally hard-coded `https://httpbin.org/...`. A transient httpbin.org `503` (AWS ELB) hard-failed the POST test and flaked GET in the weekly run, opening #383. The fix makes the suite tolerate transient outages without masking a real regression:
  - **Retry, plus self-hosting (later, #462).** `runAndOpenOutput` re-runs the component (up to 3 attempts) when the output carries any `5xx` `status_code` or a run produces no readable output. Self-hosting a `mccutchen/go-httpbin` service container was implemented and tested first here, then rejected because the component's `validators.url()` rejects the single-label service hostname (`http://httpbin:8080`) that a GitHub Actions service is reachable by (it also requires an SSRF allowlist for the service's private IP). `validators.url` accepts dotted hosts and IPs but not bare labels — which is why local testing via `host.containers.internal` passed and CI did not. **#462 resolved this**: instead of the service name, the daily workflow resolves the go-httpbin container's IP and sets `ECHO_BASE_URL` to it (a raw IP passes `validators.url()`), and pre-authorizes the RFC-1918 CIDRs in `LANGFLOW_SSRF_ALLOWED_HOSTS` so the private-IP SSRF block is bypassed without pinning an exact address. Validated locally against `langflowai/langflow-nightly` + `ghcr.io/mccutchen/go-httpbin` on a shared Docker network: 15/15 green with `ECHO_BASE_URL` on the container IP.
  - **Endpoint override kept.** URLs are built from `ECHO_BASE_URL` (default `https://postman-echo.com`; legacy `HTTPBIN_BASE_URL` still honored) and the echoed-host assertions derive `ECHO_HOST` from the same base, so a different endpoint can be configured without code changes.
  - **Full-output read.** `runAndOpenOutput` reads the COMPLETE output via the dialog's copy button + clipboard (`copy-output-button`) instead of the truncation-prone virtualized Monaco `textContent` — a robustness fix kept from the self-hosting attempt (a verbose response can push asserted fields like `url` below the editor's viewport).
  - Validated against nightly `1.11.0.dev8`, 15/15 green against public httpbin.org — no product regression behind the original failure, confirming it was purely the external outage. `@stable` was restored on the POST test in the same change.
- **Default endpoint moved to postman-echo.com (issue #407).** The retry above only survives a transient blip *within* a single test window. `httpbin.org` returned `503` (AWS ELB) on **all** retry attempts in the weekly runs of 2026-06-08, 2026-06-15 (#383) and 2026-06-22 (#407) — a sustained outage the retry cannot absorb. After the third recurrence the default echo endpoint moved from `httpbin.org` to `postman-echo.com`, empirically verified as a near drop-in: `/get`, `/post`, `/put`, `/patch`, `/delete` each 200 only for the matching verb, `/status/{code}` is a deliberate status endpoint, query params echo in `args`, and the response body echoes `host`/`url`. The one difference — a wrong verb returns `404` instead of httpbin's `405` — is immaterial to the verb tests, which assert the output contains `200` (and `404` is just as much "not 200"). The env knob was renamed `ECHO_BASE_URL` (the old `HTTPBIN_BASE_URL` is still honored as a fallback) and the constants are now `ECHO_BASE` / `ECHO_HOST`.
- **cURL pre-fill anti-pattern (fixed).** The previous version of test 13 pre-populated `url_input` before switching to the cURL tab. The run would then succeed via the URL-tab path even if the cURL parser was broken. The current test switches to the cURL tab first and waits for the parser to auto-populate `url_input` — the run is genuinely driven by the cURL command.
- **Headers table value-cell gap (fixed).** The previous version of test 11 only filled the key cell and closed the dialog with Cancel. It would have passed even if the value column was non-functional. The current version fills both key and value cells via `fillTableCell` (formerly `fillViewTextCell`), which asserts each value inside its own cell. Since langflow#16706 the value cell is an inline input whose check proves only that it accepts input, so the commit of a value cell is now proven by tests 14 and 15 (Save + flow read-back), not by this test (#2599).
- **`Open table` trigger: accessible name flipped (upstream a11y, #1488).** All four
  tests in the repo that open a node `TableInput` (tests 11, 14, 15 here and
  `parameters-panel-field-types.spec.ts`'s table row) broke on the same day —
  `getByRole("button", { name: "Open table" })` stopped matching. Upstream PR
  langflow#14461 (`13bb21ce26`, `release-1.12.0`, 2026-08-18, first shipped in
  nightly `1.12.0.dev32`) added `aria-labelledby={ariaLabelledBy}` to that button
  in `TableNodeComponent/index.tsx`, pointing at the field's visible label
  (`node-<id>-field-<name>-label`). `aria-labelledby` outranks an element's own
  contents in the accessible-name computation, so the name became **`Headers`** /
  **`Body`** while the visible text stayed `Open table` and the button, its
  behaviour and its `type` were unchanged. Not a product regression — the widget
  works; the locator described a name the product no longer exposes. The trigger
  carries no `data-testid` of its own, so the replacement (`tableFieldTrigger`)
  anchors on the field container's testid plus the role, with no name match at
  all; the container holds exactly one button, so a second one appearing there
  fails strict mode loudly rather than clicking the wrong control.
- **Refresh traffic must go quiet, not arrive once (#1488).** Root-causing the
  trigger break surfaced the mechanism behind this file's oldest table flake
  (#868). Two properties of the `real_time_refresh` traffic were measured on
  `1.12.0.dev32`, and either one alone reopens the race:
  - **one interaction, two round-trips** — switching `method` to POST issues the
    request at +228 ms after the click (answered +286 ms) and a SECOND at
    +565 ms (answered +610 ms), with no interaction in between. A test that
    awaits the first response resumes ~280 ms before the node re-renders again.
  - **the round-trip is deferred and unbounded** — the refresh for the
    `inspector-add-<field>` click starts ~336 ms AFTER the click, so a call site
    that waits for nothing has an open gap, and ~100 ms on an idle box says
    nothing about a shared CI container.

  A refresh landing after the modal opens makes `TableNodeComponent`'s `[value]`
  effect re-sync `tempValue` and drop the row just added. Measured here: with the
  row re-anchored by its key and a `toHaveCount(2)` guard added, test 15 failed
  once in three runs on a healthy local nightly — the same accident that
  previously produced a GREEN run over a corrupted grid, because both cell edits
  had landed on the default row and the persistence assertion could not tell the
  two apart. `watchNodeRefresh` closes it: quiet means nothing in flight AND no
  refresh activity for the window, and the watch is attached at the FIRST line of
  `addTableFieldToBody` rather than after the click — a wait that only attaches
  when called cannot see a request already issued, so a slow refresh in flight is
  invisible to it and the window elapses right over it. 3 × 15 green at
  `--retries=0` afterwards.
- **Unsaved table rows are discarded by a node refresh — reported, not just
  worked around (#1488).** The mechanism above is a product behaviour, not a test
  race: `TableNodeComponent/index.tsx` runs
  `useEffect(() => { setTempValue(cloneDeep(value)); }, [value])` unconditionally,
  *including while the modal is open*, and a component refresh replaces the
  template object so `value` always changes identity. Any row typed and not yet
  saved is lost. Why this is recorded here rather than filed as a regression: the
  modal is blocking, so a user cannot trigger a refresh from another field while
  it is open — reaching the loss requires opening the table inside the ~300 ms
  window after editing a `real_time_refresh` field, which is real but narrow, and
  `REGRESSIONS.md` admits a row only on adversarial validation plus an upstream
  ticket. Neither exists yet; it is raised on #1488 for the team to decide.
