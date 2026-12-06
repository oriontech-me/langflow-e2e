# Langflow — Regression Test Checklist

> **Repository:** `C:/QAx/langflow-playwright/langflow-e2e`
> **Tests:** `tests/tests-automations/regression/`
> **Config:** `playwright.config.ts`
> **Last updated:** 2026-12-06

---

## How to use this checklist

- `[x]` → automated and **validated** — only assigned when the underlying Playwright test carries the `@stable` tag
- `[-]` → automated, **needs validation** (test exists but is not yet `@stable`, or the entry refers to a Page/Helper rather than a test)
- `[ ]` (empty) → **needs automation**
- `[~]` → **partially** covered
- `[!]` → covered but **flaky / unstable**

---

---

# PART I — PAGES & HELPERS

---

## Pages

- [-] `SimpleAgentTemplatePage` — loads Simple Agent template with configurable provider and model → `pages/SimpleAgentTemplatePage.ts`
- [-] `SettingsPage` — navigation to the settings page via user menu → `pages/SettingsPage.ts`
- [-] Component sidebar — component navigation bar with searchable parameter support → covered by `ui-ux/sidebar-search-and-filter.spec.ts`, `ui-ux/keyboardComponentSearch.spec.ts`, `ui-ux/sidebar-add-component.spec.ts` (#820: no dedicated nav spec needed — exercised across the sidebar suite; #937 consolidated `sidebar-provider-count` / `sidebar-category-filter` / `sidebar-filter-by-category` into `sidebar-search-and-filter`)
- [-] Model Provider — navigation to the model provider management tab → covered by `ui-ux/settings-navigation.spec.ts` ("Settings Model Providers section loads") (#820)
- [-] API Keys — navigation to the API keys / global variables tab → covered by `ui-ux/userSettings.spec.ts` (API Keys), `ui-ux/global-variable-edit.spec.ts` + `ui-ux/global-variables-crud.spec.ts` (global variables) (#820)
- [x] Templates — navigation to the template selection tab (the New Flow gallery: tabs, featured cards, search) → covered by `core-functionality/templates/templates-gallery.spec.ts`, `flow-functionality/create-flow-from-template.spec.ts` (#820, #1863)
- [x] Import Flow — navigation to import a flow via JSON → `flow-functionality/export-import-flow.spec.ts` (also `flow-functionality/import-invalid-json.spec.ts`; see §12.4) (#820)
- [x] Delete Flow — navigation to delete a flow → `ui-ux/actionsMainPage-shard-1.spec.ts` ("select and delete a flow"); bulk via `core-functionality/project-management/bulk-actions.spec.ts` (#820)
- [-] MCP Config — navigation to configure MCP Server → covered by `mcp/server/mcp-server-tab.spec.ts`, `mcp/server/mcp-server.spec.ts`, `core-components/configure-mcp-and-custom-component.spec.ts` (#820)

---

## Helpers

### Provider Setup

- [-] OpenAI Provider Setup → `helpers/provider-setup/setup-openai.ts`
- [-] Anthropic Provider Setup → `helpers/provider-setup/setup-anthropic.ts`
- [-] Google Generative AI Provider Setup → `helpers/provider-setup/setup-google.ts`
- [-] Provider Map (`providerSetupMap`) — central registration point → `helpers/provider-setup/index.ts`
- [-] Provider validation via API (credit, valid key) → `helpers/provider-setup/collect-models.ts`
- [-] Provider build-axis probe (registry key present + component instantiates) → `helpers/provider-setup/probe-component-buildable.ts`
- [-] Collection of available models via UI (Settings → Model Providers) → `helpers/provider-setup/collect-models.ts`
- [-] `providers.json` — status of each provider (active/inactive + reason) → `data/providers.json`
- [-] `models.json` — list of models per provider → `data/models.json`

### Flows

- [-] Load Simple Agent with variable provider and model → `pages/SimpleAgentTemplatePage.ts`
- [-] Load Simple Agent with OpenAI (wrapper) → `helpers/flows/load-simple-agent-with-openai.ts`

### To implement

- [-] Configure an MCP → `helpers/mcp/configure-mcp-server.ts`
- [-] Configure a Custom Component → `helpers/flows/configure-custom-component.ts`
- [x] Delete a component → `helpers/flows/delete-component.ts`
- [x] Run a flow → `helpers/flows/run-flow.ts`
- [-] Pause a flow → `flow-functionality/stop-building.spec.ts`
- [x] Send a chat input → `flow-functionality/flow-execution-canvas.spec.ts`
- [x] Verify the chat output → `flow-functionality/flow-execution-canvas.spec.ts`

---

---

# PART II — TEST AUTOMATION COVERAGE

> Organized according to `tests/tests-automations/regression/`

---

## api/ — REST API

### api/flows/ — REST API

#### 1.1 Health Check
- [x] GET `/health_check` → status 200, db ok → `api-health-check.spec.ts`
- [x] GET `/api/v1/version` → returns version, main_version, package → `api-version.spec.ts`

#### 1.2 Flow CRUD via API
- [x] POST `/api/v1/flows/` → creates flow, returns ID → `api/flows/api-flows-crud.spec.ts`
- [x] GET `/api/v1/flows/` → lists user flows → `api/flows/api-flows-crud.spec.ts`
- [x] GET `/api/v1/flows/{id}` → returns flow by ID → `api/flows/api-flows-crud.spec.ts`
- [x] PATCH `/api/v1/flows/{id}` → updates name/description → `api/flows/api-flows-crud.spec.ts`
- [x] DELETE `/api/v1/flows/{id}` → removes flow, returns 200 → `api/flows/api-flows-crud.spec.ts`
- [x] GET `/api/v1/flows/{id}` after DELETE → should return 404 → `api/flows/api-flows-crud.spec.ts`

#### 1.3 Flow Execution via API
- [x] POST `/api/v1/run/{flow_id}` with `input_value` → returns response → `api/flows/api-run-flow.spec.ts`
- [x] POST with `tweaks` → parameters override flow configuration → `api/flows/api-run-with-tweaks.spec.ts`
- [x] POST with custom `session_id` → `api/flows/api-run-flow.spec.ts`
- [x] POST with custom `session_id` persists messages retrievable via `GET /api/v1/monitor/messages?session_id` → `api/flows/api-run-flow.spec.ts`
- [x] POST with `input_type: "chat"` and `output_type: "chat"` → `api/flows/api-run-flow.spec.ts`
- [x] POST with invalid API key → returns 401/403 → `api-invalid-key.spec.ts`
- [x] POST to non-existent flow → returns 404 → `api/flows/api-run-flow.spec.ts`

#### 1.3.1 Folder (Project) CRUD via API
- [x] POST `/api/v1/projects/` → creates folder, returns id and name → `api/flows/api-folders-crud.spec.ts`
- [x] GET `/api/v1/projects/` → lists folders including the created one → `api/flows/api-folders-crud.spec.ts`
- [x] DELETE `/api/v1/projects/{id}` → returns 204 and the folder leaves the listing — quarantine lifted 2026-08-11 (#965). It answered **500** (`sqlite3.OperationalError: database is locked`) under concurrent writes with the folder surviving, 44% of deletes on `1.12.0.dev7` vs 6% on stable `1.10.3`; fixed upstream by langflow#14308 (`run_with_lock_retry`, forward-ported to `release-1.12.0`) and re-measured on `1.12.0.dev23` at 24/24 `204` at P=2 and 32/32 at P=4 ([LE-2020](https://datastax.jira.com/browse/LE-2020)). The `204` assertion is unchanged. Same ticket also covered `PATCH /api/v1/flows/{id}` (§12.5, #932) — one root cause, two endpoints → `api/flows/api-folders-crud.spec.ts`

#### 1.4 Components via API
- [x] GET `/api/v1/all` → lists all available components → `api/flows/api-custom-component-creation.spec.ts`
- [x] POST `/api/v1/custom_component` → creates custom component → `api/flows/api-custom-component-creation.spec.ts`

#### 1.5 Messages and Monitoring via API
- [x] GET `/api/v1/monitor/messages` → returns 200 with array → `api/flows/api-monitor-messages.spec.ts`
- [x] GET with session_id filter returns only messages from that session → `api/flows/api-monitor-messages.spec.ts`

#### 1.6 Integration Code Generation
- [x] Generate curl for API execution → `flow-functionality/curlApiGeneration.spec.ts`
- [x] Generate Python code for integration → `flow-functionality/pythonApiGeneration.spec.ts`
- [x] API access modal — opens from Publish, v1/v2 version selector, language tabs, flow-ID coherence, clean close, and the v2 full-result + streaming snippets on `/api/v2/workflows` → `flow-functionality/api-access-modal-regression.spec.ts`

#### 1.7 API Key Serialization & Expiry (PR #13471)
- [x] GET `/api/v1/api_key/` serializes `created_at`/`expires_at` as UTC ISO with `+00:00` offset and no microseconds; null `expires_at`/`last_used_at` stay null → `ui-ux/api-keys-timezone-display.spec.ts`
- [x] Expired API key is rejected on `POST /api/v1/run/{id}` with 403; valid key accepted with 200 → `api/flows/api-key-expiry-enforcement.spec.ts`
- [x] Expiry boundary is evaluated in UTC, not shifted by viewer offset (±30 min UTC keys resolve correctly) → `api/flows/api-key-expiry-enforcement.spec.ts`

#### 1.8 Workflows v2 — Job Lifecycle (1.12)

> `POST /api/v2/workflows` is the run path the product itself uses, and this suite already **observes** it — `tests/fixtures/flow-error-policy.ts` classifies its stream and eight specs trigger it incidentally — but until now nothing **drove it as an API contract**. The submit half was exercised constantly; the read-back half by nothing. Spec doc: `docs/api/flows/workflows-v2-job-lifecycle.md`.

- [x] A batch create with a duplicate name is refused `409 "Name must be unique"` rather than stalling on the SQLite write lock, the body renders no SQL or bound parameters, and the **next write still succeeds** — the last clause is the one that matters: a `409` that left the lock held satisfies every other assertion and is still the defect `langflow-ai/langflow#14634` fixed, because the caller sees a clean conflict and the *next* writer dies with "database is locked" → `api/flows/workflows-v2-job-lifecycle.spec.ts`
- [x] A batch create with a duplicate `endpoint_name` is refused with its **own** message (`"Endpoint name must be unique"`), asserted as not equal to the name guard's — two guards, one status, so the message is the only thing separating them → `api/flows/workflows-v2-job-lifecycle.spec.ts`
- [x] A completed `mode=background` run reports the `session_id` it was submitted with, and its outputs, on the **first** status read that says `completed` — asserted as "not the flow id" too, since the flow id is the specific degradation `langflow-ai/langflow#14512` names → `api/flows/workflows-v2-job-lifecycle.spec.ts`
- [!] A completed `mode=sync` run answers its own status query with the session and outputs it just returned — **declared failing (`test.fail()`) against a live defect, still live on `1.14.0.dev35`**; it flips to an *unexpected pass* the day upstream fixes it, which is the alarm to remove the annotation: the read-back reports `status: "completed"` alongside `session_id == flow_id` and `outputs: {}`, self-healing in 250–463 ms (median 434, 12/12 cold jobs). #14512's fix is present (its `sync_result_storage_enabled` setting reads `False`, the default) but the flag-off path races the `vertex_build` commit it reconstructs from. A single job wins that race about 11 % of the time (11/100 on `1.14.0.dev35`), which made the one-job declaration flake on two VM dailies (#2216), so the contract is asserted over **10** jobs and holds only if every read-back is correct, while an annotation reports how many came back degraded. Each submit and its read-back are still issued back to back — with assertions interleaved between them the defect went unseen in 1 of 13 runs → `api/flows/workflows-v2-job-lifecycle.spec.ts`
- [x] Attribution control: the same sync read-back **is** correct once the job's rows settle (≤10 s). Paired with the row above on purpose — that red plus this green is the race; *both* red would be a strictly worse regression, reconstruction unavailable at any time, and without the pair the two would report as one finding → `api/flows/workflows-v2-job-lifecycle.spec.ts`

- [x] Request-level variables on v2 (1.14 GA, upstream #16350): the legacy `X-LANGFLOW-GLOBAL-VAR-*` header is refused `400 LEGACY_GLOBAL_VAR_HEADER` (exact body) in `sync`, `stream` and `background`, whatever the header's wire spelling, and **before** body validation (an invalid body is `422` without the header, `400` with it), and no refused request leaves a message → `api/flows/workflows-v2-globals-transport.spec.ts`
- [x] Body `globals` replace a stored global variable in `mode=sync`: a control without them returns the stored value, the run with them returns the request's sentinel → `api/flows/workflows-v2-globals-transport.spec.ts`
- [x] `mode=stream` and `mode=background` **refuse** body `globals` (`422 MODE_UNSUPPORTED_FIELDS`, `fields: ["globals"]`) rather than ignoring them, while the same request without `globals` is accepted → `api/flows/workflows-v2-globals-transport.spec.ts`
- [x] v1 boundary: `POST /api/v1/run/{flow_id}` still honours the `X-LANGFLOW-GLOBAL-VAR-*` header (sentinel with it, stored value without) → `api/flows/workflows-v2-globals-transport.spec.ts`

#### 1.10 Files API — the whole family, as a contract (1.13)

> The pilot of the **API coverage gauge** (#1692). `/openapi.json` is not the API: measured on `1.13.0.dev0`/`dev1`, the document carries 120 operations while the instance's router table carries **254**, 137 of them hidden — including `login`, `api_key`, `variables` and `custom_component`, three of which existing specs already drive. The denominator is therefore the router table, committed as `tests/assets/api/api-surface-baseline.json`, and a spec **declares** the operations it covers while the fixture **verifies** the declaration against what it actually issued. `npm run api:coverage` reads `15/15` for this family and `15/204` overall. Mechanism, exclusions and the traps: `docs/api/api-surface-coverage-gauge.md`; spec docs `docs/api/files/api-files-v1-flow-scoped.md` and `docs/api/files/api-files-v2-store.md`.

- [x] v1 flow-scoped store round-trip: `POST /api/v1/files/upload/{flow_id}` answers `201` with `file_path` = `<folder>/<timestamp>_<name>`, where `<folder>` is `flow-<flow_id>` on a build carrying LE-3242 (any 1.13.1, 1.14.0.dev16 on) and `<flow_id>` before, decided from the instance's version and never from the response (#2338), `GET .../list/{flow_id}` lists exactly that stamped name, and `GET .../download/{flow_id}/{file_name}` returns `application/octet-stream` **byte-identical** to the asset — the bytes, not the length, since a truncating proxy passes a length check → `api/files/api-files-v1-flow-scoped.spec.ts`
- [x] v1 delete: `DELETE /api/v1/files/delete/{flow_id}/{file_name}` answers `200` naming the file, the listing drops to `{"files": []}` and the download no longer resolves → `api/files/api-files-v1-flow-scoped.spec.ts`
- [x] v1 `images/` serves a real PNG as `image/png` (the content type is the assertion, not the `200` — this endpoint backs the chat image preview), and uploading to a flow that does not exist is refused `404 "Flow not found"`, which is the premise assertion for the whole family → `api/files/api-files-v1-flow-scoped.spec.ts`
- [x] v1 bundled profile pictures: the list is non-empty and every entry is `<folder>/<name>.svg`; fetching the first returns `image/svg+xml` → `api/files/api-files-v1-flow-scoped.spec.ts`
- [x] v2 user store round-trip: `POST /api/v2/files` answers `201` with the display name **stripped of its extension**, `path` = `<user_id>/<filename>` and `provider: null`; the listing agrees; `GET /api/v2/files/{file_id}` returns the **content** (not metadata); and `DELETE /api/v2/files/{file_id}` confirms under **`detail`** with the id gone from the listing — asserted rather than left to the cleanup hook, which resolves on any status → `api/files/api-files-v2-store.spec.ts`
- [x] v2 rename is metadata-only: `PUT /api/v2/files/{file_id}?name=` answers `200` with the new name and the **same** `path`, the listing agrees, and the bytes are unchanged → `api/files/api-files-v2-store.spec.ts`
- [x] v2 batch: `POST /api/v2/files/batch/` answers `application/x-zip-compressed` whose body carries the ZIP magic and both members named `<reported name>.<extension>` (the store suffixes duplicate display names, so asserting the asset filenames would be order-dependent), and `DELETE /api/v2/files/batch/` answers `200` under **`message`** — the key differs from the single delete's `detail`, so both are asserted by key → `api/files/api-files-v2-store.spec.ts`
- [x] v2 batch requires its trailing slash: without it `POST` answers `405` and `DELETE` answers `422` with `type: "uuid_parsing"`, `loc: ["path","file_id"]` — the path location is the evidence the request reached the *single-file* route (`input: "batch"` stopped being echoed in `1.13.0.dev10`, upstream #15038 / LE-2462, #1841) — **and the file is still listed**, which is the load-bearing half: a refusal that had nonetheless deleted it is the actual hazard → `api/files/api-files-v2-store.spec.ts`
- [-] `DELETE /api/v2/files` empties the caller's whole store, asserted as `[]` and not as a delta (the contract is "everything"; a delta passes against an endpoint that deleted only this test's two uploads). **`@destructive`**, deliberately not `@stable`: the store is per-user and every worker shares the superuser, so there is no scheduled lane for it (#1010) → `api/files/api-files-v2-store.spec.ts`
- [~] `GET /api/v1/files/images/{flow_id}/{file_name}` answers **`500`** `"Content type text/plain is not an image"` for a non-image — a client error served as a server error. Asserted from the positive side only and recorded here: pinning the `500` would make the suite defend the defect, and `422`-versus-`500` is a product choice this repo should not make by assertion.

#### 1.11 Flows API — the whole family, as a contract (1.13)

> Second family of the API coverage gauge (#1699, after `files` in § 1.10): `/api/v1/flows`, **21 operations**, all measured on `1.13.0.dev0` before being asserted. Eight were already driven as contracts by `api-flows-crud.spec.ts` and counted for nothing because they did not declare — they now do, with no assertion changed. Adopting `api-flows-batch.spec.ts` found it asserting a bulk-DELETE endpoint that does not exist (`POST /flows/batch` → `405`; the route is batch **create**), red on the nightly and invisible to the daily. `npm run api:coverage` reads `/api/v1/flows 21/21`. Spec docs under `docs/api/flows/`.

- [x] `PUT /api/v1/flows/{id}` is a **merge, not a replace**: `name` is the one required field (`422` naming `body.name` without it), and a body carrying only `name` keeps `description`, `folder_id` and every omitted field — asserted in both directions, plus a `data` replace that still preserves `description` → `api/flows/api-flows-put-and-bulk-delete.spec.ts`
- [x] `DELETE /api/v1/flows/` (bulk, ids in the body) answers exactly `{"deleted": 2}` for two owned ids, both then `404 "Flow not found"` and absent from the listing → `api/flows/api-flows-put-and-bulk-delete.spec.ts`
- [x] `DELETE /api/v1/flows/` with an unknown id answers `200 {"deleted": 0}` — recorded, not judged: a stale id gets the same status as a successful delete → `api/flows/api-flows-put-and-bulk-delete.spec.ts`
- [x] `POST /api/v1/flows/download/` — one id is a portable JSON object with **no** `updated_at`/`user_id`/`folder_id`; two ids is `application/x-zip-compressed` with the ZIP magic and one `<name>.json` member per flow → `api/flows/api-flows-export-import.spec.ts`
- [x] `POST /api/v1/flows/upload/` of an export whose flow still exists **updates it in place**: `201`, same `id`, newer `updated_at`, the flow stays in its project and that project still holds exactly one flow → `api/flows/api-flows-export-import.spec.ts`
- [x] `upload/` recreates a deleted flow under the **same id** its export carried, and mints a new id only when the export has none — the import is an upsert keyed by `id` → `api/flows/api-flows-export-import.spec.ts`
- [x] `GET /api/v1/flows/public_flow/{id}` hides a PRIVATE flow (`404`, never a `403` that confirms existence) and serves a PUBLIC one with `public_access: {can_read, can_execute}` — **anonymously too**, asserted by body equality against the authenticated read → `api/flows/api-flows-public-and-metadata.spec.ts`
- [x] `GET /api/v1/flows/{id}/note_translations` is `{}` for a flow without sticky notes → `api/flows/api-flows-public-and-metadata.spec.ts`
- [x] `GET /api/v1/flows/basic_examples/` (`Accept-Language: en-US`) lists the starter flows with `name`, `description` and `data.nodes`, `Simple Agent` among them → `api/flows/api-flows-public-and-metadata.spec.ts`
- [x] `POST /api/v1/flows/expand/` (hidden from the schema) refuses `{}` with **`400`** and a text report naming `CompactFlowData`, and expands `{nodes:[],edges:[]}` to itself → `api/flows/api-flows-public-and-metadata.spec.ts`
- [x] `GET /api/v1/flows/{id}/events` on a fresh flow is `{"events": [], "settled": true}` — plain JSON, not the stream #1699 feared → `api/flows/api-flows-events.spec.ts`
- [x] `POST /api/v1/flows/{id}/events` refuses a missing or unknown `type` with `422` whose message enumerates the **seven** literals (asserted by name), records a valid one as `201 {type, timestamp, summary}`, drops extra fields, and the log then lists both events in order with **`settled: false`** → `api/flows/api-flows-events.spec.ts`
- [x] Versions lifecycle (`{id}/versions/`, five hidden operations): empty list `{entries:[], max_entries:50}`; `POST {}` → v1; `POST {name, description}` → v2 with `name` **ignored**; `GET one` carries `data` and `is_deployed`; **activate returns the flow and auto-snapshots the replaced state** as v3 `"Auto-saved before activating v1"`; `DELETE` → `204` removing only that entry — under write contention activate answers a busy `503` (no in-server lock retry, unlike flow create/PATCH/delete), so step 6 retries it once after 700 ms as the UI's restore does; `@stable` restored on that retry after the #2400 quarantine, with no upstream fix. Earlier, `@stable` had been restored after `LE-2598` was fixed upstream (#1777), with the first read-back's `detail`+readback diagnosis kept → `api/flows/api-flows-versions.spec.ts`
- [x] Unknown version ids answer `404` with two **different** messages (`"Version entry not found"` on GET, `"Version entry <id> not found"` on DELETE), each pinned as measured → `api/flows/api-flows-versions.spec.ts`
- [x] Multi-edit save precondition (#2341): a graph `PATCH` with a stale `If-Match` answers `409` whose `detail` has exactly `{code: "flow_version_conflict", message, flow_id, expected_version_token, current_version_token, modified_by: {id, username}, modified_at}`, agreeing with `GET {id}/version-state`, and writes nothing; a current token answers `200` and rotates `version_token` → `api/flows/flow-version-precondition.spec.ts`
- [x] `If-Match: not-a-uuid` answers `400 "Invalid If-Match header: expected a version token"` and writes nothing; quoted (`"…"`) and weak (`W/"…"`) tokens are accepted; a `PATCH` with **no** `If-Match` still saves (ADR-002) → `api/flows/flow-version-precondition.spec.ts`
- [~] Six parallel `PATCH`es with one token: exactly one `200`, five `409`, no `5xx`, the winner's graph stored — **but each loser's `409` reports a `current_version_token` the row never held** (and a `modified_at` that is not the row's), measured 10/10 with two writers on `1.14.0.dev7` and still live on `1.14.0.dev48` (cause proven: the claim's ORM `UPDATE` synchronises the loser's own token into its in-memory row); the UI sends that token as the `overwrite` `If-Match`, which is refused again. The guarantee is asserted green; the phantom token is pinned in a separate `test.fail()` test (upstream `LE-3603`, owner #2577) that runs three races and turns red when upstream fixes it → `api/flows/flow-version-precondition.spec.ts`
- [x] `POST {id}/fork` answers `201` with an inert `<name> (copy)` (`endpoint_name: null`, `webhook`/`mcp_enabled: false`, `PRIVATE`) and leaves the source untouched; `POST {id}/overwrite` answers `428` without `If-Match`, `200` with the reviewed token (archiving the replaced graph as `"Replaced by a newer edit"`), and `409` with the now-stale token **without** an orphan version → `api/flows/flow-version-precondition.spec.ts`
- [x] `POST /api/v1/flows/batch/` creates every flow in `{"flows": [...]}` (`201` list, each readable by id), refuses a duplicate name `409 "Name must be unique"`, accepts `[]` as `201 []`, and **without the trailing slash answers `405`** — the trap the file's first version fell into → `api/flows/api-flows-batch.spec.ts`
- [~] `GET /api/v1/flows/?page=1&size=2` returns a plain array of **every** flow — `page`/`size` are ignored on `1.13.0.dev0`. The former "pagination" test asserted `length >= 0` on that array and could not fail; dropped rather than pinned, since asserting either behaviour would defend a defect or invent one. Recorded here so the finding is not lost.

#### 1.12 Monitor API — the whole family, as a contract (1.13)

> Third family of the API coverage gauge (#1700, after `files` § 1.10 and `flows` § 1.11): `/api/v1/monitor`, **20 operations**, every contract measured before being asserted. Rows come from an LLM-free run of the Chat Input → Chat Output fixture through `POST /api/v1/run/{id}` with an **API key** (under auto-login the bearer alone answers `403` there). Two premises the issue had wrong or open are settled here: **none of the four deletes is an instance-wide wipe** (`DELETE messages` and `DELETE messages/sessions` take id lists in the body; `DELETE builds` and `DELETE traces` require `?flow_id`, `422` without) — so nothing is `@destructive`; and **`shared/*` is the namespace a user's conversations with a PUBLIC flow land in through the public execution path**, which under `LANGFLOW_AUTO_LOGIN=true` (every OSS lane) is written under the `client_id` principal and never under the user's — the positive path is unreachable here and asserted as a closed contract instead. Spec docs under `docs/api/monitor/`; `npm run api:coverage` reads `/api/v1/monitor 20/20`.

- [x] A run persists messages readable by `flow_id`, by `session_id` + `sender=User` (exactly the two user turns), newest-first with `order=DESC&limit=1`, and the session appears in `GET messages/sessions?flow_id=` → `api/monitor/api-monitor-messages-lifecycle.spec.ts`
- [x] `PUT /api/v1/monitor/messages/{id}` edits the text and flags **`edit: true`**, `GET` agrees, and an unknown id answers `404 "Message not found"` → `api/monitor/api-monitor-messages-lifecycle.spec.ts`
- [x] `PATCH …/messages/session/{old}?new_session_id=` returns the **moved list** under the new session, the old session reads `[]`, and an unknown session answers `404 "No messages found with the given session ID"` → `api/monitor/api-monitor-messages-lifecycle.spec.ts`
- [x] Deletes are **scoped, asserted on what survived**: `DELETE messages [id]` removes that message and leaves its session's other row; an unknown id is a no-op `204`; `DELETE messages/session/{id}` leaves the other session; `DELETE messages/sessions [id]` answers `{"message":"Messages deleted successfully for 1 session","deleted_count":1}` → `api/monitor/api-monitor-messages-lifecycle.spec.ts`
- [x] `transactions` and `builds` **require `flow_id`** (`422 loc ["query","flow_id"]`): transactions page one item per vertex build with `status: "success"`, builds are keyed by vertex id, `DELETE builds?flow_id=` empties the map to `{"vertex_builds": {}}`; `job_queue` reports `backend` and a non-negative `active_jobs` → `api/monitor/api-monitor-messages-lifecycle.spec.ts`
- [x] A run emits a trace listed under the flow (`status: "ok"`, `sessionId`, `input.input_value`, `totalTokens: 0`), kept by `status=ok`, whose detail adds `endTime` and the span tree; `DELETE traces/{id}` → `204` then `404 "Trace not found"`, the same `404` on both verbs for an unknown id. **Fails, never skips, when a run emits no trace** — the shape `LANGFLOW_DEACTIVATE_TRACING=true` produces → `api/monitor/api-monitor-traces.spec.ts`
- [x] `DELETE /api/v1/monitor/traces` without `flow_id` is refused `422` **and removes nothing**; with `flow_id` the flow's traces read `{"traces":[],"total":0,"pages":0}` afterwards → `api/monitor/api-monitor-traces.spec.ts`
- [x] Every `shared/*` read requires `source_flow_id` (`422` on `loc ["query","source_flow_id"]`, `uuid_parsing` on a non-UUID) and reads `[]` for an owned or unknown source flow → `api/monitor/api-monitor-shared.spec.ts`
- [x] The `shared/*` write surface refuses what is not there — `PUT` → `404 "Message not found"`, `PATCH session` → `404 "No messages found with the given session ID"`, `DELETE session` → idempotent `204` — and each answers `422` without `source_flow_id` → `api/monitor/api-monitor-shared.spec.ts`
- [ ] `shared/*` positive path — a user's own rows from running a public flow, readable through `GET messages/shared?source_flow_id=` — needs an instance with `LANGFLOW_AUTO_LOGIN=false` (the public build uses the `client_id` principal under auto-login, measured on `1.13.0.dev0`); no OSS lane runs that configuration today.

#### 1.13 Projects API and the folders alias — the whole family, as a contract (1.13)

> Fourth family of the API coverage gauge (#1707, after `files` § 1.10, `flows` § 1.11 and `monitor` § 1.12): `/api/v1/projects` (**8 operations**) plus `/api/v1/folders` (**7 more**, hidden from `/openapi.json` and therefore invisible to any schema-derived count), every contract measured before being asserted. Keyless — a project and a trivial flow are the whole fixture. Two findings drive the design: **`PUT` and `PATCH` differ in what they REQUIRE, not in what they do** (`PUT` without `name` is `422`; both merge the rest), and **the two sibling importers disagree** — `POST /api/v1/flows/upload/` upserts by id while `POST /api/v1/projects/upload/` refuses the same collision with `422`. Names in these specs are deliberately short: a project's derived MCP server name is `lf-${sanitize_mcp_name(name)[:26]}` and must be unique per user, so two names sharing their first 26 characters are refused `409` (#1409). Spec docs under `docs/api/projects/`; `npm run api:coverage` reads `/api/v1/projects 8/8` and `/api/v1/folders 7/7`.

- [x] A project is created (`201`, exact key set, no `flows`), appears in `GET /api/v1/projects/` as a row that additionally carries `is_owner` / `owner_username`, reads back by id with its `flows`, and answers a **different envelope** (`{folder, flows}`) when the same read is paginated with `page`/`size` → `api/projects/api-projects-crud.spec.ts`
- [x] `DELETE /api/v1/projects/{id}` answers a bare `204` (the assertion that surfaced LE-2020), **cascades to the flows inside** (the flow then reads `404`), and the same id answers `404 "Project not found"` on a second call → `api/projects/api-projects-crud.spec.ts`
- [x] `PATCH` with only a description keeps the name; `PUT` without a `name` is refused `422` on `loc ["body","name"]`; `PUT` with a name merges — the description survives it → `api/projects/api-projects-crud.spec.ts`
- [x] A duplicate name is accepted and suffixed `"<name> (1)"` with the rest of the body stored as sent; a body with no `name` is `422` on the field; an unknown id is `404 "Project not found"` → `api/projects/api-projects-crud.spec.ts`
- [x] Two projects whose names share their first 26 characters are both created (`201`, was `409 MCP server name conflict` before Nightly 1.13.0.dev21, #1409), each with its own `lf-…` MCP server entry, matched by the project id in the entry's `args` → `api/projects/api-projects-crud.spec.ts`
- [x] `GET /api/v1/projects/download/{id}` refuses an **empty** project (`404 "No flows found in project"`) and returns a **ZIP** (asserted by magic bytes, which is stronger than the `application/x-zip-compressed` header the route does send — an earlier note here said it sent none) once it holds a flow; the populated-project read carries a `detail`+flow-readback diagnosis after `LE-2598` made it answer `404` for a flow whose `INSERT` had not committed (#1807, fixed in `1.13.0.dev14`) → `api/projects/api-projects-transfer.spec.ts`
- [x] `POST /api/v1/projects/upload/` refuses an archive whose flow ids still exist (`422`, the id named in `detail`), imports it once they are gone (`201` returning the **flows**, the flow keeping its original id, into a project **named after the uploaded file**), and answers `400 "Invalid JSON file…"` for a part that is not an archive → `api/projects/api-projects-transfer.spec.ts`
- [x] All **seven** `/api/v1/folders` routes are `307` redirects onto the exact twin path (asserted with `maxRedirects: 0` and an exact `location`, never a substring), the `DELETE` alias deletes nothing by itself, the read alias forwards its hand-built query string (`is_component=True&is_flow=True&search=&page=&size=`), the absent `PUT` answers `405`, and one followed `POST` lands on `201` — proof the `307` preserved method and body where a `302` would not → `api/projects/api-folders-alias-redirects.spec.ts`
- [x] The pre-existing `api/flows/api-folders-crud.spec.ts` adopts the gauge: its four tests declare the projects and flows operations they already drive and assert → `api/flows/api-folders-crud.spec.ts`

#### 1.14 Models API — the catalog and the selection write surface (1.13)

> Fifth family of the API coverage gauge (#1709, after `files` § 1.10, `flows` § 1.11, `monitor` § 1.12 and `projects` § 1.13): `/api/v1/models` (**11 operations**) plus `/api/v1/model_options` (**2**), **all 13 hidden from `/openapi.json`** — the surface this suite's own infrastructure reads (`scripts/collect-models.*`, every provider resolver) and which nothing asserted. Three findings drive the design: the three provider lists are a **strict hierarchy** (`/models` ⊂ `/providers` ⊂ `/provider-descriptors`, measured 9 ⊂ 11 ⊂ 14 — asserted as subset relations, never as counts, #1040); the state these endpoints write is **per user**, not instance-global, so the write spec acts as a **throwaway user** it creates and deletes rather than being `@destructive`; and `POST /models/validate-provider` answers **`200` with the verdict in the body**, so a status-only assertion would certify a dead credential. Spec docs under `docs/api/models/`; `npm run api:coverage` reads `/api/v1/models 11/11` and `/api/v1/model_options 2/2`.

- [x] The three provider lists are a strict hierarchy and each has its own shape: `/models` rows carry the eleven universal fields the resolvers read (a **required superset** — `ibm-watsonx` adds `aliases`, `openrouter` a `base_url`) under a two-sided row contract — a row naming a chat `model_class` must carry `max_tokens_field_name`, and a row without one is accepted only as a decision-only provider (`perplexity`, `typesafe` since 1.14.0.dev8, #2366) — with every violating row named in one failure, `/providers` is display-name strings, `/provider-descriptors` is exactly `{provider_id, display_name, provider}`; `openai` is in all three and its `num_models` equals its `models` length → `api/models/api-models-catalog.spec.ts`
- [x] `provider-variable-mapping` is keyed by **display name** and names the variable each provider's key is stored under (`OpenAI` → `OPENAI_API_KEY`, `required`, `is_secret`) → `api/models/api-models-catalog.spec.ts`
- [x] `enabled_providers.provider_status` is keyed by the same names `/providers` returns (set equality, not a count) and every value is a boolean; `enabled_models` is `{provider: {model_id: boolean}}`; `default_model` answers one envelope per `model_type` (`null`, or a `{model_name, provider, model_type}` triple); `model_options/{language,embedding}` answer a list of option rows — **empty only when nothing is configured**, so the shape is asserted and the emptiness is not (asserting `[]` reddened the PR lane, which configures providers) → `api/models/api-models-catalog.spec.ts`
- [x] `POST /models/validate-provider` with a wrong key is **`200 {"valid": false, "error": …}`** — the verdict in the body; an unknown provider is `404 "Model provider not found"`; `provider: ""` and a missing `variables` are `422` on their own field → `api/models/api-models-selection.spec.ts`
- [x] The default model round-trips **per user** — set as a throwaway user, the shared superuser still reads `null` at the same moment — and **only its provider is validated**: a model name no provider serves is accepted and persists. `model_type: "nope"` is `422`, an unknown provider `404`, and a garbage `model_type` on the **read** silently answers the **embedding** slot → `api/models/api-models-selection.spec.ts`
- [x] `DELETE /models/default_model` answers **`200 {"default_model": null}`** (not `204`) and clears **only** the `model_type` it names → `api/models/api-models-selection.spec.ts`
- [x] `POST /models/enabled_models` refuses a single object (`422 list_type`), stores a **disabled set** namespaced `provider::model_id`, records **nothing** when enabling on an unconfigured provider, and never moves the derived `GET enabled_models` flag — which is computed from the provider's configured state, not from the stored sets; the write is invisible to the shared superuser → `api/models/api-models-selection.spec.ts`
- [ ] A **valid** `validate-provider` verdict (`valid: true`) — needs a funded provider key; every credential assertion in this family is deliberately a negative, so no lane spends on it today.

#### 1.15 Instance, validation and auth API — the single-operation tail (1.13)

> Sixth item of the API coverage gauge (#1710, after `files` § 1.10, `flows` § 1.11, `monitor` § 1.12, `projects` § 1.13 and `models` § 1.14), and the one that closes the long tail rather than a family: **18 operations across 16 route groups** — instance identity and health, the validators, and the session/token lifecycle. Six were already driven and merely undeclared (`version`, `health_check`, `all`, `auto_login`, `custom_component`, and `login` — the last covered by a real assertion here rather than by the fallback path of a helper). Three findings drive the design: **`GET /api/v1/config` answers two different bodies** (`type: "public"`, 12 keys, anonymous vs `type: "full"`, 35 keys, authenticated); **`POST /api/v1/logout` does not invalidate the access token**; and **`POST /api/v1/refresh` is cookie-driven**, so which context issues the call decides between `200` and `401`. Spec docs under `docs/api/instance/` and `docs/api/auth/`; the gauge reads `1/1` for each of the sixteen groups and `2/2` for `validate` and `custom_component`. Suite total **102 / 204 (50%)**.

- [x] `/healthz` is **deep-equal** to `/health_check` (`{chat, db, status}`) while `/health` is a shallower `{status}` — the three are not synonyms, and a `/healthz` that went shallow would weaken every gate polling it → `api/instance/api-instance-identity.spec.ts`
- [x] `GET /api/v1/version` answers **unauthenticated** and a credential changes nothing (deep-equal bodies), while `GET /api/v1/config` answers `type: "public"` (12 keys) anonymously and `type: "full"` (35) with a credential — the public key set is a strict subset and `blocked_component_types`, `custom_component_admin_only`, `webhook_auth_enable`, `hide_logout_button`, `auto_saving` stay **withheld** (named, not counted); no flag value is asserted, since they differ per lane by design → `api/instance/api-instance-identity.spec.ts`
- [x] `GET /api/v1/all` and `GET /api/v1/starter-projects/` are `403` from a context with no credential and `200` with one; the catalog assertion pins the two traps (`component_display_names` is a metadata map, categories are keyed by display name) without duplicating the drift guard → `api/instance/api-instance-identity.spec.ts`
- [x] `GET /logs` and `GET /logs-stream` are `403` without a credential and **`501 "Log retrieval is disabled"`** with one — `LANGFLOW_LOG_RETRIEVER_BUFFER_SIZE` defaults to `0`, so the SSE hazard does not arise, and an instance that enables the buffer fails here with the flag named → `api/instance/api-instance-identity.spec.ts`
- [x] `POST /api/v1/validate/code` answers **`200` for a syntax error** with the verdict inside `function` (a status-only check would call a compile error valid), and `422` for a body without `code` → `api/instance/api-validation-endpoints.spec.ts`
- [x] `POST /api/v1/validate/prompt` **short-circuits** without a `frontend_node` (`input_variables: []`, `frontend_node: null` — the template is not parsed) and, given the real `Prompt Template` node from `GET /api/v1/all`, returns `input_variables: ["who"]` **and a template that gained the `who` field** — both branches in one test → `api/instance/api-validation-endpoints.spec.ts`
- [x] `POST /api/v1/custom_component` describes the component (`{data, type}`, plus `warnings: []` from `1.14.0.dev24` — version-gated, #2423; the declared input in `data.template`) and `POST /api/v1/custom_component/update` answers a template with the submitted code echoed in `template.code.value` → `api/instance/api-validation-endpoints.spec.ts`
- [x] A `422` **never echoes the submitted value** (LE-2462 / langflow-ai/langflow#15038, the contract #1841 caught by accident and #1845 deliberately left uncovered): a per-run sentinel is absent from the **raw body** of five shapes — a `missing` sibling (where FastAPI's default echoed the whole enclosing object, credential included), a validator that quotes its input (`icon` → the literal `[redacted]`, the positive control that the scrub ran), a non-uuid path param, and two schema-`ctx` cases. `ctx` is **dropped** on `uuid_parsing`/`value_error` and **kept** on `string_too_long`/`string_pattern_mismatch` — the pair that a "strip everything" handler fails; gated on `1.13.0.dev10`, the first build carrying the handler → `api/instance/api-validation-redaction.spec.ts`
- [x] `GET /api/v1/session` answers **`200` unauthenticated** (`authenticated: false`) and `200` with a credential (`authenticated: true`, a named user) — same envelope, different content → `api/auth/api-session-auth-lifecycle.spec.ts`
- [x] `POST /api/v1/login` takes a **form** body (`200` with the three token fields, and the token really works), refuses an empty one with `422`, and is issued **exactly once** in the file — OSS rate-limits it at 5/min per IP on a fixed window → `api/auth/api-session-auth-lifecycle.spec.ts`
- [x] `POST /api/v1/logout` answers `200` and **the same access token still works afterwards** (logout clears cookies, not tokens); `POST /api/v1/refresh` answers `200` with a fresh token triple from a context holding `refresh_token_lf` and `401` for a bare bearer. Both run on a **throwaway** `auto_login` token, so no other spec's session is touched → `api/auth/api-session-auth-lifecycle.spec.ts`
- [x] The pre-existing `api/flows/api-version.spec.ts`, `api/flows/api-health-check.spec.ts` and `api/flows/api-custom-component-creation.spec.ts` adopt the gauge: they declare the operations they already drive and assert (including `GET /api/v1/auto_login`, driven by the local token helper; the `login` **fallback** in that helper is deliberately not declared, since it only fires when `auto_login` fails) → `api/flows/api-custom-component-creation.spec.ts`

#### 1.9 Serving End-User Identity — inert by default (1.12)

> Langflow 1.12's serving-plane end-user identity (`langflow-ai/langflow` #14443, #14550) scopes per-user chat memory behind a **trusted gateway** header, `X-End-User-Id`. It is **off by default** and turned on only by instance-global environment variables, so this subsection asserts the *off* half — the configuration every deployment is in today. The *on* half needs a different container and lives under § 23. Spec doc: `docs/api/flows/serving-end-user-identity-default.md`.

- [x] Premise guard: the instance under test genuinely has no identity header configured, probed by running the flow because `GET /api/v1/config` exposes no serving setting at all (35 keys, none matching `serving`/`end_user`/`trust`) — it **fails** rather than skipping, since a skip here would read green on all four configurations → `api/flows/serving-end-user-identity-default.spec.ts`
- [x] `POST /api/v2/workflows` twice on one `session_id` as `alice` then `bob`: both report the session **verbatim** and all 4 messages land in it, with `alice::<S>` and `bob::<S>` holding 0 — the scoped counts are the load-bearing half, since an instance could report the plain session while persisting to the scoped one → `api/flows/serving-end-user-identity-default.spec.ts`
- [x] `POST /api/v1/run/{id}` behaves identically (4 / 0 / 0) — asserted because #14550's phase 1 extends the v2-only scoping to *all* serving APIs, making v1 the surface a partial rollout would honour first, and the one deployed integrations actually call → `api/flows/serving-end-user-identity-default.spec.ts`
- [x] Non-vacuity control: one identity-less run on a **different** `session_id` persists its 2 messages there. Without it, "the header did nothing" and "chat memory is broken outright" give identical readings — both leave the scoped sessions empty → `api/flows/serving-end-user-identity-default.spec.ts`


#### 1.16 Evals API — datasets (1.14)

> Langflow 1.14's evaluations (`langflow-ai/langflow` #15999) run a flow over a **dataset** and score each row; on by default since #16591 (`feature_flags.evals: true`). This section is the dataset layer, all **16** `/api/v1/datasets` operations, every one in the schema and declared through the API coverage gauge (#2563). Evaluations (#2564) and the evals UI (#2565) build on the same helper. Contract and measurements: `docs/api/evals/api-datasets.md`.

- [x] Dataset CRUD: create answers `201` with exactly seven keys, `revision: 1`, `item_count: 0`; a name the caller already uses is `409` naming it, an empty one `422` at `body.name`; a rename applies and leaves `revision` alone; delete is `204` and the id then `404 "Dataset not found"` → `api/evals/api-datasets.spec.ts`
- [x] Items keep insertion order and identity through an input edit, `clear_expected_output` (→ `null`) and a subset delete (`{"deleted": 2}`, exactly the survivors by id); `item_count` follows, `revision` moves on every content write, and an unknown item (`404`), an unknown delete id (`{"deleted": 0}`) and an empty input (`422`) change nothing → `api/evals/api-datasets.spec.ts`
- [x] CSV import: the preview returns cells verbatim (first 5 rows, `total_rows` counts all) and writes nothing; the import trims cells, maps a blank expected cell to `null` and skips an empty input with its 1-based line (`{"row": 4, "reason": "Input is empty"}`); a wrong column, a non-UTF-8 file and an empty file are each refused with their own `422` reason and write nothing → `api/evals/api-datasets.spec.ts`
- [x] Bundled examples: the list is well formed; creating from one yields a dataset named after it with all its rows; appending keeps a dataset's own description and fills an empty one from the example; an unknown key is `404` naming it → `api/evals/api-datasets.spec.ts`
- [x] Duplicate: `"<name> (copy)"`, then `"(copy) 2"`, the same rows under new ids, and an independent copy (editing it leaves the source whole) → `api/evals/api-datasets.spec.ts`
- [x] Export: a UTF-8 CSV attachment with a BOM, CRLF lines and formula-leading cells prefixed with `'` (CSV injection); re-importing it reproduces commas, quotes, embedded newlines, non-ASCII text and `null` exactly, and the formula row with its apostrophe (lossy by design) → `api/evals/api-datasets.spec.ts`
- [x] Ownership: another user gets `404 "Dataset not found"` on all eight per-id operations and an empty list, the owner's dataset is unchanged, and the other user may reuse the same name (unique per user) → `api/evals/api-datasets.spec.ts`


#### 1.17 Evals API — evaluations and runs (1.14)

> The scoring half of evals (#2564): the **14** operations of `/api/v1/evaluations` and `/api/v1/evaluation-runs`, keyless by construction — an echo flow (Chat Input → Chat Output) built from the live catalog, a six-row dataset each of whose rows a different rule decides, and the text scorers, which call no model. Runs execute server-side, so the row `error` and `failed_items` are the verdict, not the flow-error gate. Contract and measurements: `docs/api/evals/api-evaluations.md`.

- [x] `check` reports the echo as evaluable (one Chat Output, nothing blocking) and blocks a flow with no output with `no_output`; an evaluation of that flow is still **created**, but starting its run is `422 no_output`; an unknown flow is `404` → `api/evals/api-evaluations.spec.ts`
- [x] `estimate` counts the dataset's rows and **zero** LLM calls, judge calls, tokens and cost for text scorers → `api/evals/api-evaluations.spec.ts`
- [x] Validation refuses an `llm_judge` with no model, duplicate scorer names, an unknown text-scorer config key and an empty scorer list (`422`, asserted on `loc` — LE-2462 redacts the scorer type in `msg`); an unknown evaluation and run are `404` → `api/evals/api-evaluations.spec.ts`
- [x] A keyless run: `202 queued` on the pinned draft and the dataset's revision, `409` on a second start, then `completed` with `passed_items: 4`, `rows.decided: 5` of 6, `pass_rate 0.8`, means `0.6`/`0.8`, and every row's score as predicted (contains-only passes at the 0.5 threshold, `gamma`/`GAMMA` passes case-insensitively, a row with no expected is undecided); the CSV export, the evaluation, the list and the run history agree; the Playground history stays empty → `api/evals/api-evaluations.spec.ts`
- [x] `case_sensitive: true` fails the case-only mismatch, and `POST /evaluations?run=true` answers with the **run**, not the evaluation → `api/evals/api-evaluations.spec.ts`
- [x] Cancel stops a run mid-way (`cancelled`, `finished_at` set), the results stop growing and the list and export hold exactly the scored rows; cancelling again is `409` → `api/evals/api-evaluations.spec.ts`
- [x] A run snapshots the draft as a version **retained** for the evaluation, a second run of the unchanged flow reuses it, an edit leaves the finished run's config alone, and deleting the evaluation keeps the version but releases it (`retained: false`) → `api/evals/api-evaluations.spec.ts`

#### 1.18 Upgrade reports and repairs (1.14)

> Upstream #16255 / #16583 / #16584. A report is generated by a check against a target release (the running one needs no network; it runs in a child process). A check scans and dry-runs every flow on the instance (242 s measured with 30 flows) and applying a repair needs database maintenance, which pauses writes instance-wide, so both run in the serial `@destructive` lane and are never `@stable`.

- [x] Preview is read-only: `ready` (one node to update) for a flow holding only a safe-to-update node, `manual` (`outdated_breaking`) for the frozen outdated flow, and both flows deep-equal with no saved version → `api/instance/api-upgrade-reports.spec.ts`
- [x] Apply outside maintenance is refused `409 "Enable database maintenance before applying repairs"` and writes nothing → `api/instance/api-upgrade-reports.spec.ts`
- [x] Every upgrade-report and repair route (nine) refuses a non-superuser `403` → `api/instance/api-upgrade-reports.spec.ts`
- [x] (`@destructive`) A check against the running release streams `started` … `imported`, and the report holds the frozen outdated flow as `fail` (breaking nodes, each with reasons) and the safe flow as `ok`, with no report error about either → `api/instance/api-upgrade-reports.spec.ts`
- [x] (`@destructive`) Under maintenance, a stale target registry is `409`, a stale flow hash is `conflict`, and apply updates the safe flow's node, keeps its stored edges unchanged and a recovery version retained as `admin-upgrade-repair`; a new preview reads `unchanged` → `api/instance/api-upgrade-reports.spec.ts`
- [x] (`@destructive`) *Settings › Upgrade reports*: a check from the page reports both flows (the page's report is the API's), and its preview — after searching the run's flows, the list pages 20 at a time — shows *Ready for update* / *Manual repair required* with the API's target fingerprint, changing nothing → `ui-ux/settings-upgrade-reports.spec.ts`
- [x] (`@destructive`) From the page, maintenance is turned on through its confirmation, the reviewed update is applied and reads *Updated*, and the API shows the flow updated with unchanged edges and a retained recovery version → `ui-ux/settings-upgrade-reports.spec.ts`

#### 1.19 Database maintenance mode (1.14)

> Upstream #16181 / #16583. Maintenance refuses writes **per caller**, instance-wide: a regular user's writes and runs get `503 "This instance is in maintenance mode."`, a superuser's still go through. Every test that turns it on runs in the serial `@destructive` lane; only the superuser gate is `@stable`.

- [x] A regular user reads the status (without `set_by`) and is refused `403` on `POST /maintenance/on` and `/off` → `api/instance/api-maintenance-mode.spec.ts`
- [x] (`@destructive`) On with a reason records it and the superuser in `set_by`; a regular user's flow update, flow create, variable create, run (`POST /build/{id}/flow`) and even `POST /maintenance/off` are refused `503` with the exact body, while their reads and sign-in work and the superuser still creates and updates a flow; off lifts it and the user's writes go through again → `api/instance/api-maintenance-mode.spec.ts`
- [x] (`@destructive`) *Settings › Upgrade reports* (opened on an imported empty report): on through the confirmation dialog with a reason shows *Maintenance is on.*, the reason, and the changes-paused notice, which the flow editor shows too; off through its dialog removes the notice → `api/instance/api-maintenance-mode.spec.ts`

#### 1.20 Scoped API keys on OSS — unavailable, and keys stay full-access (1.14)

> Upstream #16000. On OSS the authorization service does not support key scopes, so the feature degrades to "not available". A refusal is the safe direction: a key with a stored policy cannot authenticate while authorization is off, so an accepted write would lock the key out rather than restrict it. Queued admission (a job whose key is deleted while queued) is unreachable on the in-process backend and belongs to #2574.

- [x] `GET /api/v1/api_key/permission-options` answers `{supported: false}` with empty roles, resource actions and scope types → `api/auth/api-key-permissions-oss.spec.ts`
- [x] `PATCH /api/v1/api_key/{id}/permissions` with a well-formed policy is refused `403 "Scoped API keys require enabled authorization"` and the key keeps `permissions: null`; an empty policy is `422`, `null` is allowed, an unknown key is `404` → `api/auth/api-key-permissions-oss.spec.ts`
- [x] `POST /api/v1/api_key/` with `permissions` is refused with the same `403` and creates no key → `api/auth/api-key-permissions-oss.spec.ts`
- [x] After a refused restriction the key keeps full owner access: on a cookie-less context (no header and a bogus key refused `403`) it creates a flow owned by its owner, runs it on v1 and v2 with the sentinels echoed, and `total_uses` counts exactly those three calls → `api/auth/api-key-permissions-oss.spec.ts`
- [x] *Settings › API keys* shows the Permissions column as "Full owner access"; its dialog shows the unavailable notice, holds no form control, keeps *Save permissions* disabled and sends no permission write → `api/auth/api-key-permissions-oss.spec.ts`
- [x] The create-key modal has no scope step: its creation request carries no `permissions` and the key it creates is unrestricted → `api/auth/api-key-permissions-oss.spec.ts`

---

## core-components/ — Component Configuration + Core Components

### 2. Component Configuration

#### 2.1 Parameters Panel
- [-] Open component advanced options
- [x] Edit text field (input) → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit dropdown → `core-components/parameters-panel-field-types.spec.ts`
- [x] Dropdown refresh button repopulates the option list — the refresh row is clicked, the list shows its loading state, returns to "Select an option", and the flow the test created is then selected out of that list. Both halves were force-failed rather than assumed: removing the refresh click alone times out the `text=Loading` wait at 30 s, and stripping the target flow from the `POST /api/v1/custom_component/update` response the option list is built from fails the option selection at 20 s. (The second mutation also fails with the refresh click removed, so the option delivery is that endpoint's rather than the click's — the click is what the loading-state assertion covers.) → `flow-functionality/run-flow.spec.ts` (test *user should be able to use Run Flow without any issues*, `@stable`). This bullet replaces `ui-ux/refresh-dropdown-list.spec.ts`, **deleted 2026-09-18 (#1913)**: that spec's only closing line was `getByText("Loading Options").isVisible()` — a boolean nobody read — so it could not fail. Proven rather than argued: with the string replaced by one that can never exist it still passed, 11.8 s. Its `skipped in 3/3 run(s)` verdict was a drained Anthropic key at measurement time (`collect-models` recorded *credit balance is too low* on run 34402231653), not a product fact
- [x] Edit text area (textarea) → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit code field → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit float field → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit int field → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit toggle field → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit key-pair list → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit input list → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit table input → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit slider → `core-components/parameters-panel-field-types.spec.ts`
- [x] Edit tab component → `core-components/parameters-panel-field-types.spec.ts`
- [x] Visibility toggle of a connected input is disabled (tooltip "Cannot change visibility of connected handles") and re-enables once the edge is deleted → `flow-functionality/general-bugs-hidden-input-edges.spec.ts`
- [x] Two nodes on the canvas exposing the same field name render distinct DOM ids, while `data-testid` stays unscoped so both nodes remain selectable (LE-2037 / langflow#14312) → `core-components/duplicate-dom-ids-regression.spec.ts`

#### 2.2 Tool Mode
- [x] Enable Tool Mode on a component → `core-components/tool-mode.spec.ts`
- [x] Group components in Tool Mode → `core-components/tool-mode-group.spec.ts`
- [x] A Group node never offers Tool Mode, although its persisted template carries the inner Prompt Template's `tool_mode` input (upstream's `hasToolMode = … && !isGroup`): the Group's toolbar shows Freeze in its place and `Ctrl/Cmd+Shift+M` sends no component refresh — calibrated by the same shortcut toggling a standalone Prompt Template → `core-components/toolModeGroup.spec.ts`
- [x] Tool Mode follows the component's `tool_mode` declaration: the stock Prompt Template offers it and the shortcut toggles it; after Check & Save of its code with `tool_mode=False`, the toolbar shows Freeze instead and the shortcut sends no component refresh → `flow-functionality/general-bugs-component-as-tool-shortcut.spec.ts`
- [x] Edit tools (slug, description, requires-approval persistence) → core-components/edit-tools.spec.ts
- [x] Tool Mode stale-update guard: a pre-edit `tools_metadata` refresh response released across the editor close does not revert the action's slug or description — asserted in the reopened editor and in the persisted flow (LE-2272, upstream `langflow-ai/langflow#14741`) → `core-components/edit-tools.spec.ts`

#### 2.3 Component Updates
- [x] Outdated component notification → `core-components/outdated-component-notification.spec.ts`
- [x] Update component action → `core-components/update-component-action.spec.ts`
- [x] Update with breaking change — should alert user → `core-components/component-breaking-change-alert.spec.ts`
- [x] Legacy component visible via configuration → `core-components/legacy-components-toggle-regression.spec.ts`
- [x] Beta component visible via configuration → `core-components/beta-components-toggle-regression.spec.ts`
- [x] Re-saving code removes handles from previously-toggled advanced fields → `core-components/general-bugs-delete-handle-advanced-input.spec.ts`
- [x] A `replacement` that names no existing component (two entries in a category that does not exist, one fully fictitious) keeps the node on the canvas and its Legacy banner falls back to "No direct replacement." — regression guard for upstream `langflow-ai/langflow#10110`, whose missing-category lookup used to crash the canvas → `flow-functionality/general-bugs-frontend-crashing-on-invalid-replace.spec.ts`

#### 2.4 Code Editing
- [x] Edit Python code of custom component — Check & Save clears the pulse-pink indicator → `core-components/customComponentAdd.spec.ts`
- [x] Full custom component → `core-components/full-custom-component.spec.ts`
- [x] `configureCustomComponent` helper compiles code into a node with its declared interface → `core-components/configure-mcp-and-custom-component.spec.ts`
- [x] Check & Save of code whose `import` names a module the server does not have is refused — `POST /api/v1/custom_component` → 400 naming the module, `title_error_code_modal` shows that module and the editor stays open → `flow-functionality/generalBugs-shard-6.spec.ts`

---

### 3. Core Components

#### 3.1 Chat Input / Output
- [x] ChatInput renders on canvas with Message output handle and Input Text field → `core-components/chat-input-output-component-regression.spec.ts`
- [x] ChatOutput renders on canvas with Inputs handle and run button → `core-components/chat-input-output-component-regression.spec.ts`
- [x] ChatInput → ChatOutput connection accepted (Message ↔ Message) → `core-components/chat-input-output-component-regression.spec.ts`
- [x] Input Text propagates from ChatInput to ChatOutput on run → `core-components/chat-input-output-component-regression.spec.ts`
- [x] Sender name override is reflected in the Playground chat message → `core-components/chat-input-output-component-regression.spec.ts`
- [x] Default sender_name is "User" on input and "AI" on output → `core-components/chat-input-output-component-regression.spec.ts`
- [x] Toggling `showfiles` exposes the Files inspector field on Chat Input → `core-components/chat-input-files-field-regression.spec.ts`
- [x] Uploading a file via the Chat Input inspector populates the Files field → `core-components/chat-input-files-field-regression.spec.ts`
- [x] Inspector-attached file is rendered in the Playground after running ChatInput → ChatOutput → `core-components/chat-input-files-field-regression.spec.ts`
- [x] Dismiss button on the Files field clears the value → `core-components/chat-input-files-field-regression.spec.ts`
- [x] Chat Input is a singleton — adding one removes both the Chat Input and Webhook `+` buttons from the sidebar (mutual exclusion) → `core-components/singleton-components.spec.ts`
- [x] A value typed on a node (Chat Input as the host) is persisted by the debounced autosave and rehydrated after leaving and re-entering the flow — four consecutive edits, each gated on the server before the exit → `core-components/general-bugs-save-changes-on-node.spec.ts`
- [x] Chat Input cannot be duplicated (`Cmd/Ctrl+D`) or copy/pasted (`Cmd/Ctrl+C`+`V`) — blocked with the "components were not pasted" toast → `core-components/singleton-components.spec.ts`
- [x] File on the advanced `files` field can be removed and re-uploaded; after running, the image and the user message render in the Playground. The run is `POST /api/v2/workflows`, which executes the **persisted** flow, so the spec waits for the upload to reach `GET /api/v1/flows/{id}` before running — measured, the file committed ~3 s after the run had already started, and the model answered that it could not see an image (#1791) → `flow-functionality/general-bugs-shard-3836.spec.ts`

#### 3.2 Prompt Template
- [x] Prompt Template renders on canvas with output handle → `core-components/prompt-template-component-regression.spec.ts`
- [x] Variables in curly braces generate dynamic input handles → `core-components/prompt-template-component-regression.spec.ts`
- [x] Removing a variable removes its input handle → `core-components/prompt-template-component-regression.spec.ts`
- [x] Replacing a variable updates handles accordingly → `core-components/prompt-template-component-regression.spec.ts`
- [x] Clearing the template removes all dynamic handles → `core-components/prompt-template-component-regression.spec.ts`
- [x] Modal edits persist in UI and in saved flow → `core-components/prompt-template-component-regression.spec.ts`
- [x] `use_double_brackets` toggle is exposed in the InspectionPanel with its upstream display name → `core-components/prompt-template-double-brackets-regression.spec.ts`
- [x] Default toggle state is OFF; f-string mode extracts `{var}` and treats `{{var}}` as literal → `core-components/prompt-template-double-brackets-regression.spec.ts`
- [x] Enabling toggle switches parser to mustache mode; `{{var}}` creates handle and `{var}` is ignored → `core-components/prompt-template-double-brackets-regression.spec.ts`
- [x] Disabling toggle reverts to f-string mode and variables are re-extracted under the new parser → `core-components/prompt-template-double-brackets-regression.spec.ts`
- [x] `use_double_brackets` value persists in the autosaved flow → `core-components/prompt-template-double-brackets-regression.spec.ts`
- [x] f-string parser rejects `{var.attr}` (dot notation) with an error toast and creates no handle → `core-components/prompt-template-invalid-patterns-regression.spec.ts`
- [x] f-string parser rejects `{var name}` (space inside identifier) with an error toast and creates no handle → `core-components/prompt-template-invalid-patterns-regression.spec.ts`
- [x] f-string parser rejects `{var,name}` (comma inside identifier) with an error toast and creates no handle → `core-components/prompt-template-invalid-patterns-regression.spec.ts`
- [x] f-string parser rejects `{1var}` (leading digit) with an error toast and creates no handle → `core-components/prompt-template-invalid-patterns-regression.spec.ts`
- [x] f-string parser accepts `{}` (empty braces) silently — no error, no handle → `core-components/prompt-template-invalid-patterns-regression.spec.ts`
- [x] f-string parser deduplicates repeated variables — `{name} and {name}` yields exactly one handle → `core-components/prompt-template-invalid-patterns-regression.spec.ts`
- [x] mustache parser rejects `{{ var }}` (spaces inside braces) with an error toast and creates no handle → `core-components/prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] mustache parser rejects `{{var.attr}}` (dot notation) with an error toast and creates no handle → `core-components/prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] mustache parser rejects `{{#section}}{{/section}}` with the complex-syntax message and creates no handle → `core-components/prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] mustache parser rejects `{{{var}}}` (triple braces) with the complex-syntax message and creates no handle → `core-components/prompt-template-invalid-mustache-patterns-regression.spec.ts`

#### 3.3 API Request (HTTP)
- [x] Renders on canvas with URL and API Response handles → `core-components/api-request-component-regression.spec.ts`
- [x] Inspector fields accept URL and HTTP method values → `core-components/api-request-component-regression.spec.ts`
- [x] Execute GET request and verify 200 status and output structure → `core-components/api-request-component-regression.spec.ts`
- [x] Execute POST request and verify POST verb is sent (status 200) → `core-components/api-request-component-regression.spec.ts`
- [x] Execute PUT request and verify PUT verb is sent (status 200) → `core-components/api-request-component-regression.spec.ts`
- [x] Execute PATCH request and verify PATCH verb is sent (status 200) → `core-components/api-request-component-regression.spec.ts`
- [x] Execute DELETE request and verify DELETE verb is sent (status 200) → `core-components/api-request-component-regression.spec.ts`
- [x] Non-2xx HTTP response (404) propagated as status_code without crash → `core-components/api-request-component-regression.spec.ts`
- [x] Query parameters embedded in URL are sent and echoed in response → `core-components/api-request-component-regression.spec.ts`
- [x] Invalid URL error shows notification with descriptive error message → `core-components/api-request-component-regression.spec.ts`
- [x] Headers table accepts key + value cell entries via inspector → `core-components/api-request-component-regression.spec.ts`
- [x] cURL tab switches mode and exposes the cURL input field → `core-components/api-request-component-regression.spec.ts`
- [x] cURL parser auto-fills URL field and executes the GET, returning 200 → `core-components/api-request-component-regression.spec.ts`
- [x] Body table accepts key + value cell entries when method is POST (body field is `advanced=True` and hidden by inspector while method is GET) → `core-components/api-request-component-regression.spec.ts`
- [x] Flow state (URL, method, headers row) persists in database after autosave and rehydrates on reload → `core-components/api-request-component-regression.spec.ts`
- [x] `include_httpx_metadata=true` adds the outgoing request headers as a top-level `headers` key in the output Data (advanced field, added to the node body via the inspector) → `api/flows/api-component-regression.spec.ts`
- [x] Request timeout shorter than the endpoint's delay returns `status_code` 500 with an `error` field instead of raising (advanced field, added to the node body via the inspector) → `api/flows/api-component-regression.spec.ts`

#### 3.4 Webhook
- [x] POST aceita JSON e text/plain retornando 202 com `status: "in progress"` → `core-components/webhook-component-regression.spec.ts`
- [x] Flow salvo no banco contém o nó Webhook com endpoint="BACKEND_URL" → `core-components/webhook-component-regression.spec.ts` (quarentena de 2½ meses liberada em #990: o teste lia o flow via `page.evaluate(fetch)` e tropeçava no defeito do interceptor de `window.fetch` do frontend; agora lê via `request.get` autenticado)
- [x] Campo cURL no inspector mostra URL válida com flow ID e flags corretas (`-X POST`, `Content-Type`, `-d`) → `core-components/webhook-component-regression.spec.ts`
- [x] Data field vazia retorna objeto Data vazio `{}` ao executar → `core-components/webhook-component-regression.spec.ts`
- [x] Campo endpoint (`str_endpoint`) renderiza a URL real do webhook → `core-components/webhook-component-regression.spec.ts`
- [x] Botão de cópia copia a URL correta para o clipboard e exibe toast "Endpoint URL copied" → `core-components/webhook-component-regression.spec.ts`
- [x] POST para flow inexistente retorna 404 → `core-components/webhook-component-regression.spec.ts`
- [x] GET `/api/v1/monitor/messages` retorna 200 com array → `core-components/webhook-component-regression.spec.ts`
- [x] Payload JSON recebido é propagado corretamente como saída Data do componente → `core-components/webhook-component-regression.spec.ts`
- [x] Payload inválido (não-JSON) é encapsulado em `{"payload": "..."}` na saída → `core-components/webhook-component-regression.spec.ts`
- [x] Webhook is a singleton — adding one removes both the Webhook and Chat Input `+` buttons from the sidebar (mutual exclusion) → `core-components/singleton-components.spec.ts`
- [x] Webhook cannot be duplicated (`Cmd/Ctrl+D`) or copy/pasted (`Cmd/Ctrl+C`+`V`) — blocked with the "components were not pasted" toast → `core-components/singleton-components.spec.ts`
- [x] Generated cURL includes the `x-api-key` header when webhook auth is enabled (mocked `GET /api/v1/config`, auto-login off) → `core-components/general-bugs-component-webhook-api-key-display.spec.ts`
- [x] Generated cURL omits `x-api-key` when webhook auth is disabled → `core-components/general-bugs-component-webhook-api-key-display.spec.ts`

#### 3.5 Agent (Component)
- [x] Agent component renders on canvas with title, handles and default fields → `core-components/agent-component-regression.spec.ts`
- [x] System prompt accepts input and persists across flow reload → `core-components/agent-component-regression.spec.ts`
- [x] Model dropdown exposes manage-model-providers and lists configured models → `core-components/agent-component-regression.spec.ts`
- [x] Selecting a different-provider model swaps the canvas provider icon → `core-components/agent-component-regression.spec.ts`

#### 3.6 Loop Component
- [x] Loop component renders on canvas with title and run button → `core-components/loop-component-regression.spec.ts`
- [x] Correct handles: inputs-left, item-left, item-right, done-right → `core-components/loop-component-regression.spec.ts`
- [x] Output inspection buttons present for item and done → `core-components/loop-component-regression.spec.ts`
- [x] Run without connections shows "Flow build failed" notification without crash → `core-components/loop-component-regression.spec.ts`
- [-] Loop iterates over 2 ArXiv articles (Research Translation Loop template) and aggregates response in Playground → `core-components/loop-component-regression.spec.ts` (**retired 2026-09-30 (#1744)** — the marker was `[x]` while the test was `test.fixme` with no `@stable`, i.e. the checklist claimed coverage that ran in no lane at all. The template is never registered by the tested image: `ArXivComponent` ships as the separate `lfx-arxiv` distribution (upstream `src/bundles/arxiv/`) which the image does not install, so the starter project is dropped at startup — measured on `1.13.0.dev26`, zero occurrences of `arxiv` anywhere in `GET /api/v1/all`, the template absent from the 26 registered projects although its JSON is one of the 27 on disk, and **no** `lfx/components/arxiv` directory, so there is no shim to diagnose it by. Same packaging decision as Groq/Mistral in § 7.6, now recorded in `docs/component-distribution-policy.md` and declared in `scripts/lib/stable-orphan-exemptions.json`. The lift signal is mechanical rather than a reminder: `templates-registration.spec.ts` fails the moment the template returns, naming the declaration to delete. Known and left standing, as on the Groq/Mistral bullets: `[-]` also feeds the generated *Needs validation* column, so the counts read this as scheduled work although the template is in no image)
- [x] Loop stops when exit condition is met → `core-components/loop-component-regression.spec.ts`
- [x] `done` aggregates the loop body's results, once per item and in order: Create List (`alpha`, `beta`) → Loop ⇄ Data Operations (JSON, Append or Update `tag=modified_value`) → Parser `{text}={tag}` → Chat Output shows exactly `alpha=modified_value\nbeta=modified_value` → `core-functionality/llm-agents/loop-component.spec.ts`

#### 3.7 Nested / Grouping
- [x] Nested component → `core-components/nested-grouping-regression.spec.ts`
- [x] Enter and exit grouped component → `core-components/nested-grouping-regression.spec.ts`

#### 3.8 If-Else Component
- [x] `operator=equals`: matching input routes through True branch (False branch stays inactive) → `core-components/if-else-component-regression.spec.ts`
- [x] `operator=equals`: non-matching input routes through False branch (True branch stays inactive) → `core-components/if-else-component-regression.spec.ts`
- [x] `operator=contains` substring routing → `core-components/if-else-component-regression.spec.ts`
- [x] `operator=regex` valid pattern routing → `core-components/if-else-component-regression.spec.ts`
- [x] `operator=regex` hides `case_sensitive` field via `update_build_config` → `core-components/if-else-component-regression.spec.ts`
- [x] `case_sensitive` ON (default) treats mixed case as no-match → `core-components/if-else-component-regression.spec.ts`
- [x] `case_sensitive` OFF treats mixed case as a match → `core-components/if-else-component-regression.spec.ts`
- [x] `operator=greater than` numeric routing → `core-components/if-else-component-regression.spec.ts`
- [x] Other numeric operators (`less than`, `less than or equal`, `greater than or equal`) — share the same `float(...)` cast as `greater than` → `core-components/if-else-component-regression.spec.ts`
- [x] Re-running the same flow with the route flipped resets the previous run's branch state — four alternating runs (True, False, True, False), each asserting the routed branch built with no stale inactive mark and the other branch inactive with no stale build badge → `flow-functionality/general-bugs-reset-flow-run.spec.ts`
- [ ] `max_iterations` + `default_route` cycle break (not implementable as a standalone If-Else feedback loop on 1.12.x — Langflow forms graph cycles only via loop-aware target handles (`from_loop_target_handle`, `target_handle.type is None`) that `LoopComponent` ports provide; a feedback edge into the router's regular `match_text` field-input persists in the flow JSON but does not make the graph iterate (`is_cyclic` stays false, router runs once). `conditional_router.py`'s cycle-break only fires when the router already sits inside a Loop-created cycle. Confirmed live on 1.12.0.dev3; product finding filed upstream; #891, follow-up of #822)

#### 3.9 Human Input (HITL, 1.11.0)
- [x] Human Input node config: default Approve/Reject branch handles, custom User Action creates a new handle, configured handles persist after save + reload → `core-components/human-input-node-config.spec.ts`
- [x] Human Input stale-refresh guard: an on-mount `decisions` refresh response released across the commit does not revert the just-added User Action — chips and branch handles stay in agreement (LE-2278, upstream `langflow-ai/langflow#14741`) → `core-components/human-input-node-config.spec.ts`

#### 3.10 Data Operations (1.11.0)
- [x] Data Operations component: unified JSON/Table/Text operations produce correct outputs per operation mode (Text→Message, Word Count→JSON override, JSON Select Keys, Table Filter) → `core-components/data-operations-component.spec.ts`
- [x] Legacy operations components link/redirect to Data Operations (banner resolves the replacement, link filters the sidebar, old names still find the new component, legacy flows keep working) → `core-components/data-operations-legacy-link.spec.ts`

#### 3.11 Decision Model and Smart Router's decision mode (1.14)

> Langflow 1.14's decision models (`langflow-ai/langflow` #15861, #16330, #16122): a typed question (Choice, Boolean, Score) answered by a provider's decision endpoint, the distribution and confidence kept as evidence (#2571). Neither component had a spec. Tests 1–3 call no model; 4–7 use OpenAI `gpt-6-luna`, and 7 needs tracing on. Contract and measurements: `docs/core-components/decision-model-and-smart-router.md`.

- [x] Smart Router's routing mode, through `custom_component/update` as the editor applies it: Decision Model hides the language model and shows the decision fields, and each decision type sets its own outputs (Choice `category_N_result` + `default_result`, Boolean `yes_result`/`no_result`, Score `level_N_result`); back to Language Model restores the default → `core-components/decision-model-and-smart-router.spec.ts`
- [x] Decision Model's type decides its fields: Boolean hides the options and shows what yes and no mean; Choice and Score show the options → `core-components/decision-model-and-smart-router.spec.ts`
- [x] The decision catalog lists only decision models (`gpt-6-luna` with choice/boolean/score), the fields are typed apart (`decision` vs `language`), and a decision is refused before any call when Smart Router lacks its Else output or a minimum probability, or the model is switched off in Model Providers — each with its exact message → `core-components/decision-model-and-smart-router.spec.ts`
- [x] A Decision Model answers a Boolean (billing → `probability_true` above 0.5) and a Choice (crash → `selected_option: "technical"`, probabilities over the declared ids only) with structured evidence → `core-components/decision-model-and-smart-router.spec.ts`
- [x] Smart Router in decision mode fires the chosen route (a refund request → the Billing output) and leaves the other routes and the Else empty → `core-components/decision-model-and-smart-router.spec.ts`
- [x] The output inspection renders the decision: the pick marked among the declared options, the model, type and question → `core-components/decision-model-and-smart-router.spec.ts`
- [x] The trace records a Decision Model span carrying the decision, and the trace view renders it with the same request id → `core-components/decision-model-and-smart-router.spec.ts`

#### 3.12 Batch Run (1.14 rate-limit retry)

> Upstream #16024 (#2572). Test 1 runs on the lane's real provider; tests 2–4 point the model at a local OpenAI-compatible mock Langflow calls (`tests/helpers/mocks/rate-limit-openai-mock.ts`), which echoes each row, records arrival times and answers `429` on demand. The OpenAI SDK retries a `429` 3 times by itself before Batch Run sees it (measured).

- [x] On a real provider, N rows in give N non-empty answers, in order (`text`, `batch_index`), each with its metadata → `core-components/batch-run-component.spec.ts` (the Google variant is declared failing with `test.fail`: Batch Run stores Gemini's content blocks verbatim in `model_response`, #2603, upstream LE-3562)
- [x] Rows run in batches of `batch_size` (5 rows at 2 → 2, 2, 1, each batch together) with `delay_between_batches` between them, every row echoed in order; metadata only when enabled → `core-components/batch-run-component.spec.ts`
- [x] A `429` the client gives up on (3 per row) is retried by Batch Run once, one request at a time (batch size halved), and every row still comes back in order → `core-components/batch-run-component.spec.ts`
- [x] With `max_rate_limit_retries: 0`, the same `429`s fail the build with the provider's error, and nothing is retried → `core-components/batch-run-component.spec.ts`
---

## core-functionality/ — Core and Operational Logic

### core-functionality/auth/ — Authentication and User Management

#### 4.1 Login / Logout
- [x] Login with valid credentials — through the form with auto-login mocked off; every form login rides `helpers/auth/sign-in-through-form.ts`, which absorbs the endpoint's per-IP 5/min budget → `core-functionality/auth/auto-login-off.spec.ts`
- [x] Login with invalid credentials — should display error message → `core-functionality/auth/login-invalid-credentials.spec.ts`
- [x] Logout — should redirect to login screen → `core-functionality/auth/logout-flow.spec.ts`
- [x] Auto-login enabled — should skip login screen (and `/login`, `/admin`, `/admin/login` do not break the auto-logged app) → `core-functionality/auth/autoLogin.spec.ts`
- [x] Auto-login disabled — should display login screen → `core-functionality/auth/auto-login-off.spec.ts`
- [x] Expired session — should redirect to login: invalid/absent token refused at the API plus the UI falling back to the form, with a valid-token control → `core-functionality/auth/session-expired.spec.ts`
- [x] Session cleanup after logout — after logging out, navigating to `/` and reloading both stay on the login screen → `core-functionality/auth/logout-flow.spec.ts`
- [-] `POST /api/v1/login` is rate-limited: repeated attempts are refused `429` with a `retry_after` body field and a matching `retry-after` header, a **successful** login does not reset the counter (the check runs before authentication, so brute force cannot be made free by interleaving a good login), and the limiter reopens after the window it advertised. **`@destructive`**: the budget is keyed on the client address and is instance-global, so exhausting it would hand a `429` to the eight specs that authenticate through this endpoint — which also means it does not run in the daily → `core-functionality/auth/login-rate-limit.spec.ts`

#### 4.2 User Management (Admin)

> **The OSS Admin Page is gone** (`langflow-ai/langflow#14276`, 2026-08-05) — user
> management in OSS is the API, `/api/v1/users/`, and the specs below drive it
> there. `admin-user-management.spec.ts` also pins the removal itself (no menu
> item, no admin route), so an Enterprise admin UI leaking back into the OSS
> bundle is a named failure.

- [x] Admin creates new user — `201`, inactive by default, and the pending user's login is refused `400 "Waiting for approval"` → `core-functionality/auth/admin-user-management.spec.ts`
- [x] Admin deactivates user — the identical credentials flip back to refused, `401 "Inactive user"` (the deactivated-after-use branch, distinct from the pending one) → `core-functionality/auth/admin-user-management.spec.ts`
- [x] Admin activates inactive user — the identical login flips to `200` with an `access_token` → `core-functionality/auth/admin-user-management.spec.ts`
- [x] Admin renames user — the new username logs in with the unchanged password and the old one is refused → `core-functionality/auth/admin-user-management.spec.ts`
- [x] Admin changes user password → `core-functionality/auth/admin-password-change.spec.ts`
- [x] Admin changes password — old password does not work after change (with a works-before control) → `core-functionality/auth/admin-password-change.spec.ts`
- [x] Isolation flow: user A cannot see user B's flows — both directions, exact random names → `core-functionality/auth/auto-login-off.spec.ts`
- [x] The OSS build offers no Admin Page — menu and `/admin` route both, pinning `langflow-ai/langflow#14276` → `core-functionality/auth/admin-user-management.spec.ts`

#### 4.3 Global Variables (API Keys)
- [x] Create global variable
- [x] Use global variable in component (API key) → `ui-ux/use-global-variable-in-component.spec.ts`
- [x] Edit existing global variable — quarantine lifted 2026-08-11 (#1235). The row click was silently dropped while the RBAC permission query loaded, so the Update Variable modal never opened (dailies 2026-07-27 and 2026-08-03, [LE-2123](https://datastax.jira.com/browse/LE-2123)); fixed upstream by langflow#14404 (permission loading state) and re-validated on `1.12.0.dev23`. The provider-credential removal below (§7.5) was grouped here at triage and proved to be a separate *test* defect, fixed in #1276 → `ui-ux/global-variable-edit.spec.ts`
- [x] Delete global variable → `ui-ux/global-variables-crud.spec.ts`
- [x] Create global variable of type "Generic" → `ui-ux/global-variables-crud.spec.ts`
- [x] Credential variable value is hidden from the variable list → `ui-ux/global-variables-crud.spec.ts`
- [x] Create global variable from Settings page → `ui-ux/global-variable-edit.spec.ts`
- [x] Rename a global variable twice from the Update Variable modal — each `PATCH` keeps the variable's id and the grid drops the old name; the create saves the Apply To Fields choice (`default_fields`) and the grid shows it; deleting that row sends only its own `DELETE`. Promoted in the T2 triage (#1909) after the inherited version, which deleted every variable of the account and asserted it held none, was root-caused as a test defect → `ui-ux/userSettings.spec.ts`

---

### core-functionality/knowledge-ingestion-management/ — Upload, Processing and Vectors

#### 5.1 File Upload
- [x] Upload file via component → `core-functionality/knowledge-ingestion-management/upload-via-component.spec.ts`
- [x] Upload files of different types (txt, pdf, json, py, wav) → `core-functionality/knowledge-ingestion-management/file-types-upload.spec.ts`
- [x] File size limit → `core-functionality/knowledge-ingestion-management/limit-file-size-upload.spec.ts`
- [x] File management page → `core-functionality/knowledge-ingestion-management/files-page.spec.ts`

#### 5.2 Processing and Vectorization
- [x] Split Text chunking of an ingested document → `core-functionality/knowledge-ingestion-management/split-text-chunking.spec.ts`
- [x] Indexing in Vector Store — document available for query (the stored chunks and the KB's **recorded** chunk count; the recorded count regressed in `1.13.0.dev33` from langflow-ai/langflow#15509 and was fixed in `1.13.0.dev35`, #2186, LE-2912) → `core-functionality/knowledge-ingestion-management/vector-store-index-query.spec.ts`
- [x] Vector Store query returns relevant chunks for the prompt → `core-functionality/knowledge-ingestion-management/vector-store-index-query.spec.ts`
- [x] Complete RAG pipeline (ingest → embed → store → retrieve → answer) → `core-functionality/knowledge-ingestion-management/rag-pipeline.spec.ts`

---

### core-functionality/llm-agents/ — Agents and LLM Execution

> ⚠️ Tests in this section use `SimpleAgentTemplatePage` and are parameterized by model via `models.json`.
> Run `npx playwright test tests/collect-models.spec.ts` before executing these tests.
> See `CLAUDE.md` in this folder for the complete guide.

#### 6.1 llm-agents/agent-component-regression.spec.ts — Agent Behavior Regression `@stable`
- [x] Agent responds without connected tools (the interaction suite's 2026-09-30 quarantine for an "empty reply", #2095, was lifted by #2046: the reply was never empty — the Playground completion wait ignored its timeout and read the bot bubble before the model wrote to it; it now waits through `helpers/ui/playground-turn.ts`)
- [x] Agent displays valid response and optionally reasoning steps
- [x] Stop button interrupts agent execution
- [x] Execution duration displayed after successful run
- [x] Response displayed progressively in the Playground (streaming)
- [x] Duration indicator displayed on canvas (`node_duration_agent`) after closing the playground
- [x] Agent responds to multiple consecutive messages in the same session

#### 6.2 Other execution tests
- [ ] ~~Composio (tool integration for Agent)~~ — **out of scope (2026-08-06), and as of 2026-09-30 no spec remains.** Composio is a separately-shipped vendor bundle and this QA team does not support that surface. Both specs were **removed**: `core-functionality/llm-agents/composio.spec.ts` (the Gmail credential-and-action surface) and `flow-functionality/generalBugs-shard-11.spec.ts` (ComposIO Tools placing on the canvas without a premature `api_key` error), with their docs. **This is a scope decision, not the packaging rule.** `docs/component-distribution-policy.md` answers an absent distribution with *gate and skip, do not delete* — correct while a surface is still ours and merely unavailable. Neither held here: the § 6.2 decision already said the spec *must not be promoted*, so the gate was protecting coverage the team had decided never to count. Nor is this the T2 design's DELETE outcome, which requires a named replacing `@stable` test — there is none, and none is owed, because the behaviour is deliberately uncovered rather than covered elsewhere. Neither spec had ever executed in any lane since its 2026-03-11 import: the component is in no tested image (`lfx-bundles` is not installed, and `GET /api/v1/all` carried zero `composio` entries on `1.13.0.dev15` and `1.13.0.dev22`), and `COMPOSIO_API_KEY` is not a repository secret, so **no coverage was lost by removing them**. See `docs/coverage-heatmap/` — vendor bundles are the single largest source of upstream defects (227 issues) and are excluded from the risk model for the same reason. If the team ever takes the surface back, both specs are recoverable from git history (#1913 → #1916 parked the first, #1912 → #2065 the second)
- [x] Playground shows error when LLM run endpoint returns 500 (mocked invalid API key) → `llm-agents/llm-invalid-api-key-ui.spec.ts`
- [x] Playground input remains usable after API error (mocked) → `llm-agents/llm-invalid-api-key-ui.spec.ts`
- [x] Agent stops when configured stop condition is reached → `core-functionality/llm-agents/agent-max-iterations.spec.ts` (`max_iterations` is the Agent's only configurable stop mechanism — no dedicated stop-condition field exists; see #824). **Quarantine lifted 2026-10-02 (#1991):** the LE-2728 fix ([langflow#15369](https://github.com/langflow-ai/langflow/pull/15369)) is in the nightly from `1.13.0.dev28`. On `1.13.0.dev30` / `claude-haiku-4-5`, "agent stops when max iterations is reached" passed 30/30 at `--retries=0`, including a run where the model wrote text before its tool call and the limit message was appended after it. `test.fixme` removed and `@stable` restored.
- [x] Agent stops when maximum number of iterations is reached → `core-functionality/llm-agents/agent-max-iterations.spec.ts` (**#1264 was a test defect, and its second pass corrects the first:** the cap IS enforced on 1.12.0.dev39 — one bubble reading `Model call limits exceeded: run limit (1/1)`, wording unchanged. The blamed cause was NOT the SSRF-blocked target: the test recurred on 2026-08-13 with that fix merged and `ECHO_BASE_URL` pointing at a reachable go-httpbin. `ModelCallLimitMiddleware.before_model` can only fire on the SECOND model call, reachable only through the tools node, so the assertion depends on the model electing to emit a `tool_use` — `claude-haiku-4-5` answered in prose (`calls: 1`) and no limit message was produced. Test 1 now asserts that tool step separately, so non-compliance no longer reads as a broken cap. Both halves `@stable`; anthropic was unmeasurable then, its key out of credit — Test 1 was later quarantined and then lifted, see below). **Quarantine lifted 2026-10-02 (#1991):** the LE-2728 fix ([langflow#15369](https://github.com/langflow-ai/langflow/pull/15369)) is in the nightly from `1.13.0.dev28`. On `1.13.0.dev30` / `claude-haiku-4-5`, "agent stops when max iterations is reached" passed 30/30 at `--retries=0`, including a run where the model wrote text before its tool call and the limit message was appended after it. `test.fixme` removed and `@stable` restored.
- [x] Agent with multiple configured tools executes correctly → `agent-multi-tool-selection.spec.ts`
- [ ] Agent with configured timeout respects the limit (no product surface on 1.12.x — the Agent component exposes no timeout field: its inputs are `max_iterations`, `max_tokens`, `n_messages`, `system_prompt`, `context_id`, `stream`, and tools; Langflow's only configurable per-component timeouts live on the A2A Agent (`timeout`) and MCP tools (`tool_execution_timeout`), not the Agent, and the Language Model / chat models expose none either. The client/transport execution timeout that bounds any run is covered by `ui-ux/execution-error-notification.spec.ts`. Not automatable as written; #825, same class as #824)
- [x] Connecting an external model in Agent drops the prior model selection (connection-mode isolation, prevents stale provider config) → `llm-agents/agent-model-connection-isolation.spec.ts`
- [x] Flow with Agent saved and reopened → settings preserved → `core-functionality/llm-agents/agent-config-persistence.spec.ts`
- [x] max_tokens truncates response as configured → `llm-agents/agent-max-tokens.spec.ts` (validated at token level via the Playground token-usage tooltip)

#### 6.3 Memory and Context
- [x] Memory Chatbot template loads with correct node and edge structure → `llm-agents/memory-history-regression.spec.ts`
- [x] Message History retains context between messages in the same Playground session → `llm-agents/memory-history-regression.spec.ts`
- [x] Session isolation: distinct session IDs have independent histories → `llm-agents/memory-history-regression.spec.ts`
- [x] Without Message History, LLM does not retain context between messages → `llm-agents/memory-history-regression.spec.ts`
- [x] n_messages parameter limits the number of retained messages → `llm-agents/agent-n-messages-limit.spec.ts` (bug reported fixed on 1.11.0.dev33 — parameter now respected; validated by deterministic message count)
- [x] Agent uses custom `context_id` — continuity between session messages → `agent-context-id-continuity.spec.ts`
- [x] Switching `context_id` isolates history between distinct sessions → `agent-context-id-isolation.spec.ts`

#### 6.4 Tools and Integrations
- [ ] Agent with integrated external MCP tool executes action and returns result
- [x] Agent executes multiple tools in sequence → `llm-agents/agent-multi-tool-selection.spec.ts` (Test 3 — chained fetch→search, ordered `tool_use` assert; `@stable` since #1449. All three gates it carried are settled: the clean baseline of #818/#827 closed 2026-07-30, the unbounded Web Search payload `langflow-ai/langflow#14469` closed by `#14489` on 2026-08-10 — 17.9× smaller per call from `1.12.0.dev25` — and the missing OpenAI measurement, now 4 clean whole-file runs on `gpt-4o-mini` at `dev25` plus green CI runs on google and anthropic. Since #2046 the task bounds each tool to one call: the open-ended wording let `gemini-3.5-flash` keep refining a search with no relevant result until LangGraph's `Recursion limit of 21`, 7 of 16 Google attempts from 2026-08-26 to 2026-09-16)
- [x] Tool returns error — agent handles it and continues execution → `core-functionality/llm-agents/agent-tool-error-handling.spec.ts`
- [x] Multiple connected tools — agent selects the correct one for each prompt → `agent-multi-tool-selection.spec.ts`
- [x] Tool with invalid name — validation prevents execution with clear message → `core-functionality/llm-agents/agent-tool-name-validation.spec.ts`
- [x] Web Search component places on the canvas, offers its three search modes (Web / News / RSS) and persists its configured query — asserted from server truth (`GET /api/v1/flows/{id}`): one `UnifiedWebSearch` node, the typed sentinel in `template.query.value`, `search_mode` defaulting to `Web` with all three options, and a single `results` output carrying the `Table` type → `core-functionality/llm-agents/web-search-component.spec.ts` (**replaces `duckduckgo.spec.ts`, #1912.** The DuckDuckGo Search component is on no tested image, and — unlike the parked specs in that cluster — not through `lfx-bundles` packaging: there is no `lfx/components/duckduckgo` directory at all, so no distribution exists for a gate to wait for. The capability moved into the core `UnifiedWebSearch`, whose `Web` mode *is* the DuckDuckGo search. No live search is executed: the deleted version raced `built successfully` against `ratelimit` and its ratelimit branch passed when the search did **not** work, on top of calling the public internet — the coupling #1128 removed. What is given up is stated rather than hidden: this proves the search component ships, places, configures and wires, never that a query returns results)
- [-] YouTube Transcripts component runs and returns a transcript → `core-functionality/llm-agents/youtube-transcripts.spec.ts` (**parked 2026-09-24 (#1912)** on the same `lfx-bundles` packaging decision as Groq/Mistral in § 7.6 — `src/lfx/src/lfx/components/youtube/__init__.py` is an `lfx-bundles-shim`, `import lfx_bundles` raises `ModuleNotFoundError` in the container, and on `1.13.0.dev22` `GET /api/v1/all` carries zero `youtube` entries across 32 categories / 200 component types. The bare `test.skip` it was imported with — inert and unattributed — is replaced by the `probeProviderComponent()` gate the standing policy prescribes, which re-opens by itself if the image ever installs `lfx-bundles`. Doc: `docs/core-functionality/llm-agents/youtube-transcripts.md`. Known and left standing, as on the Groq/Mistral bullets: `[-]` also feeds the generated *Needs validation* column, so the counts read this as scheduled work although the surface is in no image)

#### 6.5 Output and Reasoning
- [x] Inspect tools used by Agent in Playground → `llm-agents/agent-tool-inspection.spec.ts` (completed tool step names the tool + persisted `tool_use` input/output; **`@stable` since #1451**. Both gates it carried closed on 2026-07-30 — the flaky cluster #773 and the clean non-guarded baseline #818, per #827 — and the promotion was not a tag flip: the forced-failure pass found layer 1 asserting the canvas nodes' `tools_metadata` field through the Playground modal, i.e. the tools ATTACHED to the agent rather than the ones it USED, and it passed on a run with no tool call at all. Rewritten onto `tool-status-done`, then 6 clean whole-file runs on 1.12.1 / `gpt-4o-mini` with five forced failures)
- [x] Agent returns output in structured JSON format (output_schema) → `agent-structured-output.spec.ts`
- [x] An agent's stored reply keeps every text item of the merged model output — a string chunk after a list-content chunk is not dropped, and an empty signed block after strings does not empty it → `core-functionality/llm-agents/agent-reply-content-persistence.spec.ts` (LLM-free, #2200: a custom component feeds the real `process_agent_events`, beside an all-signed-dict attribution control. Guards LE-2919 (#2176), fixed by langflow#15650 and green from nightly `1.13.0.dev37`)
- [x] Agent returns output in correctly rendered Markdown → `llm-agents/agent-markdown-output.spec.ts` (**`@stable` since #1790**, Wave 8 T1 — with its assertion fixed first. Green 9/9 on 2026-09-14, then on 2026-09-15 one red in eight: `claude-haiku-4-5` skipped the bold run and the test failed on `strong` with nothing wrong in the renderer, and the file-level serial mode skipped `[google]` behind it. The four-construct requirement depended on the model obeying the whole prompt (#1187), so the expectation is now derived from the reply the run persisted (`GET /api/v1/monitor/messages?flow_id=…&sender=Machine`) and each provider block is serial on its own; re-measured 9/9 on the change (runs 35003644385 / 35003647350 / 35003650561) with four force-failures observed red. The `MODEL_TOGGLE_WRITE_STALLED` row the triage table carried predates #1679's scoped write, merged 18 h after that table, and did not reappear in any dispatch)
- [x] Agent Instructions (system prompt) is respected in the model response → `agent-system-prompt.spec.ts`
- [x] Input via direct field vs handle (ChatInput) — both work → `core-functionality/llm-agents/agent-input-sources.spec.ts`
- [x] Empty response or model refusal — component does not crash → `core-functionality/llm-agents/agent-empty-refusal-response.spec.ts`
- [x] Toggle add_current_date_tool works (enables/disables date tool) → `agent-current-date-tool.spec.ts`
- [~] handle_parsing_errors=False fails explicitly vs True auto-corrects → `agent-parse-error-behavior.spec.ts` (**partially covered on 1.11**: the field is present and togglable, but True/False are behaviorally identical — the field now only toggles `ToolRetryMiddleware`, and component-tool failures are converted to content by the hardcoded `handle_tool_error=True` before the middleware can observe them; the only live trigger (LLM-emitted malformed args) is non-deterministic, so the semantic difference is not deterministically testable — re-scope tracked in #496)
- [x] Image passed via input handle is processed correctly → `core-functionality/llm-agents/agent-multimodal-image-input.spec.ts`
- [x] Image attached in the Playground is processed by the Agent — the attachment renders in the user message and the reply describes it → `core-functionality/llm-agents/general-bugs-agent-images-playground.spec.ts` (`@stable` restored in #992 — the OpenAI quota that caused the #772 quarantine is back; since #2129 the reply is read on the finished turn, so the length guard no longer measures a streamed prefix)
- [x] A math prompt typed in the Playground reaches the Agent run exactly once — the user message reads `2+2` (never `2+22+2`) and the answer is `4`, never `26` → `core-functionality/llm-agents/general-bugs-agent-sum-duplicate-message-playground.spec.ts` (**`@stable` since #1790**, Wave 8 T1 — the promotion #1465 deferred. The Wave 8 measurement could not judge it at all: it skipped 3/3 on a drained anthropic credential. Re-measured once the credential was live — three `manual.yml` dispatches at `retries=0`, each confirming `✅ anthropic (claude-haiku-4-5)` before the run, green 3/3. `@components` and `@workspace` were dropped with the promotion: both are cross-cutting, so the old array named no product area at all and put an anthropic-dependent agent spec inside `--grep @workspace`. The teardown now deletes the id `load()` returns instead of parsing the canvas URL — re-measured 3/3 on that change, and both assertions force-failed on CI from throwaway branches)

---

### core-functionality/model-provider/ — Provider Management

> ⚠️ Provider configuration tests via Settings use `SettingsPage`.
> See `helpers/provider-setup/` for the setup helpers of each provider.

#### 7.1 Provider Collection and Validation
- [x] Validate API keys of all providers via real call → `collect-models.spec.ts`
- [x] Validate the running build can instantiate each provider's component (registry + build, not just the key) → `collect-models.spec.ts`
- [x] Collect available models per provider via UI → `collect-models.spec.ts`
- [x] Inactive providers appear as skipped in tests with reason → `agent-component-regression.spec.ts`
- [x] Configure provider API key via Save Configuration (first setup) → `collect-models.spec.ts`
- [x] Replace provider API key via Replace Configuration (existing key) → `collect-models.spec.ts`

#### 7.2 OpenAI
- [x] Configure OpenAI API key in Settings → Model Providers → `core-functionality/model-provider/openai-provider.spec.ts`
- [x] Select GPT model in agent → `core-functionality/model-provider/openai-provider.spec.ts`
- [x] Execute flow with OpenAI → `core-functionality/model-provider/openai-provider.spec.ts`
- [x] Invalid API key error — display error message → `core-functionality/llm-agents/provider-invalid-auth-error.spec.ts`

#### 7.3 Anthropic
- [x] Configure Anthropic API key in Settings → Model Providers → `core-functionality/model-provider/anthropic-provider.spec.ts`
- [x] Select Claude model in agent → `core-functionality/model-provider/anthropic-provider.spec.ts`
- [x] Switch between Claude models (Sonnet, Haiku, Opus) → `core-functionality/model-provider/anthropic-provider.spec.ts`
- [x] Invalid Anthropic API key error → `core-functionality/llm-agents/provider-invalid-auth-error.spec.ts`

#### 7.4 Google Generative AI
- [x] Configure Google API key in Settings → Model Providers → `core-functionality/model-provider/google-provider.spec.ts`
- [x] Select Gemini model in agent → `core-functionality/model-provider/google-provider.spec.ts`
- [x] Invalid Google API key error → `core-functionality/llm-agents/provider-invalid-auth-error.spec.ts`

#### 7.5 Provider Management
- [x] "Manage Model Providers" modal → `llm-agents/modelProviderModal.spec.ts` + `llm-agents/model-provider-modal-actions.spec.ts`
- [x] Available provider count → `llm-agents/model-provider-modal-actions.spec.ts`
- [x] Language Model component — configuration → `llm-agents/language-model-regression.spec.ts`
- [x] Model Input component → `llm-agents/modelInputComponent.spec.ts`
- [x] Add new provider via modal → `llm-agents/model-provider-api-key.spec.ts` (positive add validated via invalid-key rejection + Replace edit surface — a real re-add poisons a backend credential cache, see #505)
- [x] Remove API key from existing provider — both paths validated. The UI path was quarantined (#1235) as a Global Variables permission-gate flake and is not one: the deletion already succeeded, and the spec then re-clicked the now-disabled header button through a phantom confirmation step. Fixed by asserting the header action is enabled and scoping the confirmation to a real dialog → `llm-agents/remove-provider-api-key.spec.ts`
- [x] Per-model enable/disable toggle changes immediately and persists across reopen → `llm-agents/model-provider-model-toggle.spec.ts`
- [x] Disabling a model in Settings removes it from a component model dropdown; re-enabling restores it → `llm-agents/model-provider-model-toggle.spec.ts`

#### 7.6 Open-Source Providers
- [x] Configure and execute flow with Ollama (local model) → `model-provider/ollama-provider.spec.ts` (both halves `@stable`; the execution half lost the tag twice and got it back twice, each time on CI evidence rather than a local green. After #931: the `lfx-ollama` packaging gap that broke it on 07-23/24 is fixed upstream, a build-side bundle pre-flight fails attributed instead of timing out blind for 30 s, the run-completion wait was rebuilt on the `button-stop`/`button-send` signal, and the test model is derived from the instance instead of a hardcoded tag that could skip silently. After #1302: the node was losing its configuration between the model selection and the run — `Model Name` empty, base URL back to the component default — so no run could start and it surfaced 180 s later as a missing chat message; `node-config-guard.ts` now re-reads the widget immediately before `button-send`, and the three sidebar adds go through the repaired helpers. Restored on 40 `manual.yml` dispatches at `-f retries=0` on `1.13.0.dev5`, the last 20 of them 20/20 green)
- [-] Configure and execute flow with Groq → `model-provider/groq-provider.spec.ts` (**parked — a terminal state, not a pending validation.** The Groq component ships in the `lfx-bundles` distribution, which `langflowai/langflow-nightly:latest` does not install, so the spec's availability pre-flight skips it on every run — re-confirmed on `1.13.0.dev8`/`1.13.0.dev12`, where `GET /api/v1/all` carries no `groq` at all. Component availability is a packaging decision per image and the standing answer is `docs/component-distribution-policy.md`, whose policy table prescribes exactly this `[-]` marker plus the stated reason; `@stable` stays off until the component returns to the image. Known and left standing: `[-]` also feeds the generated *Needs validation* column and the Phase 1 *Validate* table, so the counts still read these two as scheduled work — a terminal marker would take a legend, a policy and a `coverage-summary.ts` change, which is its own issue rather than this one. The API key is **not** a factor — `GROQ_API_KEY` has been a repository secret since 2026-07-09 and reaches the run step on the daily and PR lanes, and the pre-flight skips before it is read. See #1039)
- [-] Configure and execute flow with Mistral → `model-provider/mistral-provider.spec.ts` (**parked** on the same `lfx-bundles` packaging decision as Groq above, with the same marker rationale and the same standing answer in `docs/component-distribution-policy.md` — re-confirmed on `1.13.0.dev8`/`1.13.0.dev12`, where every `mistral` occurrence belongs to some other vendor's component (Bedrock model ids, the Astra Vectorize provider list and its help text), never to a component of its own. `MISTRAL_API_KEY` has been a repository secret since 2026-07-09 too, and changes nothing while the pre-flight skips first. See #1039)

#### 7.7 Model Parameters (Agent)
- [x] Maximum token count — response truncated as configured → `llm-agents/agent-max-tokens.spec.ts`
- [x] Maximum agent iterations → `core-functionality/llm-agents/agent-max-iterations.spec.ts` (both halves of the causal pair `@stable` — Test 1 was later quarantined and then lifted, see below; #1264's second pass added the tool-step precondition to Test 1 — see §6.2 for the mechanism and the spec doc's Tags section for the per-provider measurement). **Quarantine lifted 2026-10-02 (#1991):** the LE-2728 fix ([langflow#15369](https://github.com/langflow-ai/langflow/pull/15369)) is in the nightly from `1.13.0.dev28`. On `1.13.0.dev30` / `claude-haiku-4-5`, "agent stops when max iterations is reached" passed 30/30 at `--retries=0`, including a run where the model wrote text before its tool call and the limit message was appended after it. `test.fixme` removed and `@stable` restored.
- [x] Use of custom `context_id` for memory isolation → `agent-context-id-isolation.spec.ts`
- [x] Output formatting (JSON via output_schema, Markdown, plain text) → `agent-structured-output.spec.ts`

#### 7.8 Unified Provider Setup — 1.11.0 additions
- [x] OpenAI Compatible as a first-class unified model provider: setup with base URL + key, models discovered, usable by a flow → `core-functionality/model-provider/openai-compatible-provider-setup.spec.ts` (6 tests, **all 6 `@stable`**, validated on 1.12.0.dev23 against `https://api.openai.com/v1` — the endpoint the issue itself suggests, so **no new CI secret**: the base URL defaults there and the bearer is the existing `OPENAI_API_KEY`, overridable via `OPENAI_COMPATIBLE_TEST_BASE_URL` / `_API_KEY` / `_MODEL`. Covered: the two-variable form with its asymmetric required/optional Save gate; the live-only catalog — this is the first provider with **no static rows at all**, so unconfigured it contributes 0 models, asserted differentially against any other **unconfigured** provider's static catalog in the same response — no provider is named, since #2146 measured Azure AI Foundry being configured by its own credential tests on another worker inside test 1's window; an unresolvable `.invalid` base URL and a real endpoint with a bogus key both rejected on the `validate-provider` **body** (HTTP 200 + `valid:false`, DNS vs `Authentication failed for the OpenAI-compatible endpoint`) with nothing persisted; live discovery returning **exactly** the endpoint's own `/v1/models` id set, twice over (once per model type), polled on that terminal shape because the catalog is recomputed per request and a stalled endpoint silently costs a whole half of it — 8 of 30 reads a full minute after configuring, discovery's 5 s timeout degrading to `[]` without raising, which is what #1364 measured and what the 2026-08-07 `num_models 248 → 124` red actually was; one discovered id — enabled for the provider by the test itself, since a `default:false` id never reaches the node's dropdown — running a Basic Prompting flow to a sentinel reply, gated on the **persisted** node carrying `{name, provider: "OpenAI Compatible"}` rather than a stored credential name, which upstream [#14311](https://github.com/langflow-ai/langflow/pull/14311) stopped writing (#1334); and configuring the provider through Settings persisting **both** variables — quarantined against [LE-2124](https://datastax.jira.com/browse/LE-2124) (the concurrent `POST /api/v1/variables/` writes dropped the key, silently) and **un-quarantined on 1.12.0.dev19**, where concurrent API writes answer 201/201 3/3 and the test passes 3/3 with its assertions unchanged. Test 5's `@stable` came off a second time on 2026-09-02 for [LE-2710](https://datastax.jira.com/browse/LE-2710) — the run executed a model the flow does not name, now gated on the `POST /api/v2/workflows` request body (#1678) — and is **restored on 1.13.0.dev29**, with the fix ([langflow#15367](https://github.com/langflow-ai/langflow/pull/15367)) read out of the image's bundle, 6/6 full-file runs at `--retries=0` and the pre-fix dev27 control still red 3/3)
- [x] Azure AI Foundry in the unified provider setup: configuration accepts deployment names, provider appears configured → `core-functionality/model-provider/azure-ai-foundry-provider-setup.spec.ts` (6 tests, all validated against a live Azure resource on 1.12.0.dev15 — 3/3 clean `--retries=0 --workers=1` runs, every test force-failed. 4 of them need **no** Azure account and carry the surface on every lane: the two-variable form, the Foundry-only deployment hint asserted differentially against OpenRouter, the read-only unconfigured panel, an unresolvable endpoint rejected with `valid:false` and nothing persisted, and a deployment name absent from every catalog accepted and stored as `Azure AI Foundry::llm::<name>`. The other two — real credentials configuring the provider through Settings, and a real inference addressed by the deployment name — now run there too: the three `AZURE_AI_FOUNDRY_*` secrets are wired into the daily shard step and `manual.yml`'s Docker job by #1270, proven by a dispatch that reported `6 passed` where the lane had said `4 passed, 2 skipped`. They still skip with the concrete reason wherever the credentials are absent — a local run without the `.env` block, `pr-validation.yml` and the external-URL job, both unwired on purpose: #1216 keeps an unrelated PR off that account's health, and #1055 keeps us from storing our credentials in an instance we do not own. From 2026-08-04 to 2026-09-30 those two skipped on every lane anyway, on a placeholder `AZURE_AI_FOUNDRY_ENDPOINT` that answered `401` (#1480), and were off `@stable` from #1590; re-validated on 2026-10-01 against a real resource — 3/3 clean `manual.yml` dispatches, every test force-failed — with test 5 now enabling a deployment the provider already lists through its row toggle)

#### 7.9 Langflow Assistant — provider gate (1.13)
- [x] A configured local Ollama reaches the Assistant on both of its surfaces: `GET /api/v1/agentic/check-config` lists an `Ollama` entry whose models lie between the instance's own completion + tools and completion tags (oracle: Ollama's `/api/show`, read from the test host), with no embedding-only tag; on a canvas the panel renders its composer, the selector's `Ollama` group equals the enabled Ollama LLMs the panel's two flow-scoped catalog reads imply, the local model arms Send once a draft exists, and a ≤13B tag carries the weak-model hint. Keyless and nothing is sent (#1810) → `core-functionality/model-provider/assistant-ollama-provider.spec.ts`
- [ ] The Assistant gate without a live provider, by route interception: the keyless `check-config` contract on an unconfigured instance, the no-models state and its CTA, and the feature gate (`agentic_experience` via `/api/v1/config`) outranking a configured provider — plus narrowing the `/api/v1/agentic/` exclusion in `tests/assets/api/api-surface-baseline.json` (#1810)

---

### core-functionality/observability-monitoring/ — Tracing, Logs and Metrics

#### 8.1 Traces
- [x] View execution traces → `core-functionality/observability-monitoring/traces.spec.ts`
- [x] Trace API returns paginated transactions → `core-functionality/observability-monitoring/traces-detail.spec.ts`
- [x] Trace displays latency of each component → `core-functionality/observability-monitoring/traces-latency-tokens.spec.ts` (API `totalLatencyMs`, Flow Activity latency column, per-span latency in the Trace Details modal)
- [x] Trace displays tokens consumed → `core-functionality/observability-monitoring/traces-latency-tokens.spec.ts` (API `totalTokens` + Flow Activity token column)
- [x] Single-trace API returns 404 for an unknown trace_id → `traces-detail-single.spec.ts`
- [x] Single-trace API returns the full TraceRead contract with a non-empty span tree → `traces-detail-single.spec.ts`
- [x] Single-trace API returns populated tokenUsage + modelName on the LLM span (OpenAI) → `traces-detail-llm-span-populated.spec.ts`
- [x] Bulk delete traces API returns 404 for an unknown flow_id → `traces-delete.spec.ts`
- [x] Bulk delete traces API clears all traces for the flow (204 + empty list) → `traces-delete.spec.ts`
- [x] Bulk delete of a trace with a populated span tree cascades (204, no FK violation) — regression #13955 → `traces-delete-cascade.spec.ts`
- [x] Trace list filter `?status=error` returns only the failing trace; `?status=<unknown>` returns 422 → `traces-list-filters.spec.ts`
- [x] Trace list filter `?status=ok` returns only the successful trace → `traces-list-filters.spec.ts`
- [x] Trace list filter `?start_time` pins the >= lower bound (past hits, future misses) → `traces-list-filters.spec.ts`
- [x] Trace list filter `?query=<substring>` filters by trace name, incl. 50-char sanitize cap → `traces-list-filters.spec.ts`
- [x] Trace list filter `?session_id` filters by the session passed at run time → `traces-list-filters.spec.ts`

#### 8.2 Notifications
- [x] System notifications — build-success entry shows in the notifications tab → `notifications.spec.ts`
- [x] Execution error notification → `ui-ux/execution-error-notification.spec.ts`
- [x] Outdated component notification → `core-components/outdated-component-notification.spec.ts`

#### 8.3 User State
- [x] Track user progress → `core-functionality/project-management/user-progress-track.spec.ts`
- [x] User flow state cleanup → `flow-functionality/user-flow-state-cleanup.spec.ts`

#### 8.4 Error Handling and Edge Cases
- [x] Component that raises Python error → `core-components/validate-raise-errors-components.spec.ts`
- [x] Flow with error displays appropriate message → `core-functionality/observability-monitoring/flow-error-message.spec.ts`
- [x] Network error during execution → ui-ux/execution-error-notification.spec.ts
- [x] Execution timeout — clear message to user → `ui-ux/execution-error-notification.spec.ts` (transport-timeout path: `route.abort("timedout")` → "Workflow run failed" / "Failed to fetch"; the distinct deployed-flow "Run timed out. Please try again." is out of scope — see #694)

---

### core-functionality/playground/ — Chat, Rendering and Output Tests

#### 9.1 Chat Interactions
- [x] Open Playground → exercised by every `@stable` playground spec via `playground-btn-flow-io`
- [x] Send text message → exercised by `playground-ux.spec.ts`, `playground-message-edit.spec.ts`, `playground-session-nav.spec.ts` and others
- [x] Receive LLM response → exercised by all specs that send a message via ChatInput → ChatOutput echo flow
- [x] Response streaming (SSE) → `core-functionality/playground/playground-response-streaming-sse.spec.ts`
- [x] Response polling → api/flows/api-build-polling-response.spec.ts
- [x] Direct response → `api/flows/api-build-direct-response.spec.ts`
- [x] Playground UX (playground-ux) → `playground/playground-ux.spec.ts`
- [x] Send empty message — send button stays enabled by design (only disabled while a file upload is in progress) → `playground/playground-empty-message-send.spec.ts`
- [x] Send message while response is in progress — should wait or queue → `playground/playground-send-while-in-progress.spec.ts`
- [x] Attach image in chat — compact preview appears in input before sending → `core-functionality/playground/playground-output-image.spec.ts`
- [x] Image rendered in user message bubble after sending → `core-functionality/playground/playground-output-image.spec.ts`
- [x] Attach non-image file (.txt) in chat — preview tile renders (delete button visible, no `<img>`) → `core-functionality/playground/playground-non-image-attachment.spec.ts`
- [x] Non-image file rendered in user message after sending — truncated filename appears, no image emitted → `core-functionality/playground/playground-non-image-attachment.spec.ts`
- [x] Attach multiple images — one compact preview per file is shown in the input → `core-functionality/playground/playground-attachments-management.spec.ts`
- [x] Remove one of two attachments — the remaining preview stays intact → `core-functionality/playground/playground-attachments-management.spec.ts`
- [x] Send with multiple attachments — all images render in the user message → `core-functionality/playground/playground-attachments-management.spec.ts`
- [x] Remove the only attachment — input returns to empty state and text-only send still works → `core-functionality/playground/playground-attachments-management.spec.ts`
- [x] Swap attachment (remove A, attach B) — only B is sent → `core-functionality/playground/playground-attachments-management.spec.ts`
- [x] ChatInput Input Text pre-fills the playground textarea on first open → `core-functionality/playground/playground-input-text-prefill.spec.ts`
- [x] ChatInput Input Text re-pre-fills the textarea on a new session → `core-functionality/playground/playground-input-text-prefill.spec.ts`
- [x] Pre-filled Input Text can be sent as the first message of the session → `core-functionality/playground/playground-input-text-prefill.spec.ts`
- [x] Audio input button is disabled, with a "not supported" label, in a browser without speech recognition → `core-functionality/playground/playground-audio-input.spec.ts`
- [x] Audio input button starts speech recognition on click and stops it on a second click → `core-functionality/playground/playground-audio-input.spec.ts`
- [x] Dictated final transcript is appended to the text already in the input; interim results are not (browser speech recognition stubbed — #2132) → `core-functionality/playground/playground-audio-input.spec.ts`
- [x] Stopping dictation with no speech shows the "Voice Input Error" alert and leaves the input unchanged → `core-functionality/playground/playground-audio-input.spec.ts`
- [x] Attach and send an image on a live LLM flow (Basic Prompting) — the image renders in the chat messages → `core-functionality/llm-agents/chatInputOutputUser-shard-0.spec.ts`
- [x] Custom `sender_name` on Chat Input/Output is applied to a live LLM turn — messages render as `chat-message-<custom name>` after a default-label turn → `core-functionality/llm-agents/chatInputOutputUser-shard-2.spec.ts`

#### 9.2 History and Session
- [x] Configure custom session ID → `core-functionality/playground/playground-session-id.spec.ts`
- [x] Switch session — messages are isolated per session → `core-functionality/playground/playground-session-nav.spec.ts`
- [x] Edit user message — hover reveals edit button, saved changes replace original text → `core-functionality/playground/playground-message-edit.spec.ts`
- [x] Cancel message edit — original text is preserved → `core-functionality/playground/playground-message-edit.spec.ts`
- [x] Message edited in playground is reflected in Session Logs → `core-functionality/playground/playground-message-edit.spec.ts`
- [x] Clear chat removes all messages from Default Session (clear-chat-option via header menu) → `core-functionality/playground/playground-session-clear.spec.ts`
- [x] Clear full session history (Default session) → `playground/playground-clear-history.spec.ts`
- [x] Delete user-created session → `playground/playground-clear-history.spec.ts`
- [x] History persists when reopening Playground → `llm-agents/memory-history-regression.spec.ts`, `core-functionality/playground/playground-history-persist.spec.ts`
- [x] Rename unavailable for the Default Session → `core-functionality/playground/playground-session-rename.spec.ts`
- [x] Rename unavailable for a session with no messages → `core-functionality/playground/playground-session-rename.spec.ts`
- [x] Rename available and functional for a session with messages (Enter confirms, Escape cancels) → `core-functionality/playground/playground-session-rename.spec.ts`
- [x] Create new session via new-chat button → `core-functionality/playground/playground-session-nav.spec.ts`
- [x] Switch between sessions via session selector sidebar → `core-functionality/playground/playground-session-nav.spec.ts`
- [x] Open Message Logs via session more-menu → `core-functionality/playground/playground-message-logs.spec.ts`
- [x] Delete messages inside Message Logs table → `core-functionality/playground/playground-message-logs.spec.ts`
- [x] Select individual session checkbox → reveals bulk-delete-button → `core-functionality/playground/playground-bulk-delete.spec.ts`
- [x] Select all non-default sessions via select-all-checkbox → `core-functionality/playground/playground-bulk-delete.spec.ts`
- [x] Bulk delete selected sessions → Default Session preserved → `core-functionality/playground/playground-bulk-delete.spec.ts`

#### 9.3 Advanced Playground Features
- [x] Playground fullscreen mode → `playground/playground-fullscreen.spec.ts`
- [x] Shareable Playground — URL generation validated (switch enables sharing, href matches /playground/uuid) → `playground/playground-shareable-url.spec.ts`
- [x] Voice mode (voice assistant) → `ui-ux/voice-assistant.spec.ts` — un-parked by #1915 on `1.13.0.dev29`: the voice button lives on the **public** playground (`/playground/:id`), which still mounts the older chat input; the editor playground renders the new one, with an `audio-button` and no voice button, which is all the 2026-09-18 park measured (and its bundle grep read only the asset `index.html` names, not the lazy chunk the public page loads). Four tests: the button is shown with `voice_mode_available` true and absent with it false (the same page, so either assertion fails if the gate inverts), and the assistant opens with its OpenAI-key settings popover and closes back to the chat input. The flag is mocked into the real config, which reports `false` because the image ships no `webrtcvad`. The popover's key state is pinned by routing the flow-scoped variables list, because every lane normally holds an `OPENAI_API_KEY` variable: dropping it gives the key-editing state (#2149), and adding a synthetic one gives the stored-key state, where the popover shows an Edit button and the microphone selector instead of the key field (#2150). Doc: `docs/ui-ux/voice-assistant.md`. Not covered: a real voice conversation, using the stored-key popover (editing the key, picking a voice or microphone, closing it), and `audio-button` (tracked separately)
- [x] Stop button in Playground → `core-functionality/playground/stop-button-playground.spec.ts`

#### 9.4 Output Modal
- [x] Copy component output → `core-functionality/playground/output-modal-copy-button.spec.ts`
- [x] Copy button in output → `core-functionality/playground/output-modal-copy-button.spec.ts`

#### 9.5 Structured Data Output
- [x] JSON Data output renders as code block → `core-functionality/playground/playground-output-data.spec.ts`
- [x] DataFrame output renders as Markdown table → `core-functionality/playground/playground-output-data.spec.ts`

#### 9.6 Human-in-the-Loop (1.11.0)
- [x] Human Input suspends the run server-side, decision card renders in the Playground, Approve routes only the approved branch and the run leaves the suspended state; Reject routes only the reject branch → `core-functionality/playground/human-input-pause-resume.spec.ts`
- [x] A suspended Human Input run is recoverable after a page reload (durable execution outliving the tab): the same `job_id` stays suspended, the canvas badge and the Playground transcript both re-offer the decision, approving it completes that job, and a second reload renders the card resolved (#2050) → `core-functionality/playground/human-input-pause-resume.spec.ts`

---

### core-functionality/project-management/ — Project and Folder Management

#### 10.1 Folder CRUD
- [x] Create new folder → `core-functionality/project-management/folder-crud.spec.ts`
- [x] Rename folder → `core-functionality/project-management/folder-crud.spec.ts`
- [x] Delete empty folder → `core-functionality/project-management/folder-crud.spec.ts`
- [x] Delete folder with flows inside → `core-functionality/project-management/folder-crud.spec.ts`
- [x] Integrity after deletion — the deleted folder leaves the sidebar immediately, the page stays functional, and a sibling folder is untouched and still clickable → `core-functionality/project-management/folder-deletion-integrity.spec.ts`
- [x] Create folder after deleting all folders — creating a folder right after a deletion works (no stale-cache collision) → `core-functionality/project-management/folder-deletion-integrity.spec.ts`
- [-] Deleting every folder lands on the empty-project screen (sidebar empty message + `new_project_btn_empty_page`) and never requests a project with a missing id (`/api/v1/projects/undefined` or `/null` — the `LE-2231` regression guard, #1008) → `core-functionality/project-management/folder-deletion-integrity.spec.ts` (`@destructive` — account-wide wiper, runs only in the low-concurrency lane via `PW_DESTRUCTIVE=1`, see #1010; stays `[-]` permanently, since `[x]` requires `@stable` and `@destructive` must never carry it — the pair would mean "runs nowhere")
- [x] Upload flow by drag-and-drop to folder — dropping a collection file imports one flow per entry; dropping a single flow file imports exactly one → `flow-functionality/dragAndDrop.spec.ts`
- [x] Create a flow inside a specific folder via API — `POST /api/v1/flows/` with an explicit `folder_id` echoes back that same `folder_id`, so the flow lands in the folder and not in the default project → `core-functionality/project-management/folder-drag-drop-flow.spec.ts`
- [x] An empty project's "New Flow" call to action (`new_project_btn_empty_page`) creates a flow inside that project and opens its canvas, and Basic Prompting picked from there lands in the same project — regression guard for upstream `langflow-ai/langflow#3909` → `flow-functionality/general-bugs-shard-3909.spec.ts`
- [-] Move flow to another folder

#### 10.2 Folder Navigation
- [x] Navigate between folders → `core-functionality/project-management/flow-navigation-between-folders.spec.ts`
- [x] A folder lists the flows it contains — the folder created over the API appears in the home sidebar under either testid spelling (#1363) and clicking it lists the flow created inside it, addressed by its own unique name → `core-functionality/project-management/folder-drag-drop-flow.spec.ts`
- [x] Search flow by name filters results correctly — with two uniquely-named flows present, typing one name leaves it listed and drives the other to `toHaveCount(0)` (the negative half is the assertion that carries the test) → `core-functionality/project-management/flow-navigation-folders.spec.ts`
- [x] A flow created over the API appears on the home listing — created with no `folder_id` so it lands in the default project, and asserted after a `page.reload()` so the grid re-fetches instead of re-rendering a cached store → `core-functionality/project-management/flow-navigation-folders.spec.ts`
- [-] Folders in navigation sidebar

---

### core-functionality/templates/ — Predefined Flow and Component Models

> **Rescoped 2026-09-15 (#1860).** The 34 bullets this section carried described a gallery that no longer exists: 12 named no template (nine names are on none of `main`, `release-1.13.0` or `release-1.12.1`; three were provider or memory variants of a template), one was §14.1's MCP-server presets counted twice, and six shipped templates had no bullet at all. Every bullet below maps to what the product registers — 26 templates on nightly `1.13.0.dev12`, of the 27 upstream ships. Surface map, the depth decided per template, the planned spec inventory, the fate of each old bullet and the out-of-scope list: `docs/core-functionality/templates/templates-coverage-scope.md`.

#### 11.1 Registration and Gallery

- [x] Registered set — `GET /api/v1/flows/basic_examples/` returns exactly the templates a committed per-image baseline expects: an undeclared absence fails naming the template; a declared absence (*Research Translation Loop*, skipped at startup because `ArXivComponent` is not shipped — #1744) fails when the template comes back, naming the declaration to delete; a template the baseline does not know is reported, not failed → `core-functionality/templates/templates-registration.spec.ts`
- [x] All templates tab — `side_nav_options_all-templates` renders exactly one `template_<slug>` card per registered template, the expected set read from the listing rather than hardcoded → core-functionality/templates/templates-gallery.spec.ts
- [x] Category tabs — each tab lists exactly the registered templates whose `tags` contain its id (Assistants `assistants`, Classification `classification`, Coding `coding`, Content Generation `content-generation`, Q&A `q-a`, Prompting `chatbots`, RAG `rag`, Agents `agents`), and a tab no visible template is tagged with is not offered → core-functionality/templates/templates-gallery.spec.ts
- [x] Get started tab — the tab the modal opens on shows exactly the featured `template-get-started-card-basic-prompting`, `template-get-started-card-vector-store-rag` and `template-get-started-card-simple-agent` cards and no `template_<slug>` heading, and each card creates its template (`POST /api/v1/flows/` 201 on a new id, flow named after it) → core-functionality/templates/templates-gallery.spec.ts
- [x] Template search — `search-input-template` keeps a template's card for its exact name and leaves zero cards for a string matching no name or description (the match is fuzzy, so the assertion is inclusion or emptiness, never an exact set) → core-functionality/templates/templates-gallery.spec.ts
- [x] Welcome panel quick picks — New Flow opens `flow-builder-welcome-panel`; `flow-builder-welcome-template-simple-agent` and `flow-builder-welcome-template-vector-store-rag` each convert that just-created placeholder **in place** (`PATCH /api/v1/flows/{id}` 200 on the same id, renamed to the template and carrying its graph — they create no flow), and `flow-builder-welcome-browse-more` opens the gallery → core-functionality/templates/templates-gallery.spec.ts

#### 11.2 Instantiation — every registered template

> Keyless and deterministic. Picking the card from *All templates* creates a flow whose persisted component types, edges and notes equal the template's entry in `GET /api/v1/flows/basic_examples/`, and the editor opens on it — measured 26 of 26 exact on `1.13.0.dev12`. Planned as one parametrized spec, one test per template.

- [x] Basic Prompting — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Blog Writer — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Content Aggregator — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Custom Component Generator — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Deep Research Agent — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Document Q&A — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Financial Report Parser — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Hybrid Search RAG — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Image Sentiment Analysis — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Instagram Copywriter — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Knowledge Retrieval — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Market Research — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Meeting Summary — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Memory Chatbot — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Multi Agent Flow — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Portfolio Website Code Generator — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Price Deal Finder — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] SaaS Pricing — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] SEO Keyword Generator — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Sequential Tasks Agents — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Simple Agent — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Social Media Agent — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Text Sentiment Analysis — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Travel Planning Agents — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Twitter Thread Generator — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`
- [x] Vector Store RAG — the created flow’s component types, edge count, note count and per-node wiring equal the template’s entry in `GET /api/v1/flows/basic_examples/` (structure, not parameter values) → `core-functionality/templates/templates-instantiate.spec.ts`

#### 11.3 Execution — prompts, agents and image input

> One configured model. The assertion is that the run completed — the terminal node's build badge, a non-empty output, and `page.flowErrorReport()` evaluated and clean — never the model's wording. Execution is deliberately **not** scoped for 12 templates, each of which keeps its §11.2 bullet: Content Aggregator, Deep Research Agent, Instagram Copywriter, Market Research, Price Deal Finder, Sequential Tasks Agents, Social Media Agent and Travel Planning Agents (public web search), Hybrid Search RAG and Meeting Summary (Astra DB / AssemblyAI credentials), SaaS Pricing (a SQL database) and Custom Component Generator (deferred). Reasons in the scope doc.

- [x] Basic Prompting — run from the Playground on a pinned model, all four components build (each node's output inspection goes from disabled to enabled), the reply is non-empty and the flow-error report is evaluated and clean → `core-functionality/templates/templates-run-prompts.spec.ts`
- [x] Blog Writer — with its source URL pointed at the self-hosted echo endpoint instead of `docs.langflow.org`, the run's input and the system prompt the Agent receives name the echo URL, every non-tool component builds, and the reply is non-empty with a clean flow-error report → `core-functionality/templates/templates-run-prompts.spec.ts`
- [x] Image Sentiment Analysis — an image attached in the Playground reaches a vision-capable model, and the run completes with a non-empty reply and a clean flow-error report. "Reaches the model" is the provider's own billing: the image turn's stored `properties.usage.input_tokens` exceeds an identical image-less control turn's (8600 vs 100 on `gpt-4o-mini`) → `core-functionality/templates/templates-run-image-input.spec.ts`
- [x] Memory Chatbot — retains context within a session across consecutive messages and a Playground reopen, and a new session starts without it → `llm-agents/memory-history-regression.spec.ts`
- [x] Multi Agent Flow — all three Agents run the pinned model and build, and Chat Output renders a non-empty reply with a clean flow-error report → `core-functionality/templates/templates-run-prompts.spec.ts`
- [x] SEO Keyword Generator — the template has no Chat Input, so the Playground renders no text input and its send control runs the flow; Prompt, Agent and Chat Output build, and the reply is non-empty with a clean flow-error report → `core-functionality/templates/templates-run-prompts.spec.ts`
- [x] Simple Agent — the template as shipped, URL and Web Search tools wired, answers three Playground turns with non-empty replies → `llm-agents/agent-component-regression.spec.ts`
- [x] Twitter Thread Generator — run from the Playground on its own message, Chat Input, Prompt and Agent build, and the thread is non-empty with a clean flow-error report → `core-functionality/templates/templates-run-prompts.spec.ts`

#### 11.4 Execution — file input

- [x] Financial Report Parser — a plain-text report uploaded into the Read File node reaches the Agent, whose structured output the Parser formats into the template's metrics table; Chat Output replies non-empty and the flow-error report is clean → `core-functionality/templates/templates-run-file-input.spec.ts`
- [x] Portfolio Website Code Generator — a plain-text resume uploaded into the Read File node reaches the Agent, and Chat Output replies non-empty with a clean flow-error report → `core-functionality/templates/templates-run-file-input.spec.ts`
- [x] Text Sentiment Analysis — a plain-text digest uploaded into the Read File node feeds two of its Agents directly and the third through the Prompt, every Agent runs with its input wired, and both Chat Outputs reply non-empty with a clean flow-error report → `core-functionality/templates/templates-run-file-input.spec.ts`

#### 11.5 Execution — knowledge base

- [x] Document Q&A — against a knowledge base the spec creates and ingests a sentinel document into, the Knowledge node's retrieval contains the sentinel, the prompt the Agent receives carries it, and the Agent's run completes with a non-empty reply and a clean flow-error report → `core-functionality/templates/templates-run-knowledge.spec.ts`
- [x] Knowledge Retrieval — against such a knowledge base, Chat Output shows retrieved text containing the sentinel (this template has no LLM) → `core-functionality/templates/templates-run-knowledge.spec.ts`
- [x] Vector Store RAG — the same observable as Document Q&A, through this template's graph → `core-functionality/templates/templates-run-knowledge.spec.ts`

---

### core-functionality/a2a/ — Agent-to-Agent Protocol (1.11.0)

> ⚠️ Every bullet below needs `LANGFLOW_A2A_ENABLED=true` on the instance — the flag is off by default (`lfx/services/settings/groups/mcp.py`), and with it off all three `/api/v1/a2a/*` routes answer `404` and the flow editor's Agent tab only renders "A2A is turned off on this server". Surface map, testability decisions and the full out-of-scope list: `docs/core-functionality/a2a/a2a-coverage-scope.md` (scoping issue #1195, upstream `langflow-ai/langflow#13831`, Jira epic `LE-1588`). Numbering starts at 16 because §12–§15 are already taken; the section sits here, with its area, on purpose.

#### 16.1 A2A Server
- [x] Agent card served for a published flow — `GET /api/v1/a2a/{flow_id}/.well-known/agent-card.json` returns `protocolVersion="0.3.0"`, `url` ending in `/api/v1/a2a/{flow_id}/jsonrpc`, `capabilities.streaming=true`, `defaultInputModes=["application/json"]`, `skills[0].id === flow_id`, `skills[0].tags=["langflow"]` and an `inputSchema` object → `core-functionality/a2a/a2a-server-agent-card.spec.ts`
- [x] Card overrides applied — `a2a_card_overrides` (name / version / description / tags / examples) change exactly those card fields and nothing else → `core-functionality/a2a/a2a-server-agent-card.spec.ts`
- [x] Card gated on publication state — `a2a_enabled=false`, `flow_type=workflow` and an unknown flow id each return `404` (indistinguishable from an unmounted route, by design) → `core-functionality/a2a/a2a-server-agent-card.spec.ts`
- [x] Agent discovery list — `GET /api/v1/a2a/agents` lists the published flow with a `cardUrl` that resolves `200`, omits a `flow_type=workflow` flow and an `agent` flow with `a2a_enabled=false`, and drops the row when the flow is unpublished (owner-scoped, not a cross-user directory) → `core-functionality/a2a/a2a-server-discovery.spec.ts`
- [x] JSON-RPC `message/send` round-trip — a per-run sentinel sent to a Chat Input→Chat Output passthrough comes back in the task's artifact text with state `completed` (no LLM involved) → `core-functionality/a2a/a2a-server-jsonrpc-message-send.spec.ts`
- [x] JSON-RPC error envelopes — an unknown method returns `-32601`, a malformed envelope `-32600`/`-32700`, and `message/send` with no `params` `-32602` (a2a-sdk ≥ 1.3.1) or `-32600` (the image's locked 1.2.1), all over **HTTP 200** (JSON-RPC-level errors are not HTTP errors here) → `core-functionality/a2a/a2a-server-jsonrpc-message-send.spec.ts`
- [x] Multi-turn context continuity — the first `message/send` response carries a server-minted `contextId`; reusing it on a second call returns the same `contextId` with a new task id and lands in the same stored session (`session_id` is the composite `<uuid>:<contextId>` in `GET /api/v1/monitor/messages`, carrying both turns as `User`/`Machine` pairs), while a call without it mints a different one → `core-functionality/a2a/a2a-server-multi-turn-context.spec.ts`
- [x] Task lifecycle — `tasks/get` reads the `message/send` task back with the same `artifactId` and `status.timestamp` (a read-back, not a re-run); an unknown id is `-32001 "Task not found"` and a cancel on a finished task `-32002 "Task cannot be canceled"` with the stored state untouched, both over **HTTP 200**; a task id cancelled through another flow's endpoint is `-32001` (never `-32002`, which would confirm it exists); and a `message/stream` run that waits 10 s in a node (API-key project, so its own code runs) is read `working`, cancelled to `canceled`, its stream ends on `canceled` with no `completed`/artifact frame, and `tasks/get` reads `canceled` (#2196 replaced a 2 MB payload that raced the cancel) → `core-functionality/a2a/a2a-server-tasks-lifecycle.spec.ts`
- [x] Human Input pause and resume over JSON-RPC — a published agent with a Human Input node answers `message/send` with an `input-required` task whose status message is the node's prompt; a reply on the same task (`taskId` + `contextId`) that the node does not offer re-parks it, `Approve` (label) or `reject` (action id) completes it on that branch only (one artifact, one `Machine` row from that branch's Chat Output and none from the other), and a later reply is `-32004`; a second Human Input in series parks the same task again; and a paused task is invisible (`-32001`) to a caller under another principal, in both directions (public ↔ `apikey`), and still completes under its own (LLM-free, measured on `1.14.0.dev35`, #2549) → `core-functionality/a2a/a2a-server-hitl-pause-resume.spec.ts`
- [x] API-key auth gate on the JSON-RPC endpoint — with the flow's project set to `auth_type=apikey`, the card advertises the `x-api-key` scheme in `securitySchemes`, a call with no header returns `401 "API key required"`, a wrong key `401 "Invalid API key"`, and the owner's key `200` + `completed` (the gate `LE-2081` lives behind; auth derives from the **project**, not the flow). The same flow is asserted **before and after** it is moved into the restricted project — one id crossing the boundary, so the `401` cannot be blamed on the flow, the graph, the server flag or the environment → `core-functionality/a2a/a2a-server-auth-apikey.spec.ts`
- [x] Agent tab publish flow — a blank flow shows `Unavailable` with the copy "Add a chat input and output to serve this flow." and cannot publish; adding Chat Input + Chat Output (unwired — the two node types are the gate) enables `agent-publish-switch`; publishing shows status `Live` and the `agent-card-url` that `404`d as a draft now fetches `200`; editing Name and adding a tag then pressing `agent-save` updates `agent-card-name` **and** changes `name` / `skills[0].name` / `skills[0].tags` on the card the API serves. The "Agent updated" toast is **not** asserted — measured transient (<3 s), so the durable pair is the status chip plus the served card → `core-functionality/a2a/a2a-server-agent-tab-publish.spec.ts`
- [~] Agent tab "Try it" panel — a sentinel sent from the panel over the live endpoint appears in `agent-transcript` **twice** (user turn + the agent's echo), the state reaches `completed`, the turn counter reads `1 turn` and a `Reset` control is present → `core-functionality/a2a/a2a-server-agent-tab-try-it.spec.ts`. **Partial:** "View JSON-RPC exchange" is not covered because it is not implemented — `agentTab.viewExchange` appears exactly once per locale bundle in the shipped frontend (the dictionary entry) with zero call sites, and the string is absent from the DOM after a completed turn (measured on `1.12.0.dev14`, #1244); pending an upstream question
- [x] Agent tab "Try it" panel on a restricted (`apikey`) agent — the panel shows `agent-test-apikey`; the owner's key typed there is sent as `x-api-key` on the `jsonrpc` call (`200`) and the sentinel round-trips (2× in `agent-transcript`, `completed`, `1 turn`); with no key `agent-test-send` stays disabled and no request is sent, and an unknown key is sent, answered `401 Invalid API key` and rendered as a `failed` turn carrying that message, with no echo (measured on `1.14.0.dev26`, #2433) → `core-functionality/a2a/a2a-server-agent-tab-try-it-apikey.spec.ts`
- [x] Non-owner cannot publish a flow (OSS) — on OSS a non-owner cannot load another user's flow at all, so a regular user gets `404 "Flow not found"` on read, on the publish `PATCH` (`flow_type: agent` + `a2a_enabled: true`) and on `a2a_card_overrides` for the superuser's flow, and the superuser gets the same `404` for a regular user's flow (no bypass); the flow stays unchanged and unpublished (card `404`, absent from discovery), while the owner's identical `PATCH` → `200` and card `200`, and discovery stays owner-scoped. The `403 "Cannot change a2a_enabled of a flow you do not own."` guards a shared edit and exists only on Enterprise with RBAC, tracked in #2554 (measured on `1.14.0.dev35`, #2553) → `core-functionality/a2a/a2a-server-non-owner-publish.spec.ts`
- [ ] Disabled-server state — all three `/api/v1/a2a/*` routes `404` and the Agent tab renders "A2A is turned off on this server. Set LANGFLOW_A2A_ENABLED=true…" (out of scope by lane decision on #1195: the flag is on in every lane, and an off-lane cannot coexist with it in the same run; revisit only as a dedicated `PW_A2A_OFF=1` lane)
- [x] Push notification config and its webhook guard — on a completed task, `tasks/pushNotificationConfig/set` echoes what it stored (a config with no `id` is stored under the task id), `get` reads it back, `list` returns all of them and `delete` removes exactly one; another flow's endpoint gets `-32001`; and `set` refuses with `-32602` every webhook that resolves to a non-public address, naming the resolved address (loopback in decimal, hex, `::ffff:` and userinfo spellings, `0.0.0.0`, RFC 1918, CGNAT, cloud metadata, IPv6 link-local and ULA, TEST-NET) or a non-http scheme / missing host, storing none of them beside an accepted public webhook (measured on `1.14.0.dev35`, #2551) → `core-functionality/a2a/a2a-server-push-notification-config.spec.ts`
- [ ] Push notification delivery — the server POSTing a task update to a registered webhook (out of reach: proving it needs a receiver with an inspectable inbox, which the self-hosted `go-httpbin` echo endpoint does not provide — `LE-1706`; and every receiver a lane can run has a private address, which the registration guard refuses unless `LANGFLOW_A2A_ALLOW_PRIVATE_WEBHOOKS=true` turns that guard off)
- [ ] JWS-signed agent cards (`LE-1718`) and rate limiting on the public endpoints (`LE-1701`) (out of reach: no URL-observable surface for the signature; driving the global v1 rate limits would make every parallel lane flaky)

#### 16.2 A2A Client
- [x] A2A Agent component, Internal mode — the `mode=Internal` dropdown lists the locally published agent and a run returns a `Response` containing the sentinel the published passthrough flow echoes (no LLM on either side). The node opens in **External**, so the mode tab must be clicked for the picker to exist at all, and the dropdown is **folder-scoped** (`list_a2a_agents_by_flow_folder`), so both flows live in the same project. Asserted through a wired `Chat Output` in the playground, **not** the node's output modal: `output-inspection-response-a2aagent` reads "No Data Available" even after a successful run whose stream carried `outputs.response.message` (measured 3× on `1.12.0.dev18`, candidate product defect recorded in the spec doc) → `core-functionality/a2a/a2a-client-agent-internal.spec.ts`
- [x] A2A Agent component, External mode — pointed at this instance's own card URL, the `agent_card` display renders the card (titled with the target's name, **without** "Requires an API key" while public), a run returns the echoed sentinel, and the target stored it under the A2A server's `<uuid>:<contextId>` session — never the Internal `…:a2a:<id>` one, so the call went over JSON-RPC. The same flow moved into an `auth_type=apikey` project renders **no** card when `agent_url` is re-pointed with no key (an anonymous card request gets 404 since langflow-ai/langflow#16538, #2548; the display does not follow a move on its own), renders the card with "Requires an API key" once the owner's key is in `api_key` and the URL is re-pointed again (the key travels on the card fetch too), and the keyed run still returns a sentinel; `@regression` for `LE-1845` (`NameError: name 'call_a2a_agent' is not defined`). The loopback block recorded here is gone: `_call_external_agent` validates with the connector policy, which lets a literal loopback host through by default (`connector_ssrf_allow_loopback`), and the self-call completes under `LANGFLOW_WORKERS=1` (measured on `1.13.0.dev12`). A failed card fetch is silent — no error, the display is just absent — so the card's presence is the assertion → `core-functionality/a2a/a2a-client-agent-external.spec.ts`
- [x] A2A Agent used as a Tool — an Agent with the `A2AAgent` wired as a tool (`tool_mode`, Internal mode) and *Requires Approval* on pauses on the approval card (`send_to_agent` + the sentinel in its args) with the target flow **not yet run**; Approve resumes the run, the tool call completes (`tool-status-done`), the target stores the sentinel under `…:a2a:<target id>`, and the caller's persisted `send_to_agent` output carries it. `@regression` for `LE-1963` (`self.user_id is None` → "badly formed hexadecimal UUID string" on tool-approval resume), which lives only in Internal mode and does not reproduce on `1.13.0.dev12`. The model's final wording is not asserted — the same model echoed the sentinel on one run and answered "The message has been sent successfully." on the next. LLM-dependent (`tier: "tool-calling"`) — `--workers=1` + `models.json` → `core-functionality/a2a/a2a-client-agent-as-tool.spec.ts`


### core-functionality/evals/ — Evaluations UI (1.14)

> The pages Langflow 1.14's evals ship (`langflow-ai/langflow` #15999, on by default since #16591): the project sidebar's **Evaluations** entry, the Datasets page and the flow toolbar's **Evaluate** stepper (#2565). Every count the pages show is checked against the API the API sections already cover (§ 1.16 datasets, § 1.17 evaluations). Contract and measurements: `docs/core-functionality/evals/evals-ui.md`.

- [x] The Evaluations sidebar entry, the evals pages and the toolbar's Evaluate button follow `feature_flags.evals`: on, the entry opens `/assets/datasets` and the flow shows Evaluate beside Publish; with the config routed to `evals: false`, `/assets/datasets` redirects to `/flows`, the sidebar has no entry and the same flow shows Publish without Evaluate → `core-functionality/evals/evals-ui.spec.ts`
- [x] A dataset created from a bundled example (examples menu) opens on its page showing every row (`<n> items`, `aria-rowcount` n + 1) and the API agrees; Add item saves only once an input is typed, and the new row is counted on the page and stored by the API as the last manual row → `core-functionality/evals/evals-ui.spec.ts`
- [x] The Evaluate stepper (Setup → Scoring → Review) gates Next on a dataset, defaults to Exact match alone, estimates "No model calls" for a keyless flow, and Create and run opens the evaluation on its run, whose page reads "1 of 2 rows passed" / 50% exactly as `GET /api/v1/evaluation-runs/{id}` reports → `core-functionality/evals/evals-ui.spec.ts`

---

## flow-functionality/ — Graph Execution, Drag-and-Drop and JSON

#### 12.1 Create Flow
- [x] Create blank flow → `flow-functionality/create-blank-flow.spec.ts`
- [x] Create flow from template → `flow-functionality/create-flow-from-template.spec.ts`
- [x] Create flow by duplicating an existing one → `flow-functionality/duplicate-flow.spec.ts`
- [x] Create flow via JSON file import → `flow-functionality/export-import-flow.spec.ts`

#### 12.2 View and Edit Flow
- [x] Rename flow via editor header → `flow-functionality/flow-rename-header.spec.ts`
- [x] Rename flow and verify on main page listing → `core-functionality/project-management/edit-flow-name.spec.ts`
- [x] Edit flow name and description → `core-components/edit-name-description-node.spec.ts`
- [x] Flow auto-save on changes → `flow-functionality/auto-save-off.spec.ts`
- [x] Flow settings → `core-functionality/project-management/flowSettings.spec.ts`

#### 12.3 Delete Flow
- [x] Delete individual flow → `ui-ux/actionsMainPage-shard-1.spec.ts`
- [x] Delete multiple flows (bulk actions) → `core-functionality/project-management/bulk-actions.spec.ts`
- [x] Shift-click range select + Ctrl/Cmd-click multi-select on main page → `core-functionality/project-management/bulk-actions.spec.ts`
- [x] Bulk download selected flows → `core-functionality/project-management/bulk-actions.spec.ts`
- [x] Confirm deleted flow does not appear in listing (after bulk delete) → `core-functionality/project-management/bulk-actions.spec.ts`

#### 12.4 Export / Import Flow
- [x] Export flow as JSON → `flow-functionality/export-import-flow.spec.ts`
- [x] Exported JSON contains valid data.nodes structure → `flow-functionality/export-import-flow.spec.ts`
- [x] Import flow via JSON file upload (drag-drop + upload button) → `flow-functionality/export-import-flow.spec.ts`
- [x] Re-importing a live flow's own export through the UI adds a **copy** (`"<name> (1)"`, new id) instead of updating it — the UI import posts `POST /api/v1/flows/` and discards the export's id, unlike `POST /api/v1/flows/upload/`, which upserts → `flow-functionality/export-import-flow.spec.ts` (#1773)
- [x] Import flow with outdated components → `flow-functionality/import-outdated-flow.spec.ts`
- [x] Import invalid JSON — should display error message → `flow-functionality/import-invalid-json.spec.ts`

#### 12.5 Flow Operations
- [x] Lock flow — prevents editing → `flow-functionality/lock-flow.spec.ts`
- [x] Unlock flow — quarantine lifted 2026-09-28 (#2075): the recurrent VM-daily red was the reopened settings switch reading `unchecked` while the backend held `locked: true`, a product regression (next bullet). The round trip now waits out the load-time `custom_component/update` round trips before toggling and asserts a single toggle sticks, no re-click loop → `flow-functionality/flow-lock.spec.ts`
- [x] A lock saved while a node update lands mid-save is kept by the editor (#2075 / [LE-2785](https://datastax.jira.com/browse/LE-2785), **fixed upstream by langflow#15439, first in `1.13.0.dev28`** — `test.fail()` removed 2026-09-30; langflow#14765 made `use-save-flow.ts` adopt a save's response only when no node changed during it, so the committed `locked: true` is never adopted: the reopened modal shows the flow unlocked and the next canvas edit sends `PATCH {locked: false}`, which the backend accepts. The overlap is forced with held responses; 1.11.4, before langflow#14765, keeps the lock) → `flow-functionality/flow-lock.spec.ts`
- [x] Move flow between folders via API — quarantine lifted 2026-08-11 (#932). Under concurrent writes `PATCH /api/v1/flows/{id}` answered **500** (`sqlite3.OperationalError: database is locked` on `UPDATE flow SET folder_id`) and the flow did not move (14/24 at 2 clients, 0/30 serial). **Same root cause as #965** — the daily artifact shows the failing assert is `expect(patchRes.status()).toBe(200)` receiving 500, not a stale `folder_id`. Tracked under [LE-2020](https://datastax.jira.com/browse/LE-2020); `api/v1/flows.py` now wraps its update path in `run_with_lock_retry` and `1.12.0.dev23` measures 32/32 `200` with the association persisted at P=4. The `200` assertion is unchanged → `api/flows/api-folders-crud.spec.ts`
- [x] Publish flow → `flow-functionality/publish-flow.spec.ts`
- [x] Save flow components as template → `core-components/saveComponents.spec.ts`

#### 12.6 Flow Execution
- [x] Run Flow component executes another flow — restored to `@stable` 2026-09-10 (#1787), and the bullet had been over-reporting until then: it read `[x]` with "`@stable` restored 2026-08-11 (#966)" while the spec carried `test.fixme` and no tag from `ecf96d29` onward, which no guard detects (`check:checklist-coverage` enforces spec→bullet, never bullet→spec). Sequence, because it explains the gap: promoted, quarantined for #966, hardened once the upstream `New Flow` dead-click ([LE-2019](https://datastax.jira.com/browse/LE-2019)) was fixed by langflow#14349, then the 2026-08-21 daily hit an `assistant-onboarding-tooltip` overlay and TWO PRs answered it the same day — #1550 hardened the spec against that overlay (`seedAssistantDiscovered` + the upper-right node anchor) and #1553 muted it. #1553 merged second so the mute won, and #1548 — which carried the lift as a deliverable — closed without performing it, leaving the hardening for the mute's own cause unused in the file. Re-validated on `1.13.0.dev8`: 3/3 green with the modifier removed, and 3/3 in the #1784 measurement before that → `flow-functionality/run-flow.spec.ts`
- [x] Run a flow from the canvas — terminal-node run builds the whole graph; all nodes reach build success and output is produced → `flow-functionality/flow-execution-canvas.spec.ts`
- [x] Stop building flow → `flow-functionality/stop-building.spec.ts`
- [x] Execution order respects data dependency — every consumer's build finishes after all of its producers', asserted on the `/build` direct run stream (finish order + received output, not wall-clock timing) → `api/flows/graph-execution-contract.spec.ts`
- [x] Partial failure on the run stream — when one branch of a multi-branch graph raises, the independent branches still build to completion, the failed node is flagged (`valid: false`) and its descendants never build → `api/flows/graph-execution-contract.spec.ts`
- [x] A branch stopped by its producer (`Component.stop()`, the mechanism If-Else uses) never builds and is reported in `inactivated_vertices`, while the sibling branch still builds → `api/flows/graph-execution-contract.spec.ts`
- [x] A failing run's AG-UI stream (`stream_protocol: "agui"`, what the canvas and the Playground send) ends at `RUN_ERROR`: it is sent once, as the last event, carrying the component's error, and no `RUN_FINISHED` follows, even while an independent branch is still building. Regression guard for upstream #16492, which fixed the mid-run `RUN_ERROR` followed by `RUN_FINISHED` that #1896 recorded → `api/flows/graph-execution-contract.spec.ts`
- [!] A graph with a regular-port cycle must not report a node it never built as completed (**declared failing** — `test.fail()` against a live engine defect, #1896; `POST /api/v2/workflows` `mode=sync` answers `completed` and lists a node downstream of the never-run cycle in `outputs`. The result is name-dependent: a pure cycle whose node id matches the `"webhook"/"chat"` start heuristic runs unbounded instead, which is out of scope here because it would hang the worker) → `api/flows/graph-execution-contract.spec.ts`
- [ ] A node whose upstream produced no value (a producer returning `None`) is skipped rather than run with an empty input — measured on `1.13.0.dev14` the consumer instead **runs** and fails with a pydantic `MessageTextInput` error attributed to itself; recorded in #1896 pending an upstream decision, not pinned
- [x] The canvas refuses a connection that would close a cycle through regular ports, and accepts a connection to the same target port from a node outside the cycle → `flow-functionality/graph-execution-canvas.spec.ts`
- [!] Partial failure on the **canvas** — the failed node is flagged (**declared failing** — `test.fail()` against the AG-UI defect, #1896: measured on `1.14.0.dev35`, the run stream ends at `RUN_ERROR` without ever sending the failed node's error state, so no `node_status_icon` renders; injecting that state before `RUN_ERROR` makes the canvas draw `node_status_icon_raiser_error`, so it flips to an unexpected pass the day the backend reports the failed node before the terminal event). Re-scoped on `1.14.0.dev35`: it used to also assert that completed branches show as built, which upstream #16492 rules out by design (`RUN_ERROR` is terminal and every later event is dropped) → `flow-functionality/graph-execution-canvas.spec.ts`
- [x] Playground button disabled with empty flow, and enabled once one Chat Output is on the canvas — the trigger's disabled twin is asserted first, then the Playground dialog is asserted by role and accessible name. Quarantine lifted in #1791: the failure was a stale expectation on `"Langflow Chat"`, the value of an i18n key with zero call sites in the bundle, not the product behaviour the TODO suspected. Quarantine lifted again in #2197: the Chat Output drag was issued while the editor was still read-only (sidebar entries are not draggable while `POST /api/v1/authz/me/permissions` is in flight — langflow#14523), so no node landed and the enabled trigger never rendered; every sidebar drag in the file now waits for `draggable="true"` and verifies the node landed. Quarantine lifted a third time in #2237: the blank flow was never created — a concurrent creation under the same superuser made the backend refuse it (`400 Name must be unique`, its check-then-insert name race), and upstream then leaves the templates modal open over the welcome overlay, which hides the toolbar; both tests now open the blank flow through `openBlankFlowFromModal` (wait for the modal to close, one repair click) → `regression/flow-functionality/generalBugs-shard-3.spec.ts`

#### 12.7 Multi-edit safety (1.13+)

> Upstream langflow#14903 / #15824. The API contract under it is §1.11 (`api/flows/flow-version-precondition.spec.ts`). The banner is raised by the editor's **own** autosave being refused with `409` — there is no polling — so a viewer with no edits of their own adopts a newer version silently instead. On OSS one user cannot open another's flow (`404`), so only the same-user wording is reachable.

- [x] A refused autosave raises the banner (*"A newer version of this flow is available"* / *"Review changes before saving."*) and *Review Version Changes* lists one row per component under *Available changes*: **Added** (new node), **Removed** (deleted node), **Modified** with a move and *"Input Text updated from hello to …"* grouped in one row, a pure move (*"Moved on the canvas."*), and *"Chat Input to Chat Output link added."*, with the viewer's own move under *Your changes* and nothing else listed → `flow-functionality/multi-edit/multi-edit-conflict-review.spec.ts`
- [x] A flow only the viewer edits never shows the banner: every autosave answers `200` across several cycles and a version-history round trip → `flow-functionality/multi-edit/multi-edit-conflict-review.spec.ts`
- [x] Browsing version history is not an edit (guard for upstream's *"stop version history from faking an edit"*): after a history round trip and another session's save, a run adopts the newer version with *"{user} updated this flow… run again"*, shows the new value, raises no banner, and the viewer issued no `PATCH` → `flow-functionality/multi-edit/multi-edit-conflict-review.spec.ts`
- [x] Reloading with no change on the server shows no banner, and the next edit saves with `200` → `flow-functionality/multi-edit/multi-edit-conflict-review.spec.ts`
- [x] The editor never races its own saves: a second edit made while a save is in flight sends nothing until that save answers, then saves with `If-Match` = the token it returned, both `200`, and the server holds the later edit (guards the per-flow save queue, which passes on `1.13.0.dev35` too) → `flow-functionality/multi-edit/multi-edit-autosave-self-race.spec.ts`
- [!] Leaving the flow (account menu → Settings) while a save is in flight saves the last edit — **declared failing** (`test.fail()`), a known defect: `saveBeforeLeaving` calls `saveFlow` outside the save queue, so the leave-time save carries the in-flight save's `If-Match`, is refused `409`, the editor navigates anyway and the last edit survives only as a local draft; also on `1.13.0.dev35`, the `409` #2220 logged (owner #2220, no upstream report yet) → `flow-functionality/multi-edit/multi-edit-autosave-self-race.spec.ts`
- [x] *Update Current Flow* overwrites with `200` and *"Flow updated. The version it replaced is in the history."*: the server holds the viewer's canvas, the history's one entry is *"Replaced by a newer edit"* holding the other session's version, and the banner is gone → `flow-functionality/multi-edit/multi-edit-conflict-exits.spec.ts`
- [x] *Duplicate Flow* forks with `201` and opens `<name> (copy)` holding the viewer's canvas; the original keeps its token and the other version, receives no `PATCH`, and saves normally once reopened (the *"This flow was duplicated…"* notice is unreachable from the UI, see the spec doc) → `flow-functionality/multi-edit/multi-edit-conflict-exits.spec.ts`
- [x] *Load Latest* asks first (*"Load the latest version?"*), archives the viewer's canvas as *"Saved when discarding a conflict"* (`201`), shows the latest version with the server untouched, and restoring that entry from version history brings the viewer's edit back → `flow-functionality/multi-edit/multi-edit-conflict-exits.spec.ts`
- [x] A second save by the other session while the dialog is open refuses *Update* with `409` and *"Someone saved again while you were choosing…"*, refreshes the dialog with the newer change, and keeps that save on the server → `flow-functionality/multi-edit/multi-edit-conflict-exits.spec.ts`
- [x] *Cancel* closes the dialog, keeps the banner and changes nothing on the server → `flow-functionality/multi-edit/multi-edit-conflict-exits.spec.ts`
- [x] When the archive `POST /versions/` fails, *Load Latest* discards nothing: *"Your changes could not be saved to version history, so nothing was discarded."*, the dialog and banner stay, the server is unchanged and the history is empty → `flow-functionality/multi-edit/multi-edit-conflict-exits.spec.ts`
- [x] A component changed on both sides is a conflict: its row asks for a version (*"Action required"*), *Update Current Flow* stays disabled with *"Resolve 1 conflict before updating this flow."*, and *Keep my version* resolves it so the server and canvas hold the viewer's value → `flow-functionality/multi-edit/multi-edit-field-conflict.spec.ts`
- [x] *Keep <name>'s version* saves the other side's value whole, even when the dialog shows it in part (*"Shown in part. Open the component to see the whole value."*) → `flow-functionality/multi-edit/multi-edit-field-conflict.spec.ts`
- [x] Two conflicts resolved opposite ways plus a checked uncontested change save exactly the chosen values; the hint counts down from *"Resolve 2 conflicts…"* → `flow-functionality/multi-edit/multi-edit-field-conflict.spec.ts`
- [x] A run on a stale canvas with an unsaved edit is blocked: the pre-run check raises the banner, a second Run shows *"This flow moved on while you were editing. Review the changes to run it."*, and no `POST /api/v2/workflows` is sent and no `PATCH` succeeds (a refused `409` may go out when the pre-run check outlasts the autosave debounce) → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`
- [x] A run on a stale canvas with no edit adopts the latest version (*"{user} updated this flow… run again to execute it."*) without running, and the next Run executes it: `POST /api/v2/workflows` → `200` and the stored User message carries the other session's text → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`
- [x] A conflict keeps a local draft (`lf_draft_<user>_<flow>`); a reload offers it (*"Unsaved changes from {time}"*), *Restore* puts the work back without saving, raises the conflict again and keeps the draft → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`
- [x] *Discard* removes the draft, keeps the server's version, writes nothing, and a second reload offers nothing → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`
- [x] A hyphenated API key is cleared from the draft: no `localStorage` value holds it, the offer reads *"…secret fields need to be entered again."*, and the restored field is empty → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`
- [!] An alphanumeric API key is cleared from the draft too — **declared failing** (`test.fail()`), a known defect: `removeApiKeys` keeps a key matching `/^[A-Z][A-Z0-9_]*$/i` in plain text (owner #2578, no upstream report yet) → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`
- [x] A flow too large to keep a local copy (> 2 000 000 characters) stores no draft and warns *"This flow is too large to keep a local copy of your unsaved changes…"* on the next edit while the conflict stands → `flow-functionality/multi-edit/multi-edit-run-and-draft.spec.ts`

#### 12.8 Protected flow versions (1.14)

> Upstream #16578. A version something still needs is **retained**: the one an evaluation ran (`"evaluation"`) or an upgrade repair's recovery point (`"admin-upgrade-repair"`). The repair needs database maintenance, so that case is `@destructive`.

- [x] An evaluation run retains its version: `DELETE` is refused `409` with the reason in the detail and the version stays listed; the version history shows *Protected* with the reason in its tooltip and a disabled *Delete* (same tooltip), while a plain snapshot has no badge, an enabled *Delete*, and deletes through the confirmation → `flow-functionality/flow-version-protected.spec.ts`
- [x] (`@destructive`) An upgrade repair's recovery version (`admin-upgrade-repair`) is refused `409` the same way and shows *Protected* with the repair's own reason → `flow-functionality/flow-version-protected.spec.ts`

---

## mcp/ — Model Context Protocol

> ⚠️ Tests that execute agents via MCP must use `SimpleAgentTemplatePage` and `models.json`.
> See `CLAUDE.md` in this folder for the complete guide.

### mcp/client/ — Tool and Context Consumption

#### 13.1 MCP Client
- [x] Configure connection with external MCP server (stdio or HTTP) → `mcp/client/mcp-client-regression.spec.ts`
- [x] List available tools via MCP protocol → `mcp/client/mcp-client-regression.spec.ts`
- [x] Execute MCP server tool and receive result in flow → `mcp/client/mcp-client-regression.spec.ts`
- [x] MCP server connection error — unreachable server produces empty tool dropdown → `mcp/client/mcp-client-regression.spec.ts`
- [x] Configure connection via HTTP form tab → `mcp/client/mcp-client-regression.spec.ts`
- [x] `configureMcpServer` helper registers an MCP server via the HTTP form → `core-components/configure-mcp-and-custom-component.spec.ts`
- [x] Execute numeric tool with inputs and verify result → `mcp/client/mcp-client-regression.spec.ts`
- [x] Duplicate MCP server registration returns 409 Conflict → `mcp/client/mcp-server-registration-status-codes.spec.ts`
- [x] Deleting a non-existent MCP server returns 404 Not Found → `mcp/client/mcp-server-registration-status-codes.spec.ts`
- [x] Reading a non-existent MCP server returns 404 Not Found (was 200 `null` before Nightly 1.13.0.dev21, #1406) → `mcp/client/mcp-server-registration-status-codes.spec.ts`
- [x] Patching a non-existent MCP server returns 404 and creates nothing (upserted a ghost server before Nightly 1.13.0.dev21, #1406) → `mcp/client/mcp-server-registration-status-codes.spec.ts`
- [x] Agent uses MCPTools as tool and calls echo via MCP → `mcp/client/mcp-client-agent.spec.ts` (**`@stable` auto-removed again 2026-11-23 (daily of 2026-11-20) and restored by #2541**: the `[anthropic/claude-haiku-4-5]` variant was refused every `echo` call because the prompt was sent before the autosave stored the MCP toolset, and `validate_tool_call` authorizes against the stored flow; the spec now waits for the stored flow first. Earlier: **`@stable` restored 2026-09-24 (#963)**, the deliverable of the issue that owned the removal. It was auto-removed 2026-07-27 when the `[google/gemini-2.5-flash]` variant hard-failed 3/3 with `"Message empty."`. **That signature does not reproduce: 0 occurrences in 17 runs on `1.13.0.dev22`**, including 7 on the named model with the Google API probed healthy either side. The restore rests on the models CI can actually resolve — `gpt-4o-mini` **10/10** and `gemini-3.5-flash` **8/8** clean, plus the Wave 8 measurement's 3/3 each on `1.13.0.dev7`. Two residuals recorded rather than buried: `gemini-2.5-flash` itself measures **4/7** with zero `429` markers — a real flake whose shape is the *opposite* of this issue's (the turn never completes inside 120 s, where `"Message empty."` is a turn that completes and renders empty) — and it is unreachable from CI, whose key gets *"no longer available to new users"*; and the file then carried `test.describe.configure({ mode: "serial" })` (since removed, #1690), which is what hid the google variant behind a failing openai one for three dailies (#963 §6) and is what the area guide tells new specs not to do)
- [x] Gemini × MCP tool-calling regression — agent invokes the echo MCP tool (regression for fixed upstream #440); `@stable` restored under #2176 once its Langflow defect was fixed upstream (LE-2919, langflow-ai/langflow#15650 in `1.13.0.dev37`: `lfx` dropped plain-string items of a mixed list content, so the persisted reply could stop at `"Echo: hello m"`). A failure still names the #2176 signature. Since #2576 the prompt is sent only after the MCP toolset is in the stored flow (the #2541 autosave race; before, the test passed because Gemini retried past the refused calls). Quarantined and restored under #2617: Google's content filter cut the answer at `"Echo: hello m"` (`finish_reason: PROHIBITED_CONTENT`), so the payload is now `hello world` and a failure names a content-filter stop → `mcp/client/mcp-client-agent-gemini-tool-regression.spec.ts`
- [ ] List available resources via MCP protocol (client not-implementable on 1.11.x — MCPTools component and v2 client API expose tools only; server-side resources covered in §14.1 → `mcp/server/mcp-server-resources.spec.ts`)
- [ ] Consume resource URI and inject content into flow (client not-implementable on 1.11.x — no client resource surface; server-side read covered in §14.1 → `mcp/server/mcp-server-resources.spec.ts`)

---

### mcp/server/ — Resource and Tool Provider

#### 14.1 MCP Server
- [x] MCP Server tab in flow → `mcp/server/mcp-server-tab.spec.ts`
- [x] Add MCP server via modal → `mcp/server/mcp-server-tab.spec.ts`
- [x] Starter project with MCP → `mcp/server/mcp-server-starter-projects.spec.ts`
- [x] Flow exposed as MCP server — verify generated endpoint, and that the transport takes an API key: the same `initialize` with no credential is refused `401` by the project's API-key gate (#1522; `403` before #2412, when the spec used the default project) → `mcp/server/mcp-server-protocol.spec.ts`
- [x] Execute MCP server tool via MCP protocol → `mcp/server/mcp-server-protocol.spec.ts`
- [x] A flow created MCP-enabled is exposed end to end, in a project of its own — the project's tool listing names exactly that flow, the MCP Server tab shows exactly its `tool_<action name>` badge, the JSON config advertises that project's `mcp/project/<id>/streamable` URL, and that endpoint answers a JSON-RPC `initialize` with `200` when carrying an `x-api-key`. Not in the shared default project: the tab renders at most 20 badges and lists in insertion order, so a new flow behind 20 others was never shown (#2198) → `mcp/server/mcp-server-regression.spec.ts`
- [x] Register an external MCP server through the stdio form — `command` + `args` resolves the server's real tools into the MCPTools node → `mcp/server/mcp-server.spec.ts`
- [x] Add-server modal fields persist across save → reopen-for-edit — stdio (name, command, 4 args, 2 env pairs) and HTTP/SSE (name, URL, 2 headers, 2 env pairs); structural fields and env/header keys read back verbatim, every env/header value as the mask `********` (langflow#15529, #2215) → `mcp/server/mcp-server.spec.ts`
- [x] Tool list refreshes when a registered server is edited to run a different package → `mcp/server/mcp-server.spec.ts`
- [x] The MCPTools node's own Add MCP Server modal binds the node to the server it creates — asserted with no re-selection, the modal opened from the node's server-list dialog and never from the sidebar's same-text button (#1447) → `mcp/server/mcp-server.spec.ts`
- [x] stdio `command` must be a single executable — a command with an embedded argument is refused and the same registration split into `command` + `args` is accepted (upstream hardening `#14073`; #1091) → `mcp/server/mcp-server.spec.ts`
- [x] The project's own Streamable HTTP endpoint registers as an MCP server and exposes its flows as tools → `mcp/server/mcp-server.spec.ts`
- [-] Resource exposed by server is accessible via URI — the files of a project's MCP-exposed (`mcp_enabled`) flows are exposed as MCP resources, and since langflow-ai/langflow#16127 (`1.14.0.dev23` / `1.13.2rc0`) an unexposed flow's files are neither listed nor served (asserted, version-gated, #2426): `resources/list` is `@stable`; `resources/read` is a non-stable guard — held back by **LE-2012** on 1.12.x (`AttributeError: 'str' object has no attribute 'hex'`), passes on `1.14.0.dev25`, promotion not yet taken → `mcp/server/mcp-server-resources.spec.ts`
- [~] Install this project into an MCP client — `GET /{project_id}/installed` reports the current state and the auto-install list reflects it → `mcp/server/mcp-server-install.spec.ts`. **Partial:** `POST /{project_id}/install` is not exercised — it rewrites the real MCP client configuration of whatever machine runs Langflow (a local pip instance means the developer's own `~/.cursor/mcp.json`), and it refuses any non-loopback caller, which every containerised lane is. Needs a disposable lane that calls from inside the container
- [x] `GET /{project_id}/composer-url` returns a URL that resolves — asserted by an MCP handshake against the URL the copy control actually yields — and that URL is rooted at the origin the user is browsing and shares the API's path → `mcp/server/mcp-server-install.spec.ts`
- [x] Per-project MCP configuration — `GET`/`PATCH /{project_id}` selects which flows are exposed as tools, and a de-selected flow both disappears from `tools/list` and is refused by `tools/call` over the protocol (#1408, fixed upstream by langflow#14522) → `mcp/server/mcp-server-project-config.spec.ts`
- [x] Every tool name `tools/list` publishes is accepted by `tools/call` and runs the flow it was published for — an action name over 30 characters (published truncated), a long flow name used as the action name (the MCP Server tab default), and two flows sharing one action name (`<name>` / `<name>_1`, each reaching its own flow). Fails on `1.12.2` with "Flow with name '…' not found"; fixed upstream by langflow#15179 (#1411, LE-2657) → `mcp/server/mcp-server-tool-naming.spec.ts`
- [x] A registered server is read back individually via `GET /servers/{name}` with the same fields it was created with, and `PATCH /servers/{name}` updates them — merging per top-level key and refusing to rename (#1397); env values read back masked on `GET`/`POST`/`PATCH`, and a mask for a key with no stored value is refused with 422 (langflow#15529, #2215) → `mcp/server/mcp-server.spec.ts`
- [x] An untouched edit of a registered MCP server keeps its stored credential — the edit modal shows the header as `********`, saving it unchanged still lets Langflow authenticate to its own MCP transport with the stored `x-api-key`, and the same server with a wrong key is refused (langflow#15529, #2215) → `mcp/server/mcp-server.spec.ts`
- [ ] Prompt exposed by server returns correct template (no product surface on 1.11.x — MCP server `prompts/list` returns `[]`; #829)

---

## ui-ux/ — Visual Interface, Canvas and Design System

#### 15.1 Component Sidebar
- [x] Search component by name — matching component listed AND non-matching one hidden, case-insensitive → `ui-ux/sidebar-search-and-filter.spec.ts`
- [~] Hover over component shows tooltip/preview — **no product surface on 1.12.0.dev6**: hovering a sidebar card renders zero `[role="tooltip"]` elements, zero Radix poppers, no `title` and no `aria-describedby`; the only hover affordance is the `+` button, already covered by `core-components/componentHoverAdd.spec.ts` (#937)
- [x] Keyboard search (keyboard shortcut) — `/` focuses the search, Tab reaches a result, Space/Enter add that exact component → `ui-ux/keyboardComponentSearch.spec.ts`
- [x] Filter components by category — disclosure collapse/expand and non-matching categories removed while filtering → `ui-ux/sidebar-search-and-filter.spec.ts`
- [x] A component whose icon cannot be loaded still renders with the icon fallback (`icon-placeholder`) instead of a pending loader — its sidebar entry keeps its name, its node renders when added, and the other entries keep their icons → `ui-ux/general-bugs-icons-fallback.spec.ts`
- [~] Sidebar shows correct provider count — **no count surface on 1.12.0.dev6**: the sidebar renders no numeric badge or count text anywhere (the count lives on Settings → Model Providers, §7). What exists is grouping under `disclosure-bundles-<provider>`, covered by `ui-ux/sidebar-search-and-filter.spec.ts` (#937)
- [x] Bundles navigation replaces the Components tree with the vendor-integration tree — clicking `sidebar-nav-bundles` renders the `Bundles` group label and a disclosure per installed vendor bundle, while the `Components` group label goes away → `ui-ux/integration-side-bar.spec.ts` (**promoted from the Wave 9 T2 backlog, #1912.** It measured `0/3 green` for one reason: it asserted `Notion` and `AssemblyAI` by name, and neither is on the tested image — both are `lfx-bundles-shim` families and the Bundles view renders 17 other disclosures instead. The navigation itself always worked. The replacement names — `openai`, `anthropic`, `google` — are lane-guaranteed rather than arbitrary: all three ship as their own installed distributions and the daily rotates its provider across exactly these three (#1185), so a packaging change that removed one would break far more than this spec. That this is still a name assert is recorded in the doc rather than glossed; deriving the expectation from `GET /api/v1/all` was rejected there because it would assert the catalog against itself)

#### 15.2 Add Components to Canvas
- [x] Drag component from sidebar to canvas — node lands at the drop position → `ui-ux/sidebar-add-component.spec.ts`
- [x] Double-click in sidebar adds component to canvas → `ui-ux/sidebar-add-component.spec.ts`
- [x] Hover + click "+" button adds component to canvas → `core-components/componentHoverAdd.spec.ts`
- [x] Added component appears with default settings — every field value compared against the `GET /api/v1/all` catalog template → `ui-ux/sidebar-add-component.spec.ts`

#### 15.3 Component Connections
- [x] Connect two compatible components — clicking the Chat Input source handle then the Chat Output target handle creates exactly one edge, persisted to `data.edges`; repeating the pair does not duplicate it → `flow-functionality/canvas-connect-components.spec.ts`
- [x] Prevent connection between incompatible types — a DataFrame output (Split Text `chunks`) into a Message input (Chat Output) creates no edge, while the Message→Message pair in the same test does (positive control); target-to-target is separately covered as invalid topology → `flow-functionality/canvas-connect-components.spec.ts`
- [x] Delete edge/connection — right-clicking the edge context menu and choosing the destructive item removes the edge from the canvas and from `data.edges` → `flow-functionality/canvas-edge-reconnect.spec.ts`
- [x] Filter edges by data type — clicking an input handle filters the sidebar to compatible sources (`url` → string sources, `headers` → Data sources), and the legacy/beta toggles expand that set → `ui-ux/filterSidebar.spec.ts`
- [x] Reconnect existing edge — after deleting it, clicking the same two handles restores exactly one edge in the canvas and in the flow → `flow-functionality/canvas-edge-reconnect.spec.ts`

#### 15.4 Node Manipulation
- [x] Delete component from canvas via Backspace key → `core-components/componentDelete.spec.ts`
- [x] Delete component from canvas via node options (...) menu → `core-components/componentDelete.spec.ts`
- [x] Copy and paste ChatOutput component (Ctrl+C / Ctrl+V) → `flow-functionality/canvas-copy-paste.spec.ts`
- [x] Copy and paste Prompt Template (component with dynamic ports) (Ctrl+C / Ctrl+V) → `flow-functionality/canvas-copy-paste.spec.ts`
- [x] Canvas keyboard shortcuts — Duplicate/Delete/Copy/Paste/Cut/Undo/Redo each act on the selected node, with the selection re-gated before every keypress → `ui-ux/langflowShortcuts.spec.ts`
- [x] Keystrokes typed in a selected node's own text field stay in the field — Ctrl/Cmd+A, Ctrl/Cmd+C and Backspace clear it, Ctrl/Cmd+V restores it, and the canvas still holds that one node (the node copy/paste/delete shortcuts do not fire) → `flow-functionality/generalBugs-shard-7.spec.ts`
- [x] Minimize component on canvas — the options menu collapses the node (every handle gains `no-show`, height shrinks) and persists `data.showNode = false`; the item swaps to Expand, which restores both; four further minimize/expand cycles keep both states correct and the persisted `showNode` in step (#1290) → `ui-ux/minimize.spec.ts`
- [x] Move component within canvas — dragging a node by its title moves it on canvas and the new coordinates reach the backend (`GET /api/v1/flows/{id}` `position` matches the rendered transform) → `flow-functionality/canvas-move-node.spec.ts`
- [x] Pan the canvas by dragging the empty pane — a left-button drag from a point `elementFromPoint` confirms is `.react-flow__pane` moves the viewport `translate` by exactly the cursor delta while `scale` stays byte-identical, and the same drag with Shift held (the marquee gesture) moves nothing (negative control) → `flow-functionality/canvas-pan-drag.spec.ts`
- [x] Select multiple components via box selection — a Shift+drag marquee enclosing two separated nodes takes `.react-flow__node.selected` from 0 to 2, while a marquee drawn away from them selects nothing (negative control) → `flow-functionality/canvas-multiselect.spec.ts`
- [x] Delete multiple selected components (marquee box selection) → `core-components/componentDelete.spec.ts`, `flow-functionality/canvas-multiselect.spec.ts`
- [x] Deselect node by clicking on empty canvas area — clicking `.react-flow__pane` clears a selection asserted present first → `flow-functionality/canvas-deselect-node.spec.ts`
- [x] Deselect node via Escape → `flow-functionality/canvas-deselect-node.spec.ts`

#### 15.5 Canvas Zoom and Navigation
- [x] Zoom in / Zoom out → `ui-ux/canvas-zoom-navigation.spec.ts`
- [x] Fit View centers nodes → `ui-ux/canvas-zoom-navigation.spec.ts`
- [x] Fit View button in toolbar → `ui-ux/canvas-zoom-navigation.spec.ts`
- [x] Scroll to navigate canvas — on 1.12 the wheel zooms anchored at the pointer (no scroll-to-pan surface) → `ui-ux/canvas-zoom-navigation.spec.ts`
- [~] Minimap — feature flag-gated

#### 15.6 Grouping
- [x] Create component group → `core-components/nested-grouping-regression.spec.ts`
- [x] Ungroup components → `core-components/nested-grouping-regression.spec.ts`
- [x] Expand/collapse group → `core-components/nested-grouping-regression.spec.ts`

#### 15.7 Freeze and State
- [x] Freeze component — a frozen component serves its cached output instead of recomputing → `flow-functionality/freeze-and-state.spec.ts`
- [x] Freeze path — freezing a component also freezes every component upstream of it → `flow-functionality/freeze-and-state.spec.ts`
- [x] Unfreeze component — releases the whole path and the component recomputes → `flow-functionality/freeze-and-state.spec.ts`

#### 15.8 Sticky Notes
- [x] Add sticky note — the `canvas-add-note-button` canvas control places a note at the default 280×140 and the flow gains a node with `type: "noteNode"` → `ui-ux/sticky-notes.spec.ts`
- [x] Edit sticky note text → `ui-ux/edit-sticky-note-text.spec.ts`
- [x] Change sticky note color — the picker offers all seven presets; choosing rose repaints the note (`--note-rose` inline style) and persists `template.backgroundColor: "rose"` → `ui-ux/sticky-notes.spec.ts`
- [x] Resize sticky note — dragging the bottom-right resize handle grows the note past 280×140 and the new dimensions persist to the node's `width`/`height` → `ui-ux/sticky-notes.spec.ts`
- [x] Delete sticky note — removed via the options menu and via Backspace, gone from the canvas and from the persisted flow; deleting one of two leaves exactly one → `flow-functionality/canvas-sticky-note-delete.spec.ts`

#### 15.9 Right-Click and Menus
- [~] Context menu via right-click on canvas — **no product surface on 1.12.0.dev8**: a right-click on `.react-flow__pane` dispatches a `contextmenu` event that reaches `document` with `defaultPrevented === false` (so the browser's native menu is what opens) and renders zero `[role="menu"]` / `[role="listbox"]` / Radix popper elements, with or without a node selected — Langflow does not wire ReactFlow's `onPaneContextMenu`. That absence is now guarded negatively (the pane right-click dismisses an open node menu, opens nothing, and leaves the selection intact) → `ui-ux/right-click-dropdown.spec.ts`. Edge menus (`edge-context-menu-trigger`) are a left-click affordance and belong to §15.3 (#945, #1027)
- [x] Context menu via right-click on component — one right-click selects the node AND opens its options menu with the exact ordered item contract (Save/Duplicate/Copy/Docs/Minimize/Freeze/Download/Delete), Escape closes it, and choosing Duplicate from that menu adds the node → `ui-ux/right-click-dropdown.spec.ts`
- [x] Main menu actions — the header account menu lists all nine `menu_*_button` items, its version row matches `GET /api/v1/version`, the four external items carry their documented `href`/`target=_blank`, Escape closes it, and the Settings item routes to `/settings` → `ui-ux/main-menu-actions.spec.ts`

#### 15.10 Settings and UI Configuration
- [x] Access Settings page — profile menu opens Settings, the sidebar lists General/Model Providers/Shortcuts/Messages, and each section renders its own content (General shows the Language + Profile Picture groups) → `ui-ux/settings-navigation.spec.ts`, `ui-ux/settings-general-section.spec.ts`
- [x] Message history settings — Settings → Messages grid keeps the 11-column contract, renders messages oldest-first (1.12 `get_messages` defaults to `order=ASC`) and the sender "Equals User" filter narrows/restores the row set → `ui-ux/settings-message-history.spec.ts`
- [x] Change appearance/theme settings — dark/light toggle updates #body.dark class → `ui-ux/settings-theme-toggle.spec.ts`
- [x] Keyboard shortcuts work in editor — Duplicate/Delete/Copy/Paste/Cut/Undo/Redo each act on the selected node (node count asserted after every keypress) → `ui-ux/langflowShortcuts.spec.ts`
- [x] Output Inspection shortcut (`o`) opens the output dialog of the SELECTED built node — `<node id>-message-output-modal`, showing the value the run produced — both for a node whose output feeds an edge (Chat Input) and for one with no outgoing edge (Chat Output), and opens nothing with no node selected → `core-functionality/llm-agents/chatInputOutputUser-shard-1.spec.ts`
- [~] All documented shortcuts work — all 27 `defaultShortcuts` rows are listed with a non-empty key binding in Settings → Shortcuts (`ui-ux/settings-navigation.spec.ts`), and 8 of them are exercised on canvas — 7 in `ui-ux/langflowShortcuts.spec.ts` and Output Inspection in `core-functionality/llm-agents/chatInputOutputUser-shard-1.spec.ts` — plus 1 rebound end-to-end (`ui-ux/settings-shortcuts-edit.spec.ts`); the remaining 19 (API, Docs, Download, Play, Group, Minimize, Freeze, Save, Code, Update, Controls, sidebar search, …) are not exercised yet
- [x] Edit a keyboard shortcut (Duplicate → `Ctrl/Cmd+Alt+U`) persists to the table and the new combination triggers the action on canvas → `ui-ux/settings-shortcuts-edit.spec.ts`
- [x] API Keys table renders `created_at`/`expires_at` in the viewer's local timezone (UTC→local), shows "Never" for unused keys and ∞ for no-expiry keys (PR #13471) → `ui-ux/api-keys-timezone-display.spec.ts`
- [x] Create a Langflow API key from Settings → Langflow API Keys — the key shown is the key the create returned, Copy puts it on the clipboard verbatim, and the key is listed by name (#1909) → `ui-ux/userSettings.spec.ts`
- [x] Settings → Shortcuts lists every documented shortcut by name — the 27 of the 1.13 catalog, as a superset, so a shortcut added upstream does not fail it and one removed or renamed does (#1909) → `ui-ux/userSettings.spec.ts`
- [x] The Settings back button returns to the flow the user came from — Settings sub-navigation replaces the history entry, so `navigate(-1)` leaves Settings instead of stepping to the previous section (#1909) → `ui-ux/userSettings.spec.ts`

---

## security/ — Input Validation, SSRF and Secret Exposure

> **New area (2026-08-06).** Opened by the risk analysis in `docs/coverage-heatmap/`, which
> ranked it **1st by residual risk (15.0)** — not because the danger is the highest, but
> because it had **no checklist entry at all** and was therefore invisible to every coverage
> count, including the 76 % headline.
>
> **Scope boundary — this section does not cover authentication or authorization.** Those
> are already covered and counted elsewhere: `api/flows/` (401/403 across flow endpoints,
> API-key expiry) and `core-functionality/auth/` (session expiry, admin password). Every
> bullet here is a surface with **no existing coverage**, each traceable to an upstream
> defect.

#### 17.1 URL Validation and SSRF

- [x] A component that fetches a URL (API Request) rejects a loopback address when it is not
      in `LANGFLOW_SSRF_ALLOWED_HOSTS`, and accepts an address that is — the round trip of the
      guard, not just the rejection (upstream regression: `ensure_url` ignoring the allow-list
      for loopback, `langflow-ai/langflow#14264`). The *accepted* half is asserted on a private
      address rather than on loopback: allow-listing `127.0.0.1` on the shared instance would
      disarm `core-functionality/llm-agents/agent-tool-error-handling.spec.ts`, whose error
      generator is an SSRF-blocked loopback fetch → security/ssrf-url-validation.spec.ts
- [x] A private RFC-1918 address is rejected by the same guard unless allow-listed — asserted
      through the cloud-metadata address (`169.254.169.254`), the blocked-range address no lane
      allow-lists, since all three RFC-1918 ranges are allow-listed on every lane
      → security/ssrf-url-validation.spec.ts
- [x] The rejection surfaces to the user as an error in the UI, not as a silent empty result
      → security/ssrf-url-validation.spec.ts
- [x] `LANGFLOW_SSRF_ALLOWED_HOSTS` with a CIDR entry admits the whole range
      (the mechanism `.github/actions/resolve-echo-endpoint` already depends on, previously
      asserted nowhere) → security/ssrf-url-validation.spec.ts

#### 17.2 Code Execution Endpoints

- [x] `POST /api/v1/validate/code` rejects a payload crafted to execute on validation
      (**recurring upstream defect — reported in 2023 as #696 and again in 2026 as #13336,
      three years apart on the same endpoint**, which is the strongest recurrence signal in
      the whole bug corpus). "Rejects" means *refuses to execute*: a fixed instance answers
      `200` with empty error lists, so the assertion is the absence of the side effect, never
      a status code → security/code-execution-endpoints.spec.ts
- [x] The custom-component endpoint rejects the same class of payload
      (`langflow-ai/langflow#7900` — the boundary restored there is authentication; the
      authenticated build still executes posted code by design)
      → security/code-execution-endpoints.spec.ts
- [x] A rejected payload leaves no partial component created
      → security/code-execution-endpoints.spec.ts

#### 17.3 Secret Exposure

- [x] A flow run using a Credential-type global variable does **not** render the secret value
      in the trace detail (`langflow-ai/langflow#7313` — TracingService exposing secrets)
      → security/credential-secret-exposure.spec.ts
- [x] The same secret is absent from the exported flow JSON
      → security/credential-secret-exposure.spec.ts
- [x] The exported flow keeps each credential field bound to its variable name, so an
      import can re-resolve it (upstream regression LE-2649 / #1546, fixed by
      langflow#15143 in `1.13.0.dev21`; the `test.fail()` declaration was lifted by #2008)
      → security/credential-secret-exposure.spec.ts
- [x] The same secret is absent from the API response of a run
      → security/credential-secret-exposure.spec.ts

#### 17.4 Tweaks Injection

- [x] Tweak values passed to `POST /api/v1/run/{id}` cannot reach template fields as
      executable input (`langflow-ai/langflow#9319`, `#8672`)
      → security/tweaks-injection.spec.ts
- [x] The floor holds on `POST /api/v2/workflows` `mode=stream` — a `global_imports` and a
      `python_code` tweak on a code-execution node are refused, and the refusal is **named**: since
      `1.14.0.dev32` (#2504, upstream `#16466`) it arrives **before** any stream is committed, as
      `422` with `code: TWEAKS_REFUSED` and `fields` naming the key — the shape `POST /api/v1/run`
      returns — and only that shape is accepted. A benign tweak on the same surface still answers
      `200` with an event stream and takes effect. Since that build the refusal comes from a
      pre-flight on the payload, so this bullet no longer exercises the **graph-path** enforcement
      `langflow-ai/langflow#14538` added; the `mode=background` bullet below is now the one that does
      → security/tweaks-graph-path-floor.spec.ts
- [x] The floor holds on the **graph run path** on `mode=background` — the same two protected
      tweaks are refused and **named** in the job's events (`GET /api/v2/workflows/{job_id}/events`,
      an `event: "error"` frame carrying `TweakRefusedError` and the refused key), and a benign
      tweak still applies. Since `1.14.0.dev32` this is the only test reaching the graph-path
      enforcement `langflow-ai/langflow#14538` added, the path it says previously accepted tweaks
      the sync mode refused
      → security/tweaks-graph-path-floor.spec.ts
- [x] `mode=sync` refuses a protected tweak **without ever answering 2xx**, and the refused request
      leaves the flow still running the author's code. Asserted shape-agnostically on purpose: the
      status body is a generic `500` on `1.12.0.dev37` and still on `dev38`, where `POST /api/v1/run`
      returns `422 TWEAKS_REFUSED` naming the field, and that same `422` on `1.14.0.dev32` (#2504,
      a pre-flight upstream `#16466` added); the property pinned here holds under both, while
      still catching the failure that matters — a refusal answering `200` because the tweak took
      effect or was dropped and the run proceeded anyway. The shape difference is recorded in the
      spec doc → security/tweaks-graph-path-floor.spec.ts

#### 17.5 Model-Provider Base URLs — the connector SSRF seam (1.12)

> A provider component's base-URL field is tenant-editable **and** credential-bearing: the SDK performs a server-side request to whatever host it names, carrying the operator's stored provider credential — `lfx/base/models/provider_ssrf.py` calls it "both an SSRF primitive and a credential-exfiltration primitive". Upstream `langflow-ai/langflow#14640` created that module as the **single seam** where those components apply the policy; `#14704` followed two days later to close the call sites the first pass missed. Distinct from § 17.1, which covers an ordinary connector on a laxer policy: provider URLs block literal loopback even though `connector_ssrf_allow_loopback` ships `true`. Spec doc: `docs/security/model-provider-base-url-ssrf.md`.

- [x] A loopback provider base URL is refused, and the message names **every** address the name resolves to (`::1` *and* `127.0.0.1`) plus the `LANGFLOW_SSRF_ALLOWED_HOSTS` escape hatch — both legs, because a message naming only one means the other went unchecked, and `localhost` resolving to `::1` first is the common case → `security/model-provider-base-url-ssrf.spec.ts`
- [x] The cloud-metadata address `169.254.169.254` is refused, with the address named → `security/model-provider-base-url-ssrf.spec.ts`
- [x] A non-`http(s)` scheme is refused naming the scheme (`'file'`) — a different validator branch from the two above, which resolve a host, so a regression could close one and leave the other open → `security/model-provider-base-url-ssrf.spec.ts`
- [x] The **Anthropic** component refuses the same three values through its differently-named field (`base_url` vs OpenAI's `openai_api_base`) — the asymmetry `#14704` existed for, and the reason a one-component spec would have passed the regression it was written for → `security/model-provider-base-url-ssrf.spec.ts`
- [x] An allow-listed RFC-1918 base URL is **admitted** through the seam: no `SSRF Protection` in the body and a real `404` from the private echo service. The non-vacuity control — without it every refusal above is equally consistent with "the policy blocks every non-default URL". `test.skip`-gated with a stated reason when `ECHO_BASE_URL` is unset or resolves to a host Langflow does not block by default → `security/model-provider-base-url-ssrf.spec.ts`
- [x] An empty base URL **and** the provider's own canonical endpoint both **skip** the policy on both components, failing instead with the provider's own refusal of a deliberately invalid key (`Incorrect API key provided` / `API key is invalid`) — the `_is_provider_default` branch, and the control that survives an unset `ECHO_BASE_URL`. Asserted on the provider's words rather than a bare `401`, so the absence of the SSRF marker means *skipped* rather than *died earlier* → `security/model-provider-base-url-ssrf.spec.ts`
- [ ] DNS rebinding through a provider base URL — `provider_httpx_clients` returns DNS-**pinned** clients precisely so the connection cannot drift from the validated IP; proving the pin needs a DNS server that answers differently on the second lookup
- [ ] A credential forwarded to an attacker-controlled **public** endpoint — the SSRF policy blocks internal destinations only and "cannot decide whether an arbitrary *public* host is a legitimate OpenAI-compatible provider". Upstream has since added the separate control: `ensure_credential_endpoint_allowed` refuses to send a credential from the **server environment** to a non-default endpoint unless `LANGFLOW_PROVIDER_CREDENTIAL_ALLOWED_HOSTS` names it (langflow-ai/langflow#15211, #15587, #16537, #16565). Observing it needs a provider credential in the Langflow process environment, which no lane sets (#2561)
- [x] The watsonx components (`IBM watsonx.ai · base_url`, `IBM watsonx.ai Embeddings · url`) apply the **strict** provider policy: loopback (naming `::1` and `127.0.0.1`), the metadata address and a `file:` URL are all refused — they went through `provider_ssrf` in langflow-ai/langflow#15587, after `1.12.0.dev38` recorded them as outside the seam → security/ollama-watsonx-base-url-ssrf.spec.ts
- [x] The Ollama fields (`Ollama · base_url`, `Ollama Embeddings · base_url`, the Language Model's `ollama_base_url`) refuse the metadata address and a `file:` URL — the connector policy, through DNS-pinned clients (langflow-ai/langflow#14348, #14248) → security/ollama-watsonx-base-url-ssrf.spec.ts
- [x] The Ollama chat fields **admit loopback**, where Ollama runs by default: no `SSRF Protection`, and the client attempts the connection (`All connection attempts failed` on `localhost:9`) → security/ollama-watsonx-base-url-ssrf.spec.ts
- [x] The Language Model's `base_url_ibm_watsonx` applies the **connector** policy, not the strict one the watsonx components apply: metadata and `file:` refused, loopback admitted to the SDK (`validation error for ChatWatsonx`). An operator-provisioned credential still cannot follow it to a non-default endpoint (#16565); a change on either side fails naming itself → security/ollama-watsonx-base-url-ssrf.spec.ts
- [x] An allow-listed private address is admitted on every field that connects — the echo service's own `404` for Ollama, the SDK's own validation for watsonx — the control that makes the refusals mean "this address is blocked" (`test.skip`-gated on a private `ECHO_BASE_URL`, like both siblings) → security/ollama-watsonx-base-url-ssrf.spec.ts

#### 17.6 Credential Secrets Across Graph Edges (1.12)

> `langflow-ai/langflow#14216` (merged 2026-07-22): `Component._get_output_result()` sanitized its return value **in place** before storing it in `Output.value`, and `ComponentVertex._get_result()` prefers that cache for connected **edges** — so a downstream component received the literal mask instead of the real value. Masking in `_build_results()` alone was rejected upstream because downstream would then get the real value without knowing it came from a secret input, so the fix carries runtime-only secret metadata across the edge. **Either half asserted alone is worthless**: masking alone *passes on the defect* (before the fix the value had already been destroyed, so "the secret does not appear" was more true, not less), and delivery alone passes on a build that masks nothing. Distinct from § 17.3, whose flow is deliberately independent **root** nodes with no edges. Spec doc: `docs/security/credential-secret-across-edges.md`.

- [x] The edge delivers the **real** value: a downstream reports `received_len=<len(sentinel)>` and not the mask's ten. The sentinel's length is asserted `!== 10` in the spec, because the mask is `**********` and a ten-character sentinel would make the real value indistinguishable from what a pre-fix build delivered. This is also the control that the credential resolved at all — a length is impossible to produce without it, and a failure to resolve reads `0`, distinguishable from both 22 and 10 → `security/credential-secret-across-edges.spec.ts`
- [x] The **upstream's own** display copy is masked on that same run — the node that put the real value on the edge shows only `**********`, and the sentinel is absent from its whole slice. Simultaneous with the row above by construction: one run, one graph → `security/credential-secret-across-edges.spec.ts`
- [x] A downstream that **re-emits** the secret it legitimately received is masked too — the metadata-propagation half. It read the real value (its sibling proves the edge delivered it), so without the secret metadata riding the edge its display copy would be plaintext: exactly the exposure `_build_results()`-only masking would have left open → `security/credential-secret-across-edges.spec.ts`
- [x] The sentinel appears **nowhere** in the run response, asserted over the whole payload rather than one node's slice, and paired with the mask being present — otherwise "the secret is absent" also passes on a run that produced no output at all → `security/credential-secret-across-edges.spec.ts`
- [ ] Raw secret metadata surviving **vertex serialization** — #14216's fourth claim, tracked in #1600. It reaches the `vertex_build` rows rather than the run response, and whether it is observable through any API needs measuring before it can be specified
- [x] Multi-hop propagation (`A → B → C`) — the re-emitting downstream is also a **relay** into a second hop, on the same run: a hop-2 node reading the relay reports `received_len=<len(sentinel)>` (the relay forwarded the real value out of its own `Output.value` cache, not the mask it displays), and a hop-2 echo shows only `**********` with no sentinel in its slice. Not a repetition of the first hop: the metadata travels by inheritance between components, and a hop-2 node learns the secret from a node that never declared it. Measured on a patched `1.13.0.dev29` backend — inheritance cut to one level left every single-hop assertion green and put the sentinel in plaintext on the hop-2 echo (#2049) → `security/credential-secret-across-edges.spec.ts`

---

## i18n/ — Interface Language and Localization

> **New area (2026-08-06).** Also opened by the risk analysis (residual risk **6.0**, 6th),
> and also absent from the checklist until now. Every one of the 5 upstream defects behind it
> is from **2026** — this is a surface that only started failing this year.
>
> **Not a duplicate of `#### 15.10`.** `ui-ux/settings-general-section.spec.ts` (`@stable`)
> asserts that the **Language group renders** with its description. Nothing asserts that
> **changing** the language works, and that is exactly where the reported failures are.
>
> **The prerequisite has landed.** `CONTRIBUTING.md` used to pin the context locale to
> `en-US` for every test with no sanctioned override, which made these bullets unwritable
> — the exact parameterisation issue it asked for is #1400 (`tests/fixtures/locale.ts`,
> `withLocale()`), merged 2026-08-11. The batch below is written against it.

#### 18.1 Language Selection

- [x] Changing the display language in Settings → General actually re-renders the interface
      in the selected language (the seam immediately past `settings-general-section.spec.ts`)
      → i18n/language-selection.spec.ts
- [x] The selected language persists across a reload and a new session — a reload and a
      second tab of the same browser context; a fresh context correctly does **not**
      inherit it (the preference is `localStorage`, not server state)
      → i18n/language-selection.spec.ts
- [x] Every language offered in the selector has a locale bundle that loads
      (`langflow-ai/langflow#12738`, `#12740` — shipped selector entries with missing `ru`
      and `ko` bundles; the options are enumerated at run time so a new entry is covered
      the day it appears, and English is asserted as the inverse case — no chunk at all)
      → i18n/language-selection.spec.ts

#### 18.2 Locale Resilience

- [x] The application boots without a blank screen when the browser language is one Langflow
      does not ship a bundle for — **the product's known total-failure mode**: a missing
      Chinese bundle (`#12923`, `#13477`) and Norwegian Bokmål `nb-NO` (`#13196`) each render
      a black screen, so the product does not open at all for those users. Covered on both
      axes: the stored `languagePreference` (nine-seed normaliser table) and the browser
      locale under `withLocale("nb-NO")`, which also pins that `navigator.language` never
      becomes a preference
      → i18n/locale-resilience.spec.ts
- [x] A locale bundle missing individual keys falls back to English for those keys instead of
      failing the render — asserted in the Create Memory modal under `pt`, on the two
      `memory.dbProvider*` keys the test itself strips from the served `pt` chunk. The gap is
      created rather than borrowed since #1646: upstream translated those keys 10 days after
      the spec landed, so a probe chosen from the shipped bundle's gaps expires on upstream's
      schedule (`shortcuts.modifierOnly` remains a decoy and must not be the key removed — its
      call site passes an inline `defaultValue`, so it renders English even with the fallback
      broken)
      → i18n/locale-resilience.spec.ts

---

## memory/ — Memory Base Registration (1.12)

> **New area (2026-08-06).** The `Memories` panel inside the flow editor
> (`sidebar-nav-memories`) and the `Create Memory` modal that registers a memory
> base against `/api/v1/knowledge_bases` — 13 routes, none of them covered.
>
> **Not the Agent's conversation memory.** Searching the checklist for "memory"
> returns 10 bullets and every one is about Message History, session isolation or
> `context_id` (§6.3). Those are unrelated to this surface despite the shared word
> — the fourth naming collision found in this audit, after `template`, `language`
> and `deployment`.
>
> **Scope:** registration only. Ingestion (`POST /{kb}/ingest`), chunk preview, run
> history, cancellation, connectors and the five routes guarded by
> `_check_memory_base_association` are a separate item.
>
> Selectors below were harvested from a live 1.12.0 instance — see
> `docs/core-functionality/memory/memory-base-registration.md`.

#### 20.1 Memories Panel

- [x] The Memories panel opens from the flow editor (`sidebar-nav-memories`) and shows its empty state rather than a blank panel — asserted by element id (`#no-memory-selected-title` / `#no-memory-selected-description`), not by the i18n text, which moves under a locale change (§18) → `core-functionality/memory/memory-base-panel.spec.ts`
- [x] The panel offers registration (`Create`, asserted **enabled** — it renders disabled without a `currentFlowId`) and a `Search memories...` field; neither carries a `data-testid`, so both resolve by role/placeholder → `core-functionality/memory/memory-base-panel.spec.ts`

#### 20.2 Create Memory Modal

- [x] The modal is **scoped to the flow**, proving a memory base belongs to a flow rather than being global — heading `Create Memory` plus the **description** `Create a memory for "<flow name>"` (measured: the flow-scoped string is the description, not the title, and `Create Memory` is also the submit label) naming the exact flow the test created → `core-functionality/memory/memory-base-panel.spec.ts`
- [x] It exposes its five controls: Name (`#memory-name`), Embedding Model (`#memory-embedding-model`), Vector Database (`#memory-db-provider`), Batch Size (`#memory-batch-size`) and the LLM Preprocessing toggle (`#llm-preprocessing-switch`), with the preprocessing branch's two extra required fields absent while the toggle is off → `core-functionality/memory/memory-base-panel.spec.ts`
- [x] Vector Database defaults to `SQLite Local` (bundled, so no external vector service is needed; `Chroma Local` until langflow-ai/langflow#15509 retired local Chroma on the 1.13 line, #2175) and Batch Size to `1`; Embedding Model has **no** default — covered by three tests, one per state of the shared model widget, since its collapse needs **both** no options **and** no enabled provider (`!hasEnabledProviders && !showEmptyState && optionCount === 0`, where `hasEnabledProviders` is `some(p => p.is_enabled || p.is_configured)` — any provider, not an embeddings-capable one): with a provider exposing embeddings the picker renders unset and no `Provider:` line shows (asserted against the real instance, `GET /api/v1/models`); with providers enabled but **none** exposing embeddings the picker **still renders**, unset; with nothing configured it is replaced by an **enabled** provider-setup button (`#memory-embedding-model-setup-provider-label`, `Select embedding model`) whose click opens the **Model providers** dialog. The last two serve that payload per page (derived from the live response, never fabricated), so they run on every lane instead of skipping on all of them (#1569). **The previously recorded product gap is withdrawn:** measured on `1.12.0.dev37`, the empty state is an escape hatch, not a dead end — the Knowledge Base modal's `showEmptyState: true` (`No Models Enabled` + `Manage Model Providers`) is a different rendering of the same intent → `core-functionality/memory/memory-base-panel.spec.ts`
- [x] `Create Memory` is disabled with an empty form **and stays disabled with only the Name filled** — the gate, not just the initial render (the required Embedding Model is what holds it, since Vector Database and Batch Size carry defaults) → `core-functionality/memory/memory-base-panel.spec.ts`
- [x] Cancelling closes the modal and creates nothing, asserted against the API rather than against the UI alone — **`GET /api/v1/memories?flow_id=<id>` → `total: 0`**, which is the endpoint the panel actually lists from (measured: opening it fires exactly that one request); `GET /api/v1/knowledge_bases` is a different resource this surface never calls, kept only as a secondary check that the flow's name is absent → `core-functionality/memory/memory-base-panel.spec.ts`

#### 20.3 Registration End-to-End (item 1 of 2)

- [x] Completing the form creates a memory base that is present **both** in the panel and in the API — asserted against **`GET /api/v1/memories?flow_id=<id>`** (the endpoint the panel lists from) with the server-assigned `id` and `kb_name` (`<sanitized name>_<8 hex>`), plus the panel re-read **after a full page reload**, which is what separates persisted state from an optimistic local render. Needs a provider exposing an **embedding** model; with none the test skips naming that state, never passing silently. **Measured correction:** a configured key is not the whole precondition — every embeddings model ships **disabled** in `GET /api/v1/models/enabled_models` (which is what the picker lists from), so the picker reads `No Models Enabled` until one is enabled; the test enables one via `POST /api/v1/models/enabled_models` before the page loads (an additive merge) and restores the flag in cleanup → `core-functionality/memory/memory-base-registration.spec.ts`
- [x] A registered memory base is exposed through the Memory Base API and **not** through the generic knowledge-base list — its `kb_name` is absent from `GET /api/v1/knowledge_bases`. This is the shipped design (`list_knowledge_bases` skips KBs managed by a Memory Base), so the presence check the wave item asked for would fail forever; the absence is the falsifiable form. Provider-free, so this half has coverage even on an instance where the registration test skips → `core-functionality/memory/memory-base-registration.spec.ts`

#### 20.4 Ingestion (item 2 of 2 — separate wave item)

> **Tracked separately from registration by team decision (2026-08-07).** Registration
> and ingestion are one product surface but two pieces of work, and the evidence points
> the other way from the bullets above: **all three of Memory Base's real upstream defects
> are ingestion**, while the registration surface §20.1–20.3 cover has none reported yet.
>
> Routes confirmed against the running instance: `POST /{kb}/ingest`,
> `POST /preview-chunks`, `GET /{kb}/chunks`, `GET /{kb}/runs`, `GET /{kb}/runs/{id}`,
> `POST /{kb}/cancel`, `GET /connectors`, `POST /test-connection`.
>
> **One connector ships today** — `folder` ("Ingest every matching file from a server-side
> folder", `requires_credentials: false`), measured on 1.12.0. A test needs no external
> service, but it does need a server-side path the instance can read **and** the operator
> allow-list `LANGFLOW_KB_ALLOWED_FOLDER_ROOTS`, empty by default, which refuses every walk
> (#2043 sets it on every lane). On `1.13.0.dev22` `GET /connectors` also lists
> `google_drive`, `onedrive` and `sharepoint`, all of which need a connection.

- [x] Chunk settings chosen in the UI are the ones actually applied to the ingested chunks — `@regression` for `langflow-ai/langflow#13884` (*"the initial chunk settings are not properly set"*, `jira`): the Create Knowledge Base dialog opens with 1000 / 200 / `\n`, and with 300 / 60 chosen the preview it renders, the chunks stored and the settings the knowledge base records are all 300 / 60, and Ingest Files reopens pre-filled with them after a reload → `core-functionality/memory/memory-base-ingestion.spec.ts`
- [x] `POST /preview-chunks` previews with the same settings the ingestion will use, so the preview is not a different code path from the run — `@regression` for LE-2771 (fixed in 1.12.4 by `langflow-ai/langflow#15421`, first nightly `1.13.0.dev28`; declared failing until #2115): a line longer than the chunk size is split the same way by both, every stored chunk ≤ 200 and equal to the previewed one. The same comparison on lines that fit is the attribution control → `core-functionality/memory/memory-base-ingestion.spec.ts`
- [x] Ingesting from the `folder` connector produces chunks readable back via `GET /{kb}/chunks` — two files uploaded into the test's own flow folder, read back with `source_type: "folder"`, the run's `job_id` and both file names (needs `LANGFLOW_KB_ALLOWED_FOLDER_ROOTS`, set on every lane since #2043) → `core-functionality/memory/memory-base-ingestion.spec.ts`
- [x] An ingestion run is observable while it happens: `GET /{kb}/runs` lists it and `GET /{kb}/runs/{id}` reports its state — `running` with no `finished_at` in flight, then its terminal status and counters → `core-functionality/memory/memory-base-ingestion.spec.ts`
- [x] `POST /{kb}/cancel` stops an in-flight ingestion and the run reports the cancellation rather than silently completing — `cancelled`, `"ingestion cancelled by user"`, and no chunk left from the run, with its `finished_at` set (a cancelled run never got one on `1.14.0.dev23` to `dev26`: regression #2417 / LE-3447, fixed in `dev27` by upstream #15433) → `core-functionality/memory/memory-base-ingestion.spec.ts`
- [x] An embedding provider that cannot be used fails the ingestion **with the provider named** — on a throwaway user with nothing configured, an Ollama run fails `Failed to connect to Ollama…` (no `OLLAMA_BASE_URL`, so the server's own `localhost:11434`) and a Google run fails `Google Generative AI API key is required… GOOGLE_API_KEY`; both runs `failed` with no chunk, and the knowledge base records the same `failure_reason`. `@regression` for the two reported cases, neither of which was an unreachable provider: `langflow-ai/langflow#13883` (`jira`) was a **reachable** Ollama that ingestion ignored in favour of `localhost` — asserted as the run failing with the configured server's own `model "<m>" not found … (status code: 404)` for a catalog model it does not serve (skips where no Ollama runs, e.g. the PR lane) — and `langflow-ai/langflow#12277` was the Knowledge dialog offering only retired Google models — asserted as the dialog's own `GET /api/v1/models?purpose=use` offering Google embeddings, none `deprecated` and neither `models/text-embedding-004` nor `models/embedding-001` → `core-functionality/memory/memory-base-ingestion-failures.spec.ts`
- [x] A knowledge base bound to a memory base refuses the generic routes through the `_check_memory_base_association` guard — all **eight** it is declared on (`1.13.0.dev28`, not five): `GET`/`DELETE /{kb}`, `/chunks`, `/metadata/keys`, `/ingest`, `/ingest/folder`, `/ingest/connector` and `/cancel` each answer `403` *"Access denied: knowledge base '<kb>' is managed by a Memory Base."* to a schema-valid request, the bulk delete skips it (`memory_base_skipped`), no run is started and the Memory Base survives; a plain knowledge base answers the same routes normally → `core-functionality/memory/memory-base-ingestion-failures.spec.ts`

---

## governance/ — Catalog and Provider Policy (1.12)

> **New area (2026-08-19).** Catalog governance shipped in the **OSS** build, not
> only in Enterprise. Measured on `langflowai/langflow-nightly:latest`
> (`1.12.0.dev32`) against an Enterprise image built from
> `IBM-Langflow@release-1.12.0`: of the EE build's 55 governance routes, **25 are
> in OSS** — `catalog-policy/{components,templates,usage,usage/flows}`,
> `model-provider-policy`, `policy-bundle{,/history,/rollback}` and the `authz`
> CRUD — and the block is **enforced**, not merely stored.
>
> **What Enterprise still owns** (all `404` on the nightly, so out of scope here):
> `sso/*`, `authz/status`, `authz/check`, `authz/admin/*`, `authz/share-targets`,
> `authz/shared-with-me`, `enterprise-admin/catalog`, plus the admin **UI** (the
> OSS frontend bundle references none of these endpoints) and the ability to
> declare a policy from the environment — OSS `Settings` exposes no
> `LANGFLOW_CATALOG_COMPONENT_BLOCKLIST`, and an instance started with one reports
> `source: "migration"` with nothing blocked.
>
> **RBAC is present but pass-through in OSS**, so it is deliberately uncovered
> here: with `LANGFLOW_AUTHZ_ENABLED=true` the nightly logs *"the OSS pass-through
> authorization service is registered (no enforcement plugin found). Every
> enforce() call will return True"*. Asserting a role restriction there would
> assert nothing.
>
> **Every bullet below is `@destructive`.** The policy is instance-global — no
> per-user or per-project scope — so a blocked component is blocked for every
> worker sharing the Langflow. `daily-stable.yml` has no destructive lane, so none
> of these can be `@stable` (#1010); they run in `pr-validation.yml`'s destructive
> step when the import graph selects them.

#### 21.1 Component Blocklist

- [-] A blocked component leaves `GET /api/v1/all` while an unblocked control stays, and `GET /api/v1/config` flips `catalog_governance_enabled` — the derived flag is the cheapest proof the policy was adopted rather than merely persisted → `governance/catalog-policy/component-blocklist-enforcement.spec.ts`
- [-] Saving a flow that carries the blocked component is refused `400` with the component **named** (`Flow build blocked: catalog policy blocks components: …`), and a flow saved **before** the block stays readable with its nodes unmodified — the read/write pairing is the point, since a component hidden from the palette that still saves is the LE-1933 defect class → `governance/catalog-policy/component-blocklist-enforcement.spec.ts`
- [-] The blocked component is not findable in the flow-editor sidebar, asserted against a control search that still matches. Target is `DynamicCreateData` because it is `legacy: false` — `CombineText`, the obvious pick, is `legacy: true` and already absent from the sidebar, so that assertion would have passed with the policy doing nothing → `governance/catalog-policy/component-blocklist-enforcement.spec.ts`
- [-] Clearing the policy restores the catalog and the config flag — verified, not assumed: a failed restore leaves the shared instance short a component for the rest of the lane → `governance/catalog-policy/component-blocklist-enforcement.spec.ts`

#### 21.2 Template Blocklist

- [-] A template blocked by its `name_key` leaves **both** listings that serve templates — `GET /api/v1/flows/basic_examples/` (26 items, what the New Flow modal reads) and `GET /api/v1/starter-projects/` (5) — the key being read from the listing itself rather than hardcoded → `governance/catalog-policy/template-blocklist-enforcement.spec.ts`
- [-] Blocking by **display name** is accepted `200`, persists into the bundle and enforces **nothing** — an operator using the name they see in the UI gets no enforcement and no error (measured on `1.12.0.dev32`: `"Basic Prompting"` inert, `"basic_prompting"` effective) → `governance/catalog-policy/template-blocklist-enforcement.spec.ts`
- [-] `GET /api/v1/starter-projects/?include_blocked=true` returns the blocked template for a superuser, which is what separates *filtered* from *absent from the image* → `governance/catalog-policy/template-blocklist-enforcement.spec.ts`

#### 21.3 Model Provider Allowlist

- [-] An allowlist narrows `GET /api/v1/models/providers` to exactly the approved provider **and** removes the excluded provider's `ext:<id>:` components from `/api/v1/all`, while `registered_providers` still lists it — the last clause is the control that separates policy from packaging (`docs/component-distribution-policy.md`) → `governance/model-provider-policy/provider-allowlist-and-bundle-revisioning.spec.ts`
- [-] Clearing the allowlist restores the provider list and the catalog size → `governance/model-provider-policy/provider-allowlist-and-bundle-revisioning.spec.ts`
- [ ] The `get_llm` / `get_embeddings` runtime gate (LE-1955) — the bypass-proof half: a non-approved provider must be refused at execution, not only hidden. Needs a real provider key and a run, so it belongs with the credential-bearing specs, not the keyless policy file

#### 21.4 Policy Bundle Revisioning

- [-] Every accepted policy write mints a new revision with `source: "api"` and `GET /api/v1/policy-bundle/history` lists them newest-first (a fresh instance starts at revision 1, `source: "migration"`) → `governance/model-provider-policy/provider-allowlist-and-bundle-revisioning.spec.ts`
- [-] `POST /api/v1/policy-bundle/rollback/{revision}` is optimistically concurrent: a stale `expected_revision` is refused `409` with a body naming both `expected_revision` and `active_revision` → `governance/model-provider-policy/provider-allowlist-and-bundle-revisioning.spec.ts`
- [-] An accepted rollback **appends** rather than rewinds — new higher revision, `source: "rollback"`, `rollback_of_revision` pointing at the target, `reason` echoed — and the restored content is enforced, not just recorded → `governance/model-provider-policy/provider-allowlist-and-bundle-revisioning.spec.ts`
- [-] `GET /api/v1/catalog-policy/usage` and `usage/flows` report the blast radius of a block before an operator applies it — exactly the flows using the component, another user's included (a flow the superuser cannot even open), a two-node flow counted once, a class-name alias folded into the canonical key, `total` untouched by `limit`, superuser-only — and the block then refuses a re-save of exactly the reported set while an unreported control still saves → `governance/catalog-policy/usage-blast-radius.spec.ts`

#### 21.5 Trigger Kind Policy (#2451)

- [-] Approving only `schedule` (`approved_trigger_kinds` through `PUT /api/v2/policy-bundle`, read back by v1 too) drops Inbound Webhook from the *Triggers* category of `/api/v1/all` and from the sidebar's search, while Schedule stays → governance/trigger-policy-enforcement.spec.ts
- [-] A denied kind cannot be armed: `enable` and `POST /api/v1/triggers` with `state: "active"` answer `403` `{"code": "policy_blocked", …}`, while the same create without `state` answers `201` `pending` and the next refresh pauses it → governance/trigger-policy-enforcement.spec.ts
- [-] The policy refresh pauses a live trigger of a denied kind (`paused` / `policy_blocked` with the policy message), leaves an approved kind alone, and writes `trigger:policy_denied` (`deny`, `purpose: enable`) for the pause and for each refused enable → governance/trigger-policy-enforcement.spec.ts
- [-] `[]` denies every kind and empties the *Triggers* category; back to `null` the palette returns but a paused trigger stays paused until its owner resumes it; a v1 write that leaves the facet out keeps it → governance/trigger-policy-enforcement.spec.ts
- [-] An event dispatched under a newly denied kind fails `policy_blocked`, pauses its trigger and writes one `trigger:policy_denied` with `purpose: dispatch` — reached on every run by aligning with the refresh first, since the refresh and the dispatcher otherwise race → governance/trigger-policy-enforcement.spec.ts
- [ ] Provider triggers that need a real tenant (GitHub, GitLab, WhatsApp, Telegram, the polling ones, Discord) — internal signing secrets, provider calls on enable, planted credentials refused; recorded in the spec doc's *Not covered*

#### 21.6 Integration Deny-all through the v2 Bundle (#2451)

- [-] In v2, `approved_integration_provider_ids: []` makes `GET /api/v1/integrations` list no provider and `null` lists them all again; v1 reads deny-all as `["langflow-reserved.integration-policy.deny-all"]`; a model-provider write keeps it; v2 refuses the marker `422` → governance/integration-policy-v2.spec.ts
- [-] A v1 write of `[]` stays unrestricted (v2 reads `null`), and only the marker denies every integration through v1 → governance/integration-policy-v2.spec.ts
- [-] The v2 history keeps `[]` apart from `null`, a stale `expected_revision` answers `409` naming both revisions, a rollback appends a new `source: "rollback"` revision whose deny-all is enforced, and a missing target answers `404` → governance/integration-policy-v2.spec.ts
- [-] Under deny-all, the connection picker of a Gmail node reads *"This integration is unavailable. An administrator controls which providers and actions can be used."* with *Add connection* disabled, and the palette offers no Gmail component; lifted, both come back → governance/integration-policy-v2.spec.ts

## enterprise/ — Enterprise-only Surfaces (EE)

> **New area (2026-08-19).** The remainder § 21 names as Enterprise-owned: a
> policy the **operator** declares in the deployment, which EE reads at boot
> through `EnvironmentCatalogPolicyService`. OSS has no setting for it — an OSS
> instance started with `LANGFLOW_CATALOG_COMPONENT_BLOCKLIST` reports
> `source: "migration"` with nothing blocked — so this cannot live in § 21.
>
> Runs only in the `@enterprise` lane, against an instance started by
> `scripts/start-langflow-enterprise.sh`. Enforcement itself is **not** re-tested
> here; § 21 proves it. What is tested is **authority**: whether a runtime write
> can undo what the deployment declared.
>
> **No `@stable`** while no scheduled Enterprise lane exists (#1010).
>
> Spec docs: `docs/enterprise/`.

#### 22.1 Environment-Declared Policy

- [!] A policy whose source is the deployment is reported as externally managed, and a runtime write can neither clear it nor survive into the palette — **expected red on current Enterprise builds**, tracked outside this repo; needs a fresh container per run → `enterprise/governance/environment-policy-authority.spec.ts`
- [!] The same authority question for the other three knobs, each on the surface a user would notice — template blocklist on the template listing, provider allowlist on the provider listing, model blocklist on the bundle — **expected red on current Enterprise builds**, tracked outside this repo → `enterprise/governance/environment-policy-authority.spec.ts`
- [-] The admin inventory is the palette **plus exactly** what policy blocks: a blocked component stays listed there (or it could not be unblocked from the screen that blocked it), every placeable component is governable, and nothing is hidden that the declared policy does not account for → `enterprise/governance/admin-catalog-inventory.spec.ts`
- [-] Every declared blocklist key resolves through `policy_candidates` to a component the inventory lists — a key that resolves to nothing is accepted at boot, echoed by the bundle and enforces nothing → `enterprise/governance/admin-catalog-inventory.spec.ts`
- [-] The admin screen honours `managed_externally`: read-only banner, the bundle naming the external source, and the **Edit Catalog Policy** control disabled — asserted with the field intercepted, because on current builds the read-only path is unreachable from a real instance and would otherwise be a dead gate → `enterprise/governance/admin-ui-read-only-policy.spec.ts`
- [!] The same three surfaces with **no interception**, against a deployment-declared policy — **expected red on current Enterprise builds**: the operator is offered an editable screen. Paired with the intercepted test on purpose: mocked-pass + live-fail says the UI is correct and the API misreports the field, mocked-fail would say the UI dropped the contract → `enterprise/governance/admin-ui-read-only-policy.spec.ts`
- [-] **The history is the only record that the deployment declared anything**: once a runtime write supersedes it, `policy-bundle/history` still holds the environment revision **with its `source` and its declared keys** — not merely a revision number, which the OSS sibling already covers. `requireEnvironmentPolicy` reads exactly that to tell a declared instance from an API-written one, so losing it would make every spec in `enterprise/governance/` skip while blaming the reader's start command: a green all-skip on a correctly configured instance (#1010/#1012), arriving through a product change nothing else would notice → `enterprise/governance/declared-policy-provenance.spec.ts`
- [-] And **no current-state surface names the declaration it superseded** — `policy-bundle` and `catalog-policy/components` report the API values only, which is what makes the claim above exact rather than decorative: the history is the sole record. A build that fixes #1559 by surfacing the disagreement turns this red, and that is the correct signal — the spec's premise would have changed → `enterprise/governance/declared-policy-provenance.spec.ts`
- [ ] Whether the model blocklist should also filter `GET /api/v1/models` — measured today that it does not, there or through a runtime write, because that listing filters by provider only; the per-model predicate is consumed solely by the component dropdown's option builder
- [~] Provenance survives a restart: environment and API policy cannot silently disagree — **measured, and they DO** (#1559), verified by measurement rather than automated. On an instance declaring `CombineText`, one `PUT /catalog-policy/components {"blocked": ["Prompt"]}` takes the bundle from `revision: 2, source: "environment"` to `revision: 3, source: "api"`, and a `docker restart` with the same env leaves it at revision 3 — the environment is consulted at **initialization only**, so a single admin write permanently retires the declared policy while the deployment config still says otherwise, and no field reports the disagreement (`policy-bundle/history` records it, but only to somebody already suspicious). Not expressible as a spec: the restart has to happen between two assertions and a spec cannot restart the process it is testing. The acceptance half stays covered as an expected red by `environment-policy-authority.spec.ts`
- [~] Readiness stays unhealthy rather than serving permissively when the declared policy cannot be loaded — **fail-closed, verified by measurement, not automated**. With `LANGFLOW_CATALOG_COMPONENT_BLOCKLIST=CombineText,,Prompt` (an empty CSV entry) the instance raises `EnvironmentPolicyConfigurationError: Invalid LANGFLOW_CATALOG_COMPONENT_BLOCKLIST: entry 2 is empty`, logs `Application startup failed. Exiting.` and exits `3` after ~35 s — it never serves. Note the error names the **variable and position, never the value**, which the parser is written for deliberately. Not expressible as a spec: the instance under test never comes up, so a Playwright run against it dies in `globalSetup` and reports an unattributed preflight timeout instead of the property. The two ways to make a policy unloadable are an empty CSV entry (all four knobs) and invalid identifier syntax (`MODEL_PROVIDER_ALLOWLIST`, `MODEL_BLOCKLIST`)

#### 22.2 Credential Lifecycle

- [-] The forced-rotation gate is an **allowlist**: identity and discovery stay reachable (`users/whoami`, `account/password-status`, `auth/methods`, `config`) while product and admin surfaces are refused `403 must_change_password` — **`api_key/` among them**, so an account under a pending rotation cannot mint a key and walk around the gate → `enterprise/auth/credential-lifecycle.spec.ts`
- [-] Rotating refuses a wrong current password and a new password below the minimum, and accepts the correct pair → `enterprise/auth/credential-lifecycle.spec.ts`
- [-] After rotating, `account/password-status` stops reporting a pending rotation, a refused surface answers, and the token that performed the rotation is rejected (`401`) → `enterprise/auth/credential-lifecycle.spec.ts`
- [-] The self-service reset refuses the account's **current** password as the new one — `400 You can't use your current password`, the route's only content rule and uncovered until #1558's re-measurement put it in place of the expected-red minimum-length assertion → `enterprise/auth/self-service-password-reset.spec.ts`
- [-] The self-service reset requires proof of possession (`400 Current password is incorrect`), and a user cannot reset **another** user's password — `404 You can't change another user's password`, absent rather than forbidden, with the target's original credential still authenticating afterwards, which is what separates a refusal from one that was half-applied → `enterprise/auth/self-service-password-reset.spec.ts`
- [ ] Whether the **self-service** reset should enforce the forced path's minimum — measured that it does **not** (a **one-character** password answers `200`), and #1558's re-measurement found the asymmetry is **declared deliberate** rather than an oversight: EE's `ForcePasswordChangeRequest` comment scopes `min_length=8` to "a security-critical admin/break-glass recovery flow", states it is "not inherited from an existing convention", and records that OSS's reset-password validates nothing beyond "differs from the current password". It is the only password minimum in the Enterprise tree, and a **third** path has none either — the CLI `langflow admin reset-password` refuses only an empty password, which is what makes the declared rationale worth putting to the product rather than asserting: the CLI **is** the break-glass recovery flow it names. Asserted in neither direction, same reasoning as the row below
- [ ] Whether a **self-service** password reset should also invalidate previously minted tokens — measured that it does **not**, unlike the forced path (the performing token still answers `whoami`); recorded in #1558 and asserted in neither direction, because keeping the current session alive while revoking others is a legitimate product choice and pinning today's answer would settle it by assertion
#### 22.3 CLI Sign-in (authorization code + PKCE)

- [-] A correct exchange issues a token that **authenticates** a subsequent call — not merely a token-shaped payload → `enterprise/auth/cli-login-pkce.spec.ts`
- [-] The code is bound to its `code_verifier`, its `state` and its `redirect_uri`; each is refused on its **own** authorization, because a failed exchange consumes the code and reusing one would make later assertions pass for the wrong reason → `enterprise/auth/cli-login-pkce.spec.ts`
- [-] An authorization code cannot be spent twice → `enterprise/auth/cli-login-pkce.spec.ts`
- [-] The consent step confines its form (`form-action` restricted to the requested redirect, `frame-ancestors 'none'`, `no-store`) and refuses a bad CSRF token or a foreign origin → `enterprise/auth/cli-login-pkce.spec.ts`
- [-] Authorization code **expiry**, and the property is **indistinguishability** rather than the word "expired": a lapsed code, one that was never issued, and one already spent all answer `400` with the byte-identical `Invalid, expired, or already used CLI authorization code`, so the endpoint is not an oracle separating "never existed" from "lapsed". Splitting those messages would read as better developer experience and hand out exactly that oracle. TTL is 120 s by default (cap 300, floor 1, `LANGFLOW_CLI_LOGIN_CODE_TTL_SECONDS`), so the test costs ~2 min of wall clock on a stock instance and seconds on one started with a short TTL → `enterprise/auth/cli-login-code-expiry.spec.ts`

#### 22.4 Login Surface and Break-glass

- [-] Password login survives SSO being switched on but unusable: `auth/methods` still offers the local form, and the advertised form actually works — the invariant that an SSO mistake must never lock an organisation out → `enterprise/auth/login-surface.spec.ts`
- [-] Break-glass ships disabled and unused, while still naming its account → `enterprise/auth/login-surface.spec.ts`
- [-] Enabling break-glass is explicit and reflected, and arming it does **not** stamp `break_glass_last_used_at` → `enterprise/auth/login-surface.spec.ts`
- [ ] Actually using break-glass records the use — needs an SSO-only state, which needs a connection, which is entitlement-gated
- [ ] A created SSO connection is disabled by default, plan limits are enforced server-side, and the client secret is masked on read — all blocked without a licence (issue #1501)

#### 22.5 Entitlement Fail-Closed (no licence)

- [-] The gated read and the gated write both answer `503` with **one** message, asserted exactly and carrying a `detail` and nothing else — a licence failure is where a stack trace, an internal host or a key identifier would escape, and no other test here would notice → `enterprise/auth/entitlement-fail-closed.spec.ts`
- [-] The refusal is **total**: creation is refused, so no connection comes into existence and none is left half-created for a later request to find — this is the assertion that separates "unavailable" from "open" → `enterprise/auth/entitlement-fail-closed.spec.ts`
- [-] Authentication is answered **before** entitlement: an anonymous caller gets `403`, never the `503`, so the licence gate cannot be used to enumerate which Enterprise surfaces a deployment has → `enterprise/auth/entitlement-fail-closed.spec.ts`
- [-] The blast radius is bounded — flows, the component catalog, projects and identity all answer `200`. An unlicensed Enterprise is missing its entitled features, not broken → `enterprise/auth/entitlement-fail-closed.spec.ts`
- [ ] The entitled behaviour itself (a valid licence unlocks exactly the entitled surfaces and nothing else; an invalid, expired or wrong-signature licence is refused, naming which of the three) — blocked on a licence key

#### 22.6 RBAC / Authorization (`@authz`)

> Needs the RBAC container variant: `LANGFLOW_EE_RBAC=1 ./scripts/start-langflow-enterprise.sh`
> — a second container with its own Postgres on port 7891, because RBAC is a property of the
> database as much as of the process. Two corrections to the original design notes, both
> measured: **Redis is not required** (only multi-replica convergence needs one), and three
> variables the notes omitted are load-bearing (`LANGFLOW_AUTHZ_AUDIT_ENABLED`,
> `LANGFLOW_RBAC_BOOTSTRAP_ENABLED`, `LANGFLOW_RBAC_BOOTSTRAP_ADMIN_USERNAME`).

- [-] The instance is configured to enforce — `authz_enabled` true, **`superuser_bypass` false**, a non-zero policy rule count and the three built-in roles. Bypass is the half that gets forgotten: with it on, the only account this lane has is exempt and a whole deny matrix would pass against an instance that never denied anything → `enterprise/authz/rbac-instance-baseline.spec.ts`
- [-] A role-less user is denied a write **and the refusal leaves nothing behind** — a `403` that still created the resource is not an authorization control, and the caller sees the same status either way → `enterprise/authz/rbac-instance-baseline.spec.ts`
- [-] Granting `developer` flips the identical call to allowed — the load-bearing pair, since a lone `403` is equally consistent with "authorization works" and "this instance is broken" → `enterprise/authz/rbac-instance-baseline.spec.ts`
- [-] The audit log carries both the deny and the allow, attributed to the actor → `enterprise/authz/rbac-instance-baseline.spec.ts`
- [-] The **owner override is a scoped rule, not a hole**: since the 2026-08-27 build `flow:create` is allowed when the destination project belongs to the caller — audited as a third verdict, `owner_override` — and the *same* subject making the *same* call into a project it does not own is still refused `403`, audited `deny`. Without the boundary, "a role-less user can create flows" is indistinguishable from "authorization is off", and a build that widened the override would read as a suite that had always passed. The verdicts are keyed on the decision's `details.domain`, because collecting results for the actor is satisfied by a sibling test's `allow` (#1635) → `enterprise/authz/rbac-instance-baseline.spec.ts`
- [-] The deny matrix over one subject walked through states — no role / viewer / developer / admin / direct share / revoked — asserting the per-resource verdict rather than only creation, which is where `viewer` and `developer` finally differ (`403` against `200` on modifying an existing flow; on creation both are refused). Since 1.13 the roles **replace** rather than stack — a second role at one scope is refused `409`, asserted — the flow lives in a non-personal project, and a global role does **not** reach another user's private Starter Project, a row of its own (#2259) → `enterprise/authz/deny-matrix-and-decision-api.spec.ts`
- [-] A forbidden resource is **indistinguishable from an absent one** — both `404`. A `403` here would confirm the resource exists to somebody who may not know it, an existence leak that costs nothing to introduce and nothing to notice → `enterprise/authz/deny-matrix-and-decision-api.spec.ts`
- [-] Revocation is real in both flavours: removing the role assignments and deleting the share each return the subject to the no-access row. A grant that cannot be taken back is not a grant → `enterprise/authz/deny-matrix-and-decision-api.spec.ts`
- [-] `POST /authz/check` agrees with enforcement for the **resource-scoped** question, and `matched_policy` names the grant that produced the answer. `obj` is a casbin object PATTERN, not a resource type: `flow:*` asks about flows in general and is answered from role policy alone, while `flow:<id>` also accounts for shares — asking the first about a specific resource produces a confident wrong answer that reads exactly like a product defect → `enterprise/authz/deny-matrix-and-decision-api.spec.ts`
- [-] An unknown object pattern is **denied rather than rejected** (`200`, `allowed: false`, empty `matched_policy`) — failing closed on a typo is right, and that empty match is the only signal separating a mis-encoded question from a real refusal → `enterprise/authz/deny-matrix-and-decision-api.spec.ts`
- [-] **Ownership outlives the role it was created under** — a user granted `developer`, who creates a flow and then loses the assignment, still reads it, modifies it and sees it listed. Almost certainly intended, and a governance fact nothing stated before: an operator who removes a role has **not** removed access to what was created under it → `enterprise/authz/ownership-team-and-api-key.spec.ts`
- [-] A team share grants like a direct one, and **either** revocation lever takes it back — deleting the share, or removing the membership with the share intact. Re-adding the membership restores it → `enterprise/authz/ownership-team-and-api-key.spec.ts`
- [-] An **API key carries its owner's permissions and never exceeds them**: through the key alone, with no bearer token, the owner's flow reads `200`, a foreign flow `404`, creating a flow `403`, an RBAC admin route `403`. A key answering otherwise would be an escalation path around the whole model, mintable by any user and invisible to every test that authenticates with a token → `enterprise/authz/ownership-team-and-api-key.spec.ts`
- [-] The three refusal messages are three **guards**, not three spellings of one ladder, and the ladder is not monotone: a role-less subject is refused by all three with three different messages, while a superuser stripped of its assignment fails resource policy yet passes both guards above it. Since 1.13 the global `admin` role holds **delegated** role administration (`201`), so the containment moved to promotion: that admin making itself a superuser is refused `403 Only a superuser may promote or demote platform superusers`, and the operator routes still answer `Superuser required for authz admin endpoints` (#2259) → `enterprise/authz/guard-ladder-and-superuser-bypass.spec.ts`
- [-] `LANGFLOW_AUTHZ_SUPERUSER_BYPASS` switches **exactly one cell** — the superuser's resource-policy answer, `403` → `201` — while every non-superuser answer on the same instance is unchanged, so it is an escape hatch scoped to one principal and one guard rather than an authorization off-switch. Asserted from both ends, on the two containers that can each answer half: with the flag off the superuser stripped of its role is refused, which is what makes the `false` this whole area gates on mean something → `enterprise/authz/guard-ladder-and-superuser-bypass.spec.ts`
- [-] The bypass variant, `LANGFLOW_EE_BYPASS=1 ./scripts/start-langflow-enterprise.sh` — a third container on port 7892, differing from the RBAC one in that single knob so a difference in the answers is attributable to it. The two halves of the A/B are separate runs and each **skips** naming the container it needs; they cannot share a process, and on an 8 GB Docker VM they cannot even share a machine (the kernel `SIGKILL`s one, `Exited (137)`) → `enterprise/authz/guard-ladder-and-superuser-bypass.spec.ts`
- [-] **Inherited access**: a role assignment scoped to a project (`domain_type: "project"`) reaches the flows inside it — no role `404`/`404`, project-scoped `viewer` `200`/`403`, `developer` `200`/`200`, and revoking returns the subject to `404`. Inheritance is not a weaker grant, it is the same grant reached through the project, and it is the scope an operator actually uses → `enterprise/authz/inherited-access-and-deploy.spec.ts`
- [-] `GET /authz/resources/flow/{id}/inherited-access` (moved from `/authz/flows/{id}/…` on 1.13, no alias) names every assignment that reaches the flow — the scope it came from, the role, and the resolved actions — and asked by the subject it describes answers `404 Resource not found`, asserted by **detail** because the removed route also answers `404` and the status-only version passed against it. Asserted by membership, never by list length; the resource's owner is excluded since 1.13 → `enterprise/authz/inherited-access-and-deploy.spec.ts`
- [-] The deployment route refuses a `viewer` and a role-less user with `Permission denied`, and does **not** refuse an `admin` — asserted as "neither `403` nor any other `4xx`" rather than as a status (an unregistered `environment` answers `404` since 1.13, so the payload carries none), so configuring a control plane would not redden it. `developer` is deliberately unasserted: it reaches the same unconfigured-plane `503` as `admin` while the model does not list `deploy` for it, and a `503` cannot separate "authorized" from "authorized here, re-checked by a configured plane" → `enterprise/authz/inherited-access-and-deploy.spec.ts`
- [-] The decision APIs agree with enforcement about an **inherited** grant **in the project's domain**: `check` with `obj: "flow:<id>"`, `domain: "project:<pid>"` and `me/permissions` with the same `domain` report read and write — the question the product's client asks. Without a `domain` they answer the global question, correctly `false` / `[]`, also asserted: that answer is what #1532 read as a disagreement, and the parameter existed on 1.12 too → `enterprise/authz/inherited-access-and-deploy.spec.ts`
- [-] The model does not contradict itself about `deploy`: `inherited-access` lists it for an `admin` assignment and `check` grants it on a flow in the project's domain; on the **project** object it is denied, because `deploy` is a flow action — asserted so it is not re-filed as a contradiction (#1532) → `enterprise/authz/inherited-access-and-deploy.spec.ts`
- [-] **Policy reconciliation is an honest read**: `POST /authz/policy/reconcile` without repair is repeatable (same `revision` and counts twice) and writes nothing (`inserted_count`/`deleted_count` `0`) — a read that repaired silently would make the drift an operator is chasing vanish between two calls neither of which claimed to change anything. `policy/sync` returns identical counts on repeat → `enterprise/authz/policy-reconcile-and-repair.spec.ts`
- [-] The `revision` is a deterministic hash of policy: it moves when a project-scoped grant is written and returns to the **exact** baseline value when that grant is revoked, with the resource set held constant — `expected_count` tracks resources too, so comparing across a project's creation compares two different policies → `enterprise/authz/policy-reconcile-and-repair.spec.ts`
- [-] `?repair=true` reports what it changed and is **idempotent** — a `repaired` verdict carries a write, a `clean` one carries none, and a second repair on an untouched instance reports `clean` with every delta `0`. **`repair` is a QUERY parameter**: sent in the body it is silently ignored, the response echoes `repair: false`, and the same drift is reported call after call — which reads exactly like a dead knob → `enterprise/authz/policy-reconcile-and-repair.spec.ts`
- [-] The reconciliation surface is superuser-only, refusing with `Superuser required for authz admin endpoints` — a **fourth** distinct guard message beside the three separated above, asserted exactly so two gates cannot collapse onto one string → `enterprise/authz/policy-reconcile-and-repair.spec.ts`
- [-] **The recipient's side of a share**: a `read` share appears in `GET /authz/shared-with-me` carrying the owner and the permission level, and disappears when it is revoked — a share that never surfaces is one nobody uses, and one that lingers is a dead link → `enterprise/authz/share-discovery.spec.ts`
- [-] **The share picker cannot enumerate the directory**: `search` is a **required** query parameter with a two-character minimum (`?search=` → `422`), and a caller who cannot manage the resource's shares gets `404` rather than a list. A regression making `search` optional would turn the endpoint into a user-directory dump and would look like a more helpful picker → `enterprise/authz/share-discovery.spec.ts`
- [-] `share-targets/capability` answers `200 {can_manage_shares: false}` to the same caller `share-targets` answers `404` — coherent rather than inconsistent: the flag is a question about the **caller** (safe to answer, and a client needs it to render), the target list is a question about the **resource** → `enterprise/authz/share-discovery.spec.ts`
- [-] `GET /authz/me/rbac-admin` — the flag a client renders the admin screens from — tracks the admin route in **both** directions: false/`403`, then true/`200` under a global `admin` assignment, then false/`403` again after revocation. A signal that only latches true leaves a revoked user looking at admin screens → `enterprise/authz/admin-signal-and-grant-paths.spec.ts`
- [-] The **second grant path** converges on one assignment: `POST /authz/users/{id}/roles` grants by role **name**, its `assignment_id` appears in the admin listing and is revocable through the id-keyed route. A subject granting **itself** `admin` through it is refused by the **superuser** guard, not the weaker admin-role one → `enterprise/authz/admin-signal-and-grant-paths.spec.ts`
- [-] The admin twins (`admin/role-assignments`, `admin/assignment-scopes`) sit behind `RBAC administrator role required` while the operator routes (`siem/status`, `policy/reconcile*`) sit behind `Superuser required for authz admin endpoints` — adjacent routes, both `403`, asserted **by message** because the status cannot tell them apart → `enterprise/authz/admin-signal-and-grant-paths.spec.ts`
- [-] A **scoped** reconcile reports itself as narrowed (`scope: "entities"`, `trigger: "operator:targeted"`) rather than silently widening to an instance-wide pass, validates its `entity_type` enum, and is superuser-only. `entity_key` is the **casbin** key (`role:viewer`), not the entity's UUID → `enterprise/authz/operator-surfaces.spec.ts`
- [-] A mis-keyed or unknown entity is a client error that names the key format: a role's UUID from `GET /authz/roles`, its bare name and an unmatched casbin key each answer `4xx` — never `5xx`, never a `2xx` "clean" reconcile of nothing — with a `detail` echoing the key and, for the mis-keyed forms, naming the `role:` prefix. (They answered `500` with a `message` envelope until the 2026-08-27 Enterprise build, #1555) → `enterprise/authz/operator-surfaces.spec.ts`
- [-] The **audit filters actually filter**: `?result=deny` returns rows and **every** row is a deny, asserted over an event the run itself produced. An accepted-but-ignored filter returns a populated list that looks exactly like a filtered one. Since 1.13 an invalid value of an **enumerated** filter (`result`, `actor_type`) is refused `422` naming the accepted values — upstream's decision on `LE-2772`, now pinned; `action` is free text and still answers `200` empty, unpinned → `enterprise/authz/operator-surfaces.spec.ts`
- [-] `siem/status` is **coherently** disabled with no adapter — `enabled`, `active`, `adapter_configured` and `capture_ready` all false together, since a mixed state reads as "audit is being exported" while nothing leaves the instance → `enterprise/authz/operator-surfaces.spec.ts`
- [-] Directory membership sync is guarded by the **age** of the snapshot: a fresh `observed_at` is accepted with a report (`snapshot_age_seconds`, `propagation`), `2020-01-01` is refused `409 … stale`, and the route is admin-gated — asserted with a **valid** body, because this route validates before it authorizes and an empty one answers `422` to anybody → `enterprise/authz/operator-surfaces.spec.ts`
- [-] **The operator screen is the console's Access control tab** since 1.13 — `/admin/access-control` (Roles) and `/admin/access-control/assignments`; `/settings/access-control` and `/admin-ee/access-control` are legacy redirects to it → `enterprise/authz/access-control-ui.spec.ts`
- [-] A **system role offers no way to change it, on the screen and at the API**: the `System` row carries only `View <Role>` while a custom row's `Actions <name>` menu offers `Edit` and `Delete`, and `PATCH`/`DELETE` on a system role both answer `400` leaving it unchanged. The badge is a label — the absent controls are what stop the edit, and the custom row is asserted positively because a screen rendering no action buttons at all would satisfy both absences → `enterprise/authz/access-control-ui.spec.ts`
- [-] The Assignments tab lists a grant held by **another user**, with its user, role, scope and `Manual` source. The screen reads `/authz/admin/role-assignments`; the caller-scoped sibling returns only the caller's own grants and is byte-identical on a single-admin instance, so a regression onto it would show the operator their own row and hide everyone else's access — a helper in this repo shipped with exactly that misreading → `enterprise/authz/access-control-ui.spec.ts`
- [-] **Assigning at project scope through the dialog creates a project-scoped assignment** — `domain_type: "project"` with `domain_id` equal to the id of a project the test created, asserted at the API rather than from the row's text. Scope is the axis the deny matrix turns on, and a picker submitting `global` regardless would hand instance-wide access to an operator who asked for one project. The test owns its project because two stock projects are both named `Starter Project`, told apart in the picker only by a ` — <owner>` suffix → `enterprise/authz/access-control-ui.spec.ts`
- [-] **Revoking on the screen removes the assignment at the API** — the confirm dialog names the role and the user losing it, and the state is read from the admin listing afterwards rather than from the row disappearing. Since 1.13 revoking is the `Revoke <username>` item of the row's `Actions` menu; it and the dialog's `Revoke` are addressed separately → `enterprise/authz/access-control-ui.spec.ts`
- [-] **A shared editor cannot publish the owner's flow as an A2A agent** (#2554): with a `write` share the editor renames the flow (`200`), but changing `a2a_enabled` or `a2a_card_overrides` is refused `403 Cannot change … of a flow you do not own.` on both `PATCH` and the `PUT` upsert, and the owner reads the flow back unpublished. Sending the value the flow already has is accepted: the guard refuses a change, not the field. `developer` on the flow's project gets the same `403`, so the rule is "the actor is not the owner", not "the access came from a share". The owner's identical `PATCH` publishes it. On OSS these guards are unreachable, since a non-owner gets `404` first (#2553) → `enterprise/authz/shared-edit-ownership-bound-fields.spec.ts`
- [-] **A shared editor cannot move the owner's flow**: a `folder_id` pointing to another of the owner's projects or to one the editor owns, and any `fs_path`, are refused `403` on `PATCH` and `PUT`. A `workspace_id` in the `PATCH` is discarded (`200`, unchanged) because the route replaces it with the owner's workspace before the guard compares it, so the `Cannot change workspace…` guard is unreachable; asserted exactly so the day it becomes reachable is named → `enterprise/authz/shared-edit-ownership-bound-fields.spec.ts`
- [-] **A shared editor cannot take ownership of the flow**: `PUT` with `user_id` set to the editor is refused `403 Cannot transfer ownership of a flow you do not own.`, the same `PUT` naming the current owner is accepted, and a `user_id` in a `PATCH` is discarded (`200`) because the `PATCH` body model has no such field. The owner is unchanged either way → `enterprise/authz/shared-edit-ownership-bound-fields.spec.ts`
- [ ] Cross-replica convergence — needs Redis and a second replica: without one `invalidation.listener_connected` is `false` while the policy still resolves `active`, so a single-container assertion would measure nothing. **Recipe measured out; blocked only on machine memory** (a second Langflow replica costs ~1.1 GiB against an 8 GiB local Docker VM already holding six): the variable is `LANGFLOW_AUTHZ_REDIS_URL` (`src/authz/policy_invalidation.py`), so it takes a `redis:7-alpine` on `langflow-ee-net`, the RBAC container recreated with `LANGFLOW_AUTHZ_REDIS_URL=redis://redis-ee:6379/0`, and a second replica on another port sharing the same `LANGFLOW_DATABASE_URL`. The assertions are then `listener_connected: true` on both, and a grant written through replica A flipping replica B's enforcement with no restart, `seen_revision` / `observed_revision` converging

#### 22.7 Admin Console Shell (`/admin`)

> The console is the surface § 21 names as Enterprise-owned; its nine screens (seven on 1.12;
> the base path moved from `/admin-ee`, now a legacy redirect, on 1.13) are governed
> from here and nowhere else. This subsection is the **shell** contract only — that each
> screen resolves, is the one its tab claims, and loaded its own data. What each screen lets
> an operator *do* is a follow-up per tab, and every one of those depends on this: an
> assertion about a filter or a dialog passes vacuously against a screen that never rendered.
> Needs the RBAC variant (§ 22.6) — `access-control` and `audit-logs` read `/authz/*` and
> have nothing to load without it.

- [-] Each of the nine screens deep-links to itself: the URL does not redirect to a default tab, the strip marks it selected, `enterprise-admin-tab-<route>` is its panel with the tab's label as accessible name, its own subtitle renders — the screen's header copy, because candidate testids describe an instance *state* — **and its own API read answered 2xx** — all nine paint the same chrome, so an assertion on chrome would pass against any of them → `enterprise/admin-console/console-tab-contract.spec.ts`
- [-] The tab strip opens the screen each label names, asserted over all nine rather than assumed from the label — `Components` is `/admin/catalog`, so the mapping is already not derivable from the text → `enterprise/admin-console/console-tab-contract.spec.ts`
- [-] **The legacy `/admin-ee` links still land on the screen they named** — every `/admin-ee/<route>` redirects to `/admin/<route>`, `/admin-ee/security` to the renamed `/admin/authentication`, and `/admin` to the first screen → `enterprise/admin-console/console-tab-contract.spec.ts`
- [-] No screen in the console renders an unresolved i18n key, failing with every offending screen and string named. The guard of #1563, where `users-groups` shipped 17 raw `admin.*` keys; fixed on the 2026-08-27 image and unwitnessed until now. Matching is unanchored and covers `aria-label`/`title`, because the serious one — the delete-account button's accessible name — reaches the DOM composed (`admin.deleteTitle — langflow`) and an anchored pattern finds only the harmless column headers. Measured against the build that shipped the defect: 9 keys; against the current one: 0 → `enterprise/admin-console/console-tab-contract.spec.ts`
- [-] The signed-in break-glass account is inoperable on the screen **and** refused by the API as **two distinct guards** — on screen `Delete user` and both Edit-user switches are disabled, each naming its reason; at the API deactivation (`403`) and demotion (`409`, the self-protection wording since 1.13) are refused as **self**-protection while deletion answers `409` naming the **break-glass** account. A disabled control over a permissive API is a screen that only looks protective, and the disabled state is what stops anyone finding out by hand → `enterprise/admin-console/users-groups-account-lifecycle.spec.ts`
- [-] Cancelling the delete dialog issues **no write** for that account and leaves it listed — asserted on the request, not only on the listing, because reading the state right after the click races the deletion it is meant to detect: the force-fail that swapped `Cancel` for `Delete` passed against the state-read version → `enterprise/admin-console/users-groups-account-lifecycle.spec.ts`
- [-] Confirming the dialog removes the account **at the API**, not merely from the table — a row disappearing is a render, the listing is the state. Since 1.13 the delete answers `202` and erases in the background, so the listing is polled and the row read after a fresh load → `enterprise/admin-console/users-groups-account-lifecycle.spec.ts`
- [-] Both switches change the **account**, read back from the API rather than from the control that was clicked, each saved through the **Edit user** dialog's `Save Changes` (1.13; they were row toggles with a confirm on 1.12) — a toggle that flips its own state and sends nothing is invisible to any assertion made on the toggle → `enterprise/admin-console/users-groups-account-lifecycle.spec.ts`
- [ ] The delete dialog does not name the account it is about (*this user*) while the edit dialog on the same screen does — the pattern exists and is applied to the reversible action, omitted from the irreversible one. Recorded in #1633 for a product decision; asserting it today would assert an opinion
- [-] The audit screen's **default view narrows and says so on its controls** — since 1.13 the first read of `/api/v1/audits` carries `kind=action` and a `since`, while `Time` reads *Last 7 days* and the checkbox is unticked; it also carries `exclude_action=audit:read`, which no control states and which is pinned. Denials live in the excluded class, so an operator asking "was X denied?" sees nothing until they tick it; a build that changed what the default hides without changing what the controls say would be invisible → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [-] Ticking **Include permission checks** drops `kind` from the query (`exclude_event` on 1.12) — the control changes what is fetched, not only itself → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [-] The **Result filter narrows server-side and every visible row matches**, over a denial this run seeded under a username that cannot pre-exist. A deny row reads *Denied* (a denied action *Failed*). Both halves are needed: "every row is a deny" alone was satisfied by denials the container already held, measured by a mutation that removed the seed and stayed green → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [-] A **Resource label sends the API's value, not its own text** (the *Event type* filter on 1.12) — *Connections & sign-in* → `resource_type=sso_connection`. A screen that sent the label would filter nothing and still look filtered → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [-] **Flows and Projects stay offered and read the unified feed although the superuser is refused their per-resource sources** — the `limit=1` probes of `/api/v1/flows/audits` and `/api/v1/projects/audits` answer `403 Permission denied` to the RBAC superuser by design (`audit_read` is custom-role-only, Enterprise `c86afb69`), the filter still offers both, and picking each reads `/api/v1/audits?resource_type=flow|project` → `200` with no listing read of the refused source. Closes the screen half of #2263 → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [-] **The Flows and Projects views list the flow and the project this run created** — their `flow:create` / `project:create` events, read from the feed by id, are each listed as `audit-row-<event id>` after picking the view. They exist only with `LANGFLOW_AUDIT_ENABLED=true`, a second audit switch beside `LANGFLOW_AUTHZ_AUDIT_ENABLED` that the Enterprise docs do not mention: without it both views are empty for every role, in the ordinary empty state. The lane's start script sets it, and the test fails naming the variable when the events are missing (#2530, LE-3527) → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [-] **Export downloads the filtered set, not the visible page** — since 1.13 a browser download of `/api/v1/audits/export` carrying the active filter and no `limit`, and the **file** is asserted: its name, its header, every row a deny, this run's seed among them. On 1.12 only the request could be asserted, because the XHR export was deduplicated into producing nothing (#1639, structurally obsolete now) → `enterprise/admin-console/audit-log-filters-and-export.spec.ts`
- [ ] The audit screen's `User` combobox and pagination — neither is where the screen can mislead an operator about what the log contains
- [-] **Approving a provider writes the alias its dialog displayed** — since 1.13 approval is the `Add provider` dialog (the recommended cards are gone), which shows the `Credential alias` and writes the scope as a hidden default; the governance record is keyed on that alias, scoped `workspaces: ["all"]`, `status: "active"` and attributed to the approver, and `approved_provider_ids` gains exactly that provider. The displayed terms are the INPUT to the operator's decision, so a screen that shows one scope and writes another is wrong in a way no API test can see → `enterprise/admin-console/provider-approval-terms.spec.ts`
- [-] An approved provider is reported **pending credentials, not ready** — under *Needs attention* naming what is missing, and `Pending` in *Available Providers*. Approval is a policy act and makes no model callable; a screen reporting *ready* would tell an operator their platform can use a provider nothing can authenticate to → `enterprise/admin-console/provider-approval-terms.spec.ts`
- [-] **Dismissing the reminder is not revocation** — it issues no write, the approval stands, and the provider stays listed under *Available Providers*. Both directions matter: silent revocation would surprise an operator into an outage, and dropping the row would hide an approved provider from the only screen listing it → `enterprise/admin-console/provider-approval-terms.spec.ts`
- [ ] The provider screen's `Configure` credential flow — it needs a real credential, which is what keeps the approval spec keyless and runnable on any Enterprise instance (the `Add provider` dialog itself is keyless and covered above since 1.13)
- [ ] `expected_revision` as optimistic concurrency over the policy bundle: a stale revision is refused. An API property rather than a screen one
- [-] With no provider approved, the models screen **names what is missing and links the fix** — *No model providers available* plus a link to `/admin/providers`. The state a fresh instance is in, and the only guidance an operator gets → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] **Approving a provider populates the model catalog with no credential** — the assumption that this screen needed one is why it was scheduled last, and it is wrong → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] **Approved is not available, and the row agrees with the policy** — `Pending` and `Hidden` while `enabled_model_keys` is empty. A row reading `Visible` over an empty policy, or the reverse, would tell an operator the platform offers models it cannot call, and neither surface alone catches it → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] The expanded row **states the governance terms it inherited from the approval** — *All workspaces* / *All environments* — and lists every model `Disabled`. Two screens describing one decision; a drift between them is invisible from either alone → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] **Entering edit mode offers one `switch` per model and writes nothing yet** — a screen that wrote on entering an edit mode would be surprising in the worst way and nothing else would notice. (`Edit models` was filed as opening nothing, #1659, on three measurement errors — looking for a dialog, reading a shrinking panel as a collapse, and counting `button` where the control is a `switch`. Closed invalid) → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] **Enabling a model and saving lands exactly that model in the policy** — `PUT /api/v1/model-availability-policy`, keyed on the model the switch **named** rather than on a position → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] **Enabling a model does not make it visible while the provider has no credentials** — the row stays `Pending` / `Hidden`. Availability and builder visibility are different axes and the screen does not conflate them; the natural assertion (*the row stops reading Hidden*) is **false**, and asserting it would have manufactured a defect → `enterprise/admin-console/model-availability-terms.spec.ts`
- [-] **`Cancel` discards the edit**, asserted on the request rather than on a state read taken immediately after → `enterprise/admin-console/model-availability-terms.spec.ts`
- [ ] `Edit provider access` and the `Configure` credential flow on both the providers and models screens — they need a real credential, which is what keeps these two specs keyless and runnable on any Enterprise instance
- [ ] Role assignment as a per-tab flow — the last of the console follow-ups, gated on the shell above

---

## serving/ — Serving-Plane End-User Identity (1.12)

> **New area (2026-08-25).** The *on* half of § 1.9. Langflow 1.12 lets a trusted
> gateway scope per-user chat memory with a request header, so two end users
> sharing one `session_id` do not read each other's history
> (`langflow-ai/langflow` #14443, #14550). The feature is configured entirely by
> instance-global environment variables, which is why it is its own area rather
> than more bullets under `api/flows/`: it needs a **different container**, reached
> through the `@serving` lane selector and
> `./scripts/start-langflow-serving-identity.sh` (#1582).

> **One file per container state**, one per row of the contract (plus a second
> trusted-state file for the job boundary, § 23.4) — a spec cannot restart its own instance, and a single file that
> detected the state would have to branch inside its tests, hiding which row was
> actually asserted. Every file opens with a **fail-closed configuration guard**:
> the configuration is exposed by no API, so it is probed by running the flow, and
> a mismatch **fails** naming both readings and the exact invocation that produces
> the state the spec needs.

> **None of these can be `@stable`** — nothing runs `@serving` on a cron, so the
> tag would mark a test that never runs (#1010). The four-configuration contract
> is in `docs/serving/end-user-identity-lane.md`.

#### 23.1 Isolation, when the header is trusted

- [-] Configuration guard: the instance names the header **and** trusts it, told apart from its three siblings by two probe runs — an *identified* request is `200` and scoped under `trusted` **and** under `required`, so only the identity-less run separates them → `serving/end-user-identity-isolation.spec.ts`
- [-] `POST /api/v2/workflows` as `alice` then `bob` on one `session_id` resolves to `alice::<S>` and `bob::<S>`, 2 messages each, **and the bare `<S>` holds 0** — that last clause is the boundary: a merge that scoped the read but also wrote to the unscoped session leaves both per-user counts correct while a third client on plain `<S>` reads everybody's history → `serving/end-user-identity-isolation.spec.ts`
- [-] `POST /api/v1/run/{id}` isolates identically, through a minted `x-api-key` → `serving/end-user-identity-isolation.spec.ts`
- [-] An identity-less run reports `anon::<uuid>` and persists **nothing**, asserted over the whole flow (`?flow_id=`) rather than the session it reported — checking the reported session confirms it did not write *there* while saying nothing about whether it wrote somewhere else, which is exactly what a scoping bug does → `serving/end-user-identity-isolation.spec.ts`

#### 23.2 Named but untrusted — fail-closed *and* fail-silent

- [-] Configuration guard: the header is named and **not** trusted (both probe runs anonymised) → `serving/end-user-identity-untrusted.spec.ts`
- [-] An identified run answers `200 completed` while being anonymised to `anon::<uuid>` and persisting zero rows anywhere in the flow — the `200` is asserted on purpose: this configuration is fail-closed for security and fail-**silent** for operations, so an operator who names the header and forgets the trust flag has a working-looking instance that remembers nothing, instance-wide → `serving/end-user-identity-untrusted.spec.ts`
- [-] A whitespace-only header value is treated as **absent**, never as a scope named `"   "::<S>` that every client would collide on, and two consecutive blank runs on one session get **different** uuids — the anonymous scope is minted per *request*, which is what makes "remembers nothing" exact rather than approximate → `serving/end-user-identity-untrusted.spec.ts`

#### 23.3 Required — refused, on every surface

- [-] Configuration guard: an identity-less request is refused while an identified one is scoped → `serving/end-user-identity-required.spec.ts`
- [-] `POST /api/v2/workflows`: an identified run is `200`, scoped and persisted; an identity-less one is `401` with `detail.code: "END_USER_IDENTITY_REQUIRED"`; a whitespace-only value is refused the same way. Asserted on the **code**, not the sentence — the code is what a gateway branches on — plus one property of the message: that it **names the configured header**, since an operator running a non-default name needs the error to say which one is missing → `serving/end-user-identity-required.spec.ts`
- [-] `POST /api/v1/run/{id}` refuses with the same code and accepts an identified run — the accepted half is asserted because a guard that refuses everything is as broken as one that refuses nothing, and would pass a spec that only checked the `401`s → `serving/end-user-identity-required.spec.ts`
- [ ] `serving_internal_mcp_hosts` (#14550 phase 4) — the fail-closed outbound allowlist that forwards the identity only to operator-allowlisted internal hosts. Needs an internal MCP host to point at
- [ ] `serving_trace_end_user` and the end-user span link (#14616) — needs an OTLP collector, which this repo has none of (`otlp|opentelemetry` returns zero matches across `tests/`, `docs/`, `scripts/` and `.github/`)

#### 23.4 Job lifecycle, when trusted — another end user's job is refused (#14550 phase 3)

> A second file on the **trusted** container (#2047). The end user lives in `job_metadata['end_user_id']` because `job.user_id` is the shared service account for everybody, and every call carries the auto-login **superuser** on purpose: on the serving plane the service account is a superuser, so the bypass upstream suppresses when the feature is on is exactly what is under test. The job is a Human Input run parked at `suspended`, so a refused stop or resume can be checked for side effects. Each refusal is asserted for `bob` **and** an anonymous caller, and compared **whole-body** against the response for a job id that never existed — `404`, not `403`, is how upstream avoids revealing that the job exists. The configuration guard runs in `beforeAll`: on a default or untrusted instance `bob` *reads* `alice`'s job, so without it every refusal would go red as a false leak.

- [-] Status read and enumeration: `GET /api/v2/workflows?job_id=` answers the owner `200 suspended` and everyone else the never-existed job's `404 JOB_NOT_FOUND`; `GET /api/v2/workflows/pending?flow_id=` lists the job (with `session_id: "alice::S"`) for its owner and `[]` for everyone else — the empty list is the check that matters most, since that door needs no job id at all → `serving/end-user-job-lifecycle-gating.spec.ts`
- [-] `POST /api/v2/workflows/stop` is refused with the never-existed job's `404`, the job is **still suspended and still listed** for its owner afterwards, and the owner's identical stop cancels it — without that positive control, a stop that 404s everyone passes every refusal → `serving/end-user-job-lifecycle-gating.spec.ts`
- [-] `POST /api/v2/workflows/{job_id}/resume` with the **real** `request_id` and an allowed decision is refused the same way and leaves the job suspended; the owner's identical resume is then accepted and completes the run — the pending request is single-use, so that `200` proves the refused resume consumed nothing (an accepted-behind-a-404 resume would leave her a `409 NOT_RESUMABLE`) → `serving/end-user-job-lifecycle-gating.spec.ts`
- [-] `GET /api/v2/workflows/{job_id}/events` (re-attach) is refused the same way on a finished job, while the owner's replay carries her own `add_message` in `alice::S` — the content the `404` withholds. Not in #14550's phase 3 list, but the same guard upstream applies to the fourth door, and a partial rollout across doors is the likely regression → `serving/end-user-job-lifecycle-gating.spec.ts`

## integrations/ — Dedicated Integrations (1.13)

> **New area (2026-09-21).** Langflow 1.13 ships **Dedicated Integrations** (upstream
> epic LE-2398, cards INT-1..14): a `Connection` entity with server-side credentials, a
> versioned capability manifest, integration policy, and 23 native connector components
> across three new catalog categories (`google` extended, `microsoft` and `slack` new).
> Measured on `1.13.0.dev19` — the image the daily runs — the whole surface is already
> served: ten API routes, twenty capabilities, and the `/settings/connections` page. It
> is its own area rather than more bullets under `api/flows/` or `ui-ux/` because the
> subject is one entity crossing both layers, and because `@settings` covers that page
> as navigation while these bullets are about the connection contract.

> **No lane selector and no OAuth app.** Unlike `serving/` and `enterprise/`, this needs
> no second container and no environment variable: the `ENABLE_INTEGRATIONS` gate the
> upstream design declares (surface A9) is wired nowhere in the nightly. The credential
> harness is `ConnectionCreate`'s own `credentials` object — a planted token reaches
> `status: ready`, which is what lets the specs assert the secret boundary against a
> sentinel with no provider account in play. Connections are owner-scoped and the suite
> shares one superuser, so **no bullet here may be satisfied by a list length**: every
> read filters on the unique name the test created.

> **What this adds over upstream's own tests.** `design/dedicated-integrations/ga-checklist.json`
> (INT-14, 2026-09-18) lists fifteen GA items; thirteen read `validated` and twelve of
> those carry **zero** frontend evidence — all proved by Python unit tests in-process. The
> two `pending-signoff` items are live tenant consent and the **Connections UI** itself.
> These bullets are the black-box, user-reachable half, not a second copy of
> `test_connections.py`. First batch: #1966–#1971.

#### 24.1 Connection lifecycle contract (#1966)

- [x] `POST /api/v1/connections` answers `201` with the exact `ConnectionRead` key set, and `GET` lists the row matched **by its unique name** — never by index or list length → api/connections/api-connections-lifecycle.spec.ts
- [x] The `422` shapes, one per cause: missing `provider_key` / `name` / `executing_identity`, a `name` violating `^[a-z0-9]+(?:_[a-z0-9]+)*$`, an extra key (`extra_forbidden`), and `executing_identity` sent as a string instead of a descriptor object → api/connections/api-connections-lifecycle.spec.ts
- [x] `PATCH` renames and flips `allow_non_interactive`, and a field `ConnectionUpdate` does not declare (`granted_scopes`, `status`) is refused → api/connections/api-connections-lifecycle.spec.ts
- [x] `DELETE` answers `204`; a repeat `DELETE` and an unknown UUID both answer `404`, with removal **re-read** rather than inferred from the status (#1759/#1777/#1807) → api/connections/api-connections-lifecycle.spec.ts
- [x] `GET /api/v1/connections?provider=` keeps that provider's rows and drops every other: a Google and a Microsoft row each listed under their own provider only, and a well-formed provider id no row carries answers `200 []` (the `422` for a malformed one is in `api-validation-redaction.spec.ts`) → api/connections/api-connections-surface-details.spec.ts
- [x] The rate limits a user meets on the connection routes, asserted rather than avoided (#2302), each counted exactly under a fresh throwaway user: **60** list reads in a minute (the 2 s consent poll's budget, so a login-sized regression is caught) in one bucket shared with `GET …/oauth/registrations` but not with the manifest; **30** writes (the 31st is refused — the issue's *30th* was refused on measurement); **5** `/test` and **5** `/health` (spending `/test` leaves `/health` whole); a spent read bucket refuses no write, a spent write bucket no read or `/test`, and spent probe buckets no write or read; every refusal is `429` JSON with `Retry-After: 60` and one exact body → api/connections/api-connections-rate-limits.spec.ts

#### 24.2 Secret boundary (#1967)

- [x] Two distinct planted sentinels appear in the raw **text** of no client-reachable response — the `201`, the list, `PATCH`, `/health`, `/test`, `/revoke`, `GET /api/v1/integrations` and `GET /api/v1/variables/`. Asserted on the text, not the parsed object: a token nested under an unexpected key survives a key check. `GET /connections/{id}` is **not** in the sweep — that route does not exist, and its SPA catch-all `404` would prove nothing → api/connections/api-connections-secret-boundary.spec.ts
- [x] `has_credentials` is `true` while the create response carries the **exact 16-key** `ConnectionRead` set (and revoke the 17-key one) — asserted as the exact set, never as an absence list for `access_token` / `refresh_token` / `credentials`, which would miss a new field called `token`, `secret` or `envelope` → api/connections/api-connections-secret-boundary.spec.ts
- [x] **A refused body is a response too:** three malformed creates, each carrying both sentinels, answer a redacted `422` with a one-entry `detail` naming its own `type` and `loc` — the langflow#15038 regression (before `1.13.0.dev10` a `422` echoed the offending `input`, i.e. the token) pinned from outside, and at zero write budget since a `422` is refused before the handler → api/connections/api-connections-secret-boundary.spec.ts
- [x] `POST /test` with a `required_scopes` the connection does not hold answers **`200`**, not a refusal, and does **not** name the missing scope: `health` flips to `unhealthy` while `status` stays `ready` and `status_reason` stays `null` — scope coverage describes the request, not the stored credential — re-read from the list rather than re-probed, since `/test` and `/health` are **5 per minute per user** (measured: the 6th answers `429`) and a `VALIDATE` burst is three runs → api/connections/api-connections-secret-boundary.spec.ts
- [x] `status_reason` is `null` on every status a client can reach (`ready` → `expired` via a past `expires_at` + `/health` → `revoked`) → api/connections/api-connections-secret-boundary.spec.ts
- [x] A connection never writes a global variable: the owner's `GET /api/v1/variables/` is the same set before the create, after it and after the revoke and delete — upstream's own rule that connections stay out of `/settings/global-variables`, where provider credentials land → api/connections/api-connections-surface-details.spec.ts
- [ ] `status_reason` as `credential-missing` vs `credential-undecryptable` — the distinction that sends a user to re-authorize versus to fix the instance key. **Not black-box reachable:** `status: error` needs the instance key to change under a stored envelope, the envelope row to vanish, or an OAuth failure, which needs a registration — since #2301 every lane carries fake ones, and a denied callback reaches `status: error` with `oauth-denied`, which #2307 covers. The enum also has five values, not two, and `_record_failed_authorization` writes a reason **without** setting `error`, so "a reason implies error" is not a contract to assert
- [x] The OAuth callback's controls, each read from the row it leaves behind: without the browser-binding cookie it answers `400` and consumes nothing (the same `state` completes afterwards); a `state` completes neither on another provider's callback path (`error` / `oauth-failed`, the provider mix-up) nor twice; a newer `oauth/start` supersedes the older one; a denial on a row holding a credential records `oauth-denied` and keeps it `ready`, and the next `/health` still reads the credential. Every refusal is the same HTML page with `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` → api/connections/api-connections-oauth-callback.spec.ts
- [x] The two OAuth routes a browser reaches, the callback and the Desktop handoff (a per-IP bucket each, 5/minute), answer an HTML `429` *"Too many OAuth attempts"* with `Retry-After: 60` and the same three headers, while `oauth/start` (per user) answers the JSON `429` every other route uses → api/connections/api-connections-oauth-callback.spec.ts

#### 24.3 Capability manifest and effective policy (#1968)

- [x] Every provider row carries the exact 8-key `IntegrationProviderRead` set and every capability the exact 15-key one (`required_scopes` and `conditional_scopes` joined on `1.13.0.dev47`, #2310), with `risk`, `identity`, `substrate` and `maturity` — and each conditional scope's `role` and `condition.kind` — asserted against the **declared** upstream domain and not the measured one — `risk` has a third value (`destructive`) and `substrate` a third (`mcp`) that nothing ships yet, so pinning what is shipped would redden the first INT-10..12 capability. Shape per row, never a count → api/connections/api-integrations-manifest.spec.ts
- [x] **Cross-check:** each capability's `component_ref` matches exactly one `ext:<bundle>:<component_ref>@official` key of `GET /api/v1/all`, in any bundle, **and** that entry's own `namespaced_id` is that key, indexed over real categories only (`component_display_names` is a lowercased metadata map, not a category). No upstream test crosses the manifest and the catalog, so a component renamed on one side is a placed node that cannot resolve and nothing sees it. Carries a non-vacuity floor: `component_ref` is nullable upstream, so a loop that skipped nulls would pass having checked nothing. The bundle is not predicted from the provider id: Confluence's components are `ext:confluence_integrations:…` under provider `confluence` (`1.14.0.dev23`, #2411), and the product resolves `component_ref` by class name in any bundle → api/connections/api-integrations-manifest.spec.ts
- [x] Capabilities sharing an `auth_profile_id` declare the same `identity` — the observable half of upstream's profile↔identity check, and what makes the `slack.bot.*` / `slack.user.*` split (`bot` against `user_delegated`) asserted without hardcoding that slack ships both → api/connections/api-integrations-manifest.spec.ts
- [x] `enabled` and `connection_count` are derived: the invariant `enabled === (approved && connection_count > 0)` on every row of every read, plus one seeded connection moving `microsoft` from `c0` to `c0 + 1` and back while the `slack` control does not move at all — asserted as a delta against a baseline read inside the test, never as an absolute, since the suite shares one superuser. Removal is re-read from the manifest, never inferred from the `DELETE` status (#1759/#1777/#1807) → api/connections/api-integrations-manifest.spec.ts
- [x] `allowed: true` / `blocked_policy_key: null` on every capability **while** `/policy/effective` reports `unrestricted: true`, an empty `blocked_action_keys`, `managed_externally: false` and `approved_provider_ids` deep-equal to both `loaded_provider_ids` and the manifest's provider ids — the two endpoints asserted as agreeing, so a future policy change cannot be silently one-sided → api/connections/api-integrations-manifest.spec.ts
- [x] Every capability is governable: each `policy_keys` entry parses as `integrations.<provider_id>.<action>` inside its **own** provider's namespace (≥3 non-empty segments, lowercase identifier syntax), and `deployment_contexts` is a non-empty, duplicate-free subset of {hosted, self_managed, desktop, headless}. A key outside the grammar is a manifest bug — governance blocks on these, so the operator could never block that action. The body is the exact `{deployment_context, providers}` key set on every read (the top-level `deployment_context` arrived with upstream #15333 on `1.13.0.dev26`, #2074), inside its declared {self_managed, hosted, desktop} literal, and reads `self_managed` on an instance that never sets `LANGFLOW_CONNECTION_OAUTH_CONTEXT` — the default no upstream test covers and the one under which the dialog offers the Slack token method → api/connections/api-integrations-manifest.spec.ts
- [x] `deployment_contexts` is documented as filtering (*"not offered here"*) and read nowhere — #2074 measured a `hosted` instance still listing the Socket Mode capabilities that exclude it. On this lane's `self_managed` every capability includes the context, so filtering and no filtering list the same set: the spec asserts that blind spot, and fails the day a capability drops `self_managed` and the filter becomes observable → api/connections/api-connections-surface-details.spec.ts
- [x] The KB connector catalog (`GET /api/v1/knowledge_bases/connectors`) carries the exact seven-key entry: `folder` names no provider and no scope, `google_drive` reads `google` + `drive.file`, `onedrive` and `sharepoint` read `microsoft` + `Files.Read` — and every credentialed connector's provider is in the manifest and asks only for scopes that provider's capabilities declare, so its ingest is not bound to stop at `scope-missing` → api/connections/api-connections-surface-details.spec.ts
- [x] A blocked action (`blocked_integration_action_keys`) leaves discovery and stops building: `/integrations` drops the capability while its provider stays listed (`include_blocked` shows it `allowed: false` with its `blocked_policy_key`), `/all` drops the component while another Google one stays, and `POST /custom_component` with its own code answers `404 {"detail": "Integration not found"}` — each next to its unblocked control. `unrestricted` stays `true`: the schema defines it as *no provider ceiling*, so the manual-QA reading of it as a defect is recorded as the documented contract, not a `test.fail()` (#2299) → governance/integration-policy-enforcement.spec.ts
- [x] Mutations are refused per **provider**, not per action, with one `403 policy-blocked` body: a partial block refuses nothing; every action blocked refuses create and `oauth/start` (even naming a real registration) and drops the provider from `oauth/registrations`, but not `health`, while a provider whose triggers alone stay allowed is still offered and still starts consent (langflow#15809); a provider outside the ceiling (`approved_integration_provider_ids`) refuses create, `test`, `health` and `oauth/start` — `oauth/start` before its own registration check — and a refusal stores no row and writes no `health_checked_at` → governance/integration-policy-enforcement.spec.ts
- [x] A saved flow is refused at run time before its component runs: `POST /api/v1/run` answers `500` with the component's own input error when allowed, `403 policy-blocked` naming the key (`details.policy_key`) when the action is blocked, and the *outside the approved integration set* message under the ceiling — no provider is ever called → governance/integration-policy-enforcement.spec.ts
- [x] Policy data is operator-only (`include_blocked` → `403` on `/integrations` and `/all`, the bundle unreadable and unwritable, `blocked_action_keys: []` for a non-superuser while the operator reads the key); the bundle write validates the key form and the actions a **loaded** provider declares (`422`), refuses a stale `expected_revision` (`409`), moves no revision when it refuses, and accepts a key for a provider not yet installed; rollback writes a new `source: rollback` revision that restores discovery → governance/integration-policy-enforcement.spec.ts

#### 24.4 The `/settings/connections` page (#1969)

- [x] `sidebar-nav-Connections` reaches the page through the account menu and Settings, marked active, and the subtitle promise renders verbatim — *"Third-party accounts (like Google, Microsoft 365 and Slack) that your flows use to act on your behalf. Tokens stay on the server and are never shown here."* (reworded by langflow#15825) — the user-facing half of § 24.2 → core-functionality/integrations/connections-page.spec.ts
- [x] The empty state reads *"No connections yet."* and still offers `add-connection` — reached through a search nothing matches: the page has ONE empty state for any empty view, and a shared superuser is never guaranteed an empty list → core-functionality/integrations/connections-page.spec.ts
- [x] A row seeded through the API renders its display name, handle, owner, account — the account line **and** the executing-identity line beneath it (*The signed-in user* / *A bot*, since langflow#15263), each exact, so a subtitle that ignored the connection fails — status badge, **and both** the scope count and the abbreviated scope list (screen-reader text) — a count alone passes on an empty list → core-functionality/integrations/connections-page.spec.ts
- [x] The `Mine` / `Instance` / `Other users` views (tabs on 1.13.x, the Owner select from 1.14.0.dev23 — langflow#16254) each hold only their own ownership kind — a `user`-owned connection, an `instance`-owned one, and another user's private one, which must stay out of a superuser's `Mine` (the defect langflow#15182 fixed) and whose Owner reads *Other user* (*Shared* until langflow#15263) → core-functionality/integrations/connections-page.spec.ts
- [x] Search keeps the row its name, handle or account matches and drops a second seeded one, asserted as *"the other row is gone"* rather than as a total → core-functionality/integrations/connections-page.spec.ts
- [x] The status badge per state reachable from outside — `Ready`, `Pending` with *Authorize*, `Expired` and `Revoked` with *Reconnect*; `Error` is reached only through a failed OAuth callback, which the wizard spec covers (bullet below) → core-functionality/integrations/connections-page.spec.ts
- [x] The Add / Reconnect wizard, walked up to consent with the test playing the provider (a context route redirects the popup to the real callback): every scope a Google action needs is listed with that action's risk, Slack offers *Sign in with Slack* / *Paste a token*, the registration picked (from two) is the one `oauth/start` names, and the dialog reports a denial, an expired sign-in link and a closed sign-in window in their exact copy while the row records `oauth-denied` / `oauth-expired`; a lost sign-in window still learns the provider's later denial (langflow#15816); an unfinished Add leaves nothing behind (*Cancel* deletes it; from `1.14.0.dev10` a failed one is deleted at once and *Try again* creates it anew, langflow#15952, asserted by served version), and an abandoned *Reconnect* writes nothing and leaves a `ready` row as it was, while a Microsoft *Reconnect* asks for `offline_access` without marking it *Granted* (langflow#15780). *Handle* and *Display name* explain themselves (from `1.14.0.dev26` the handle is the display name and the dialog asks for it only), each OAuth provider links its own *Setup guide* (langflow#15796), and a Microsoft scope that only some inputs need is marked *For some inputs* (langflow#15810). With no registration (mocked list) the setup help names `LANGFLOW_CONNECTION_OAUTH_REGISTRATIONS` and copies `<origin>/api/v1/connections/oauth/<provider>/callback`. From `1.14.0.dev23` *Provider* is a combobox whose options are the manifest's `display_name`s (langflow#15951, #2413), picked by served version → core-functionality/integrations/connection-oauth-wizard.spec.ts
- [x] The `Error` badge: a `pending` row authorized from the page (`authorize-<name>`) and denied by the provider shows `Error` with *"The provider denied authorization."* under it, and a Reconnect's *Cancel* keeps the row → core-functionality/integrations/connection-oauth-wizard.spec.ts

#### 24.5 Row actions and the non-interactive opt-in (#1970)

- [x] `allow_non_interactive` is **off by default**, read from the API and from the opt-in's switch (`aria-checked`) — a default flipped to on is a silent privilege grant, and this is upstream's own risk #8 → core-functionality/integrations/connections-row-actions.spec.ts
- [x] Toggling it in the UI produces the direction-specific toast, flips the switch **and** the API agrees. The menu item itself is a plain `role=menuitem` with no state, but it contains a `role=switch` (`unattended-<name>`) whose `aria-checked` IS the state — the "not programmatically readable" premise measured the wrapper, not the switch → core-functionality/integrations/connections-row-actions.spec.ts
- [x] `PATCH allow_non_interactive` through the API is reflected on the switch after a reload — upstream's *"show state set through the API too"*, verbatim → core-functionality/integrations/connections-row-actions.spec.ts
- [x] `Rename` (a native `window.prompt` prefilled with the current name) updates the row and the API together; `Delete` stays locked until `Revoke` removes the credential; `Revoke` moves the badge to `Revoked` and the status agrees, with the toast chosen from the response's `provider_revocation` — `not_applicable` for a pasted token, so the page says the token may still be valid at the provider (#2291); `Delete` removes the row and the id is gone from a re-read of the list — not from a follow-up `GET` on the item path, which answers `404` for a live connection too → core-functionality/integrations/connections-row-actions.spec.ts
- [x] `provider_revocation` per reachable credential — `not_applicable` for a `pending` row, a pasted Google token and a repeat revoke; `failed` for a pasted Slack app-level token (`xapp-`), which `auth.revoke` refuses with or without egress — and the page shows `failed` as its own toast (*"…but provider revocation failed…"*) on another user's row revoked from the **Other users** view (a tab until `1.14.0.dev23`, the Owner select since — #2409). `revoked` and `unsupported` need an OAuth binding only the callback writes (#2301). `DELETE` of a `ready` row (accepted, revoking first) against the page's locked *Delete* is already pinned by the lifecycle and row-actions specs → api/connections/api-connections-surface-details.spec.ts
- [x] `Check credential` (`POST /test`) stamps `health_checked_at` and moves *Last check* off `Never` — **not** asserted: that `healthy` proves a working credential, since the endpoint answered `healthy` for a planted fake token with no provider configured → core-functionality/integrations/connections-row-actions.spec.ts
- [x] A non-interactive caller resolves a user's connection only with the owner's opt-in, and an instance connection regardless of its own flag — a webhook run (off → on → off, the last refused on the very next run), a resumed v2 HITL job (the same job resolved it before the pause and is refused after the resume) and a KB connector ingest (`403` `non-interactive-opt-in-required` before any run exists; with the opt-in on, past the principal to `scope-missing`) — each contrasted with the interactive Playground build resolving the same row. The public, MCP, A2A and v2-host cells this bullet used to hold are § 24.7 → api/connections/api-connections-resolution-non-interactive.spec.ts
- [x] An owned connection shadows an instance connection with the same handle, and a refused owned row never falls back to it (the instance row resolves only once the owned row is gone); a Slack app-level token (`xapp-`) is refused `listener-only` in an interactive build and in a webhook run with the opt-in on. That an instance row ignores the opt-in rests on a decision record still `proposed` upstream — recorded in the spec doc → api/connections/api-connections-resolution-non-interactive.spec.ts

#### 24.6 Saved-flow contract and node surfaces

- [x] The manifest names exactly the providers the served version ships — Google, Microsoft 365 and Slack, plus GitHub from `1.14.0.dev7` (upstream #15957, #2360), Jira from `1.14.0.dev10` (upstream #15952, #2377), and Confluence, Discord, GitLab, Salesforce, ServiceNow, Telegram and WhatsApp from `1.14.0.dev23` (#2411) — so a new provider fails by name. Every action the manifest names is in its own provider's group under **Bundles** (`disclosure-bundles-<provider>`, `…-microsoft 365` for Microsoft). A legacy one (catalog `legacy: true`, Telegram's *Send Notification* on `1.14.0.dev26`) is in no group, since the default palette hides it, and its `replacement` is in its provider's group. Triggers, split by the catalog's `metadata.trigger_kind`: from `1.14.0.dev4`, where `ENABLE_TRIGGERS` is on, each one is in its own provider's group; before, while the palette filters on that marker, none is in any group. The served version decides which is asserted (#2336). A group is asserted to *contain* its actions, never to equal them (Google also lists four components the manifest does not own). Every Slack action's name ends in *"(as user)"* or *"(as app)"* matching its capability's identity — the "runs as" label that tells `slack.user.send` from `slack.bot.post` (A4) → core-functionality/integrations/connector-node-picker.spec.ts
- [x] Every manifest action, read at run time (5 Google, 8 Microsoft 365, 7 Slack on `1.13.0.dev47`; plus 8 GitHub from `1.14.0.dev7`, 5 Jira from `1.14.0.dev10`, and 4 Confluence, 2 Discord, 9 GitLab, 3 Salesforce, 4 ServiceNow, 3 Telegram and 3 WhatsApp from `1.14.0.dev23`, each skipped before it), lands on the canvas from the sidebar search with its connection field unbound, a legacy one after switching on *Show Legacy Components*, reading *"Select a <provider> connection"* → core-functionality/integrations/connector-node-picker.spec.ts
- [x] The node-level picker (B5) requests its field's provider (`?provider=`) and lists every connection of it: a usable row with no badge, the unusable ones with their reason — *"Missing gmail.send"*, *"Runs as the instance, not a user"*, *"Pending"*, *"Revoked"*, and on a trigger *"Not owned by the flow owner"* for an instance row and another user's while the flow owner's own row is usable — and no other provider's handle. `instanceRequired` and `instanceOwnedRequired` are not black-box reachable; the spec doc records why → core-functionality/integrations/connector-node-picker.spec.ts
- [x] The requirement line follows the node's inputs (the client half of langflow#15810): *SharePoint/OneDrive: List Items* reads `Files.Read`, adds `Sites.Read.All` with a site and `Files.Read.All` with a drive, and drops `Sites.Read.All` when the site is cleared; a field with no required scope reads *"No scope required"* → core-functionality/integrations/connector-node-picker.spec.ts
- [x] An empty list says how to get a connection (from `1.14.0.dev23` the picker's own **Add connection** button, langflow#16332, #2413), the list stays cached until **Refresh**, and a failed list says *"Could not load connections."* once react-query's retries run out (~31 s). Both lists are mocked: the superuser lists every user's rows, so neither state is reachable on a shared instance → core-functionality/integrations/connector-node-picker.spec.ts
- [x] Picking a row writes its handle into the saved flow (`template.connection.value`), a reload keeps it and **Clear** writes `""`; a handle whose connection was deleted stays on the node with a *"not found"* badge → core-functionality/integrations/connector-node-picker.spec.ts
- [x] `GET /api/v1/projects/{id}/deployment-snapshot` (the backend half of the publication preflight, B10) lists each handle the project's saved flows bind once, with the sorted union of its nodes' `required_scopes`, skips an unbound connector node and needs no existing connection; an empty project answers `422 snapshot_empty`. The issue's `schema_version: 4` is the **artifact manifest's**, built by a function no OSS route calls. Since `1.14.0.dev9` (upstream #15892, #2372) the snapshot carries its own `schema_version` plus `required_variable_declarations`; only a variable declaration raises it (to `7`), and declarations are emitted only under `LANGFLOW_DEPLOYMENT_TYPED_VARIABLES_ENABLED` (off by default, set by no lane), so the snapshot reads `1` with no declaration, asserted with the exact twelve-key body → api/connections/api-connections-surface-details.spec.ts
- [x] A flow export — `POST /api/v1/flows/download/` and the project zip — keeps the handle and carries neither of the bound connection's two planted sentinels; a **malformed** handle (`google/a/b`, `Google/Bad Name`, `nohandle`) is nulled on export only — save, read-back and `POST /api/v1/flows/upload/` keep it as sent, refuting #2298's "nulled on import" premise (#2298) → api/connections/api-connections-saved-flow-contract.spec.ts
- [x] A round trip keeps the class the manifest names: `microsoft.outlook.send`'s `component_ref` is `OutlookSendComponent` while the catalog entry's `name` is `OutlookSendMail`, and the re-imported node keeps the type key, `component_class_name`, `code_hash`, code and handle, and its stored code builds as "Outlook: Send Mail" to `connection-unresolved` before the send could run (the server keys on neither the type key nor the class: Search's code under the same node builds as "Outlook: Search Mail"); imported by **another user**, the handle stops at `connection-unresolved` until that user owns a same-name row, then resolves it (`scope-missing`, which the exporter's scoped row could not produce) — never the exporter's (#2298) → api/connections/api-connections-saved-flow-contract.spec.ts
- [x] A run the **provider** rejects (a planted token with the right scope, Google answers `401`) reads `auth-expired`, flips the connection to `expired`, and leaves no sentinel in the build stream, `monitor/messages`, `monitor/builds`, `monitor/transactions`, the trace list and detail, the Playground's error card or the trace view; needs tracing on and egress to Google (#2298) → api/connections/api-connections-saved-flow-contract.spec.ts
- [x] Field guards: a `ConnectionRefInput(tool_mode=True)` and one defaulting to another provider's handle are refused at code validation (`400`); in Tool Mode no tool takes `connection` as an argument even when the saved template flags it; a saved foreign-provider handle is kept and exported (it is well-formed) and refused at run before any resolution (#2298) → api/connections/api-connections-saved-flow-contract.spec.ts
- [ ] Export and import preserving `ext:<provider>:<Class>@official` across a substrate change — the contract that lets MCP ⇄ SDK ⇄ REST swap without the user reopening the flow
- [x] Cross-user isolation: another user's connection answers `404 "Connection not found"` on `PATCH`, `test`, `health`, `revoke`, `oauth/start` and `DELETE`, byte for byte what a missing id answers (ownership is not an existence oracle), the row is unchanged and absent from the other user's list; an instance row is visible to every user, but only a superuser may create, change or remove it (`403`, exact messages) → api/connections/api-connections-ownership.spec.ts
- [x] Ownership powers: only the owner may **widen** `allow_non_interactive` (the superuser gets `403` *"Only the connection owner may allow non-interactive use."*) while anyone with write access may clear it; in OSS the superuser checks, renames, revokes and deletes another user's row and the owner sees each change; the write limit is keyed per **user** (A's 31st write answers `429` with `retry-after: 60`, B's write from the same client is accepted); deleting a user (`202`, asynchronous since langflow#15470) removes its connections → api/connections/api-connections-ownership.spec.ts

#### 24.7 Which entry points may resolve a connection (#2296)

- [x] Every authenticated interactive entry point resolves both the owner's and the instance's connection — the Playground build, `POST /api/v1/run`, `POST /api/v1/responses`, `POST /api/v2/workflows`, an MCP project behind an API key and the legacy global MCP server — each asserted on the exact connection id and `owner_kind` a network-free probe component reports, never on "it did not fail" → api/connections/api-connections-resolution-entry-points.spec.ts
- [x] An anonymous caller resolves none — the shareable playground and the public v2 route (`connection-not-authorized` + the `anonymous-principal` hint), a public MCP project and a public A2A agent (the not-authorized message; the typed reason is not observable there) — judged by a real read-only connector because public execution swaps custom code, and contrasted with the same flow run authenticated stopping at `scope-missing` → api/connections/api-connections-resolution-entry-points.spec.ts
- [x] An A2A agent behind an API key is held to the anonymous floor too: the probe reports `anonymous-principal`. Code over design — `connection-contract.md` says the authenticated sub-path resolves for its owner, `api/v1/a2a.py` stamps both sub-paths anonymous; recorded in the spec doc, not a `test.fail()` → api/connections/api-connections-resolution-entry-points.spec.ts

#### 24.8 A trigger run acts as the flow owner (#2309)

- [x] A signed `inbound_webhook` delivery (`X-Langflow-Signature`, `202`) runs the flow as its owner, non-interactively: the owner's connection is refused inside the run with `non-interactive-opt-in-required` until the owner opts in, an instance connection resolves with its own flag off, and another user's row (opted in) reads `connection-unresolved` / `missing` — and a refusal inside the run leaves the trigger `active` → api/triggers/api-triggers-run-identity.spec.ts
- [x] A trigger that names its own `connection_id` is refused by the dispatcher's preflight before any run exists (event `failed` / `connection_not_authorized`, no `job_id`), and marks the trigger `needs_reconnect`. The mark does not hold events: the next one runs as soon as the owner opts in, and only `enable` clears the mark → api/triggers/api-triggers-run-identity.spec.ts
- [x] A `ScheduleTrigger` node imported through flow JSON creates an unarmed `schedule` row; once enabled it fires at the next whole minute (`tick:<that instant>`) and the run resolves as the owner, non-interactively → api/triggers/api-triggers-run-identity.spec.ts
- [ ] A trigger created by a collaborator with flow write still runs as the owner — not reachable on the OSS nightly (flows are owner-scoped without an authorization plugin); needs the `@enterprise` `@authz` lane

#### 24.9 Inbound webhook ingress (#2308)

- [x] The signing secret is answered only by the route that mints it — `GET …/ingress` answers the address and `has_signing_secret`, never the secret — and a rotation keeps `public_id` while the old secret is refused on the very next delivery; a `schedule` trigger answers `409` on both routes → api/triggers/api-triggers-webhook-ingress.spec.ts
- [x] A signed delivery answers `202` with no body and appends one `ingress:webhook:` row; the identical request again is acknowledged and collapsed; the row runs to `completed` with a `job_id`, and the flow's trigger node receives the exact body through `event_payload` → api/triggers/api-triggers-webhook-ingress.spec.ts
- [x] Every refusal is the same `404` byte for byte (status, body, headers but `date`) and writes no row — unknown id, wrong signature, stale and future timestamp, missing headers, non-JSON body, 1 MiB + 1 byte, mismatched or unknown provider segment, paused trigger — each probe carrying one defect and paired with a `202` control (the provider-segment probes pin uniformity only: a regressed kind match would still be refused by the other provider's verifier) → api/triggers/api-triggers-webhook-ingress.spec.ts
- [x] `POST …/test` appends a `test:` row with `payload.test = true` that runs through the real dispatcher to the flow, and answers `409` on a dead trigger → api/triggers/api-triggers-webhook-ingress.spec.ts
- [x] `POST …/replay` appends a new row linked by `replay_of_event_id` that runs the original payload and leaves the original unchanged; an unknown event, or another trigger's, answers `404` → api/triggers/api-triggers-webhook-ingress.spec.ts
- [x] A flow that fails on every delivery records each event `failed` / `job_failed` with `attempt: 0`, and nothing is retried → api/triggers/api-triggers-webhook-ingress.spec.ts
- [ ] A trigger whose every run fails still reads `active` with `last_error: null` — recorded, not pinned: a product decision (#2328, `api-triggers-webhook-ingress.md` → *Not pinned*)
- [ ] `/replay` answers `409` outside the 7-day window — not reachable on any lane (the window is at least one day and a delivery cannot be back-dated)

#### 24.10 Health after creation and connector run errors (#2355)

- [x] A run refused for an expired credential writes `expired` / `unhealthy` (with `health_checked_at`) on the row itself, with no health check, and keeps the credential, while a run refused for a missing scope leaves its row exactly as created (langflow#15763) → api/connections/api-connections-health.spec.ts
- [x] A pasted Slack token is checked with Slack's `auth.test` before it is stored: an unknown `xoxb-` token and a string that is not Slack-shaped are both refused `422` *"Slack rejected this token…"*, and an app-level token breaking its rules (identity, refresh, the `connections:write` scope) is refused locally with its reason; no refusal leaves a row (langflow#15767) → api/connections/api-connections-health.spec.ts
- [x] *Check credential* and the health check on an app-level (`xapp-`) row answer `200` and stay `unknown`, never `healthy` (langflow#15767) → api/connections/api-connections-health.spec.ts
- [x] `DELETE` of a row whose provider revocation fails (Slack refuses an `xapp-` token) removes it whole: `204`, not listed, a second `DELETE` `404` (langflow#15766) → api/connections/api-connections-health.spec.ts
- [x] A connector run's `RUN_ERROR` carries the integration's `code`, with its hint after the message, and the canvas shows `[code] message` plus the hint in the *Workflow run failed* notice and the node's *Flow build failed* panel; the fixture counts it as a failure, not a provider outage (langflow#15773) → core-functionality/integrations/connector-run-errors.spec.ts
- [x] A run refused for an expired credential reads `[auth-expired]` with *"Reconnect the integration and try again."*, leaks the planted token nowhere, and leaves the row `Expired` on `/settings/connections` across a reload → core-functionality/integrations/connector-run-errors.spec.ts
- [x] A `connection_ref` field has no canvas handle: a click-to-connect or a drag onto it draws no edge, while the same gesture onto `query` draws one and saves it on `query` (langflow#15753) → core-functionality/integrations/connector-run-errors.spec.ts
- [ ] A Google transport failure (`network-error`) versus a provider outage (`provider-unavailable`), as produced live — raised inside the Langflow process, so a Playwright route cannot reach it; needs an instance without egress to `googleapis.com`. The suite's flow-error gate is pinned not to take a genuine integration error for a provider outage (`flow-error-policy.test.ts`) (langflow#15775)
- [ ] A planted Google token that Google itself rejects leaves the row `ready` (run-time rejection is persisted only on the OAuth refresh path and for a pasted Slack token) — recorded in `docs/api/connections/api-connections-health.md`, not asserted

#### 24.11 One trigger per flow (#2450)

- [x] A flow write carrying a second trigger — a Schedule beside an Inbound Webhook, or two Schedules — is refused `422` *"A flow can have only one trigger. Remove the extra triggers and try again."* by create, `PATCH`, `PUT`, fork and overwrite (with a current `If-Match`), each with the `loc` its route produces; a refused create or fork leaves no flow, and a refused update leaves the stored graph, the version token and the trigger row unchanged → api/triggers/api-triggers-one-per-flow.spec.ts
- [x] An import carrying one bad flow writes none of them: `/flows/batch/`, `/flows/upload/` and `/projects/upload/` refuse `[one trigger, two triggers]` at index 1 and create no flow (nor, for the project upload, the project), while a `[one trigger, no trigger]` batch creates both → api/triggers/api-triggers-one-per-flow.spec.ts
- [x] A flow with no trigger is created with no trigger row, and a description-only `PATCH` saves on a one-trigger flow → api/triggers/api-triggers-one-per-flow.spec.ts
- [x] The palette marks every trigger and no action: Schedule and Inbound Webhook sit in the core *Triggers* category, a provider trigger (Gmail: On message) carries the mark too, Chat Output does not, and no row carries a drag grip → core-functionality/integrations/trigger-placement.spec.ts
- [x] With a trigger on the canvas every other trigger row, core and provider, is blocked — no add button, not draggable, *"This flow already has a trigger. A flow has one trigger."* on hover — and neither a drag nor `Enter` adds one; the legacy Webhook stays addable, and deleting the trigger unblocks the rows (each gesture with its positive control) → core-functionality/integrations/trigger-placement.spec.ts
- [x] Pasting a copied trigger, pasting a selection holding a trigger and another node, and duplicating the trigger add no trigger and show *"A flow has one trigger, so the pasted trigger was left out."*, while the other node is still pasted → core-functionality/integrations/trigger-placement.spec.ts
- [!] Grouping a trigger keeps it under the one-trigger rule (**declared failing** — `test.fail()` against [LE-3453](https://datastax.jira.com/browse/LE-3453): grouping an active Schedule pauses its row as `node_removed` with nothing on the canvas, and both the palette and the server then accept a second trigger, because both counters read top-level nodes only) → core-functionality/integrations/trigger-placement.spec.ts
- [ ] A flow saved under 1.13 with two triggers (readable, metadata-only edit, `enable` → `409 multiple_triggers`) — no 1.14 route writes one, so it is reachable only by upgrading an instance; belongs to the `e2e-routine-migration` VM routine

#### 24.12 The trigger node's controls and its events drawer (#2449)

- [x] A trigger node added while its flow's save is held reads *"Save the flow to create this trigger."* with no badge and no row on the server; once the save lands, the badge carries the row's `state` (`data-state`) and *"Trigger state: Pending. Show details."*, and the row is the node's (`node_id`) → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] The badge opens *Trigger details* with `Enter` and `Escape` returns focus to it; the popover shows the reason line, *"Checked every N s."* from `trigger_polling_interval`, the transport (*Signed request*) and *Last event: Never* → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] *Enabled* calls `enable` / `disable`, the badge and the row follow with no toast, and a paused trigger blocks *Send test event* (*"Resume the trigger first."*); a resume the server refuses (`409`, a Google Calendar connection missing its scope) keeps the switch off and toasts *"Couldn't resume Google Calendar: On Event"* with the server's reason → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] *Allow background runs* is off by default, blocks *Enabled* (*"Allow background runs first."*), writes `allow_non_interactive: true` on the connection and survives a reload; a trigger stopped as `needs_reconnect` / `consent_required` offers *Reconnect*, whose *Allow and resume* sends the `PATCH` then `enable` and toasts *"Resumed Google Calendar: On Event"* → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] An inbound webhook node shows no endpoint until *Create secret*; the dialog shows the minted secret once, the panel then reads *Set* with the endpoint equal to the ingress URL, the plaintext is in neither the page nor any trigger read, a delivery signed with the shown value is accepted (`202`), and after *Rotate secret* the old value is refused (`404`) and the new one accepted → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] The events drawer lists 50 events, selects the first (a queued test event blocks *Open flow* with *"No run has started for this event yet."*), and *Load older* reads `offset=50` and adds the rest; *Tests*, *Needs attention*, *Replays* and *Skipped* send their `filter` and show only what came back, or *"No events match this filter."* → core-functionality/integrations/trigger-events-drawer.spec.ts
- [x] *Replay* is blocked while the trigger is paused; from the *Tests* filter it confirms, sends the event's id (`202`, `replay_of_event_id`), toasts *"Replay queued as a new event"*, returns to *All* with the new event selected and tagged *Replay*, and shows its *Replay of* lineage; an event that ended without a run blocks *Open flow* with its own reason → core-functionality/integrations/trigger-events-drawer.spec.ts
- [x] The payload tree opens only its root, labels every type (Text, Number, Boolean, Null, Array, Object) with its field or item count, renders nothing of a closed branch, and pages a 53-item list as 50 plus *"Show 3 more"* (langflow#16332) → core-functionality/integrations/trigger-events-drawer.spec.ts
- [ ] *"Only the connection's owner can allow background runs."* for a user viewing another owner's trigger — needs a second user on the owner's flow, which the auto-login canvas cannot open
- [ ] *Open flow*'s run dialog and its trace — tracing is off on the scheduled lanes; only the button's enabled and blocked states are asserted
- [ ] A *Skipped* event and a retried event's *"N of M attempts failed"* — only a provider source that filters senders skips, and only a run that fails is retried

#### 24.13 Settings › Triggers and the operator API (#2448)

- [x] `GET /api/v1/triggers` without `flow_id` lists the triggers on the flows the caller owns — a superuser's list holds only its own, and another user's flow answers `404` — with `flow_name` on list rows and `null` on a single object, ordered `created_at desc, id desc` (second-precision timestamps, so the id breaks the tie), paged by `limit` 1–200 and `offset` with no total count, and filtered by exact `provider` and `state` → api/triggers/api-triggers-operator.spec.ts
- [x] `scope=all` is refused to a non-superuser (`403` *"Only a superuser can list every user's triggers."*) and shows a superuser every user's triggers with `owner_username`; a row on another user's flow allows no action and blocks each one `insufficient_permission`, except where a state reason outranks the caller's (`test` / `replay` on a paused row read `paused`); it combines with `flow_id`, `provider` and `state` → api/triggers/api-triggers-operator.spec.ts
- [x] Every `TriggerRead` carries the same 28 keys, and `allowed_actions` / `blocked_actions` / `reason` follow the state and the kind across all seven states: `pause` absent when paused or dead, `resume` absent when active, `test` and `replay` blocked by the state on paused, expired and dead, `rotate_secret` only on `inbound_webhook`, `reconnect` only with a connection (blocked `reconnect_not_needed`), `degraded` for an active trigger the dispatcher deferred (`provider-unavailable`), `config_invalid` for a pending Schedule with an invalid cron → api/triggers/api-triggers-operator.spec.ts
- [x] Bulk pause and resume are superuser-only (`403` *"The user doesn't have enough privileges"*), need a filter (*"Name a provider, trigger_ids, or both."*), refuse extra fields and take 1–500 ids, select the intersection of both filters, and a dry run writes nothing; pause takes out `active`, `error` and `needs_reconnect` across owners and marks each `paused_by_admin`; the owner's own pause clears the mark; resume re-arms only the marked rows, and a resume `enable` refuses lands in `failed`, stays `paused` and unmarked, with *"An administrator resumed this trigger, but it could not start: …"* in `last_error` → api/triggers/api-triggers-operator.spec.ts
- [x] `GET /api/v1/triggers/sessions` labels only the sessions a trigger on that flow started (six keys), needs `flow_id` and 1–100 `session_id`, and answers `404` for a flow the caller cannot read → api/triggers/api-triggers-operator.spec.ts
- [x] `sidebar-nav-Triggers` opens `/settings/triggers` (`triggers-table-mine`); search, the state filter and the *"Needs attention (N)"* toggle (`aria-pressed`) narrow the rows, and a search matching nothing shows `triggers-empty` *"No triggers match these filters."* → core-functionality/integrations/triggers-settings-page.spec.ts
- [x] Each row's menu holds exactly the server's actions (an action it does not list is absent); a blocked one stays focusable with `aria-disabled="true"` and an `aria-describedby` reason (*"This trigger stopped permanently. Delete it instead."*) and does nothing when chosen; the test button of a paused row is blocked the same way (*"Resume the trigger first."*); Delete deletes only after the confirmation → core-functionality/integrations/triggers-settings-page.spec.ts
- [x] A superuser's *All triggers* scope shows an Owner column, a provider filter listing only the providers present, bulk buttons `disabled` until a provider is chosen, a bulk dialog counted by a server dry run (*"Pause 2 active … triggers?"*) that changes exactly those rows, and per-row *Pause as admin* / *Resume admin pause*, which tells an owner-paused row apart (*"… wasn't paused by an admin, so nothing changed."*) → core-functionality/integrations/triggers-settings-page.spec.ts
- [x] A `config_invalid` trigger blocks `resume` with that reason, since `POST …/enable` refuses it (`409 invalid_cron`) (was declared failing against [LE-3454](https://datastax.jira.com/browse/LE-3454), #2464; fixed upstream by langflow-ai/langflow#16450 in `1.14.0.dev32` and asserted since #2525) → api/triggers/api-triggers-operator.spec.ts

#### 24.14 The trigger audit trail (#2451)

- [x] An owner's `enable`, `disable` and replay write exactly one `trigger:resume`, `trigger:pause` and `trigger:replay` row each, naming the trigger (`resource_type`/`resource_id`), the actor, `allow`, `event: mutation` and the flow; the replay row names both events → api/triggers/api-triggers-audit.spec.ts
- [x] An operator's bulk pause and resume by `trigger_ids` write one `trigger:admin_pause` / `trigger:admin_resume` row for the trigger they change (`paused_by_admin`), and none for a trigger they did not select → api/triggers/api-triggers-audit.spec.ts
- [x] `GET /api/v1/authz/audit` answers a non-superuser `403` *"The user doesn't have enough privileges"*, and is left out of `/openapi.json` → api/triggers/api-triggers-audit.spec.ts
- [ ] `trigger_ingress:accept` / `trigger_ingress:reject` — written only with `LANGFLOW_AUTHZ_AUDIT_ENABLED=true`, which no OSS lane sets (only `scripts/start-langflow-enterprise.sh`)

#### 24.15 Manage providers: OAuth registrations saved from Settings (#2421)

- [x] A saved registration (`PUT …/oauth/registrations/saved/{id}` → `204`) is listed with six keys, without `client_secret` / `signing_secret` and with `has_secret: true`, `saved_by` and status `pending`; the next consent uses its `client_id` at once (`oauth/start`); a replace with no secret is accepted (the saved secret is kept) and the next consent uses the new client; a removal takes it out of both lists and out of consent (`400` *"OAuth registration ID is not configured."*), and a second one is `404` → api/connections/api-connections-saved-oauth-registrations.spec.ts
- [x] An invalid registration is refused `422` with the server's own message — a confidential client with no secret, a redirect that is not the provider callback, no `client_id`, Microsoft with no tenant, an unknown field, an ID outside the pattern, an empty `scopes` list, a key beside `registration` in the body (`extra_forbidden`) — and no refusal echoes the secret, the unknown field's value or the extra key's value → api/connections/api-connections-saved-oauth-registrations.spec.ts
- [x] The environment wins: saving `e2e-slack-bot` reads `overridden`, the registration list keeps the environment's scopes, consent starts with the environment's `client_id`, and removing the saved copy leaves the environment's untouched → api/connections/api-connections-saved-oauth-registrations.spec.ts
- [x] The secrets reach no read — the saved list, the registration list, the saver's Global Variables — and the storage name `LANGFLOW_OAUTH_REGISTRATION__<id>` is refused as a new variable (`422`) to a superuser and a regular user alike → api/connections/api-connections-saved-oauth-registrations.spec.ts
- [x] A saved secret is carried into a replace and only `null` clears it: `null` on a confidential client is refused `422` (a secret can be replaced, never removed), a switch to a public client without the field is refused because the carried secret makes it invalid, and the same switch with `null` reads `has_secret: false` (a `hosted` Slack `user` registration, never listed by this `self_managed` instance, #2452) → api/connections/api-connections-saved-oauth-registrations.spec.ts
- [x] A regular user's list, save and remove each answer `403` *"The user doesn't have enough privileges"*, and the registration is unchanged → api/connections/api-connections-saved-oauth-registrations.spec.ts
- [x] The panel lists the environment's registrations as *Active* / *Server environment* with no action, *Add provider* offers the manifest's OAuth providers and prefills `<provider>-work` and this instance's callback, and with no registration at all reads *"No providers configured yet."* (route-mocked: every lane serves #2301's registrations) → core-functionality/integrations/manage-providers-panel.spec.ts
- [x] The form refuses an invalid ID, an ID already in the table, a missing client ID, a confidential client with no secret and Microsoft 365 with no tenant, each as an alert, with no request sent → core-functionality/integrations/manage-providers-panel.spec.ts
- [x] A saved row reads *"Saved. Restart Langflow to finish applying it"* (with its tooltip) and its saver; *Replace* locks provider and ID, leaves the secret blank and sends no `client_secret` (the server keeps it, and *Saved by* becomes the replacer); *Remove* deletes with no confirmation; an environment ID saved here reads *"Not in use: the server environment defines this ID"* → core-functionality/integrations/manage-providers-panel.spec.ts
- [!] *Add provider* saves a **Slack** registration — **declared failing** (`test.fail()`): the form sends the manifest's auth profile ID (`slack-user-oauth`) as `profile`, which the server refuses (`422` *"OAuth registration field 'profile' is invalid."*), measured on `1.14.0.dev28`; it flips to an *unexpected pass* the day upstream fixes it (`REGRESSIONS.md` › Candidates) → core-functionality/integrations/manage-providers-panel.spec.ts
- [ ] *Active* for a saved registration, and *"Removed. Restart Langflow to finish removing it"* — both need the instance to restart, which no lane does mid-run
- [ ] A successful *Add provider* for Google Workspace or Microsoft 365 — a second registration for either is offered by every user's connection wizard, which `connection-oauth-wizard.spec.ts` asserts against while it runs in parallel

#### 24.16 Connectors on 1.14 (#2452)

- [x] A connector node's picker reads `GET /api/v1/integrations?provider=…` only once its popover opens, enables *Add connection* when the provider is approved, and reads *"Could not load integration availability. Refresh to try again."* with the button disabled when that read fails → core-functionality/integrations/connector-inline-add.spec.ts
- [x] *Add connection* opens the dialog locked to the field's provider, offers *Share with the whole instance* only where the field's `ownership_mode` is not `user`, has no display-name field and creates the row with its handle as `display_name`; *Cancel* during consent deletes that row, and the canvas, the palette and the catalog's flow scope survive (langflow#16375) → core-functionality/integrations/connector-inline-add.spec.ts
- [x] Once consent lands, *Done* selects the new connection when it fits the field (the flow saves `provider/handle`), and otherwise toasts *"The connection was created, but it cannot be used by this component."* with what is missing, leaving the field as it was → core-functionality/integrations/connector-inline-add.spec.ts
- [x] Every dedicated integration action of the twelve providers offers Tool Mode; in Tool Mode an action becomes one tool per output (Gmail Send one, Slack Search two), the connection is never a tool argument, and the picker stays on the node → core-functionality/integrations/connector-tool-mode.spec.ts
- [x] A pasted credential is checked against the provider before it is stored: GitHub, GitLab, Telegram, Discord and WhatsApp refuse a fake token with their reason (or *could not reach* with no egress), Jira, Confluence, ServiceNow and Salesforce refuse manual credentials, and the same create without credentials is `pending` → api/connections/api-connections-lifecycle.spec.ts
- [ ] A consent that completes at a real provider, and an Agent calling an action as a tool — both need a real account

#### 24.17 The pasted-token providers in the Add dialog (#2500)

- [x] GitHub, GitLab, Discord, Telegram and WhatsApp open *Add connection* on the token form — no sign-in step, no identity choice (each profile has one identity, sent without asking), no scope list — with the token field and its help, the setup guide the manifest's `docs_url` names, an expiry field only for GitHub (`requires_expiry`), and Continue enabled only once everything the profile needs is filled → core-functionality/integrations/connection-token-providers.spec.ts
- [x] A refused token: Continue sends the manifest profile's identity and `required_scopes`, the server answers `422`, and the dialog shows that `detail` verbatim in its alert, stays open and keeps the token for correction (editing it clears the alert); no refused handle reaches the list → core-functionality/integrations/connection-token-providers.spec.ts
- [x] GitHub's past expiry is `aria-invalid` and cannot be sent; a future one is sent as UTC (`expires_at`), and *Allow background runs* reaches the create as `allow_non_interactive: true` → core-functionality/integrations/connection-token-providers.spec.ts
- [x] *Authorize* on a `pending` token connection opens *Reconnect <handle>* with the token form only, writes `POST /api/v1/connections/{id}/token` to that row and creates nothing, and a refusal leaves the row `pending` without a credential → core-functionality/integrations/connection-token-providers.spec.ts
- [ ] A token the provider accepts (the *connected* step, a `ready` row) — needs a live account (#2503)

#### 24.18 OAuth for the site-bound providers (#2499)

- [x] With #2498's fake sites, `GET /api/v1/connections/oauth/registrations` serves `e2e-jira`, `e2e-confluence`, `e2e-salesforce` and `e2e-servicenow` — `self_managed`, `confidential`, the canonical scopes and each one's `required_scopes` (`offline_access`; `api id refresh_token`; `langflow_table_read`) → api/connections/api-connections-oauth-site-bound.spec.ts
- [x] `oauth/start` that leaves out a required scope answers `400` naming it (ServiceNow, Salesforce) and leaves the row `pending`; a callback with neither `code` nor `error` marks the row `error` / `oauth-expired` with no credential → api/connections/api-connections-oauth-site-bound.spec.ts
- [x] Manage providers saves a registration for each of the four bound to its configured site (`204`; it was `422 "… deployment site is not configured."` on every lane) and refuses one bound to another site with the adapter's own `422` → api/connections/api-connections-oauth-site-bound.spec.ts
- [x] The Add dialog offers each provider's registration scopes, all ticked, the required ones locked as *"Required for this connection"* and every optional one naming the actions that need it with their risk, plus the manifest's setup guide → core-functionality/integrations/connection-oauth-site-bound.spec.ts
- [x] Continue starts consent with `e2e-<provider>` and the ticked scopes (an unticked optional scope reaches neither the start nor the provider); the authorization URL is Atlassian's (`audience`, `prompt=consent`) or the configured site's with PKCE `S256` (Salesforce `prompt=login consent`); a denied consent (Jira, Salesforce) or a cancelled wait (Confluence, ServiceNow) deletes the new row → core-functionality/integrations/connection-oauth-site-bound.spec.ts
- [ ] A consent that completes at a real Atlassian, Salesforce or ServiceNow tenant — a callback carrying a `code` reaches the provider's real token host (measured: `oauth-failed` for a fake client), so no spec sends one

#### 24.19 The nine 1.14 providers' actions at run time (#2501)

- [x] One action of each of GitHub, GitLab, Jira, Salesforce, ServiceNow, Discord, Telegram and WhatsApp, run through `POST /api/v2/workflows` with a handle no row carries, and again bound to a `pending` row, fails with `connection-unresolved` naming `<provider>/<handle>`, identically for both; the row stays `pending` → api/connections/api-connections-action-runs.spec.ts
- [x] Input validation runs before the connection is resolved: a malformed input with an unbound handle is refused with `invalid-request` and the bundle's exact copy (GitHub, GitLab, Jira, Confluence, Salesforce, Discord, Telegram); WhatsApp's malformed recipient is a plain error with no `code`; ServiceNow resolves first, so its malformed record id reads `connection-unresolved` → api/connections/api-connections-action-runs.spec.ts
- [x] Confluence: with no `LANGFLOW_CONFLUENCE_SPACE_IDS` on the lane, every action stops at *"Configure one to 100 approved Confluence space IDs as a comma-separated server setting."* before its connection is looked up → api/connections/api-connections-action-runs.spec.ts
- [x] On the canvas, a Jira node shows `[connection-unresolved] Connection 'jira/<handle>' …` for an unbound handle and `[invalid-request] Use a Jira issue key such as DEMO-123.` for a malformed key, each with its hint, in the notice and the node's build panel → core-functionality/integrations/connector-run-errors.spec.ts
- [ ] A **ready** connection's action for any of the nine — a planted credential is refused for all nine (`422`), so it needs a live account; ServiceNow's own validation copy and WhatsApp's and ServiceNow's server settings are only reachable past resolution

#### 24.20 The trigger lifecycle (#2303)

- [x] `POST /api/v1/triggers` answers `201` with the 28 `TriggerRead` keys and the defaults (`pending`, `flow` binding, `per_event`, `concurrency_limit` 1, `max_attempts` 5), owned by the flow's owner; `GET`, the list by `flow_id`, `PATCH` and `DELETE` (`204`, then `404` on read and on a second delete); an explicit `null` is refused on the six required fields (*"This field cannot be null."*) and clears `connection_id` and `flow_version_id` once set; a `schedule` created through the API validates its cron on create and on `PATCH` (`422` *"Invalid cron expression: …"*) → api/triggers/api-triggers-lifecycle.spec.ts
- [x] `enable` arms and `disable` pauses, both idempotent; `pending`, `expired` and `error` all enable; a `dead` trigger refuses both (`409`, *"Trigger in state 'dead' cannot be enabled."* as an object, *"A dead trigger cannot be disabled."* as a string) and stays `dead` → api/triggers/api-triggers-lifecycle.spec.ts
- [x] `pin` takes a version of the trigger's own flow or `null` to unpin; another flow's version or an unknown id is `404` *"Flow version not found for this trigger's flow."* on `pin`, `PATCH` and create alike, and an empty body is `422`, never an unpin → api/triggers/api-triggers-lifecycle.spec.ts
- [x] The eight Slack, Microsoft and Google kinds are refused on create (`422` *"A '<kind>' trigger is created by adding its component to the flow, not through this API."*) and nothing is written → api/triggers/api-triggers-lifecycle.spec.ts
- [x] A flow save creates one `pending` row bound to its trigger node; saving again neither arms nor disarms it; removing the node pauses it (`node_removed`, and `enable` answers `409 node_removed`) and putting it back clears the reason but leaves it paused; a webhook's `payload_schema` text is stored as an object and a malformed one recorded in `last_error`; deleting the flow deletes the trigger → api/triggers/api-triggers-lifecycle.spec.ts
- [x] `concurrency_limit` 1–100 and `max_attempts` 1–20 on create and `PATCH`; a deployment binding without `deployment_id` (create and `PATCH`, the refused `PATCH` writing nothing), `config.mechanism_id`, an extra field, a malformed kind, an empty name and an unknown flow are refused → api/triggers/api-triggers-lifecycle.spec.ts
- [x] Another user — the superuser, which OSS does not exempt — gets `404` *"Trigger not found"* on every per-trigger route of the owner's trigger, on create and on list for the owner's flow, and the row is unchanged → api/triggers/api-triggers-lifecycle.spec.ts
- [x] Lead (no upstream ticket yet, asserted as today's behaviour): a deployment binding's `deployment_id` is never checked — stored and failed only at dispatch where foreign keys are not enforced, a `500` with the raw `IntegrityError` and nothing stored where they are (#2539) → api/triggers/api-triggers-lifecycle.spec.ts
- [x] Lead (no upstream ticket yet, asserted as today's behaviour): `enable` arms a webhook with a malformed `payload_schema` and erases its error → api/triggers/api-triggers-lifecycle.spec.ts
- [x] Lead (no upstream ticket yet, asserted as today's behaviour): a stored `payload_schema` is not enforced on delivery → api/triggers/api-triggers-lifecycle.spec.ts
- [ ] A `needs_reconnect` trigger enables while its `resume` reads blocked — measured, not asserted (the converse of LE-3454; whether a blocked action must be refused is a product call)
- [ ] The `403` for a caller who can read a flow but not write it, and a collaborator creating a trigger on someone else's flow — unreachable in OSS, where only the owner can read a flow (`@enterprise` `@authz` lane)

#### 24.21 Accessibility and locale coverage of the Connections surfaces (#2304)

- [x] An axe scan (WCAG 2.0/2.1/2.2 A and AA, `axe-core` 4.13.0) of B1 (the page body, with a seeded connection), the row menu, the Add dialog (default provider and *Google Workspace*) and the B5 connection field and picker popover, each scoped to its surface and taken once animations finish, against a per-surface baseline verified both ways (#1084): an undeclared violation fails, and so does a declared one that stopped firing. Clean on `1.14.0.dev32`, so the baseline is empty; a scan taken mid-animation reads 12 `color-contrast` violations on the dialog, and the rest of the node (Tool Mode, the other fields' option buttons) is generic node chrome, left out → core-functionality/integrations/connections-a11y-i18n.spec.ts
- [x] All 8 shipped catalogs (`en`, `de`, `es`, `fr`, `ja`, `ko`, `pt`, `zh-Hans`) render the page body, the row menu and the Add dialog with no raw `connections.`/`settings.`/`common.`/`loading.` key, as text or in `aria-label`/`placeholder`/`title`/`alt`; the switch is proved per locale (`<html lang>`, the catalog chunk fetched, the heading off English) → core-functionality/integrations/connections-a11y-i18n.spec.ts
- [x] Connector components take their names from the backend catalog, which honours `Accept-Language`, and the sidebar shows the catalog's own name (under `pt`, *Gmail: Enviar e-mail*). Every connector name in every catalog is non-empty and not a raw key; whether a catalog translates any connector is declared and verified both ways (22 of 86 in six locales, none in `ko`); the untranslated set is recorded per run, not asserted → core-functionality/integrations/connections-a11y-i18n.spec.ts

#### 24.22 The nine 1.14 providers' trigger kinds (#2502)

- [x] The 17 kinds the nine providers bring (GitHub, GitLab, WhatsApp, Jira, Confluence, Salesforce, ServiceNow, Discord, Telegram) are served as components carrying their `metadata.trigger_kind` in their provider's category, and `POST /api/v1/triggers` refuses each one (`422` *"A '<kind>' trigger is created by adding its component to the flow, not through this API."*) and writes nothing → api/triggers/api-triggers-provider-kinds.spec.ts
- [x] A saved node of each kind reconciles one `pending` row (kind, provider, `node_id`), and `enable` refuses it at the first gate it fails, leaving it `pending`: a handle no connection carries (`409 trigger_connection_not_owned`), another provider's connection (each provider's own sentence, written to `last_error` at save), a `pending` connection with background runs off and on (push: *"Push delivery requires a supported public HTTPS ingress on this deployment."*; Confluence: the unset approved-space setting; poll and gateway: `background_runs_not_allowed`, then the missing scopes or the wrong executing identity), and ServiceNow's, Discord's and Telegram's own pre-arm sentences → api/triggers/api-triggers-provider-kinds.spec.ts
- [x] The GitHub, GitLab, Telegram and WhatsApp ingress segments answer the uniform `404` (`{"detail":"Not found"}`) for a real public id, a random one, the trigger's UUID, the provider's own headers and WhatsApp's `GET` handshake, byte-identical to an unknown provider's, beside a `202` control on the webhook segment; a provider trigger has no ingress of its own (`409` *"Only inbound webhook triggers have an owner-managed signing secret."*) → api/triggers/api-triggers-provider-kinds.spec.ts
- [x] Lead (no upstream ticket yet, asserted as today's behaviour): a Jira or Salesforce trigger arms (`200`, `active`, no `last_error`) on a `pending` connection with no credential, background runs on and the kind's scopes declared — `check_ready` treats only `revoked` and `expired` as unusable; Google Calendar does the same (recorded, not asserted) → api/triggers/api-triggers-provider-kinds.spec.ts
- [x] A Jira trigger node's connection picker offers its Jira connection (*Pending*) and no other provider's; consent blocks *Enabled* until it writes `allow_non_interactive` on the Jira connection, and the resume is then refused with *"Couldn't resume Jira: On Issue Created"* and the missing scopes, the row staying `pending` → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] A GitHub trigger node reads *Needs attention* from its save, with no consent switch (no connection bound), and its popover gives *"The trigger's settings are invalid. Fix them on the node and save the flow."*, the push-ingress `last_error` and the transport *Push*; a resume is refused with the same sentence → core-functionality/integrations/trigger-node-controls.spec.ts
- [x] Approving `["jira.issue_created", "schedule"]` leaves exactly those two trigger components in the catalog and the sidebar, pauses the `pending` rows of the denied provider kinds (`policy_blocked`) while the approved one stays `pending`, refuses enabling a denied kind over its own connection with the policy's `403` and two `trigger:policy_denied` rows, and lets the approved kind reach its own first gate (`409 background_runs_not_allowed`) → governance/trigger-policy-enforcement.spec.ts
- [ ] A provider trigger that arms and fires: a `ready` connection for any of the nine needs a provider account (#2503), and a push kind also a public HTTPS ingress; so do a provider push activation, a poll round, Discord's gateway, pausing an `active` provider trigger by policy and a dispatch refused under a provider kind


#### 24.23 The Schedule picker (#2569)

> Since `1.14.0.dev30` (upstream #16322) the Schedule trigger asks for a schedule type instead of a cron, and flow save compiles it on the server. API half: `api/triggers/api-triggers-schedule-picker.spec.ts`; canvas half: `core-functionality/integrations/trigger-schedule-picker.spec.ts`.

- [x] Each type compiles on the server from a flow saved through the API only, to exactly one timing key: `interval_minutes`, `run_at`, a `crons` list for times at different minutes (`0 8,12` + `30 18`), a 12-hour time, compacted weekdays (`1-3,5`), month days and a custom cron, each in its picked timezone → `api/triggers/api-triggers-schedule-picker.spec.ts`
- [x] An unusable pick (Weekly with no days, an unreadable time) stores `cron: ""` and reads `config_invalid` with the picker's message, switching a Daily flow to it drops the old cron, and `enable` is refused `409` with that message, not a cron error → `api/triggers/api-triggers-schedule-picker.spec.ts`
- [x] A custom cron survives switching the type away and back through the editor's field refresh (`/custom_component/update`): hidden but intact on Daily, shown again on Custom, and the saved node runs it → `api/triggers/api-triggers-schedule-picker.spec.ts`
- [x] An unknown timezone reads `config_invalid` with its reason; the timezone input stays a combobox (catalog and *Update*), and a zone outside the list (`posix/America/New_York`) is kept on the row where the server loads it (annotated, not skipped, where its tzdata has no `posix/` tree) → `api/triggers/api-triggers-schedule-picker.spec.ts`
- [x] A node saved before the picker keeps its own cron on save, and the editor's *Update* opens it on *Custom (cron)* with that cron; a typed node keeps its type; a picker-less node on the default cron opens on the defaults → `api/triggers/api-triggers-schedule-picker.spec.ts`
- [x] The canvas shows exactly each type's fields, swapping them on every pick, and the stored node and the compiled row agree with the last pick → `core-functionality/integrations/trigger-schedule-picker.spec.ts`
- [x] A cron typed into *Custom (cron)* is shown again after switching to Daily and back, and is what the node and the row store → `core-functionality/integrations/trigger-schedule-picker.spec.ts`
- [x] A saved timezone outside the list is shown, survives opening and closing the list, and is still stored after a save → `core-functionality/integrations/trigger-schedule-picker.spec.ts`

---

## instance-migration/ — Instance Migration (1.13)

> **New area (2026-11-03).** *Settings > Migration* moves a whole instance — users,
> flows, files, knowledge bases — to a new one, SQLite → PostgreSQL + pgvector + S3
> (`langflow-ai/langflow` #15327–#15815). It is **not** the schema/upgrade migration
> the `e2e-routine-migration` VM routine covers (#2193). It is behind
> `LANGFLOW_FEATURE_INSTANCE_MIGRATION=true`, its pause refuses every write on the
> instance, and it needs empty destinations, so it runs only on the
> `@instance-migration` lane (`./scripts/start-langflow-instance-migration.sh`,
> #2347). Tracker: #2357.

> **None of 25.1–25.6 can be `@stable`** — nothing runs `@instance-migration` on a cron
> (#1010). Lane contract: `docs/instance-migration/instance-migration-lane.md`. 25.0 is
> the exception: it asserts the **default** build, so it runs on the normal lane.

#### 25.0 Off by default (#2348)

- [x] With `LANGFLOW_FEATURE_INSTANCE_MIGRATION` unset, `/api/v1/config` reports `instance_migration: false`; the Settings sidebar has no Migration entry once the flags and a superuser's `whoami` are in; `/settings/migration` lands on `/settings/general`; and no `/api/v1/migration*` request leaves the page across Settings, the direct address and the home page (with the flag on, every page polls `GET /api/v1/migration/pause`) → `instance-migration/instance-migration-disabled-by-default.spec.ts`
- [x] `GET /api/v1/migration`, `GET /api/v1/migration/pause` and `POST /api/v1/migration/pause` answer exactly like a path no router serves (`404`, and `405` with `allow: {GET, HEAD}` for the `POST` — not `404`), and a flow rename answers `200` and reads back → `instance-migration/instance-migration-disabled-by-default.spec.ts`

#### 25.1 Backup, copies, *Check the copy*, start and record (#2353)

- [-] *Download the database* hands out a SQLite copy of this instance; *I've backed up everything* is refused (`409 database_not_downloaded`) before it and without a location (`422`), and the confirmation records location, user and time → `instance-migration/instance-migration-copy.spec.ts`
- [-] A database copy stopped mid-way leaves no rows and runs again into the same database with no reset; repeated within one pause it duplicates nothing (target `flow` count = source) → `instance-migration/instance-migration-copy.spec.ts`
- [-] After changes are turned back on and a source row is deleted, the out-of-date copy step says it needs a new, empty database before anything runs, and *Copy again* into the old one fails `count_mismatch` leaving the target unchanged (langflow#15814) → `instance-migration/instance-migration-copy.spec.ts`
- [-] Knowledge base and file test runs write nothing (no pgvector table, no bucket key); the copies land the seed's 3 vectors and both the uploaded file and the chat attachment at their sizes; an unreadable knowledge base is reported, blocks the step until *Leave it behind*, and the decision is recorded (langflow#15777) → `instance-migration/instance-migration-copy.spec.ts`
- [-] *Check the copy* matches a clean copy and names `credentials` once a credential row is deleted from the copy; the start settings show placeholders and no planted secret; *The new instance is running* closes the move (`409 new_instance_started` on every further run); the downloaded `langflow-migration-YYYYMMDD.json` holds the steps and decisions and no planted secret → `instance-migration/instance-migration-copy.spec.ts`
- [ ] A `flow` row deleted from the PostgreSQL copy is **not** caught by *Check the copy* (measured on 1.14.0.dev14: *"Everything matches."*, start unlocked) — candidate finding, recorded in `docs/instance-migration/instance-migration-copy.md`, not asserted

#### 25.2 The new instance serves the copy, and the way back (#2354)

- [-] A second Langflow started from the settings *Start the new instance* prints (the page's `NAME=value` lines equal the API's; the five placeholders filled from the lane) serves the copy: the source's user signs in with its password (a wrong one `401`), the migrated flow opens on the canvas by its source id, the migrated API key runs it and the Credential variable reaches the component decrypted (`resolved_len` = the sentinel's length — a wrong key gives `0` with a `200`), the seed knowledge base answers `seed-001` from pgvector (`backend_type: "postgres"`), and the uploaded file and the chat attachment download from S3 with the source's exact bytes → `instance-migration/instance-migration-target-acceptance.spec.ts`
- [-] *Turn changes back on* → *Resume* at the last step before the start turns a `503` write into `201`, puts the migration back at the pause with every later step `locked`, and leaves the source's users, flows, variables, files and knowledge bases exactly as listed before the migration (knowledge base still `sqlite`, seed file bytes unchanged) → `instance-migration/instance-migration-target-acceptance.spec.ts`

#### 25.3 The pause (#2352)

- [-] With a flow run under way, *Pause changes* answers `409 jobs_active` naming the run (`flow_name`, `in_progress`) and its request, the page lists it with *Check again*, and the instance stays writable (`paused: false`, a `PATCH` answers `200`); once the run has ended, *Check again* pauses (`200`) and the step reaches `done` after the page's own check → `instance-migration/instance-migration-pause.spec.ts`
- [-] While paused, ten write surfaces (save and create a flow, `/api/v1/run`, `/api/v2/workflows`, both uploads, sign-up, create and delete a global variable, create an API key) answer `503 {"detail": "This instance is being migrated."}` and nothing they asked for exists afterwards; reads, login, refresh, logout and a regular user's `GET /api/v1/migration/pause` answer `200` → `instance-migration/instance-migration-pause.spec.ts`
- [-] A regular user who signs in during the pause sees the notice on the home page, *General*, *Global Variables* and their flow, which opens on the canvas; a new global variable fails at once with the server's reason after exactly one `POST` → `instance-migration/instance-migration-pause.spec.ts`
- [-] The pause survives a container restart (same `frozen_at`, the rename still `503`); `DELETE /api/v1/migration/pause` lets the same rename through, and the flow's description, the file's bytes and the variable are intact → `instance-migration/instance-migration-pause.spec.ts`

#### 25.4 Destinations and the secret key (#2351)

- [-] *Where your data goes* names each failure by its code and the server's reason: a wrong password and an unreachable host (both `db_unreachable`, told apart only by the reason), a database without pgvector (`pgvector_missing`), a missing bucket (`bucket_missing`); the page shows *Can't connect to this database.* with the reason, and a valid destination saves to `done` with only locations in the record → `instance-migration/instance-migration-destinations-and-key.spec.ts`
- [-] The lane's planted secrets, the typed ones and the key's fingerprint appear in no `PUT` answer, `GET /api/v1/migration`, page HTML or page API answer, `migration.json` on disk, copy events or container logs; an endpoint with credentials and an unescaped `@` are refused and not kept → `instance-migration/instance-migration-destinations-and-key.spec.ts`
- [-] After a restart the step still reads `done`, the copy answers `409 secrets_missing` and the page says to enter them again; *Change or enter again* fills back no password or key, and entered again the copy runs to `done` → `instance-migration/instance-migration-destinations-and-key.spec.ts`
- [-] *Hand over the secret key* names `LANGFLOW_SECRET_KEY` and never the key; a key pasted whole is cut to 12 characters before it is sent; a wrong fingerprint is refused (`400`, alert, step `blocked`), the right one accepted, and a later wrong one reopens the step; the pause and the copies answer `409 locked` until it is verified → `instance-migration/instance-migration-destinations-and-key.spec.ts`
- [ ] A wrong S3 key (`bucket_denied`) — the lane's gateway accepts any key (#2397)

#### 25.5 Authorization (#2349)

- [-] The migration router running in the source (read inside the container, since it is not in OpenAPI) guards every route but `GET /migration/pause` with `get_current_active_superuser`; each of those routes answers a regular user `403 {"detail":"The user doesn't have enough privileges"}` and a client with no credentials `403 {"detail":"No authentication credentials provided"}` — the database download included — and none of the attempts changes `migration.json`, the step states or the pause → `instance-migration/instance-migration-authorization.spec.ts`
- [-] During a pause a regular user's `GET /api/v1/migration/pause` answers exactly `{"paused":true}` (no secret, destination, source path or check name), their `DELETE` and `POST` of the pause answer `403` and leave it paused with the record unchanged, and a client with no credentials cannot read it (`403`) → `instance-migration/instance-migration-authorization.spec.ts`
- [-] A regular user signed in through the form has no *Migration* entry in Settings with the feature on (the superuser, as a control, has it); `/settings/migration` opened directly stays on its address, shows *Only admins can move this instance.* and no step, and the page sends no migration request but `GET /api/v1/migration/pause` → `instance-migration/instance-migration-authorization.spec.ts`

#### 25.6 *Check this instance* (#2350)

- [-] The target version gate: an older version answers `422 version_older` naming the source's version (the page: *"Older than this instance. Use <source> or newer."*, the field keeping the typed one), a malformed or empty one `422 version_invalid` (*"Enter a version such as <source>."*), and neither runs a check; `99.0.0` and the admin's paste `Langflow v<source>` run it → `instance-migration/instance-migration-checks.spec.ts`
- [-] Planted findings land in their groups — an undecryptable credential under *Fix these* with no accept checkbox (`400 not_acceptable` over the API), an unreadable knowledge base under *Fix or accept*, a knowledge base with no model under *Read these* (`warn`, not blocking), the other nine under *Passed* — and with destinations and key saved the pause still answers `409 locked: earlier_step` while *Where your data goes* shows no form (its locked notice is screen-reader only) → `instance-migration/instance-migration-checks.spec.ts`
- [-] Ticking *Accept* posts `/accepted-findings`, records name, summary, problems, `accepted_by` and `accepted_at`, and opens the next step; unticking deletes it and blocks again; a second check on an unchanged instance reports every check identically and keeps the acceptance → `instance-migration/instance-migration-checks.spec.ts`
- [ ] An acceptance lapses when its finding changes: the server compares summary and problems, the page only the summary (*"Changed since … accepted it. Review it again."*) — measured once while scouting, not asserted

---


---

---

## Coverage Summary — Test Automation Coverage

> **Validated** = test carries the `@stable` tag.
> **Needs validation** = automated but not yet `@stable` (bug, flake under investigation, or pending team review).

| Module | Total | Validated `[x]` | Needs validation `[-]` | Partial `[~]`/`[!]` | Not automated `[ ]` |
|--------|-------|-----------------|------------------------|---------------------|---------------------|
| `api/flows/` — REST API | 140 | 133 | 1 | 4 | 2 |
| `core-components/` — Component Config | 33 | 32 | 1 | 0 | 0 |
| `core-components/` — Core Components | 105 | 103 | 1 | 0 | 1 |
| `core-functionality/auth/` | 24 | 23 | 1 | 0 | 0 |
| `core-functionality/knowledge-ingestion/` | 8 | 8 | 0 | 0 | 0 |
| `core-functionality/llm-agents/` | 43 | 38 | 1 | 1 | 3 |
| `core-functionality/model-provider/` | 36 | 33 | 2 | 0 | 1 |
| `core-functionality/observability-monitoring/` | 24 | 24 | 0 | 0 | 0 |
| `core-functionality/playground/` | 56 | 56 | 0 | 0 | 0 |
| `core-functionality/project-management/` | 16 | 13 | 3 | 0 | 0 |
| `core-functionality/templates/` | 46 | 46 | 0 | 0 | 0 |
| `core-functionality/a2a/` | 21 | 17 | 0 | 1 | 3 |
| `core-functionality/evals/` | 3 | 3 | 0 | 0 | 0 |
| `flow-functionality/` | 62 | 57 | 0 | 4 | 1 |
| `mcp/client/` | 15 | 13 | 0 | 0 | 2 |
| `mcp/server/` | 20 | 17 | 1 | 1 | 1 |
| `ui-ux/` — Canvas | 48 | 44 | 0 | 4 | 0 |
| `ui-ux/` — Settings | 11 | 10 | 0 | 1 | 0 |
| `security/` — Validation, SSRF, Secrets | 34 | 31 | 0 | 0 | 3 |
| `i18n/` — Language and Localization | 5 | 5 | 0 | 0 | 0 |
| `memory/` — Memory Base Registration | 16 | 16 | 0 | 0 | 0 |
| `governance/` — Catalog and Provider Policy | 24 | 0 | 22 | 0 | 2 |
| `enterprise/` — Enterprise-only Surfaces (not scheduled — decision) | 110 | 0 | 92 | 5 | 13 |
| `serving/` — Serving-Plane End-User Identity | 16 | 0 | 14 | 0 | 2 |
| `integrations/` — Dedicated Integrations | 178 | 155 | 0 | 2 | 21 |
| `instance-migration/` — Instance Migration | 26 | 2 | 21 | 0 | 3 |
| **TOTAL (OSS — excludes `enterprise/`)** | **1010** | **879 (87%)** | **68 (7%)** | **18 (2%)** | **45 (4%)** |

> Note: `Validated [x]` counts checklist bullets, not `test()` calls. The
> `@stable` tag is per-`test()`, and a single `@stable` test may map to
> several bullets via `test.step()` (e.g. the agent suite covers 7
> bullets). The canonical list of `@stable` `test()` calls is in
> **Phase 0 — Validated** below.

---

## Implementation Roadmap

---

### 🟢 Phase 0 — Validated

> 1002 `test()` calls carrying the `@stable` tag, distributed across 343 spec
> files. Run weekly by the stable workflow. New specs are merged with all
> tests tagged `@stable`; the tag is removed per-test during weekly triage
> when a failure is classified as a test bug — so a spec may end up with a
> mix of tagged and untagged tests over time.

#### api/auth/
- [x] permission-options states that scoped keys are unsupported, with no options → `api-key-permissions-oss.spec.ts`
- [x] a key's permissions cannot be set, and a refused write leaves the key unchanged → `api-key-permissions-oss.spec.ts`
- [x] a key cannot be created with permissions, and the refusal creates nothing → `api-key-permissions-oss.spec.ts`
- [x] after a refused restriction the key keeps full owner access: it creates and runs a flow → `api-key-permissions-oss.spec.ts`
- [x] Settings › API keys shows the permissions read-only: full owner access, an unavailable notice, Save disabled → `api-key-permissions-oss.spec.ts`
- [x] the create-key modal has no scope step, and the key it creates is full-access → `api-key-permissions-oss.spec.ts`
- [x] the session probe answers anonymous and authenticated alike, and says which → `api-session-auth-lifecycle.spec.ts`
- [x] login takes a form body and refuses an empty one → `api-session-auth-lifecycle.spec.ts`
- [x] logout leaves the access token working, and refresh is cookie-driven → `api-session-auth-lifecycle.spec.ts`

#### api/connections/
- [x] <subject.name>: an unbound handle and a pending row both fail the run with connection-unresolved, naming the handle → `api-connections-action-runs.spec.ts`
- [x] <subject.name>: a malformed <malformed.field> is refused before the connection is looked up, with the bundle's own copy → `api-connections-action-runs.spec.ts`
- [x] WhatsApp: a malformed recipient is refused before the connection is looked up, as a plain error with no integration code → `api-connections-action-runs.spec.ts`
- [x] Confluence: an unconfigured approved-space setting stops the action before its connection is looked up → `api-connections-action-runs.spec.ts`
- [x] a run refused for an expired credential marks the connection expired and unhealthy, with no health check, while a run refused for a missing scope leaves its connection as it was → `api-connections-health.spec.ts`
- [x] a pasted Slack token is checked with Slack before it is saved, and an app-level token breaking its rules is refused locally, each with its reason → `api-connections-health.spec.ts`
- [x] checking an app-level token does not report it healthy → `api-connections-health.spec.ts`
- [x] deleting a connection whose provider revocation fails removes it whole → `api-connections-health.spec.ts`
- [x] a connection is created with its full body, listed by its unique name and deleted by id → `api-connections-lifecycle.spec.ts`
- [x] PATCH renames and grants the non-interactive opt-in, and refuses a field it does not declare → `api-connections-lifecycle.spec.ts`
- [x] a create body with no provider_key is refused with one 422 naming it → `api-connections-lifecycle.spec.ts`
- [x] a create body with no name is refused with one 422 naming it → `api-connections-lifecycle.spec.ts`
- [x] a create body with no executing_identity is refused with one 422 naming it → `api-connections-lifecycle.spec.ts`
- [x] a create body with a hyphenated name is refused with one 422 naming it → `api-connections-lifecycle.spec.ts`
- [x] a create body with an undeclared key is refused with one 422 naming it → `api-connections-lifecycle.spec.ts`
- [x] a create body with executing_identity as a string is refused with one 422 naming it → `api-connections-lifecycle.spec.ts`
- [x] a pasted credential is checked against the provider, and the same create without one is pending → `api-connections-lifecycle.spec.ts`
- [x] a callback without the binding cookie is refused and leaves the state usable, and the state completes neither on another provider's path nor twice → `api-connections-oauth-callback.spec.ts`
- [x] a newer start supersedes the older one, and a denied consent keeps the saved credential → `api-connections-oauth-callback.spec.ts`
- [x] the OAuth routes a browser reaches answer an HTML 429, and oauth/start answers the JSON one → `api-connections-oauth-callback.spec.ts`
- [x] the four site-bound registrations are served, self-managed and confidential, with their required scopes → `api-connections-oauth-site-bound.spec.ts`
- [x] a start that leaves out a required scope is refused, naming it, and the row stays pending → `api-connections-oauth-site-bound.spec.ts`
- [x] a callback that brings neither a code nor an error marks the row oauth-expired → `api-connections-oauth-site-bound.spec.ts`
- [x] Manage providers saves each site-bound registration bound to its site, and refuses one bound elsewhere → `api-connections-oauth-site-bound.spec.ts`
- [x] another user's connection answers 404 on every route, exactly like one that does not exist → `api-connections-ownership.spec.ts`
- [x] an instance connection is visible to every user, but only a superuser may create, change or remove it → `api-connections-ownership.spec.ts`
- [x] only the owner may allow non-interactive use, and anyone with write access may clear it → `api-connections-ownership.spec.ts`
- [x] a superuser can check, rename, revoke and delete another user's connection → `api-connections-ownership.spec.ts`
- [x] the write limit is per user, and deleting a user removes its connections → `api-connections-ownership.spec.ts`
- [x] the read bucket holds 60, is shared with the OAuth registrations read, and spares the manifest and writes → `api-connections-rate-limits.spec.ts`
- [x] the write bucket holds 30, and spending it refuses neither a read nor a test → `api-connections-rate-limits.spec.ts`
- [x] /test and /health hold 5 each, independently, and spending them refuses neither a write nor a read → `api-connections-rate-limits.spec.ts`
- [x] the Playground build resolves the owner's and the instance's connection → `api-connections-resolution-entry-points.spec.ts`
- [x] POST /api/v1/run resolves the owner's and the instance's connection → `api-connections-resolution-entry-points.spec.ts`
- [x] POST /api/v1/responses resolves the owner's and the instance's connection → `api-connections-resolution-entry-points.spec.ts`
- [x] POST /api/v2/workflows resolves the owner's and the instance's connection → `api-connections-resolution-entry-points.spec.ts`
- [x] an MCP tool call behind an API key resolves the owner's and the instance's connection → `api-connections-resolution-entry-points.spec.ts`
- [x] the legacy global MCP server, behind an API key, resolves the owner's and the instance's connection → `api-connections-resolution-entry-points.spec.ts`
- [x] the shareable playground resolves no connection for an anonymous visitor → `api-connections-resolution-entry-points.spec.ts`
- [x] POST /api/v2/workflows/public resolves no connection for an anonymous visitor → `api-connections-resolution-entry-points.spec.ts`
- [x] a public MCP project resolves no connection for an anonymous caller → `api-connections-resolution-entry-points.spec.ts`
- [x] a public A2A agent resolves no connection for an anonymous caller → `api-connections-resolution-entry-points.spec.ts`
- [x] an A2A agent behind an API key resolves no connection either — both sub-paths run as the anonymous family → `api-connections-resolution-entry-points.spec.ts`
- [x] a webhook run resolves the owner's connection only while the opt-in is on, and the instance connection either way → `api-connections-resolution-non-interactive.spec.ts`
- [x] a resumed HITL run is refused the job owner's connection without the opt-in, though the same job resolved it before the pause → `api-connections-resolution-non-interactive.spec.ts`
- [x] a KB connector ingest fails closed without the opt-in, before any ingestion run exists → `api-connections-resolution-non-interactive.spec.ts`
- [x] an owned connection shadows an instance connection with the same handle, and a refused one never falls back to it → `api-connections-resolution-non-interactive.spec.ts`
- [x] a Slack app-level token is refused outside the trigger listener, interactive or not → `api-connections-resolution-non-interactive.spec.ts`
- [x] an export keeps the handle and carries no credential, as a flow and as a project → `api-connections-saved-flow-contract.spec.ts`
- [x] a malformed handle is nulled on export, and kept on save and on import → `api-connections-saved-flow-contract.spec.ts`
- [x] a round trip keeps the class the manifest names, and the stored code builds as that component → `api-connections-saved-flow-contract.spec.ts`
- [x] imported by another user, the handle binds to that user's connection, never the exporter's → `api-connections-saved-flow-contract.spec.ts`
- [x] a run the provider rejects surfaces no token in what it records → `api-connections-saved-flow-contract.spec.ts`
- [x] the Playground and the trace view show the provider's refusal, not the token → `api-connections-saved-flow-contract.spec.ts`
- [x] a connection field is never a tool argument, and a handle naming another provider is refused → `api-connections-saved-flow-contract.spec.ts`
- [x] a saved registration is listed without its secrets, used by the next consent at once, replaced with its secret kept, and removed → `api-connections-saved-oauth-registrations.spec.ts`
- [x] an invalid registration is refused with a message that names the problem, and never echoes what was sent → `api-connections-saved-oauth-registrations.spec.ts`
- [x] an ID the server environment defines stays the environment's: saved as overridden, not used, and removable without touching it → `api-connections-saved-oauth-registrations.spec.ts`
- [x] a saved registration's secrets reach no read, and its storage cannot be written as a global variable → `api-connections-saved-oauth-registrations.spec.ts`
- [x] a regular user is refused on all three routes and changes nothing → `api-connections-saved-oauth-registrations.spec.ts`
- [x] a saved secret is carried into a replace, and only null clears it → `api-connections-saved-oauth-registrations.spec.ts`
- [x] a planted token reaches no client response across the connection's lifecycle, and scope coverage describes the request rather than the credential → `api-connections-secret-boundary.spec.ts`
- [x] a create body refused for a hyphenated name does not echo the credential it carried → `api-connections-secret-boundary.spec.ts`
- [x] a create body refused for a missing provider_key does not echo the credential it carried → `api-connections-secret-boundary.spec.ts`
- [x] a create body refused for an undeclared key does not echo the credential it carried → `api-connections-secret-boundary.spec.ts`
- [x] status_reason stays null on every status a client can drive the connection into → `api-connections-secret-boundary.spec.ts`
- [x] the provider filter lists that provider's rows and no other → `api-connections-surface-details.spec.ts`
- [x] revoke reports what happened at the provider: nothing to revoke, or a revocation that failed → `api-connections-surface-details.spec.ts`
- [x] the page says the provider revocation failed when Slack refuses the token → `api-connections-surface-details.spec.ts`
- [x] the deployment snapshot names each connection the project's flows need, with the union of their scopes → `api-connections-surface-details.spec.ts`
- [x] the KB connector catalog names a provider and its scopes for every connector that needs a credential → `api-connections-surface-details.spec.ts`
- [x] creating, revoking and deleting a connection writes no global variable → `api-connections-surface-details.spec.ts`
- [x] on this lane's deployment context no capability is filtered, and none could be → `api-connections-surface-details.spec.ts`
- [x] every provider row and every capability declares its full field set, with each enum-valued field inside its declared domain → `api-integrations-manifest.spec.ts`
- [x] every capability's component_ref resolves to a catalog entry that identifies itself by the same namespaced id → `api-integrations-manifest.spec.ts`
- [x] a provider's enabled flag and connection count are derived from its connections, and only its own → `api-integrations-manifest.spec.ts`
- [x] the manifest and the effective policy agree that the instance is unrestricted → `api-integrations-manifest.spec.ts`
- [x] every capability is governable — its policy keys use the grammar for its own provider, and its deployment contexts are declared → `api-integrations-manifest.spec.ts`

#### api/evals/
- [x] creates, reads, lists, renames and deletes a dataset → `api-datasets.spec.ts`
- [x] items keep their order, edits and deletions, and the dataset counts them → `api-datasets.spec.ts`
- [x] CSV import previews without writing, imports trimmed rows and skips empty inputs → `api-datasets.spec.ts`
- [x] bundled examples create a dataset and append to one → `api-datasets.spec.ts`
- [x] duplicates a dataset into an independent copy → `api-datasets.spec.ts`
- [x] exports a spreadsheet-safe CSV that round-trips everything else → `api-datasets.spec.ts`
- [x] another user can neither see nor change the dataset → `api-datasets.spec.ts`
- [x] check reports an evaluable flow and blocks a flow with no output → `api-evaluations.spec.ts`
- [x] estimate counts the rows and no model calls for text scorers → `api-evaluations.spec.ts`
- [x] refuses invalid scorers and unknown ids → `api-evaluations.spec.ts`
- [x] a keyless run scores every row by exact_match, contains and the threshold → `api-evaluations.spec.ts`
- [x] case_sensitive exact_match fails a case-only mismatch → `api-evaluations.spec.ts`
- [x] cancel stops a run, and a finished run cannot be cancelled again → `api-evaluations.spec.ts`
- [x] a run pins a retained flow version, and deleting the evaluation releases it → `api-evaluations.spec.ts`

#### api/files/
- [x] upload, list and download round-trip a flow-scoped file → `api-files-v1-flow-scoped.spec.ts`
- [x] deletes a flow-scoped file and the listing reflects it → `api-files-v1-flow-scoped.spec.ts`
- [x] serves an image through images/ and refuses an unknown flow → `api-files-v1-flow-scoped.spec.ts`
- [x] serves the bundled profile pictures → `api-files-v1-flow-scoped.spec.ts`
- [x] uploads a file, the store reports it, and deleting it removes it → `api-files-v2-store.spec.ts`
- [x] renames a file without moving it → `api-files-v2-store.spec.ts`
- [x] zips a batch and deletes a batch → `api-files-v2-store.spec.ts`
- [x] the batch path requires its trailing slash → `api-files-v2-store.spec.ts`

#### api/flows/
- [x] direct event_delivery streams build events inline (no job_id) and echoes the input → `api-build-direct-response.spec.ts`
- [x] direct is distinct from the job_id path: streaming delivery returns a job_id → `api-build-direct-response.spec.ts`
- [x] polling is the two-step path: POST returns a job_id shell (no inline events) → `api-build-polling-response.spec.ts`
- [x] the poll loop drains the build to completion across repeated GET /events calls → `api-build-polling-response.spec.ts`
- [x] API Request component — include_httpx_metadata=true adds request headers to output → `api-component-regression.spec.ts`
- [x] API Request component — timeout error returns status_code 500 with error field → `api-component-regression.spec.ts`
- [x] POST /api/v1/custom_component returns valid component structure → `api-custom-component-creation.spec.ts`
- [x] POST /api/v1/custom_component with invalid code returns error → `api-custom-component-creation.spec.ts`
- [x] GET /api/v1/all includes component types → `api-custom-component-creation.spec.ts`
- [x] POST /api/v1/custom_component without auth returns 401 or 403 → `api-custom-component-creation.spec.ts`
- [x] batch create makes every flow in the list and refuses a duplicate name → `api-flows-batch.spec.ts`
- [x] POST creates flow and returns ID → `api-flows-crud.spec.ts`
- [x] GET lists flows and includes the created one → `api-flows-crud.spec.ts`
- [x] GET by ID returns correct flow → `api-flows-crud.spec.ts`
- [x] PATCH updates flow name and description → `api-flows-crud.spec.ts`
- [x] DELETE removes flow and returns 200 → `api-flows-crud.spec.ts`
- [x] GET after DELETE returns 404 → `api-flows-crud.spec.ts`
- [x] GET non-existent flow returns 404 → `api-flows-crud.spec.ts`
- [x] POST with missing name returns 422 → `api-flows-crud.spec.ts`
- [x] deleted flow does not appear in flows listing → `api-flows-crud.spec.ts`
- [x] a fresh flow has an empty, settled event log → `api-flows-events.spec.ts`
- [x] posting events validates the type and un-settles the log → `api-flows-events.spec.ts`
- [x] exports one flow as JSON and two as a ZIP → `api-flows-export-import.spec.ts`
- [x] importing an export of an existing flow updates it in place → `api-flows-export-import.spec.ts`
- [x] an import keeps the export's id, or mints one when it has none → `api-flows-export-import.spec.ts`
- [x] public_flow hides a private flow and serves a public one, even anonymously → `api-flows-public-and-metadata.spec.ts`
- [x] note_translations is an empty map for a flow without notes → `api-flows-public-and-metadata.spec.ts`
- [x] basic_examples lists the starter flows → `api-flows-public-and-metadata.spec.ts`
- [x] expand/ validates the compact body and echoes an empty graph → `api-flows-public-and-metadata.spec.ts`
- [x] PUT merges into the flow instead of replacing it → `api-flows-put-and-bulk-delete.spec.ts`
- [x] bulk DELETE removes exactly the ids it is given → `api-flows-put-and-bulk-delete.spec.ts`
- [x] bulk DELETE of an unknown id reports zero, not an error → `api-flows-put-and-bulk-delete.spec.ts`
- [x] versions lifecycle: create, list, read, activate with auto-snapshot, delete → `api-flows-versions.spec.ts`
- [x] unknown version ids are refused with distinct messages → `api-flows-versions.spec.ts`
- [x] POST creates folder and returns ID and name → `api-folders-crud.spec.ts`
- [x] GET lists folders and includes the created one → `api-folders-crud.spec.ts`
- [x] DELETE removes folder and it no longer appears in listing → `api-folders-crud.spec.ts`
- [x] moving flow between folders via PATCH folder_id updates association → `api-folders-crud.spec.ts`
- [x] GET /health_check returns 200 with status ok → `api-health-check.spec.ts`
- [x] GET /health_check returns db ok → `api-health-check.spec.ts`
- [x] GET /health_check responds within 5 seconds → `api-health-check.spec.ts`
- [x] GET /health_check response has correct content-type → `api-health-check.spec.ts`
- [x] POST /api/v1/flows/ with invalid Bearer token returns 401, 403, or 422 → `api-invalid-key.spec.ts`
- [x] GET /api/v1/flows/ without Authorization header returns 401 or 403 → `api-invalid-key.spec.ts`
- [x] GET /api/v1/flows/{id} with invalid Bearer token returns 401 or 403 → `api-invalid-key.spec.ts`
- [x] POST /api/v1/run/{id} with invalid x-api-key returns 401 or 403 → `api-invalid-key.spec.ts`
- [x] DELETE /api/v1/flows/{id} without Authorization header returns 401 or 403 → `api-invalid-key.spec.ts`
- [x] PATCH /api/v1/flows/{id} with wrong token does not update the flow → `api-invalid-key.spec.ts`
- [x] rejects an expired API key with 403 and accepts a valid one with 200 → `api-key-expiry-enforcement.spec.ts`
- [x] evaluates the expiry boundary in UTC, not shifted by the viewer offset → `api-key-expiry-enforcement.spec.ts`
- [x] returns 200 with array → `api-monitor-messages.spec.ts`
- [x] without auth returns 401 or 403 → `api-monitor-messages.spec.ts`
- [x] filtered by session_id returns only matching messages → `api-monitor-messages.spec.ts`
- [x] filtered by flow_id returns only matching messages → `api-monitor-messages.spec.ts`
- [x] combined session_id and flow_id filters return 200 → `api-monitor-messages.spec.ts`
- [x] messages contain required fields when not empty → `api-monitor-messages.spec.ts`
- [x] executes flow with input_value and returns outputs → `api-run-flow.spec.ts`
- [x] executes flow with custom session_id and persists messages under it → `api-run-flow.spec.ts`
- [x] returns 404 for non-existent flow ID → `api-run-flow.spec.ts`
- [x] tweaks override a component field at runtime → `api-run-with-tweaks.spec.ts`
- [x] empty tweaks object is a no-op and leaves the flow default in effect → `api-run-with-tweaks.spec.ts`
- [x] tweaks referencing a non-existent component are silently ignored → `api-run-with-tweaks.spec.ts`
- [x] GET /api/v1/version returns 200 with a non-empty version string → `api-version.spec.ts`
- [x] GET /api/v1/version reports the Langflow package and main_version → `api-version.spec.ts`
- [x] GET /api/v1/version response has correct content-type → `api-version.spec.ts`
- [x] GET /api/v1/version responds within 5 seconds → `api-version.spec.ts`
- [x] POST /api/v1/version returns 405 Method Not Allowed → `api-version.spec.ts`
- [x] a stale If-Match is refused with a structured 409 and nothing is written → `flow-version-precondition.spec.ts`
- [x] a current If-Match saves the graph and rotates the version token → `flow-version-precondition.spec.ts`
- [x] a malformed If-Match is refused with 400; quoted and weak forms are accepted → `flow-version-precondition.spec.ts`
- [x] the precondition is optional: a PATCH without If-Match still saves → `flow-version-precondition.spec.ts`
- [x] concurrent writers with the same token: exactly one wins, the rest get 409, none 5xx → `flow-version-precondition.spec.ts`
- [x] concurrent losers are told the real current token → `flow-version-precondition.spec.ts`
- [x] fork copies inertly; overwrite is guarded and archives the replaced graph → `flow-version-precondition.spec.ts`
- [x] execution order follows data dependency, and a consumer receives its producers' output → `graph-execution-contract.spec.ts`
- [x] a component failure is contained: independent branches still build, the failed node is flagged → `graph-execution-contract.spec.ts`
- [x] a branch stopped by Component.stop() never builds and is reported inactive → `graph-execution-contract.spec.ts`
- [x] sync reports an acyclic terminal as completed with its output (attribution control) → `graph-execution-contract.spec.ts`
- [x] sync must not report a node downstream of a regular-port cycle as completed → `graph-execution-contract.spec.ts`
- [x] a failing run's AG-UI stream ends at RUN_ERROR, with no RUN_FINISHED after it → `graph-execution-contract.spec.ts`
- [x] the instance under test has no serving identity header configured → `serving-end-user-identity-default.spec.ts`
- [x] two identities on one session share it on POST /api/v2/workflows → `serving-end-user-identity-default.spec.ts`
- [x] two identities on one session share it on POST /api/v1/run/{id} → `serving-end-user-identity-default.spec.ts`
- [x] a different session persists separately, so the counts above are not vacuous → `serving-end-user-identity-default.spec.ts`
- [x] the legacy global-variable header is refused in every mode, before the body is validated → `workflows-v2-globals-transport.spec.ts`
- [x] body globals replace the stored variable in sync mode → `workflows-v2-globals-transport.spec.ts`
- [x] stream and background refuse body globals with MODE_UNSUPPORTED_FIELDS → `workflows-v2-globals-transport.spec.ts`
- [x] v1 run still honours the legacy global-variable header → `workflows-v2-globals-transport.spec.ts`
- [x] batch create refuses a duplicate name with 409, leaks no SQL, and leaves the next write working → `workflows-v2-job-lifecycle.spec.ts`
- [x] batch create refuses a duplicate endpoint_name with its own message → `workflows-v2-job-lifecycle.spec.ts`
- [x] a completed background run reports the session it was given → `workflows-v2-job-lifecycle.spec.ts`
- [x] a completed sync run answers its own status query with the session and outputs it returned → `workflows-v2-job-lifecycle.spec.ts`
- [x] attribution control: the sync read-back is correct once the job's rows settle → `workflows-v2-job-lifecycle.spec.ts`

#### api/instance/
- [x] the three health routes are not synonyms of each other → `api-instance-identity.spec.ts`
- [x] version and config answer unauthenticated, the catalog and starter projects do not → `api-instance-identity.spec.ts`
- [x] log retrieval is disabled by default, and is not public either → `api-instance-identity.spec.ts`
- [x] a regular user can read the status but cannot turn maintenance on or off → `api-maintenance-mode.spec.ts`
- [x] preview is read-only: ready for the safe flow, manual for the breaking one → `api-upgrade-reports.spec.ts`
- [x] apply outside maintenance is refused and writes nothing → `api-upgrade-reports.spec.ts`
- [x] every upgrade-report and repair route refuses a non-superuser → `api-upgrade-reports.spec.ts`
- [x] code validation answers 200 for broken code, with the verdict in the body → `api-validation-endpoints.spec.ts`
- [x] prompt validation extracts variables only when it is given a node → `api-validation-endpoints.spec.ts`
- [x] a custom component is described, and a field update echoes the code back → `api-validation-endpoints.spec.ts`
- [x] a missing field does not echo the object it was missing from → `api-validation-redaction.spec.ts`
- [x] a validator that quotes its input answers [redacted] → `api-validation-redaction.spec.ts`
- [x] a non-uuid path parameter drops both the value and its input-derived ctx → `api-validation-redaction.spec.ts`
- [x] schema-derived ctx survives while the value does not → `api-validation-redaction.spec.ts`

#### api/models/
- [x] the three provider lists are a strict hierarchy, not three views of one list → `api-models-catalog.spec.ts`
- [x] the enabled and default reads hold their shape whether or not a provider is configured → `api-models-catalog.spec.ts`
- [x] validating a provider answers 200 with the verdict in the body → `api-models-selection.spec.ts`
- [x] the default model is per user, scoped by model_type, and only its provider is validated → `api-models-selection.spec.ts`
- [x] the enabled_models write stores a DISABLED set, and it is per user → `api-models-selection.spec.ts`

#### api/monitor/
- [x] a run persists messages readable by flow, session and sender → `api-monitor-messages-lifecycle.spec.ts`
- [x] a message can be edited in place, and the edit is flagged → `api-monitor-messages-lifecycle.spec.ts`
- [x] renaming a session moves every message and empties the old one → `api-monitor-messages-lifecycle.spec.ts`
- [x] deletes are scoped: by message id, by session, by session list → `api-monitor-messages-lifecycle.spec.ts`
- [x] builds, transactions and the job queue → `api-monitor-messages-lifecycle.spec.ts`
- [x] every shared endpoint requires source_flow_id and reads an empty namespace → `api-monitor-shared.spec.ts`
- [x] the shared write surface refuses what is not there, and never without the parameter → `api-monitor-shared.spec.ts`
- [x] a run emits a trace that can be listed, filtered, read and deleted by id → `api-monitor-traces.spec.ts`
- [x] the bulk delete is scoped to a flow → `api-monitor-traces.spec.ts`

#### api/projects/
- [x] every folders route is a 307 onto its projects twin, and the alias has no PUT → `api-folders-alias-redirects.spec.ts`
- [x] a project is created, listed, read with its flows and deleted by id → `api-projects-crud.spec.ts`
- [x] PATCH is partial, PUT merges but refuses a body without a name → `api-projects-crud.spec.ts`
- [x] a duplicate name is suffixed and the required field is enforced → `api-projects-crud.spec.ts`
- [x] two projects sharing their first 26 characters are both created, each with its own MCP server → `api-projects-crud.spec.ts`
- [x] download refuses an empty project and returns a ZIP for a populated one → `api-projects-transfer.spec.ts`
- [x] upload refuses colliding flow ids and imports the archive once they are gone → `api-projects-transfer.spec.ts`

#### api/triggers/
- [x] an owner's resume, pause and replay each write one audit row naming the trigger → `api-triggers-audit.spec.ts`
- [x] an operator's bulk pause and resume write admin rows only for the triggers it selected → `api-triggers-audit.spec.ts`
- [x] the audit log answers only a superuser and is left out of the OpenAPI schema → `api-triggers-audit.spec.ts`
- [x] creates, reads, lists, updates and deletes a trigger on the owner's own flow → `api-triggers-lifecycle.spec.ts`
- [x] enable arms and disable pauses, idempotently, from every state but dead → `api-triggers-lifecycle.spec.ts`
- [x] pins a trigger to a version of its own flow, and to nothing else → `api-triggers-lifecycle.spec.ts`
- [x] refuses through the API the kinds that only a component on the canvas creates → `api-triggers-lifecycle.spec.ts`
- [x] a flow save creates the trigger unarmed, never arms or disarms it, and pauses it when its node is removed → `api-triggers-lifecycle.spec.ts`
- [x] refuses out-of-range and server-owned fields on create and on update → `api-triggers-lifecycle.spec.ts`
- [x] only the flow's owner can see or act on its triggers → `api-triggers-lifecycle.spec.ts`
- [x] lead: a deployment binding's deployment_id is never checked — stored and failed at dispatch, or a 500 where foreign keys are enforced → `api-triggers-lifecycle.spec.ts`
- [x] lead: enable arms a webhook whose payload_schema is malformed, and erases the error → `api-triggers-lifecycle.spec.ts`
- [x] lead: a stored payload_schema is not enforced on delivery → `api-triggers-lifecycle.spec.ts`
- [x] a single-flow write that carries a second trigger is refused, and changes nothing → `api-triggers-one-per-flow.spec.ts`
- [x] an import that carries one bad flow creates none of the flows in it → `api-triggers-one-per-flow.spec.ts`
- [x] one trigger and no trigger are accepted, and an edit without data still saves → `api-triggers-one-per-flow.spec.ts`
- [x] lists the caller's own triggers across flows, newest first, filtered by provider and state → `api-triggers-operator.spec.ts`
- [x] scope=all is superuser-only and shows every user's triggers with their owner and no actions on rows the caller does not own → `api-triggers-operator.spec.ts`
- [x] computes each trigger's actions on the server, by state and by kind → `api-triggers-operator.spec.ts`
- [x] bulk pause and resume are superuser-only, select by provider and ids, and re-arm only what an operator paused → `api-triggers-operator.spec.ts`
- [x] labels the sessions a trigger on the flow started, and nothing else → `api-triggers-operator.spec.ts`
- [x] the seventeen 1.14 provider kinds are served as trigger components and cannot be created through the triggers API → `api-triggers-provider-kinds.spec.ts`
- [x] <subject.name>: each kind's saved node reconciles one pending trigger, and enable refuses it until a <subject.name> connection could serve it → `api-triggers-provider-kinds.spec.ts`
- [x] a delivery to a push provider's ingress answers the uniform 404, for an id that exists and one that does not → `api-triggers-provider-kinds.spec.ts`
- [x] Lead (no upstream ticket yet): a Jira or Salesforce trigger arms on a pending connection that holds no credential → `api-triggers-provider-kinds.spec.ts`
- [x] a webhook delivery runs as the flow owner: the owner's connection needs the opt-in, the instance's does not, another user's never resolves → `api-triggers-run-identity.spec.ts`
- [x] a trigger that names its connection fails closed before any run, and runs again as soon as the owner opts in → `api-triggers-run-identity.spec.ts`
- [x] a schedule trigger imported through flow JSON fires on its cron and runs as the flow owner → `api-triggers-run-identity.spec.ts`
- [x] each schedule type compiles on the server from a flow saved through the API → `api-triggers-schedule-picker.spec.ts`
- [x] an unusable pick stores no timing, reads config_invalid, and enabling it is refused with the picker's reason → `api-triggers-schedule-picker.spec.ts`
- [x] a custom cron survives switching the type away and back → `api-triggers-schedule-picker.spec.ts`
- [x] an unknown timezone reads config_invalid with its reason → `api-triggers-schedule-picker.spec.ts`
- [x] a timezone outside the list is accepted as typed, and kept on save where the server loads it → `api-triggers-schedule-picker.spec.ts`
- [x] a node saved before the picker keeps its own cron, on save and through Update → `api-triggers-schedule-picker.spec.ts`
- [x] the signing secret is answered once, never read back, and a rotation retires the old one at once while the address stays → `api-triggers-webhook-ingress.spec.ts`
- [x] a signed delivery is accepted once, runs, and reaches the flow through event_payload → `api-triggers-webhook-ingress.spec.ts`
- [x] every refusal answers the same 404, byte for byte, and writes no ledger row → `api-triggers-webhook-ingress.spec.ts`
- [x] the test action appends a synthetic event that runs through the real dispatcher → `api-triggers-webhook-ingress.spec.ts`
- [x] the test action is refused on a dead trigger → `api-triggers-webhook-ingress.spec.ts`
- [x] replay appends a new linked row that runs the original payload, and leaves the original as it was → `api-triggers-webhook-ingress.spec.ts`
- [x] a flow that fails on every delivery records each event as failed, with no retry → `api-triggers-webhook-ingress.spec.ts`

#### core-components/
- [x] renders on canvas with default fields and handles → `agent-component-regression.spec.ts`
- [x] system prompt accepts input and persists across flow reload → `agent-component-regression.spec.ts`
- [x] model dropdown exposes manage-model-providers and lists configured models → `agent-component-regression.spec.ts`
- [x] selecting a different-provider model swaps the canvas provider icon → `agent-component-regression.spec.ts`
- [x] API Request component — renders on canvas with correct output and URL handles → `api-request-component-regression.spec.ts`
- [x] API Request component — inspector fields accept configured values → `api-request-component-regression.spec.ts`
- [x] API Request component — invalid URL is accepted by field and run shows error notification → `api-request-component-regression.spec.ts`
- [x] API Request component — GET request returns 200 and output Data contains all required fields → `api-request-component-regression.spec.ts`
- [x] API Request component — POST method executes POST verb and returns 200 → `api-request-component-regression.spec.ts`
- [x] API Request component — PUT method executes PUT verb and returns 200 → `api-request-component-regression.spec.ts`
- [x] API Request component — PATCH method executes PATCH verb and returns 200 → `api-request-component-regression.spec.ts`
- [x] API Request component — DELETE method executes DELETE verb and returns 200 → `api-request-component-regression.spec.ts`
- [x] API Request component — non-2xx HTTP response propagates status_code without crashing → `api-request-component-regression.spec.ts`
- [x] API Request component — query parameters embedded in URL are sent and echoed → `api-request-component-regression.spec.ts`
- [x] API Request component — inspector headers table accepts key + value cell entries → `api-request-component-regression.spec.ts`
- [x] API Request component — cURL tab switches mode and field accepts a cURL command → `api-request-component-regression.spec.ts`
- [x] API Request component — cURL mode parses command, auto-fills URL, executes GET and returns 200 → `api-request-component-regression.spec.ts`
- [x] API Request component — body table accepts key + value cell entries when method is POST → `api-request-component-regression.spec.ts`
- [x] API Request component — flow state persists in database after autosave (URL, method, headers) → `api-request-component-regression.spec.ts`
- [x] N rows in, N non-empty outputs in order, with metadata (<label>) → `batch-run-component.spec.ts`
- [x] rows run in batches of batch_size with the delay between them, in order, with and without metadata → `batch-run-component.spec.ts`
- [x] a 429 the client gives up on is retried by Batch Run, one request at a time, and every row still comes back in order → `batch-run-component.spec.ts`
- [x] with no retries left, the rate limit fails the build with the provider's 429 → `batch-run-component.spec.ts`
- [x] Show Beta Components toggle controls visibility of beta components in the sidebar → `beta-components-toggle-regression.spec.ts`
- [x] Chat Input — toggling `showfiles` exposes the Files inspector field → `chat-input-files-field-regression.spec.ts`
- [x] Chat Input — uploading via the inspector populates the Files field → `chat-input-files-field-regression.spec.ts`
- [x] Chat Input → Chat Output — inspector-attached file is rendered in the Playground message → `chat-input-files-field-regression.spec.ts`
- [x] Chat Input — clicking the dismiss button on the Files field clears the value → `chat-input-files-field-regression.spec.ts`
- [x] Chat Input component — renders on canvas with Message output handle and Input Text field → `chat-input-output-component-regression.spec.ts`
- [x] Chat Output component — renders on canvas with Inputs handle and run button → `chat-input-output-component-regression.spec.ts`
- [x] Chat Input → Chat Output connection is accepted on canvas (Message ↔ Message) → `chat-input-output-component-regression.spec.ts`
- [x] Chat Input → Chat Output — Input Text value propagates to ChatOutput on run → `chat-input-output-component-regression.spec.ts`
- [x] Chat Input — sender_name override is reflected in the Playground chat message → `chat-input-output-component-regression.spec.ts`
- [x] Chat Input/Output — default sender_name is 'User' on input and 'AI' on output → `chat-input-output-component-regression.spec.ts`
- [x] breaking-change outdated components alert with a Review action, not a silent Update → `component-breaking-change-alert.spec.ts`
- [x] reviewing a single breaking change warns about disconnection and defaults to a backup → `component-breaking-change-alert.spec.ts`
- [x] Review All tags each breaking component and pre-selects only the non-breaking ones → `component-breaking-change-alert.spec.ts`
- [x] Should delete a single component with the Backspace key → `componentDelete.spec.ts`
- [x] Should delete a single component via the node options menu → `componentDelete.spec.ts`
- [x] Should delete multiple selected components with a marquee selection → `componentDelete.spec.ts`
- [x] user can add components by hovering and clicking the plus icon → `componentHoverAdd.spec.ts`
- [x] configureMcpServer registers an MCP server via the HTTP form → `configure-mcp-and-custom-component.spec.ts`
- [x] configureCustomComponent compiles code into a node with its declared interface → `configure-mcp-and-custom-component.spec.ts`
- [x] custom component code button should be pink when adding custom component → `customComponentAdd.spec.ts`
- [x] Data Operations Text mode returns the Case Conversion result as a Message → `data-operations-component.spec.ts`
- [x] Data Operations Word Count switches the Text-mode output to JSON and counts the text → `data-operations-component.spec.ts`
- [x] Data Operations JSON mode selects a single key from an upstream JSON output → `data-operations-component.spec.ts`
- [x] Data Operations Table mode filters the rows of an upstream Table output → `data-operations-component.spec.ts`
- [x] All three legacy operations components name Data Operations as their replacement → `data-operations-legacy-link.spec.ts`
- [x] The legacy banner link filters the sidebar to Data Operations → `data-operations-legacy-link.spec.ts`
- [x] Searching a legacy operations name surfaces Data Operations with legacy components hidden → `data-operations-legacy-link.spec.ts`
- [x] A legacy operations component still builds and returns its result → `data-operations-legacy-link.spec.ts`
- [x] Smart Router's routing mode swaps the language model for the decision fields, per decision type → `decision-model-and-smart-router.spec.ts`
- [x] Decision Model's type decides which fields show → `decision-model-and-smart-router.spec.ts`
- [x] decision models form their own catalog, and incomplete or switched-off decisions are refused → `decision-model-and-smart-router.spec.ts`
- [x] Decision Model answers a Boolean and a Choice question with structured evidence → `decision-model-and-smart-router.spec.ts`
- [x] Smart Router in decision mode fires the chosen route and leaves the others empty → `decision-model-and-smart-router.spec.ts`
- [x] the output inspection shows the decision evidence → `decision-model-and-smart-router.spec.ts`
- [x] the trace records the decision, and the trace view renders it → `decision-model-and-smart-router.spec.ts`
- [x] two API Request nodes expose the same field without duplicating its DOM id → `duplicate-dom-ids-regression.spec.ts`
- [x] two Agent nodes expose the same field without duplicating its DOM id → `duplicate-dom-ids-regression.spec.ts`
- [x] user should be able to edit name and description of a node → `edit-name-description-node.spec.ts`
- [x] user can edit a URL tool action in Tool Mode and the edits persist → `edit-tools.spec.ts`
- [x] a stale node-update response does not revert the action edits → `edit-tools.spec.ts`
- [x] a full custom component built from code exposes its declared interface → `full-custom-component.spec.ts`
- [x] user must be able to see api key in webhook component when auto login is disabled → `general-bugs-component-webhook-api-key-display.spec.ts`
- [x] user must be able to not see api key in webhook component when auto login is enabled → `general-bugs-component-webhook-api-key-display.spec.ts`
- [x] the system must delete the handles from advanced fields when the code is updated → `general-bugs-delete-handle-advanced-input.spec.ts`
- [x] any changes on the node must be saved on user interaction → `general-bugs-save-changes-on-node.spec.ts`
- [x] Human Input renders the default Approve and Reject branch handles when added to the canvas → `human-input-node-config.spec.ts`
- [x] adding a custom User Action creates its branch handle without a reload → `human-input-node-config.spec.ts`
- [x] a stale refresh response does not revert a committed User Action → `human-input-node-config.spec.ts`
- [x] the configured branch handles persist after save and reload → `human-input-node-config.spec.ts`
- [x] If-Else routes matching input through the True branch and skips the False branch → `if-else-component-regression.spec.ts`
- [x] If-Else routes non-matching input through the False branch and skips the True branch → `if-else-component-regression.spec.ts`
- [x] If-Else operator=contains routes a substring match through the True branch → `if-else-component-regression.spec.ts`
- [x] If-Else operator=regex routes a valid pattern match through the True branch → `if-else-component-regression.spec.ts`
- [x] If-Else operator=regex hides the case_sensitive advanced field → `if-else-component-regression.spec.ts`
- [x] If-Else case_sensitive defaults to ON — mixed-case inputs route to the False branch → `if-else-component-regression.spec.ts`
- [x] If-Else with case_sensitive=OFF treats mixed-case inputs as a match (True branch) → `if-else-component-regression.spec.ts`
- [x] If-Else operator=greater than routes a numeric match (10 > 5) through the True branch → `if-else-component-regression.spec.ts`
- [x] If-Else operator=less than routes a numeric match (2.5 < 10) through the True branch → `if-else-component-regression.spec.ts`
- [x] If-Else operator=less than or equal routes an equal-operands match (5 <= 5) through the True branch → `if-else-component-regression.spec.ts`
- [x] If-Else operator=greater than or equal routes an equal-operands match (5 >= 5) through the True branch → `if-else-component-regression.spec.ts`
- [x] Show Legacy Components toggle controls visibility of legacy components in the sidebar → `legacy-components-toggle-regression.spec.ts`
- [x] Loop component — renders correctly with all handles and output inspection buttons → `loop-component-regression.spec.ts`
- [x] Loop component — run without connections shows build failed notification → `loop-component-regression.spec.ts`
- [x] Loop component — stops after exhausting input DataFrame and emits aggregated done → `loop-component-regression.spec.ts`
- [x] box-selecting two connected non-IO components and clicking Group collapses them into a single Group node → `nested-grouping-regression.spec.ts`
- [x] ungrouping a Group node restores the original components and the edge between them → `nested-grouping-regression.spec.ts`
- [x] importing a flow with outdated components raises the flow-level outdated notification → `outdated-component-notification.spec.ts`
- [x] the outdated-notification count matches the per-node update indicators → `outdated-component-notification.spec.ts`
- [x] text input field edit persists → `parameters-panel-field-types.spec.ts`
- [x] dropdown field edit persists → `parameters-panel-field-types.spec.ts`
- [x] textarea field edit persists → `parameters-panel-field-types.spec.ts`
- [x] int field edit persists → `parameters-panel-field-types.spec.ts`
- [x] tab field edit persists → `parameters-panel-field-types.spec.ts`
- [x] toggle field edit persists → `parameters-panel-field-types.spec.ts`
- [x] float field edit persists → `parameters-panel-field-types.spec.ts`
- [x] slider field edit persists → `parameters-panel-field-types.spec.ts`
- [x] code field edit persists → `parameters-panel-field-types.spec.ts`
- [x] table field edit persists → `parameters-panel-field-types.spec.ts`
- [x] key-pair field edit persists → `parameters-panel-field-types.spec.ts`
- [x] input list field edit persists → `parameters-panel-field-types.spec.ts`
- [x] Prompt Template component — renders on canvas with output handle → `prompt-template-component-regression.spec.ts`
- [x] Prompt Template component — variables in curly braces generate dynamic input handles → `prompt-template-component-regression.spec.ts`
- [x] Prompt Template component — removing a variable removes its input handle → `prompt-template-component-regression.spec.ts`
- [x] Prompt Template component — replacing a variable updates handles accordingly → `prompt-template-component-regression.spec.ts`
- [x] Prompt Template component — clearing the template removes all dynamic handles → `prompt-template-component-regression.spec.ts`
- [x] Prompt Template component — modal edits persist in UI and in saved flow → `prompt-template-component-regression.spec.ts`
- [x] Prompt Template — use_double_brackets toggle is exposed in the InspectionPanel with its upstream display name → `prompt-template-double-brackets-regression.spec.ts`
- [x] Prompt Template — default toggle state is OFF; f-string mode extracts {var} and treats {{var}} as literal → `prompt-template-double-brackets-regression.spec.ts`
- [x] Prompt Template — enabling toggle switches parser to mustache mode; {{var}} creates handle and {var} is ignored → `prompt-template-double-brackets-regression.spec.ts`
- [x] Prompt Template — disabling toggle reverts to f-string mode and variables are re-extracted under the new parser → `prompt-template-double-brackets-regression.spec.ts`
- [x] Prompt Template — use_double_brackets value persists in the autosaved flow → `prompt-template-double-brackets-regression.spec.ts`
- [x] Prompt Template — mustache `{{ var }}` (spaces inside braces) is rejected with an error toast and creates no handle → `prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] Prompt Template — mustache `{{var.attr}}` (dot notation) is rejected with an error toast and creates no handle → `prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] Prompt Template — mustache `{{#section}}{{/section}}` is rejected with the complex-syntax message and creates no handle → `prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] Prompt Template — mustache `{{{var}}}` (triple braces) is rejected with the complex-syntax message and creates no handle → `prompt-template-invalid-mustache-patterns-regression.spec.ts`
- [x] Prompt Template — `{var.attr}` (dot notation) is rejected with an error toast and creates no handle → `prompt-template-invalid-patterns-regression.spec.ts`
- [x] Prompt Template — `{var name}` (space inside identifier) is rejected with an error toast and creates no handle → `prompt-template-invalid-patterns-regression.spec.ts`
- [x] Prompt Template — `{var,name}` (comma inside identifier) is rejected with an error toast and creates no handle → `prompt-template-invalid-patterns-regression.spec.ts`
- [x] Prompt Template — `{1var}` (leading digit) is rejected with an error toast and creates no handle → `prompt-template-invalid-patterns-regression.spec.ts`
- [x] Prompt Template — `{}` (empty braces) is accepted by the parser and creates no handle → `prompt-template-invalid-patterns-regression.spec.ts`
- [x] Prompt Template — repeating the same variable produces exactly one handle (deduplication contract) → `prompt-template-invalid-patterns-regression.spec.ts`
- [x] saving a canvas component as a template makes it reusable from the sidebar → `saveComponents.spec.ts`
- [x] should allow only one Chat Input on the canvas → `singleton-components.spec.ts`
- [x] should not allow adding a Webhook while a Chat Input is on the canvas → `singleton-components.spec.ts`
- [x] should not allow duplicating a Chat Input → `singleton-components.spec.ts`
- [x] should not allow copying and pasting a Chat Input → `singleton-components.spec.ts`
- [x] should allow only one Webhook on the canvas → `singleton-components.spec.ts`
- [x] should not allow adding a Chat Input while a Webhook is on the canvas → `singleton-components.spec.ts`
- [x] should not allow duplicating a Webhook → `singleton-components.spec.ts`
- [x] should not allow copying and pasting a Webhook → `singleton-components.spec.ts`
- [x] a component in Tool Mode can be grouped with its Agent consumer → `tool-mode-group.spec.ts`
- [x] User should be able to use components as tool → `tool-mode.spec.ts`
- [x] a Group node offers no Tool Mode even when it contains a component that does → `toolModeGroup.spec.ts`
- [x] applying a single component update refreshes it, decrements the outdated count, and creates a backup → `update-component-action.spec.ts`
- [x] user should be able to see errors on popups when raise an error → `validate-raise-errors-components.spec.ts`
- [x] Webhook component — HTTP POST accepts JSON and plain-text bodies returning 202 → `webhook-component-regression.spec.ts`
- [x] Webhook component — flow is saved to database and contains the Webhook node → `webhook-component-regression.spec.ts`
- [x] Webhook component — cURL command in inspector shows valid POST URL with flow ID → `webhook-component-regression.spec.ts`
- [x] Webhook component — empty data field returns empty Data object → `webhook-component-regression.spec.ts`
- [x] Webhook component — endpoint field renders the actual webhook URL → `webhook-component-regression.spec.ts`
- [x] Webhook component — copy button copies the endpoint URL to clipboard → `webhook-component-regression.spec.ts`
- [x] Webhook component — POST to non-existent flow name returns 404 → `webhook-component-regression.spec.ts`
- [x] Webhook component — valid JSON payload is propagated as structured Data output → `webhook-component-regression.spec.ts`
- [x] Webhook component — invalid JSON payload is encapsulated in {payload: ...} → `webhook-component-regression.spec.ts`
- [x] GET /api/v1/monitor/messages returns 200 with array response → `webhook-component-regression.spec.ts`

#### core-functionality/a2a/
- [x] an approved send_to_agent call resumes the run and executes the published agent → `a2a-client-agent-as-tool.spec.ts`
- [x] External mode fetches the card and calls the agent at its URL, forwarding the key a restricted agent requires → `a2a-client-agent-external.spec.ts`
- [x] the Internal dropdown lists a locally published agent and calling it runs that flow → `a2a-client-agent-internal.spec.ts`
- [x] published agent flow serves a spec-valid card → `a2a-server-agent-card.spec.ts`
- [x] card overrides change exactly what the card advertises → `a2a-server-agent-card.spec.ts`
- [x] card is 404 while the flow is not published → `a2a-server-agent-card.spec.ts`
- [x] card is 404 for an unknown flow id → `a2a-server-agent-card.spec.ts`
- [x] a flow without chat input and output cannot be published → `a2a-server-agent-tab-publish.spec.ts`
- [x] publishing from the Agent tab serves a card at the advertised URL → `a2a-server-agent-tab-publish.spec.ts`
- [x] the card editor changes what the API serves → `a2a-server-agent-tab-publish.spec.ts`
- [x] the Try it panel forwards the typed key and round-trips a sentinel on a restricted agent → `a2a-server-agent-tab-try-it-apikey.spec.ts`
- [x] the Try it panel blocks a keyless send and renders the 401 for an unknown key → `a2a-server-agent-tab-try-it-apikey.spec.ts`
- [x] the Try it panel round-trips a sentinel over the published endpoint → `a2a-server-agent-tab-try-it.spec.ts`
- [x] the api-key gate follows the project the flow lives in → `a2a-server-auth-apikey.spec.ts`
- [x] discovery lists only agent-typed, A2A-enabled flows → `a2a-server-discovery.spec.ts`
- [x] unpublishing removes the flow from discovery → `a2a-server-discovery.spec.ts`
- [x] a paused task resumes on the approved branch only → `a2a-server-hitl-pause-resume.spec.ts`
- [x] a paused task resumes on the rejected branch only → `a2a-server-hitl-pause-resume.spec.ts`
- [x] a second Human Input pauses the same task again → `a2a-server-hitl-pause-resume.spec.ts`
- [x] a paused task can only be resumed by the principal that started it → `a2a-server-hitl-pause-resume.spec.ts`
- [x] message/send runs the flow and echoes the sentinel back → `a2a-server-jsonrpc-message-send.spec.ts`
- [x] each call produces its own task → `a2a-server-jsonrpc-message-send.spec.ts`
- [x] protocol errors come back as JSON-RPC errors over HTTP 200 → `a2a-server-jsonrpc-message-send.spec.ts`
- [x] a conversation keeps its thread only while the caller quotes the contextId → `a2a-server-multi-turn-context.spec.ts`
- [x] a regular user cannot read or publish the superuser's flow → `a2a-server-non-owner-publish.spec.ts`
- [x] the superuser cannot publish a regular user's flow → `a2a-server-non-owner-publish.spec.ts`
- [x] push notification configs round-trip on a task, through its own flow only → `a2a-server-push-notification-config.spec.ts`
- [x] a webhook that resolves to a non-public address is refused and nothing is stored → `a2a-server-push-notification-config.spec.ts`
- [x] a task can be read back and refuses a cancel it cannot honour → `a2a-server-tasks-lifecycle.spec.ts`
- [x] a task id is invisible to another flow → `a2a-server-tasks-lifecycle.spec.ts`
- [x] cancelling a running task moves it to canceled → `a2a-server-tasks-lifecycle.spec.ts`

#### core-functionality/auth/
- [x] admin changes user password — user can log in with new password → `admin-password-change.spec.ts`
- [x] admin changes user password — old password no longer works after change → `admin-password-change.spec.ts`
- [x] admin creates a user inactive by default — the inactive user cannot log in → `admin-user-management.spec.ts`
- [x] activation and deactivation flip the same credentials between refused and accepted → `admin-user-management.spec.ts`
- [x] renaming a user moves the login to the new username → `admin-user-management.spec.ts`
- [x] the OSS build offers no Admin Page — menu and route both → `admin-user-management.spec.ts`
- [x] when auto_login is off, users sign in through the form and see only their own flows → `auto-login-off.spec.ts`
- [x] auto_login sign in → `autoLogin.spec.ts`
- [x] auto_login block_admin → `autoLogin.spec.ts`
- [x] login with invalid credentials must show error and stay on login page → `login-invalid-credentials.spec.ts`
- [x] login with empty credentials must not redirect to main page → `login-invalid-credentials.spec.ts`
- [x] logout must redirect user to login page → `logout-flow.spec.ts`
- [x] after logout, navigating to root must redirect to login → `logout-flow.spec.ts`
- [x] after logout, reload must stay on login page → `logout-flow.spec.ts`
- [x] API request with invalid token returns 401 or 403 → `session-expired.spec.ts`
- [x] API request with no token returns 401 or 403 → `session-expired.spec.ts`
- [x] UI shows login page when auto_login is unavailable (session cannot be established) → `session-expired.spec.ts`
- [x] valid token grants access to protected resources → `session-expired.spec.ts`

#### core-functionality/evals/
- [x] the evaluations entry, pages and Evaluate button follow the evals flag → `evals-ui.spec.ts`
- [x] a dataset created from a bundled example shows all its rows, and an added row persists → `evals-ui.spec.ts`
- [x] the Evaluate stepper runs a keyless evaluation and the result view agrees with the API → `evals-ui.spec.ts`

#### core-functionality/integrations/
- [x] each site-bound provider lists its scopes ticked, locks the required ones, and names its setup guide → `connection-oauth-site-bound.spec.ts`
- [x] consent at each site-bound provider starts with the ticked scopes, and a denied or cancelled one leaves no row → `connection-oauth-site-bound.spec.ts`
- [x] the Add dialog lists every Google scope with the risk of each action that needs it, and offers Slack a token instead of a sign-in → `connection-oauth-wizard.spec.ts`
- [x] with no OAuth registration, the dialog explains the operator setup and offers this instance's callback URL → `connection-oauth-wizard.spec.ts`
- [x] the registration picked is the one consent starts with, a lost sign-in window still learns the provider's answer, and Cancel discards the half-made connection → `connection-oauth-wizard.spec.ts`
- [x] a denied consent, then an expired sign-in link, each say so, and the row records why → `connection-oauth-wizard.spec.ts`
- [x] an abandoned Reconnect leaves a working connection as it was, and asks Microsoft for the offline access it never reports as granted → `connection-oauth-wizard.spec.ts`
- [x] a pending connection the provider refuses shows Error, with the reason, on the page → `connection-oauth-wizard.spec.ts`
- [x] the Add dialog explains its fields, links each provider's setup guide, and marks the Microsoft scopes only some inputs need → `connection-oauth-wizard.spec.ts`
- [x] each pasted-token provider opens on its token form: no sign-in, no identity choice, no scopes, its own setup guide → `connection-token-providers.spec.ts`
- [x] a token the provider refuses is shown verbatim, kept for correction, and stores nothing → `connection-token-providers.spec.ts`
- [x] GitHub requires a future expiry, sent as UTC, and Allow background runs reaches the request → `connection-token-providers.spec.ts`
- [x] Reconnect on a pending token connection sends the token to that row and leaves it pending when refused → `connection-token-providers.spec.ts`
- [x] the Connections page, its row menu and the Add dialog carry no WCAG A/AA violation beyond the declared baseline → `connections-a11y-i18n.spec.ts`
- [x] the node-level connection picker carries no WCAG A/AA violation beyond the declared baseline → `connections-a11y-i18n.spec.ts`
- [x] every shipped catalog renders the Connections page, its row menu and the Add dialog in its language, with no raw key → `connections-a11y-i18n.spec.ts`
- [x] connector components carry each catalog's own name, and which catalogs translate any of them holds → `connections-a11y-i18n.spec.ts`
- [x] Settings navigation reaches the Connections page, and an empty view says so while still offering Add → `connections-page.spec.ts`
- [x] a seeded row shows what the account is, each tab holds only its ownership kind, and search narrows by name, account and handle → `connections-page.spec.ts`
- [x] the status badge follows the connection's state: expired and revoked each offer Reconnect → `connections-page.spec.ts`
- [x] the non-interactive opt-in is off by default, and every change to it shows on the switch and in the API → `connections-row-actions.spec.ts`
- [x] Rename, Check credential, Revoke and Delete each act on the row, and the API agrees → `connections-row-actions.spec.ts`
- [x] the picker reads availability only while open, and says when it cannot → `connector-inline-add.spec.ts`
- [x] Add connection opens a dialog locked to the field, names the row by its handle, and cancelling leaves nothing → `connector-inline-add.spec.ts`
- [x] a connection created from the picker is selected when it fits the field → `connector-inline-add.spec.ts`
- [x] a connection that does not fit the field is reported, not selected → `connector-inline-add.spec.ts`
- [x] the Bundles palette holds every manifest action in its provider's group, and its triggers only from 1.14.0.dev4 → `connector-node-picker.spec.ts`
- [x] every <provider.label> action in the manifest lands on the canvas with an unbound connection field → `connector-node-picker.spec.ts`
- [x] the picker lists its provider's connections and names why each unusable one cannot run → `connector-node-picker.spec.ts`
- [x] a trigger refuses a connection its flow's owner does not own → `connector-node-picker.spec.ts`
- [x] the requirement line follows the node's inputs → `connector-node-picker.spec.ts`
- [x] an empty list says how to get a connection, and Refresh fetches a new one → `connector-node-picker.spec.ts`
- [x] a list that fails to load says so → `connector-node-picker.spec.ts`
- [x] picking a connection binds its handle, a reload keeps it, and Clear unbinds it → `connector-node-picker.spec.ts`
- [x] a handle that outlived its connection is shown as not found → `connector-node-picker.spec.ts`
- [x] a connector that cannot resolve its connection shows the integration's code and hint, on the canvas and in the run stream → `connector-run-errors.spec.ts`
- [x] a run refused for an expired credential says so with its code and hint, leaks no token, and leaves the connection Expired on its page → `connector-run-errors.spec.ts`
- [x] a connection field has no canvas handle, so no edge can reach it → `connector-run-errors.spec.ts`
- [x] a Jira action that cannot resolve its connection shows the integration's code and hint on the canvas → `connector-run-errors.spec.ts`
- [x] a Jira action whose input is malformed shows invalid-request and its hint on the canvas, before any connection is looked up → `connector-run-errors.spec.ts`
- [x] every dedicated integration action offers Tool Mode → `connector-tool-mode.spec.ts`
- [x] an action in Tool Mode is one tool whose arguments exclude the connection → `connector-tool-mode.spec.ts`
- [x] an action with a pagination output becomes two tools → `connector-tool-mode.spec.ts`
- [x] the environment's registrations are listed as Active from the server environment with no action, Add provider opens a form prefilled for this instance, and with no registration at all the panel says so → `manage-providers-panel.spec.ts`
- [x] the form catches five mistakes before sending anything → `manage-providers-panel.spec.ts`
- [x] a saved registration shows its status and saver, Replace keeps the secret, and Remove deletes it → `manage-providers-panel.spec.ts`
- [x] an environment ID saved here reads Not in use → `manage-providers-panel.spec.ts`
- [x] Add provider saves a Slack registration (declared failing: the form sends the manifest's auth profile id) → `manage-providers-panel.spec.ts`
- [x] the events drawer pages 50 at a time and filters on the server → `trigger-events-drawer.spec.ts`
- [x] replaying an event confirms, queues a new event, selects it and shows its lineage → `trigger-events-drawer.spec.ts`
- [x] the payload tree opens only its root and labels every type → `trigger-events-drawer.spec.ts`
- [x] a trigger node is unsaved until its flow saves, then shows a badge that follows the trigger → `trigger-node-controls.spec.ts`
- [x] the Enabled switch resumes and pauses the trigger, and a refused resume says why → `trigger-node-controls.spec.ts`
- [x] background-run consent is the connection owner's switch, persists, and the fix path allows and resumes → `trigger-node-controls.spec.ts`
- [x] the webhook secret is shown once, signs deliveries, and rotating it refuses the old one → `trigger-node-controls.spec.ts`
- [x] a Jira trigger node lists only Jira connections, and shows the server's refusals one gate at a time → `trigger-node-controls.spec.ts`
- [x] a GitHub trigger node says at save time that push delivery needs public ingress, and a resume is refused with that reason → `trigger-node-controls.spec.ts`
- [x] the Triggers category holds Schedule and Inbound Webhook, and every trigger row is marked apart from the actions → `trigger-placement.spec.ts`
- [x] with a trigger on the canvas every other trigger is blocked in the palette, and removing it unblocks them → `trigger-placement.spec.ts`
- [x] pasting or duplicating a trigger leaves it out with a notice, and keeps the rest of the selection → `trigger-placement.spec.ts`
- [x] the picker shows only the fields its type needs, and the saved node reads back what it showed → `trigger-schedule-picker.spec.ts`
- [x] a typed cron survives switching the type away and back → `trigger-schedule-picker.spec.ts`
- [x] a saved timezone outside the list is shown and kept when the list opens → `trigger-schedule-picker.spec.ts`
- [x] reaches Settings › Triggers and lists, searches and filters the caller's triggers → `triggers-settings-page.spec.ts`
- [x] renders each row's menu from the server's actions, blocks with a reason, and deletes only after confirming → `triggers-settings-page.spec.ts`
- [x] gives a superuser an operator view across users, with a provider bulk previewed by a dry run and per-row admin actions → `triggers-settings-page.spec.ts`

#### core-functionality/knowledge-ingestion-management/
- [x] upload a <ext> file through the Files page → `file-types-upload.spec.ts`
- [x] should navigate to Files page and expose upload affordances → `files-page.spec.ts`
- [x] should upload file using upload button → `files-page.spec.ts`
- [x] should upload file using drag and drop → `files-page.spec.ts`
- [x] should upload multiple files with different types → `files-page.spec.ts`
- [x] should search uploaded files → `files-page.spec.ts`
- [x] should handle bulk actions for multiple files → `files-page.spec.ts`
- [x] user should not be able to upload a file larger than the limit → `limit-file-size-upload.spec.ts`
- [x] Full RAG pipeline grounds the model answer on the retrieved chunk → `rag-pipeline.spec.ts`
- [x] Split Text splits an ingested document into the expected number of chunks → `split-text-chunking.spec.ts`
- [x] upload a file through the Read File component and read its content → `upload-via-component.spec.ts`
- [x] Knowledge Base indexes the ingested document chunks (available for query) → `vector-store-index-query.spec.ts`
- [x] Knowledge Base query returns the relevant chunk for the prompt → `vector-store-index-query.spec.ts`

#### core-functionality/llm-agents/
- [x] agent interaction suite → `agent-component-regression.spec.ts`
- [x] agent stop button must halt execution mid-run → `agent-component-regression.spec.ts`
- [x] Agent settings survive save and reopen → `agent-config-persistence.spec.ts`
- [x] context-scoped retrieval returns all turns of the context and not the untagged control → `agent-context-id-continuity.spec.ts`
- [x] agent run persists every session message tagged with the custom context_id → `agent-context-id-continuity.spec.ts`
- [x] mirrored context-scoped retrievals return only their own context's messages → `agent-context-id-isolation.spec.ts`
- [x] switching the agent's context_id re-tags new turns without touching previous ones → `agent-context-id-isolation.spec.ts`
- [x] toggle ON (default): agent's date tool returns today's date → `agent-current-date-tool.spec.ts`
- [x] toggle OFF: the date tool is removed from the agent's toolkit → `agent-current-date-tool.spec.ts`
- [x] model refusal does not crash the component → `agent-empty-refusal-response.spec.ts`
- [x] empty response does not crash the component → `agent-empty-refusal-response.spec.ts`
- [x] input via ChatInput handle drives the agent response → `agent-input-sources.spec.ts`
- [x] input via the Agent's direct field drives the agent response → `agent-input-sources.spec.ts`
- [x] agent reply renders as correct Markdown in the Playground → `agent-markdown-output.spec.ts`
- [x] agent stops when max iterations is reached → `agent-max-iterations.spec.ts`
- [x] causal control — a high max iterations does not hit the limit → `agent-max-iterations.spec.ts`
- [x] max_tokens=50 caps the response's output tokens → `agent-max-tokens.spec.ts`
- [x] causal control — unset max_tokens generates freely → `agent-max-tokens.spec.ts`
- [x] selecting 'Connect other models' clears the previously selected model → `agent-model-connection-isolation.spec.ts`
- [x] agent selects the URL tool for a fetch prompt → `agent-multi-tool-selection.spec.ts`
- [x] agent selects the Web Search tool for a search prompt → `agent-multi-tool-selection.spec.ts`
- [x] agent runs the URL then Web Search tools in sequence for a chained prompt → `agent-multi-tool-selection.spec.ts`
- [x] image via input handle is described by the agent → `agent-multimodal-image-input.spec.ts`
- [x] negative control — no image, no image-specific description → `agent-multimodal-image-input.spec.ts`
- [x] a small n_messages truncates retrieval to the most recent messages → `agent-n-messages-limit.spec.ts`
- [x] causal control — a large n_messages retrieves the full seeded history → `agent-n-messages-limit.spec.ts`
- [x] an all-dict streamed reply is stored whole (attribution control) → `agent-reply-content-persistence.spec.ts`
- [x] a string chunk after a list-content chunk is stored, not dropped → `agent-reply-content-persistence.spec.ts`
- [x] string chunks followed by an empty signed text block are stored, not emptied → `agent-reply-content-persistence.spec.ts`
- [x] output_schema fields come back as typed JSON keys on the structured response → `agent-structured-output.spec.ts`
- [x] a multiple (As List) schema row returns an array of the row's type → `agent-structured-output.spec.ts`
- [x] Agent Instructions are respected in the model response → `agent-system-prompt.spec.ts`
- [x] negative control — sentinel is absent without the instruction → `agent-system-prompt.spec.ts`
- [x] agent handles a tool error and continues execution → `agent-tool-error-handling.spec.ts`
- [x] Playground names the tool used and captures its input/output → `agent-tool-inspection.spec.ts`
- [x] an invalid tool name blocks execution with a clear message → `agent-tool-name-validation.spec.ts`
- [x] causal control — a valid custom tool name executes normally → `agent-tool-name-validation.spec.ts`
- [x] user must be able to send an image on chat → `chatInputOutputUser-shard-0.spec.ts`
- [x] user must be able to see output inspection using 'o' shortcut → `chatInputOutputUser-shard-1.spec.ts`
- [x] user must interact with chat with Input/Output → `chatInputOutputUser-shard-2.spec.ts`
- [x] user must be able to send images in the playground with the agent component → `general-bugs-agent-images-playground.spec.ts`
- [x] user must not experience message duplication in mathematical expressions with agent component → `general-bugs-agent-sum-duplicate-message-playground.spec.ts`
- [x] language model must respond with OpenAI provider → `language-model-regression.spec.ts`
- [x] language model must respond with Google provider → `language-model-regression.spec.ts`
- [x] language model provider switch from OpenAI to Google must persist → `language-model-regression.spec.ts`
- [x] model provider dialog opens from the Language Model node → `language-model-regression.spec.ts`
- [x] playground shows error when LLM run endpoint returns 500 (mocked invalid API key) → `llm-invalid-api-key-ui.spec.ts`
- [x] playground input remains usable after API error (mocked) → `llm-invalid-api-key-ui.spec.ts`
- [x] should process loop with update data correctly → `loop-component.spec.ts`
- [x] memory chatbot template loads with correct node structure → `memory-history-regression.spec.ts`
- [x] message history context retention suite → `memory-history-regression.spec.ts`
- [x] session isolation: new session has no context from previous session → `memory-history-regression.spec.ts`
- [x] OpenAI provider is listed in Model Providers settings → `model-provider-api-key.spec.ts`
- [x] Anthropic provider is listed in Model Providers settings → `model-provider-api-key.spec.ts`
- [x] a configured provider exposes the key edit surface (Replace, no raw input) → `model-provider-api-key.spec.ts`
- [x] page opens with its description and the available provider count → `model-provider-modal-actions.spec.ts`
- [x] an invalid API key is rejected and does not enable the provider → `model-provider-modal-actions.spec.ts`
- [x] selecting another provider switches the visible detail panel → `model-provider-modal-actions.spec.ts`
- [x] model toggle changes immediately and persists across reopen → `model-provider-model-toggle.spec.ts`
- [x] disabling a model removes it from a component model dropdown → `model-provider-model-toggle.spec.ts`
- [x] the Language Model node renders its model selector → `modelInputComponent.spec.ts`
- [x] opening the model dropdown lists model options → `modelInputComponent.spec.ts`
- [x] the model dropdown exposes the Manage Model Providers entry → `modelInputComponent.spec.ts`
- [x] the trigger shows the model the user selects → `modelInputComponent.spec.ts`
- [x] provider list renders with the known providers → `modelProviderModal.spec.ts`
- [x] selecting a provider opens its API key configuration detail → `modelProviderModal.spec.ts`
- [x] a configured provider shows its model selection panel → `modelProviderModal.spec.ts`
- [x] should display error message when using invalid authentication for provider <provider> → `provider-invalid-auth-error.spec.ts`
- [x] a provider credential variable can be removed through the Global Variables UI → `remove-provider-api-key.spec.ts`
- [x] DELETE /api/v1/variables/{id} removes a provider API key variable → `remove-provider-api-key.spec.ts`
- [x] Web Search component places, offers its three search modes and persists its query → `web-search-component.spec.ts`

#### core-functionality/memory/
- [x] should refuse every guarded knowledge-base route for a knowledge base a Memory Base manages → `memory-base-ingestion-failures.spec.ts`
- [x] should fail an ingestion whose embedding provider cannot be reached, naming the provider → `memory-base-ingestion-failures.spec.ts`
- [x] should send an Ollama ingestion to the server OLLAMA_BASE_URL names → `memory-base-ingestion-failures.spec.ts`
- [x] should keep the Google embedding models the Knowledge dialog offers to ones Google still serves → `memory-base-ingestion-failures.spec.ts`
- [x] should open Create Knowledge Base with the 1000 / 200 / newline defaults and apply the chunk settings chosen there to the stored chunks → `memory-base-ingestion.spec.ts`
- [x] should store exactly the chunks preview-chunks promised when every line fits the chunk size → `memory-base-ingestion.spec.ts`
- [x] should store exactly the chunks preview-chunks promised when a line is longer than the chunk size → `memory-base-ingestion.spec.ts`
- [x] should ingest a server-side folder through the folder connector and read its chunks back → `memory-base-ingestion.spec.ts`
- [x] should report an in-flight folder ingestion as running and, once cancelled, as cancelled with its chunks rolled back → `memory-base-ingestion.spec.ts`
- [x] the Memories panel opens with its empty state, a Create action and a search field → `memory-base-panel.spec.ts`
- [x] the Create Memory modal is scoped to the current flow → `memory-base-panel.spec.ts`
- [x] the Create Memory modal exposes its five controls → `memory-base-panel.spec.ts`
- [x] Vector Database defaults to SQLite Local and Batch Size to 1 → `memory-base-panel.spec.ts`
- [x] Embedding Model carries no default model when a provider offers embeddings → `memory-base-panel.spec.ts`
- [x] the Embedding Model picker is replaced by a provider-setup affordance when no provider is configured → `memory-base-panel.spec.ts`
- [x] the Embedding Model picker still renders when the configured providers expose no embeddings model → `memory-base-panel.spec.ts`
- [x] Create Memory stays disabled with an empty form and with only the Name filled → `memory-base-panel.spec.ts`
- [x] cancelling the Create Memory modal creates no memory base → `memory-base-panel.spec.ts`
- [x] registering a memory base from the Create Memory modal persists it → `memory-base-registration.spec.ts`
- [x] a registered memory base is exposed through the Memory Base API, never through the knowledge-base list → `memory-base-registration.spec.ts`

#### core-functionality/model-provider/
- [x] Anthropic API key is configured via Settings → Model Providers → `anthropic-provider.spec.ts`
- [x] configured Anthropic selects a Claude model in the Agent and executes the flow → `anthropic-provider.spec.ts`
- [x] switches between Claude model families (Haiku → Sonnet → Opus) → `anthropic-provider.spec.ts`
- [x] check-config lists exactly the completion models the local Ollama instance serves → `assistant-ollama-provider.spec.ts`
- [x] the Assistant composer offers the local Ollama model and arms Send for it → `assistant-ollama-provider.spec.ts`
- [x] Azure AI Foundry is offered with a two-variable form and a Foundry-only deployment surface → `azure-ai-foundry-provider-setup.spec.ts`
- [x] an unconfigured Azure AI Foundry panel is read-only: no enable toggle, no add-deployment control → `azure-ai-foundry-provider-setup.spec.ts`
- [x] credentials that do not validate are rejected and nothing is persisted → `azure-ai-foundry-provider-setup.spec.ts`
- [x] a portal deployment name absent from every catalog is accepted and rendered → `azure-ai-foundry-provider-setup.spec.ts`
- [x] real credentials configure the provider and enable a portal deployment through the UI → `azure-ai-foundry-provider-setup.spec.ts`
- [x] the configured deployment answers a real inference through the Language Model component → `azure-ai-foundry-provider-setup.spec.ts`
- [x] Google API key is configured via Settings → Model Providers → `google-provider.spec.ts`
- [x] configured Google selects a Gemini model in the Agent and executes the flow → `google-provider.spec.ts`
- [x] Ollama base URL is configured via Settings → Model Providers → `ollama-provider.spec.ts`
- [x] the Ollama component lists the local model live and executes the flow → `ollama-provider.spec.ts`
- [x] the provider is offered with two variables and a live-only, empty catalog → `openai-compatible-provider-setup.spec.ts`
- [x] an unreachable base URL is rejected and nothing is persisted → `openai-compatible-provider-setup.spec.ts`
- [x] a reachable endpoint with a bogus key is rejected as an authentication failure → `openai-compatible-provider-setup.spec.ts`
- [x] the configured provider discovers exactly the models its endpoint serves → `openai-compatible-provider-setup.spec.ts`
- [x] a discovered model runs a flow through the OpenAI Compatible provider → `openai-compatible-provider-setup.spec.ts`
- [x] saving a base URL and an API key through Settings persists BOTH variables → `openai-compatible-provider-setup.spec.ts`
- [x] OpenAI API key is configured via Settings → Model Providers → `openai-provider.spec.ts`
- [x] configured OpenAI selects a GPT model in the Agent and executes the flow → `openai-provider.spec.ts`

#### core-functionality/observability-monitoring/
- [x] a misconfigured flow surfaces an appropriate build-error message → `flow-error-message.spec.ts`
- [x] Clearing traces for a flow whose trace has spans succeeds (cascade), leaving no traces behind → `traces-delete-cascade.spec.ts`
- [x] DELETE /api/v1/monitor/traces returns 404 for an unknown flow_id → `traces-delete.spec.ts`
- [x] DELETE /api/v1/monitor/traces?flow_id=... clears all traces, and a second DELETE on the empty owned flow still returns 204 → `traces-delete.spec.ts`
- [x] GET /api/v1/monitor/traces/{trace_id} returns a populated tokenUsage + modelName on the LLM span → `traces-detail-llm-span-populated.spec.ts`
- [x] GET /api/v1/monitor/traces/{trace_id} returns 404 for an unknown but well-formed UUID → `traces-detail-single.spec.ts`
- [x] GET /api/v1/monitor/traces/{trace_id} returns the full TraceRead contract with a non-empty span tree → `traces-detail-single.spec.ts`
- [x] GET /api/v1/monitor/transactions returns 200 with paginated result → `traces-detail.spec.ts`
- [x] GET /api/v1/monitor/transactions filters by flow_id (UUID) → `traces-detail.spec.ts`
- [x] transaction records contain required fields when not empty → `traces-detail.spec.ts`
- [x] GET /api/v1/monitor/traces returns totalLatencyMs and totalTokens for a flow run → `traces-latency-tokens.spec.ts`
- [x] Flow Activity page shows latency and token columns for the run → `traces-latency-tokens.spec.ts`
- [x] Trace Details modal shows span tree and per-span latency → `traces-latency-tokens.spec.ts`
- [x] GET /api/v1/monitor/traces?status=error returns only the failing trace; rejects unknown values → `traces-list-filters.spec.ts`
- [x] GET /api/v1/monitor/traces?status=ok returns only the successful trace → `traces-list-filters.spec.ts`
- [x] GET /api/v1/monitor/traces?start_time pins the >= lower bound → `traces-list-filters.spec.ts`
- [x] GET /api/v1/monitor/traces?query=<substring> filters by trace name (incl. 50-char sanitize cap) → `traces-list-filters.spec.ts`
- [x] GET /api/v1/monitor/traces?session_id filters by the session passed at run time → `traces-list-filters.spec.ts`
- [x] should be able to see and interact with Traces → `traces.spec.ts`

#### core-functionality/playground/
- [x] approving a Human Input pause routes only the approved branch → `human-input-pause-resume.spec.ts`
- [x] rejecting a Human Input pause routes only the reject branch → `human-input-pause-resume.spec.ts`
- [x] a suspended Human Input run survives a page reload and completes on approval → `human-input-pause-resume.spec.ts`
- [x] copy button copies Chat Input output and toggles Check icon → `output-modal-copy-button.spec.ts`
- [x] playground must show one compact preview per attached image when two images are attached → `playground-attachments-management.spec.ts`
- [x] playground must keep the remaining preview when one of two attachments is removed → `playground-attachments-management.spec.ts`
- [x] playground must render both attached images in the user message after sending → `playground-attachments-management.spec.ts`
- [x] playground input must return to empty state after removing the only attachment → `playground-attachments-management.spec.ts`
- [x] playground swap flow must send only the second image when the first is removed before attaching the second → `playground-attachments-management.spec.ts`
- [x] the audio button is disabled in a browser without speech recognition → `playground-audio-input.spec.ts`
- [x] a click starts speech recognition and a second click stops it → `playground-audio-input.spec.ts`
- [x] the final transcript is appended to the text already in the input → `playground-audio-input.spec.ts`
- [x] stopping with no speech shows the voice input error and leaves the input alone → `playground-audio-input.spec.ts`
- [x] selecting an individual session checkbox must reveal the bulk-delete-button → `playground-bulk-delete.spec.ts`
- [x] select-all-checkbox must select all non-default sessions → `playground-bulk-delete.spec.ts`
- [x] bulk-delete-button must remove all selected sessions from the sidebar → `playground-bulk-delete.spec.ts`
- [x] clear chat on Default session must remove messages but keep the session → `playground-clear-history.spec.ts`
- [x] deleting a user-created session must remove it and return to Default session → `playground-clear-history.spec.ts`
- [x] send button stays enabled regardless of input content → `playground-empty-message-send.spec.ts`
- [x] clearing the input after typing leaves the field empty → `playground-empty-message-send.spec.ts`
- [x] playground opens in fullscreen with chat input visible → `playground-fullscreen.spec.ts`
- [x] playground closes and reopens correctly from the flow editor → `playground-fullscreen.spec.ts`
- [x] messages sent in playground must persist after closing and reopening → `playground-history-persist.spec.ts`
- [x] playground opens with chat textarea pre-filled from ChatInput Input Text → `playground-input-text-prefill.spec.ts`
- [x] creating a new session re-applies the Input Text pre-fill → `playground-input-text-prefill.spec.ts`
- [x] pre-filled value is sent as the first message of the session → `playground-input-text-prefill.spec.ts`
- [x] edit user message — hover reveals edit button and saved changes replace original text → `playground-message-edit.spec.ts`
- [x] cancel message edit — original text is preserved → `playground-message-edit.spec.ts`
- [x] message edited in playground is reflected in Session Logs → `playground-message-edit.spec.ts`
- [x] message-logs-option must open the Session Logs modal for the active session → `playground-message-logs.spec.ts`
- [x] selecting messages in the log table and deleting them must reduce the row count → `playground-message-logs.spec.ts`
- [x] playground must show non-image preview tile (delete button, no <img>) in input area after attaching a .txt file → `playground-non-image-attachment.spec.ts`
- [x] playground must render non-image attachment in user message (truncated filename + zero file-images) after sending a .txt → `playground-non-image-attachment.spec.ts`
- [x] playground must render JSON Data output as a code block → `playground-output-data.spec.ts`
- [x] playground must render DataFrame output as a markdown table → `playground-output-data.spec.ts`
- [x] playground must show image compact preview in input area after attaching an image → `playground-output-image.spec.ts`
- [x] playground must display uploaded image in user message after sending → `playground-output-image.spec.ts`
- [x] Playground run is delivered over an SSE (text/event-stream) response → `playground-response-streaming-sse.spec.ts`
- [x] input is locked while a run is in progress and recovers after it completes → `playground-send-while-in-progress.spec.ts`
- [x] clear-chat removes all messages from Default Session → `playground-session-clear.spec.ts`
- [x] a session renamed in the playground is the session its messages are stored under → `playground-session-id.spec.ts`
- [x] new-chat button must add a new session entry to the sidebar → `playground-session-nav.spec.ts`
- [x] session selector sidebar must switch to the selected session → `playground-session-nav.spec.ts`
- [x] rename option must not be available for the Default Session → `playground-session-rename.spec.ts`
- [x] rename option must not be available for a session with no messages → `playground-session-rename.spec.ts`
- [x] rename option must be available and functional for a session with messages → `playground-session-rename.spec.ts`
- [x] Shareable playground URL is generated when publishing is enabled → `playground-shareable-url.spec.ts`
- [x] user message must appear instantly in playground before AI responds → `playground-ux.spec.ts`
- [x] playground must scroll to latest message after sending → `playground-ux.spec.ts`
- [x] playground input field must be ready after flow responds → `playground-ux.spec.ts`
- [x] User must be able to stop building from inside Playground → `stop-button-playground.spec.ts`

#### core-functionality/project-management/
- [x] user should be able to select flows with different methods and perform bulk actions → `bulk-actions.spec.ts`
- [x] user should be able to edit flow name and see it reflected in the main page listing → `edit-flow-name.spec.ts`
- [x] navigating between two folders scopes the listing to each folder's flows → `flow-navigation-between-folders.spec.ts`
- [x] flows created via API appear on the home listing → `flow-navigation-folders.spec.ts`
- [x] searching flows by name filters results correctly → `flow-navigation-folders.spec.ts`
- [x] flow settings enforce character limits and persist name & description → `flowSettings.spec.ts`
- [x] creates, renames and deletes an empty project folder via the UI → `folder-crud.spec.ts`
- [x] deleting a folder that contains a flow removes the flow with it → `folder-crud.spec.ts`
- [x] deleting a folder should update the folder list immediately → `folder-deletion-integrity.spec.ts`
- [x] deleting one folder should not affect other folders → `folder-deletion-integrity.spec.ts`
- [x] creating a new folder after deletion should work correctly → `folder-deletion-integrity.spec.ts`
- [x] creating a flow in a specific folder via API places it in that folder → `folder-drag-drop-flow.spec.ts`
- [x] folder listing shows flows correctly via UI → `folder-drag-drop-flow.spec.ts`
- [x] getting-started progress increments as onboarding steps complete → `user-progress-track.spec.ts`

#### core-functionality/templates/
- [x] All templates renders one card per registered template → `templates-gallery.spec.ts`
- [x] each category tab lists exactly the templates carrying its tag → `templates-gallery.spec.ts`
- [x] Get started shows exactly the three featured cards and opens by default → `templates-gallery.spec.ts`
- [x] the featured card for <featured.name> creates its template → `templates-gallery.spec.ts`
- [x] search keeps a template's own card and empties on a string that matches nothing → `templates-gallery.spec.ts`
- [x] the welcome quick pick for <quickPick.nameKey> converts the placeholder in place → `templates-gallery.spec.ts`
- [x] Browse more templates opens the gallery from the welcome panel → `templates-gallery.spec.ts`
- [x] <template.name> instantiates with the template's components, edges and notes → `templates-instantiate.spec.ts`
- [x] the registered template set matches the committed baseline → `templates-registration.spec.ts`
- [x] every declared absence is still absent → `templates-registration.spec.ts`
- [x] should run Financial Report Parser on an uploaded report through its Parser → `templates-run-file-input.spec.ts`
- [x] should run Portfolio Website Code Generator on an uploaded resume → `templates-run-file-input.spec.ts`
- [x] should run Text Sentiment Analysis on an uploaded digest to both of its Chat Outputs → `templates-run-file-input.spec.ts`
- [x] should run Image Sentiment Analysis on an attached image through its pinned vision model → `templates-run-image-input.spec.ts`
- [x] should run Knowledge Retrieval and show the ingested sentinel in its reply → `templates-run-knowledge.spec.ts`
- [x] should run Document Q&A with the ingested sentinel in the Agent's prompt → `templates-run-knowledge.spec.ts`
- [x] should run Vector Store RAG with the ingested sentinel in the Agent's prompt → `templates-run-knowledge.spec.ts`
- [x] should run Basic Prompting and build all four of its components → `templates-run-prompts.spec.ts`
- [x] should run Blog Writer on a source URL served by the echo endpoint → `templates-run-prompts.spec.ts`
- [x] should run Multi Agent Flow through all three of its Agents → `templates-run-prompts.spec.ts`
- [x] should run SEO Keyword Generator, which has no Chat Input, from the Playground → `templates-run-prompts.spec.ts`
- [x] should run Twitter Thread Generator to a non-empty thread → `templates-run-prompts.spec.ts`

#### flow-functionality/
- [x] API access modal opens from the Publish dropdown exposing the Python, JavaScript and cURL tabs → `api-access-modal-regression.spec.ts`
- [x] API access modal switches the displayed snippet when changing language tabs → `api-access-modal-regression.spec.ts`
- [x] API access modal embeds the current flow ID in the generated run endpoint URL → `api-access-modal-regression.spec.ts`
- [x] API access modal closes cleanly via Escape and via the close button → `api-access-modal-regression.spec.ts`
- [x] API access modal v2 offers a full-result and a streaming snippet bound to the open flow → `api-access-modal-regression.spec.ts`
- [x] user should be able to manually save a flow when the auto_save is off → `auto-save-off.spec.ts`
- [x] connecting two compatible components creates exactly one edge → `canvas-connect-components.spec.ts`
- [x] connecting the same compatible pair twice does not duplicate the edge → `canvas-connect-components.spec.ts`
- [x] a type-incompatible pair does not connect → `canvas-connect-components.spec.ts`
- [x] clicking the same target handle twice does not create an edge → `canvas-connect-components.spec.ts`
- [x] copy and paste ChatOutput component via Ctrl+C / Ctrl+V → `canvas-copy-paste.spec.ts`
- [x] copy and paste Prompt Template (component with dynamic ports) via Ctrl+C / Ctrl+V → `canvas-copy-paste.spec.ts`
- [x] clicking empty canvas area deselects a selected node → `canvas-deselect-node.spec.ts`
- [x] pressing Escape deselects a selected node → `canvas-deselect-node.spec.ts`
- [x] deleting an edge from its context menu removes it from the canvas and the flow → `canvas-edge-reconnect.spec.ts`
- [x] an edge can be recreated after it is deleted → `canvas-edge-reconnect.spec.ts`
- [x] dragging a component moves it on the canvas and persists the new position → `canvas-move-node.spec.ts`
- [x] a Shift+drag marquee selects every component it encloses → `canvas-multiselect.spec.ts`
- [x] deleting a box selection clears the selected components → `canvas-multiselect.spec.ts`
- [x] dragging the empty pane pans the canvas without changing the zoom → `canvas-pan-drag.spec.ts`
- [x] deleting a sticky note from its options menu removes it everywhere → `canvas-sticky-note-delete.spec.ts`
- [x] deleting a sticky note with Backspace removes it everywhere → `canvas-sticky-note-delete.spec.ts`
- [x] deleting one of two sticky notes leaves the other in place → `canvas-sticky-note-delete.spec.ts`
- [x] user can create a blank flow from the new-project modal → `create-blank-flow.spec.ts`
- [x] user can create a flow from a starter template → `create-flow-from-template.spec.ts`
- [x] user can copy a valid macOS/Linux curl command from the API access modal → `curlApiGeneration.spec.ts`
- [x] dropping a collection file imports every flow it contains → `dragAndDrop.spec.ts`
- [x] dropping a single flow file imports that flow → `dragAndDrop.spec.ts`
- [x] user can duplicate a flow from the home page dropdown menu → `duplicate-flow.spec.ts`
- [x] duplicate flow via API auto-suffixes the name on collision → `duplicate-flow.spec.ts`
- [x] export flow to JSON triggers success toast and produces a valid file → `export-import-flow.spec.ts`
- [x] imported JSON flow must load all components on canvas → `export-import-flow.spec.ts`
- [x] import flow from JSON via upload button must load flow on canvas → `export-import-flow.spec.ts`
- [x] 1 - runs the flow from the canvas terminal node → `flow-execution-canvas.spec.ts`
- [x] 2 - the flow ran correctly: every node reached build success → `flow-execution-canvas.spec.ts`
- [x] 3 - the chat input and chat output are visible in the Playground → `flow-execution-canvas.spec.ts`
- [x] should lock and unlock a flow and verify UI changes → `flow-lock.spec.ts`
- [x] should show correct lock/unlock icon in settings based on state → `flow-lock.spec.ts`
- [x] should keep a lock saved while a node update lands mid-save → `flow-lock.spec.ts`
- [x] flow can be renamed via the header edit → `flow-rename-header.spec.ts`
- [x] flow name persists after rename via API PATCH and GET → `flow-rename-header.spec.ts`
- [x] an evaluation's version is Protected: the API refuses its delete, the history shows the badge and a disabled Delete, and a plain version still deletes → `flow-version-protected.spec.ts`
- [x] a frozen component serves its cached output instead of recomputing → `freeze-and-state.spec.ts`
- [x] freezing a component also freezes every component upstream of it → `freeze-and-state.spec.ts`
- [x] unfreezing releases the whole path and the component recomputes → `freeze-and-state.spec.ts`
- [x] user must be able to use component as tool shortcut only if has tool mode is True → `general-bugs-component-as-tool-shortcut.spec.ts`
- [x] user must be able to use a component with undefined replacement → `general-bugs-frontend-crashing-on-invalid-replace.spec.ts`
- [x] user should not be able to hide connected inputs → `general-bugs-hidden-input-edges.spec.ts`
- [x] user can run flow with If-Else component multiple times with different branches → `general-bugs-reset-flow-run.spec.ts`
- [x] user must be able to send an image on chat using advanced tool on ChatInputComponent → `general-bugs-shard-3836.spec.ts`
- [x] user must be able to create a new flow clicking on New Flow button → `general-bugs-shard-3909.spec.ts`
- [x] should copy code from playground modal → `generalBugs-shard-3.spec.ts`
- [x] playground button should be enabled or disabled → `generalBugs-shard-3.spec.ts`
- [x] should be able to see error when something goes wrong on Code Modal → `generalBugs-shard-6.spec.ts`
- [x] should be able to select all with ctrl + A on a node input → `generalBugs-shard-7.spec.ts`
- [x] the canvas refuses a cycle-closing connection and accepts a non-cycle one to the same port → `graph-execution-canvas.spec.ts`
- [x] a partial failure flags the failed node on the canvas → `graph-execution-canvas.spec.ts`
- [x] import invalid JSON must show error message → `import-invalid-json.spec.ts`
- [x] import non-JSON file must show error message → `import-invalid-json.spec.ts`
- [x] import JSON with missing data field must show error → `import-invalid-json.spec.ts`
- [x] importing an outdated flow via the UI upload button surfaces the outdated notification on open → `import-outdated-flow.spec.ts`
- [x] user must be able to lock a flow and it must be saved → `lock-flow.spec.ts`
- [x] user can publish a flow and access it via shareable URL, then unpublish to revoke access → `publish-flow.spec.ts`
- [x] publish flow via API toggles access_type between PUBLIC and PRIVATE → `publish-flow.spec.ts`
- [x] user can copy a valid Python requests snippet from the API access modal → `pythonApiGeneration.spec.ts`
- [x] user should be able to use Run Flow without any issues → `run-flow.spec.ts`
- [x] user must be able to stop a building from the canvas → `stop-building.spec.ts`
- [x] flow state should be properly cleaned up between user sessions → `user-flow-state-cleanup.spec.ts`

#### flow-functionality/multi-edit/
- [x] a second edit made while a save is in flight is sent after it, on the token it returned, and is saved → `multi-edit-autosave-self-race.spec.ts`
- [x] leaving the flow while a save is in flight does not refuse the last edit → `multi-edit-autosave-self-race.spec.ts`
- [x] Update Current Flow writes the viewer's work and keeps the replaced version → `multi-edit-conflict-exits.spec.ts`
- [x] Duplicate Flow puts the viewer's work in a new flow and leaves the original alone → `multi-edit-conflict-exits.spec.ts`
- [x] Load Latest asks first, archives the viewer's canvas, and that archive restores → `multi-edit-conflict-exits.spec.ts`
- [x] a second save while choosing is not overwritten → `multi-edit-conflict-exits.spec.ts`
- [x] Cancel changes nothing → `multi-edit-conflict-exits.spec.ts`
- [x] a failed archive discards nothing → `multi-edit-conflict-exits.spec.ts`
- [x] a refused save raises the banner and the dialog lists every kind of incoming change → `multi-edit-conflict-review.spec.ts`
- [x] a flow only the viewer edits never shows the banner across autosaves and version history → `multi-edit-conflict-review.spec.ts`
- [x] browsing version history is not an edit: a newer version is adopted on run, without a banner → `multi-edit-conflict-review.spec.ts`
- [x] reloading with no change on the server shows no banner → `multi-edit-conflict-review.spec.ts`
- [x] a component changed on both sides blocks Update until a version is chosen, and Keep my version saves mine → `multi-edit-field-conflict.spec.ts`
- [x] Keep the other person's version saves theirs whole, even past what the dialog shows → `multi-edit-field-conflict.spec.ts`
- [x] two conflicts resolved opposite ways, plus an uncontested change, save exactly what was chosen → `multi-edit-field-conflict.spec.ts`
- [x] a run on a stale canvas with an unsaved edit is blocked, and no run request is sent → `multi-edit-run-and-draft.spec.ts`
- [x] a run on a stale canvas with no edit adopts the latest version, and only the next run executes it → `multi-edit-run-and-draft.spec.ts`
- [x] Restore brings unsaved work back after a reload, and the conflict stands again → `multi-edit-run-and-draft.spec.ts`
- [x] Discard drops the draft, writes nothing, and the offer does not come back → `multi-edit-run-and-draft.spec.ts`
- [x] a draft keeps no local copy of a secret, and the restored field is empty → `multi-edit-run-and-draft.spec.ts`
- [x] a flow too large to keep a local copy warns, and stores no draft → `multi-edit-run-and-draft.spec.ts`

#### i18n/
- [x] changing the display language re-renders the interface → `language-selection.spec.ts`
- [x] the selected language survives a reload and a second tab of the same session → `language-selection.spec.ts`
- [x] every language the selector offers loads a translation bundle → `language-selection.spec.ts`
- [x] the application boots into a shipped language for every unsupported or regional preference → `locale-resilience.spec.ts`
- [x] the application boots in English and never adopts the browser locale as a preference → `locale-resilience.spec.ts`
- [x] a missing key falls back to English beside siblings the bundle translates → `locale-resilience.spec.ts`

#### instance-migration/
- [x] Settings shows no Migration entry, its address falls back to General, and no page asks about a migration → `instance-migration-disabled-by-default.spec.ts`
- [x] the migration routes are not mounted: they answer exactly as a route that does not exist → `instance-migration-disabled-by-default.spec.ts`
- [x] a normal write succeeds on the default build → `instance-migration-disabled-by-default.spec.ts`

#### mcp/client/
- [x] Gemini invokes the echo MCP tool (regression for fixed upstream #440) → `mcp-client-agent-gemini-tool-regression.spec.ts`
- [x] agent calls echo MCP tool and returns echoed message → `mcp-client-agent.spec.ts`
- [x] configures MCP server via JSON, selects echo tool, runs it, and verifies output → `mcp-client-regression.spec.ts`
- [x] unreachable HTTP server results in empty tool dropdown → `mcp-client-regression.spec.ts`
- [x] configures MCP server via HTTP form tab and verifies registration → `mcp-client-regression.spec.ts`
- [x] selects get-sum tool, provides numeric inputs, and verifies sum in output → `mcp-client-regression.spec.ts`
- [x] registering an already-existing MCP server returns 409 Conflict → `mcp-server-registration-status-codes.spec.ts`
- [x] deleting a non-existent MCP server returns 404 Not Found → `mcp-server-registration-status-codes.spec.ts`
- [x] reading a non-existent MCP server returns 404 Not Found → `mcp-server-registration-status-codes.spec.ts`
- [x] patching a non-existent MCP server returns 404 and creates nothing → `mcp-server-registration-status-codes.spec.ts`

#### mcp/server/
- [x] the URL the UI copies is rooted at the user's own origin, agrees with the API, and resolves → `mcp-server-install.spec.ts`
- [x] the auto-install list reflects the install state the page was given → `mcp-server-install.spec.ts`
- [x] a client reported as available is offered, while the others stay disabled → `mcp-server-install.spec.ts`
- [x] project MCP settings round-trip through GET and PATCH → `mcp-server-project-config.spec.ts`
- [x] an exposed flow is served over the protocol, and de-selecting withdraws it → `mcp-server-project-config.spec.ts`
- [x] generated endpoint advertises the project and lists the enabled flow → `mcp-server-protocol.spec.ts`
- [x] execute the exposed tool over the MCP protocol echoes the input → `mcp-server-protocol.spec.ts`
- [x] flow appears as MCP tool in MCP Server tab and endpoint responds → `mcp-server-regression.spec.ts`
- [x] resources/list surfaces the uploaded flow file as a resource → `mcp-server-resources.spec.ts`
- [x] user must be able to see starter projects for mcp servers → `mcp-server-starter-projects.spec.ts`
- [x] user must not be able to add duplicate mcp servers from starter projects → `mcp-server-starter-projects.spec.ts`
- [x] user should be able to manage MCP server tools and configuration → `mcp-server-tab.spec.ts`
- [x] a tool whose action name exceeds 30 characters is published truncated and can be called → `mcp-server-tool-naming.spec.ts`
- [x] a tool named after a long flow name is published truncated and can be called → `mcp-server-tool-naming.spec.ts`
- [x] two tools with the same action name are both callable and each runs its own flow → `mcp-server-tool-naming.spec.ts`
- [x] user must be able to change mode of MCP tools without any issues → `mcp-server.spec.ts`
- [x] user must be able to add and delete MCP server from sidebar → `mcp-server.spec.ts`
- [x] STDIO MCP server fields should persist after saving and editing → `mcp-server.spec.ts`
- [x] HTTP/SSE MCP server fields should persist after saving and editing → `mcp-server.spec.ts`
- [x] mcp server tools should be refreshed when editing a server → `mcp-server.spec.ts`
- [x] Streamable HTTP MCP server with server-everything should load tools correctly → `mcp-server.spec.ts`
- [x] stdio command with an embedded argument is refused, and command plus args is accepted → `mcp-server.spec.ts`
- [x] a registered MCP server is read back individually with the fields it was created with → `mcp-server.spec.ts`
- [x] PATCH updates a registered server, merges at the top level, and refuses to rename it → `mcp-server.spec.ts`
- [x] an untouched edit keeps the stored MCP credential — Langflow still authenticates to itself → `mcp-server.spec.ts`

#### security/
- [x] validating a crafted default-argument payload does not execute it → `code-execution-endpoints.spec.ts`
- [x] the build endpoint refuses the same payload and leaves no partial component → `code-execution-endpoints.spec.ts`
- [x] both endpoints refuse an unauthenticated caller before executing anything → `code-execution-endpoints.spec.ts`
- [x] the edge delivers the real secret, not the mask → `credential-secret-across-edges.spec.ts`
- [x] the upstream's own display copy is masked on that same run → `credential-secret-across-edges.spec.ts`
- [x] a downstream that re-emits the secret is masked too → `credential-secret-across-edges.spec.ts`
- [x] the real secret survives a second hop → `credential-secret-across-edges.spec.ts`
- [x] a downstream two hops from the secret is masked too → `credential-secret-across-edges.spec.ts`
- [x] the secret appears nowhere in the run response → `credential-secret-across-edges.spec.ts`
- [x] the trace detail masks the credential whatever the secret field is called → `credential-secret-exposure.spec.ts`
- [x] the run resolves the credential without echoing it → `credential-secret-exposure.spec.ts`
- [x] the exported flow never carries the secret value → `credential-secret-exposure.spec.ts`
- [x] the exported flow carries the credential binding, never the secret → `credential-secret-exposure.spec.ts`
- [x] a loopback base URL is refused, naming every address the name resolves to → `model-provider-base-url-ssrf.spec.ts`
- [x] the cloud-metadata address is refused → `model-provider-base-url-ssrf.spec.ts`
- [x] a non-http(s) scheme is refused, naming the scheme → `model-provider-base-url-ssrf.spec.ts`
- [x] the same policy guards the Anthropic component through its differently-named field → `model-provider-base-url-ssrf.spec.ts`
- [x] an allow-listed private base URL is admitted through the provider seam → `model-provider-base-url-ssrf.spec.ts`
- [x] the provider's own endpoint skips the policy on both components → `model-provider-base-url-ssrf.spec.ts`
- [x] the watsonx components refuse loopback, the metadata address and a non-http scheme → `ollama-watsonx-base-url-ssrf.spec.ts`
- [x] the Ollama fields refuse the metadata address and a non-http scheme → `ollama-watsonx-base-url-ssrf.spec.ts`
- [x] the Ollama chat fields admit loopback, where Ollama runs by default → `ollama-watsonx-base-url-ssrf.spec.ts`
- [x] the Language Model's watsonx field applies the connector policy, not the strict one → `ollama-watsonx-base-url-ssrf.spec.ts`
- [x] an allow-listed private address is admitted on every field that connects → `ollama-watsonx-base-url-ssrf.spec.ts`
- [x] a loopback address is refused, and the refusal names the allow-list → `ssrf-url-validation.spec.ts`
- [x] a blocked address the allow-list does not cover is refused the same way → `ssrf-url-validation.spec.ts`
- [x] an address inside a blocked range is admitted when a CIDR entry covers it → `ssrf-url-validation.spec.ts`
- [x] the refusal surfaces in the editor as an error, not a silent empty result → `ssrf-url-validation.spec.ts`
- [x] mode=stream refuses a protected tweak and names the refusal → `tweaks-graph-path-floor.spec.ts`
- [x] mode=background refuses a protected tweak and names the refusal → `tweaks-graph-path-floor.spec.ts`
- [x] mode=sync refuses a protected tweak without ever answering 2xx → `tweaks-graph-path-floor.spec.ts`
- [x] a code tweak is refused with a 422 naming the field, and the flow is left untouched → `tweaks-injection.spec.ts`
- [x] the refusal is field-scoped: an unprotected field on the same node still applies → `tweaks-injection.spec.ts`
- [x] a protected field on a code-execution component refuses the whole request, and the benign tweak sent with it does not land → `tweaks-injection.spec.ts`

#### ui-ux/
- [x] select and delete a flow → `actionsMainPage-shard-1.spec.ts`
- [x] serializes created_at/expires_at with UTC offset and no microseconds → `api-keys-timezone-display.spec.ts`
- [x] renders API key timestamps in the viewer's local timezone → `api-keys-timezone-display.spec.ts`
- [x] zoom in and zoom out step the canvas scale and clamp at the React Flow bounds → `canvas-zoom-navigation.spec.ts`
- [x] Fit View centers every node inside the canvas viewport → `canvas-zoom-navigation.spec.ts`
- [x] Fit View is reachable from the canvas controls toolbar → `canvas-zoom-navigation.spec.ts`
- [x] wheel scroll navigates the canvas anchored at the pointer → `canvas-zoom-navigation.spec.ts`
- [x] user can edit the text of an existing sticky note and the canvas reflects only the new text → `edit-sticky-note-text.spec.ts`
- [x] executing flow with network error shows error feedback → `execution-error-notification.spec.ts`
- [x] executing flow with server error shows error feedback → `execution-error-notification.spec.ts`
- [x] user must see on handle click the possibility connections → `filterSidebar.spec.ts`
- [x] user must be able to see icons fallback if the icon is not found → `general-bugs-icons-fallback.spec.ts`
- [x] create a Generic global variable from Settings page → `global-variable-edit.spec.ts`
- [x] edit existing global variable by clicking its row → `global-variable-edit.spec.ts`
- [x] create a Generic type global variable → `global-variables-crud.spec.ts`
- [x] delete a global variable removes it from the list → `global-variables-crud.spec.ts`
- [x] Credential variable value is hidden from the variable list → `global-variables-crud.spec.ts`
- [x] user should be able to see integrations in the sidebar when bundles is selected → `integration-side-bar.spec.ts`
- [x] user can search and add components using keyboard shortcuts → `keyboardComponentSearch.spec.ts`
- [x] LangflowShortcuts → `langflowShortcuts.spec.ts`
- [x] the main menu lists every item, reports the running version and links out → `main-menu-actions.spec.ts`
- [x] the main menu's Settings action navigates to the Settings page → `main-menu-actions.spec.ts`
- [x] user must be able to minimize and expand a component → `minimize.spec.ts`
- [x] User should be able to interact notifications tab → `notifications.spec.ts`
- [x] right-clicking a component selects it and opens its options menu → `right-click-dropdown.spec.ts`
- [x] an item picked from the right-click menu acts on that component → `right-click-dropdown.spec.ts`
- [x] right-clicking the canvas background opens no menu and dismisses an open one → `right-click-dropdown.spec.ts`
- [x] Settings General section loads and shows its header → `settings-general-section.spec.ts`
- [x] Settings Messages section is accessible → `settings-general-section.spec.ts`
- [x] Settings Shortcuts section is accessible and lists shortcuts → `settings-general-section.spec.ts`
- [x] Settings > Messages displays sent messages in correct order with working filters → `settings-message-history.spec.ts`
- [x] user can access Settings page from the profile menu → `settings-navigation.spec.ts`
- [x] Settings page shows all main sections in sidebar navigation → `settings-navigation.spec.ts`
- [x] Settings Shortcuts section lists keyboard shortcuts → `settings-navigation.spec.ts`
- [x] Settings Model Providers section loads with provider configuration → `settings-navigation.spec.ts`
- [x] editing the Duplicate shortcut persists and triggers the action on canvas → `settings-shortcuts-edit.spec.ts`
- [x] dark and light mode toggle correctly updates the body class → `settings-theme-toggle.spec.ts`
- [x] double-click on a sidebar component adds it to the canvas → `sidebar-add-component.spec.ts`
- [x] dragging a sidebar component drops the node at the pointer → `sidebar-add-component.spec.ts`
- [x] an added component arrives with its catalog default settings → `sidebar-add-component.spec.ts`
- [x] searching by name lists the matching component and hides the others → `sidebar-search-and-filter.spec.ts`
- [x] a query with no match shows the empty state and clearing restores the tree → `sidebar-search-and-filter.spec.ts`
- [x] a provider query groups its components under the provider bundle → `sidebar-search-and-filter.spec.ts`
- [x] category disclosures collapse and expand their component list → `sidebar-search-and-filter.spec.ts`
- [x] adding a sticky note places it on the canvas and in the flow → `sticky-notes.spec.ts`
- [x] changing a sticky note colour repaints it and persists the choice → `sticky-notes.spec.ts`
- [x] resizing a sticky note grows it and persists the new size → `sticky-notes.spec.ts`
- [x] bind a Credential global variable to a component secret field → `use-global-variable-in-component.spec.ts`
- [x] component secret-field global-variable binding persists across reload → `use-global-variable-in-component.spec.ts`
- [x] should interact with global variables → `userSettings.spec.ts`
- [x] should see shortcuts → `userSettings.spec.ts`
- [x] should interact with API Keys → `userSettings.spec.ts`
- [x] should navigate back to flow from global variables → `userSettings.spec.ts`
- [x] should able to see and interact with voice assistant → `voice-assistant.spec.ts`
- [x] user should not be able to see voice button if voice mode is not available → `voice-assistant.spec.ts`
- [x] user should be able to see voice button if voice mode is available → `voice-assistant.spec.ts`
- [x] should show the voice settings when an OpenAI key is stored → `voice-assistant.spec.ts`

---

### 🔵 Phase 1 — Next Delivery

> Validate (`[-]`) and create (`[ ]`) in the modules below. See details in Part II.

| Module | Validate (`[-]`) | Create (`[ ]`) |
|--------|-----------------|---------------|
| `api/flows/` — REST API | 1 | 2 |
| `core-components/` — Component Config | 1 | 0 |
| `core-components/` — Core Components | 1 | 1 |
| `core-functionality/auth/` | 1 | 0 |
| `core-functionality/llm-agents/` | 1 | 3 |
| `core-functionality/model-provider/` | 2 | 1 |
| `core-functionality/playground/` | 0 | 0 |
| `mcp/client/` | 0 | 2 |
| `mcp/server/` | 1 | 1 |
| `ui-ux/` — Canvas | 0 | 0 |

---

### 🟡 Phase 2 — Next Delivery

> Remaining modules after Phase 1 completion. See details in Part II.

| Module | Validate (`[-]`) | Create (`[ ]`) |
|--------|-----------------|---------------|
| `core-functionality/observability-monitoring/` | 0 | 0 |
| `core-functionality/knowledge-ingestion/` | 0 | 0 |
| `flow-functionality/` | 0 | 1 |
| `core-functionality/project-management/` | 3 | 0 |
| `core-functionality/templates/` | 0 | 0 |
| `ui-ux/` — Settings | 0 | 0 |
