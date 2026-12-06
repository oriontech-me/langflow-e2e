# API Flows — the flow save precondition (`If-Match`, `409 flow_version_conflict`, fork, overwrite)

**File:** `tests/tests-automations/regression/api/flows/flow-version-precondition.spec.ts`

**Last validated:** Langflow 1.14.x (`1.14.0.dev48`, #2577)

Owning issue: #2341 (Wave 11 — Multi-edit, instance migration & integrations; tracker #2356).
Upstream feature: multi-edit safety, `langflow-ai/langflow#14903`, follow-up `#15824`.

---

## What this test validates *(required)*

Multi-edit safety turns a flow save into a conditional write. The client sends the
`version_token` it loaded as `If-Match`. When the row has moved on since then, the
server refuses the write with `409` instead of overwriting whoever saved in between.
Every other multi-edit behaviour depends on this contract (the conflict banner, the
review dialog, *Duplicate Flow*, *Keep my version*), and nothing else asserts it.

Every row below was measured with `curl` on `1.14.0.dev7` before any assertion was
written:

| Request | Answer (measured) |
|---|---|
| `GET /api/v1/flows/{id}/version-state` | `200 {version_token, last_modified_by, last_modified_by_username, updated_at}` |
| `PATCH /api/v1/flows/{id}`, graph change, `If-Match: <current>` | `200`, and the row gets a **new** `version_token` |
| the same `PATCH`, `If-Match: <old>` | `409`, `detail` = `{code: "flow_version_conflict", message, flow_id, expected_version_token, current_version_token, modified_by: {id, username}, modified_at}` |
| `If-Match: not-a-uuid` | `400 {"detail": "Invalid If-Match header: expected a version token"}` |
| `If-Match: "<current>"` and `If-Match: W/"<current>"` | `200`, both accepted |
| no `If-Match` at all | `200`, saved (ADR-002: the precondition is optional) |
| 6 parallel `PATCH`es, same token | exactly **one** `200`, five `409`, no `5xx` |
| `POST /api/v1/flows/{id}/fork` | `201`, a new flow named `<source> (copy)`; `endpoint_name: null`, `webhook: false`, `mcp_enabled: false`, `access_type: "PRIVATE"`; the source's `name`, `data` and `version_token` are unchanged |
| `POST /api/v1/flows/{id}/overwrite`, no `If-Match` | `428`, *"Overwriting requires an If-Match header naming the version you reviewed…"* |
| `POST … /overwrite`, `If-Match: <current>` | `200`, and `GET /api/v1/flows/{id}/versions/` gains an entry with `description: "Replaced by a newer edit"` |
| `POST … /overwrite`, `If-Match: <old>` | `409` |

The issue left the history route open (*"or whatever route lists the history"*).
It is the existing `GET /api/v1/flows/{id}/versions/`. Its full contract is pinned
by `api-flows-versions.spec.ts`, so this spec only reads the one entry that
`overwrite` adds.

### Facts that shape the assertions

- **Only a graph change takes the write turn** (`_patch_flow`:
  `graph_changed = "data" in update_data and update_data["data"] != db_flow.data`).
  Each "winning" or "losing" write below therefore changes `data`, by moving the
  `viewport`, so that a rotation is caused by the request under test. A payload
  equal to the stored graph would not rotate the token, and the test would pass
  for the wrong reason.
- **`modified_by` cannot be discriminated on OSS.** The issue asks to assert that
  `modified_by.username` names the account that made the winning write. On OSS,
  a second user cannot write someone else's flow at all. This was measured: a
  second user's `PATCH` on the superuser's flow, and the superuser's `PATCH` on the
  second user's flow, both answer `404 {"detail":"Flow not found"}`. So the winner
  and the loser are always the same account here. The spec asserts what is still
  decidable: `modified_by.id` and `modified_by.username` equal what
  `version-state` reports for the row (`last_modified_by`,
  `last_modified_by_username`), and the username equals the account the test
  logged in as. Attribution *across* users needs a shared flow, which only an
  Enterprise authorization lane can provide. That is out of scope for this spec.
- **`page.allowHttpErrors()` does not apply.** The issue asks for every deliberate
  `409`/`400` to be declared with it. The HTTP-error monitor watches **page**
  traffic, though, and this spec makes no page requests: it drives the `request`
  fixture only, like every spec in `api/flows/`. A deliberate status is therefore
  an **assertion** here, never an exemption, and nothing reaches the advisory log.
- **SQLite was the backend that broke.** The `claim_version_token` docstring
  records six of six concurrent writes being accepted under `SELECT … FOR UPDATE`,
  and a loser getting an opaque `500` (`MissingGreenlet`). The local container and
  the daily both run SQLite, so the concurrency test runs on exactly the backend
  that regressed.

---

## Known product defect: a concurrent loser's `409` names a token the row never held

Found on `1.14.0.dev7` by this spec's concurrency test while authoring it (#2341); the race
was later split into tests 5 and 6. **Upstream report:
Jira `LE-3603`.** #2577 owns the `test.fail()` declaration and cites that ticket.

**What fails.** When two or more writers race with the same token, the winner
answers `200` and every loser answers `409` with a correct `expected_version_token`.
The loser's `current_version_token`, however, is a UUID that **never was the row's
token**:
- each loser reports a different one;
- none of them equals what `version-state` reports afterwards;
- the loser's `modified_at` is the row's `updated_at` from *before* the race, not the
  winner's.

The lost-update guarantee itself holds: one `200`, the rest `409`, and the winner's
graph stored. Only the body of the `409` is wrong.

**Impact.** The frontend stores `detail.current_version_token` as the conflict's
`currentToken`. *Keep my version* / *Update Current Flow* sends that value as the
`overwrite` `If-Match` (`DuplicateFlowModal.tsx` → `reviewedVersionToken`). Measured:
`overwrite` with a loser's reported token answers `409` again. So the person who
lost a real race cannot resolve the conflict on the first attempt.

**Mechanism (proven on `1.14.0.dev48`, #2577).** `_patch_flow` first reloads the flow
(`lock_flow_for_update()`, a `refresh … FOR UPDATE`), then `claim_version_token` runs
the conditional ORM `update(Flow).where(id, version_token == expected)`:
- **The loser's in-memory copy gets its own token.** SQLAlchemy's default
  `synchronize_session` evaluates that `WHERE` in Python against the objects in the
  session. A loser that reloaded before the winner committed still holds `expected`
  in memory, so SQLAlchemy writes the loser's own `claimed` UUID onto its in-memory
  `Flow`. It does this even though the database matched 0 rows.
- **The re-read does not reach the database.** The `select(Flow)` that builds the
  `409` returns that identity-mapped object, and a plain `SELECT` does not overwrite
  loaded attributes. The `409` therefore carries the loser's own UUID and the
  pre-race `updated_at`.
- **Why a race can come out clean.** SQLite ignores `FOR UPDATE`, so a loser can reload
  before the winner commits; that is the window. A loser that reloads after the
  commit holds the winner's token, so nothing is synchronised and its `409` is right.
  A sequential stale write is always right for the same reason (test 1 passes).

The proof was a patch to this repo's own container, reverted afterwards (sha1 of
`flow_conflict.py` back to the image's). It added `.execution_options(populate_existing=True)`
to that re-read and logged the in-memory token just before it. Measured:
- with the patch, test 6's race came out clean in 10 of 10 runs;
- in 95 of 100 refused claims, the in-memory token was the loser's own `claimed`
  UUID. The other 5 were losers that reloaded after the winner committed.

Postgres was not measured. There, `FOR UPDATE` should make a loser reload only after the
winner commits, which would close the window; that is inferred from the mechanism.

**How often it shows, on `1.14.0.dev48`:**
- **Playwright, one race per test** (test 6 before #2577): the defect showed in 19 of 20
  runs (two bursts of 10).
- **Standalone repro** (stdlib threads released by a barrier, the script attached to the
  upstream report): a phantom token in 20 of 20 rounds with 6 writers, and 20 of 20
  with 2.

Earlier measurements:

| Build | Harness | Races with a phantom token |
|---|---|---|
| `dev7` | raw `curl` | 10 of 10 two-writer races; 4 or 5 of the 5 losers in each six-writer round |
| `dev32` | Playwright | 4 of 4 for #2525, and 20 of 20 in its review |
| `dev32` | raw `curl` processes | 1 of 23, and 1 of 6 |
| `dev38` (VM daily of 2026-11-25) | Playwright | the single-race test came out clean on 1 of 2 attempts |

**What the test does about it.** The race is split into two tests, so the
guarantee that holds is not hidden behind the one that does not:

- **Test 5** asserts the lost-update guarantee itself: one `200`, five `409`, no
  `5xx`, and the winner's graph stored. It is green.
- **Test 6** asserts that every loser's `409` names the real current token.
  - It is wrapped in `test.fail()` citing `LE-3603`, so it passes while the defect is
    present.
  - It **turns red the day upstream fixes it**, which is the signal to remove the
    `test.fail()`. Because Playwright fails a `test.fail()` test that unexpectedly
    passes, the assertion stays falsifiable in both directions.
  - **Three races, each on its own flow (#2577).** A single race came out clean 1 time
    in 20 on `dev48` with the defect live. Under `test.fail()` that is an unexpected
    pass, which the VM daily would treat as a red and answer by auto-removing `@stable`.
    The test now runs the race three times and expects every one of them to be clean.
    One phantom token in any race is enough for the expected failure. At today's clean
    rate, three clean races in a row is roughly 1 in 8,000, if the races are independent
    (not measured).
  - After the upstream fix, the same three races make a stronger plain assertion than
    one race did.
  - If test 6 ever passes unexpectedly, re-measure with the standalone repro before
    treating it as a fix.

---

## Tags *(required)*

`@stable` `@api` `@workspace` `@database`

**`@stable` since #2469.** Measured for #2469 on `1.14.0.dev32` under the daily's shard settings (2 workers, file-level parallelism, `--retries=0`): 35 of 35 across 5 repeats at a host load of 21–25 on
10 cores, plus 14 of 14 in a combined run of the five multi-edit specs. The `test.fail()`
test failed as declared every time; it turns red the day upstream fixes the phantom token.

---

## Step by step *(required)*

The spec has seven tests, all on the `request` fixture. Each test creates its own
flow via `POST /api/v1/flows/` with a unique name and an empty graph, and declares
the routes it drives through `apiCoverage`. An id-scoped `afterEach` deletes every
flow the test created, fork included.

A *graph change* below means `PATCH {data: {nodes: [], edges: [], viewport: {x: <n>, y: <n>, zoom: 1}}}`
with a value of `n` the row does not hold yet.

1. **A stale token is refused with a structured `409`, and nothing is written.**
   - Read `T0` from `version-state`.
   - Graph change with `If-Match: T0` → `200`. Read `T1` from `version-state`.
   - Graph change with `If-Match: T0` (now stale) → `409`.
   - `detail` has exactly the key set `{code, message, flow_id, expected_version_token,
     current_version_token, modified_by, modified_at}`.
   - `code` is `"flow_version_conflict"`, `flow_id` is the flow,
     `expected_version_token` is `T0` and `current_version_token` is `T1`.
   - `modified_by` has exactly `{id, username}`, and equals `version-state`'s
     `{last_modified_by, last_modified_by_username}`. The username is the
     logged-in superuser.
   - `modified_at` is the same instant as `version-state.updated_at` (compared as
     dates, because one is written `Z` and the other `+00:00`).
   - Afterwards `GET /api/v1/flows/{id}` still holds the first change's
     `viewport`, and `version-state` still reports `T1`.

2. **A fresh token saves and rotates.**
   - Graph change with `If-Match: T0` → `200`.
   - The response's `version_token` is not `T0`.
   - `version-state.version_token` equals the response's token.
   - The stored `data` equals what was sent.

3. **A malformed precondition is refused; quoted and weak forms are accepted.**
   - `If-Match: not-a-uuid` with a graph change → `400`, and `detail` is exactly
     `"Invalid If-Match header: expected a version token"`. The token and the
     graph are unchanged afterwards.
   - `If-Match: "<current>"` with a graph change → `200`, and the token rotates.
   - `If-Match: W/"<current>"` with a graph change → `200`, and the token rotates
     again.

4. **The precondition is optional (ADR-002).**
   - Graph change with **no** `If-Match` → `200`.
   - The stored `data` equals what was sent, and the token rotated.
   - This is the path every pre-multi-edit client and every public-API user takes.

5. **Concurrent writers: exactly one winner, no `5xx`.**
   - Read `T` and fire **6** graph changes in parallel (`Promise.all`), each with
     `If-Match: T` and a distinct `viewport.x`. Six is the count upstream recorded
     as all accepted.
   - Exactly one answers `200` and the other five `409`. No response is `5xx`.
   - Every `409` carries `code: "flow_version_conflict"` and
     `expected_version_token: T`.
   - The stored graph is the **winner's** payload.

6. **Concurrent losers are told the real current token** (`test.fail()`, see
   *Known product defect*).
   - Three rounds. Each creates its own flow and runs the same race as test 5.
   - In every round, exactly five `409`s answer, and each one's
     `current_version_token` equals that flow's final `version-state` token. It
     does not today, so this test is expected to fail. The first round that
     carries a phantom token ends it.

7. **`fork` copies inertly; `overwrite` is guarded and archives the replaced graph.**
   - **`fork`.** Snapshot the source's `{name, data, version_token}`, then
     `POST /fork` with `{data: <distinct graph>}` → `201`.
     - The returned id differs from the source's.
     - The copy's `data` is the supplied graph and its name is `<source> (copy)`.
     - It is inert: `endpoint_name: null`, `webhook: false`, `mcp_enabled: false`,
       `access_type: "PRIVATE"`.
     - Reading the source back gives the snapshot unchanged.
   - **`overwrite` without `If-Match`** → `428`. The flow's versions list is still
     empty.
   - **`overwrite` with the current token** and a new graph → `200`.
     - The flow's `data` is the new graph, and the token rotated.
     - `GET /versions/` holds exactly one entry, with `description: "Replaced by a
       newer edit"`.
     - `GET /versions/{id}` returns the **replaced** graph as that entry's `data`.
   - **`overwrite` with the now-stale token** → `409`, with
     `code: "flow_version_conflict"`. The versions list still holds exactly one
     entry. The upstream docstring records a refused overwrite once leaving an
     orphan version behind, so this count is the check for that regression.

---

## Validation criterion *(required)*

- All seven tests pass three consecutive times at `--retries=0 --workers=1` on the
  current nightly. Test 6 passes because it fails as expected under `test.fail()`.
- Each test fails under a mutation of its load-bearing assertion, run in isolation:
  - expect `200` on the stale write;
  - drop the rotation check by asserting the old token;
  - expect `200` on `not-a-uuid`;
  - expect `409` without `If-Match`;
  - expect two winners;
  - expect `0` version entries after the overwrite;
  - for test 6, compare each reported token with itself instead of the row's. The
    body then always passes, and `test.fail()` must report it as an unexpected pass.
- The declared coverage matches what the fixture recorded.
- Zero flows named `flow-version-precondition*` are left behind.

---

## External dependencies *(required)*

- A running Langflow OSS instance at `PLAYWRIGHT_BASE_URL`, with auto-login or the superuser.
- `src/backend/base/langflow/api/v1/flow_conflict.py`: `parse_if_match`, `build_conflict_detail`,
  `ensure_version_precondition`, `claim_version_token` (the conditional `UPDATE`).
- `src/backend/base/langflow/api/v1/flow_conflict_routes.py`: `version-state`, `fork`, `overwrite` (`428` without `If-Match`).
- `src/backend/base/langflow/api/v1/flow_fork.py`: `build_fork_payload`, which neutralises the copy.
- `src/backend/base/langflow/api/v1/flows.py`: `update_flow`, which parses `If-Match`.
- `src/backend/base/langflow/api/v1/flows_helpers.py`: `_patch_flow`, where only a graph change claims the token, after `lock_flow_for_update()` reloads the flow (the window of the known defect).
- `src/backend/base/langflow/api/v1/flow_version.py`: the versions list and read that `overwrite` archives into.
- No provider key, no model, no network egress.
