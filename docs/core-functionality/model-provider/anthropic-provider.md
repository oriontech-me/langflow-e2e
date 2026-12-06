# Anthropic Provider — configure key, select Claude, switch models

**Last validated:** Langflow 1.14.x (nightly `1.14.0.dev49`, #2157)

---

## What this test validates *(required)*

The Anthropic (Claude) provider path (QA-CHECKLIST §7.3), as a **provider-centric
journey** distinct from agent-behavior specs:

1. **Configure the Anthropic API key** in `Settings → Model Providers` (in 1.11
   the key is a global provider variable `ANTHROPIC_API_KEY`, set from this page).
2. **Select a Claude model** in the Agent (the configured key makes Claude models
   available in the Agent's model dropdown) and **execute the flow** to prove the
   selection is genuinely usable, not merely picked in the UI.
3. **Switch between Claude models** across families (Haiku → Sonnet → Opus): the
   Agent's model dropdown re-selects across model families and the newly selected
   model executes.

If this fails, Anthropic can no longer be configured and its Claude models
selected/switched in an Agent.

Completes the provider-centric family: `openai-provider.spec.ts` (§7.2),
`google-provider.spec.ts` (§7.4), `ollama-provider.spec.ts` (§7.6).

---

## Tags *(required)*

`@stable` `@model-provider` `@settings` `@agents` `@playground`

`@stable` added only after multiple clean `--retries=0` runs on the fresh
nightly. It was auto-removed from Test 1 by the 2026-09-11 daily (commit
`883047fc`) while the CI Anthropic key was rejected, and is restored with the
key replaced (the CI secret was rotated 2026-09-13) and the assertion fixed
(#1829). #1823, the daily that produced the removal, is closed.

Test 2 lost `@stable` and gained `test.fixme` in #2095's quarantine (PR #2117,
the VM and Actions dailies of 2026-09-30, `1.13.0.dev28`: the Claude reply was
read empty). Test 3 lost `@stable` to the 2026-10-01 daily's auto-removal
(`c8cce0d2`, `1.13.0.dev29`), which ran before #2135 merged. #2095 lifted the
same quarantine on six other specs but could not measure these two without a
funded Anthropic key, so both are **restored by #2157**. The reply was read
before the model wrote it — see Notes, *The completion wait (#2123)*.

`@model-provider` (area) · `@settings` (Test 1 navigates Settings) ·
`@agents` + `@playground` (Tests 2–3 select models and execute).

---

## Preconditions *(optional)*

- Langflow running at `PLAYWRIGHT_BASE_URL`.
- `ANTHROPIC_API_KEY` set in `.env` with a **funded** account (all tests
  self-skip without the env var; a zero-credit key configures fine but fails
  execution with a billing error — see Notes; a key the provider **rejects**
  fails Test 1 by design — see the gate note).
- `models.json` / `providers.json` generated via
  `npx playwright test tests/collect-models.spec.ts` (Anthropic must be `active`).
  **Tests 2–3 additionally gate on the health `collect-models` recorded there**
  (#1415) — a provider recorded `inactive` skips them with the collected reason
  instead of making a live call against a dead key. A local run with no
  `providers.json` fails OPEN (nothing skips); a stale `inactive` record is
  bypassed with `IGNORE_PROVIDER_HEALTH=1`. **Test 1 is deliberately not gated**
  — see the gate note below.
- Run with `--workers=1` (Tests 2–3 load a named template via
  `SimpleAgentTemplatePage`; agent-family convention). File is serial.

---

## Step by step *(required)*

---

**Test 1 — configure the Anthropic API key in Settings → Model Providers** (§7.3.1)

1. `SettingsPage.navigate()` → click `sidebar-nav-Model Providers`; wait for
   `settings_menu_header` to read "Model Providers".
2. Click `provider-item-Anthropic` to open its config panel.
3. Fill `provider-variable-input-ANTHROPIC_API_KEY` with `ANTHROPIC_API_KEY`.
4. Arm two response waiters, then click the save button (`Save` when
   unconfigured, `Replace` when a key is already stored — match `/Save|Replace/`).
5. **Validation (causal, and read where the verdict actually is):** the save
   click must produce a `POST /api/v1/models/validate-provider` answering
   **`200` *and* `{"valid": true}`** — the status alone proves nothing, since the
   endpoint answers `200` for a rejected key too and puts the verdict in the body
   (measured in Notes) — and **then** a `POST|PATCH /api/v1/variables/…` → **2xx**
   (the key is persisted — `POST` on first configure, `PATCH` on re-save).
   The two are awaited **in order, not concurrently**: the frontend gates the
   write on the validation body, so a rejected key produces no `/variables/`
   request at all, and waiting for both at once turns a sub-second refusal into a
   60 s timeout with no cause in it (#1829). Both waiters are still armed before
   the click, via the shared `armProviderSave` helper (#1849) — the same one the
   five sibling provider specs read their Save with, so the rule has one
   implementation rather than a copy per spec. Asserting the request outcomes — not the "Disconnect"/"Replace"
   state, which pre-exists when the global key was already configured — ties the
   pass to *this* save. Idempotent: re-saving the same valid key is a success;
   the shared global key is deliberately not wiped.

---

**Test 2 — configured Anthropic selects a Claude model in the Agent and executes** (§7.3.2)

1. `SimpleAgentTemplatePage.load({ provider: "anthropic", model })` — with the
   key configured, this selects a **Claude** model in the Agent's `model_model`
   dropdown. `model` resolves from `models.json`, preferring a current **Haiku**
   (fast/cheap; e.g. `claude-haiku-4-5`).
2. **Assert the selection is a Claude model** — `value-dropdown-model_model`
   text matches `/claude/i`. Ties §7.3.2 to a concrete observable.
3. **Remove the Web Search + URL tool nodes** — select each via its node
   **title** (`title-Web Search`, `title-URL`) then press `Delete`, then wait
   for the debounced autosave to settle (`waitForFlowSaveSettled`) so the
   Playground builds the persisted tool-free flow (single deterministic LLM
   call — same rationale as the OpenAI/Google siblings).
4. Open the Playground (`playground-btn-flow-io`); wait for
   `input-chat-playground`.
5. Send `Repeat this token exactly and nothing else: ANTHROPIC-<sentinel>`
   through `sendAndAwaitPlaygroundTurn` (the turn mounts, then `button-stop`
   clears and `button-send` returns).
6. **Validation:** the last `div-chat-message` (AI bubble) is **non-empty**
   (hard — proves the configured Claude model executed and returned output).
   The per-run sentinel echo is **logged, not asserted** — family convention
   (Gemini disobeys ~1/6; Claude is more obedient, but the hard non-empty
   check plus the `/claude/i` selection assert already pin execution to
   Anthropic, and keeping the family contract identical keeps the specs
   comparable).

---

**Test 3 — switch between Claude model families (Haiku → Sonnet → Opus)** (§7.3.3)

1. `SimpleAgentTemplatePage.load({ provider: "anthropic", model: <haiku> })` —
   starting point, Haiku selected (asserted via `value-dropdown-model_model`).
2. Remove the tool nodes (same as Test 2) and settle the autosave.
3. **Switch Haiku → Sonnet:** click `model_model`, click the Sonnet option
   (`[data-testid$="-option"]` with the exact model name from `models.json`);
   assert `value-dropdown-model_model` now shows the Sonnet model; settle the
   autosave.
4. **Execute after the switch:** run the Playground with a fresh per-run
   sentinel; assert the last AI bubble is **non-empty** — the switched-to
   Sonnet model is genuinely usable, not just displayed.
5. **Switch Sonnet → Opus (selection only):** click `model_model`, click the
   Opus option; assert `value-dropdown-model_model` shows the Opus model.
   No execution — see Notes (cost); the switch *mechanism* across all three
   §7.3 families is proven, execution-after-switch is proven once in step 4.

---

## Validation criterion *(required)*

- **Configure:** clicking Save on the Anthropic key produces a
  `validate-provider` answering `200` **and** `{"valid": true}` (the key
  authenticates against Anthropic live — the status alone does not say so) and,
  as a consequence, a 2xx `POST|PATCH /variables` (key persisted) — the pass is
  caused by this save, not a pre-existing configured state. A key the provider
  rejects fails on the body assert, in under a second, carrying Anthropic's own
  message.
- **Select + execute:** the Agent's model dropdown shows a Claude model, and
  running the flow returns a non-empty AI response.
- **Switch:** the dropdown value provably changes Haiku → Sonnet → Opus (three
  distinct `value-dropdown-model_model` states within one test), and the
  post-switch Sonnet execution returns a non-empty AI response.

## Guarding against false positives *(how)*

- **Test 1** asserts the *save requests succeed and say so in the body*
  (`validate-provider` → `200` + `{"valid": true}`, then `POST|PATCH
  /variables` → 2xx), not a UI state that pre-exists from an earlier
  configuration — so neither a no-op save nor a rejected key can pass, the
  latter being reported by the endpoint with a `200`.
- **Test 2** asserts a **Claude** model is selected
  (`value-dropdown-model_model` ~ `/claude/i`, causal) and that execution
  returns a non-empty response.
- **Test 3** asserts the dropdown value **changes** to the exact target model
  name after each switch (a stale dropdown fails the assert), and that the
  post-switch execution produces output — a switch that silently keeps the old
  model selected cannot pass step 3's exact-name assert.
- **Force-failure check** (CONTRIBUTING §2) is run during VERIFY: each
  assertion is broken on purpose once to confirm it fails, before `@stable`
  is added.

---

## What this test does not cover *(optional)*

- Removing / rotating the key (see `remove-provider-api-key.spec.ts`).
- Invalid Anthropic key error (covered: §7.3 bullet 4 →
  `provider-invalid-auth-error.spec.ts`).
- Model enable/disable toggles (see `model-provider-model-toggle.spec.ts`).
- Opus **execution** (selection only — cost; see Notes).
- Agent behaviors — streaming, reasoning, tools (see
  `agent-component-regression.spec.ts`).
- Other providers (OpenAI §7.2, Google §7.4, Ollama §7.6 — own specs).

---

## External dependencies *(required)*

- `src/frontend/src/pages/SettingsPage/` (Model Providers page) — renders
  `provider-item-Anthropic`, `provider-variable-input-ANTHROPIC_API_KEY`,
  the Save/Replace button; a rename breaks Test 1.
- `src/frontend/src/modals/modelProviderModal/hooks/useProviderConfiguration.ts`
  — `handleSaveAllVariables` gates the `/variables/` write on the
  `validate-provider` **body**; if that gate moves, Test 1's ordered
  two-request assertion is what notices.
- Provider-config storage — the global `ANTHROPIC_API_KEY` provider variable.
- `src/lfx/src/lfx/components/models_and_agents/` — Agent execution with the
  selected Claude model (Tests 2–3).
- `src/frontend/src/components/core/playgroundComponent/` — Playground I/O.
- Anthropic API — Test 1 validates the key live; Tests 2–3 make real calls.
  A live, **funded** `ANTHROPIC_API_KEY` is required.

---

## When to review this test *(optional)*

- If the Model Providers settings page restructures (provider items, the
  `provider-variable-input-*` inputs, or the Save/Replace button).
- If the Agent's model dropdown (`model_model` / `value-dropdown-model_model` /
  `*-option` items) or the Simple Agent template changes.
- If Anthropic key storage moves off the global provider-variable model.
- If the Claude model catalog renames families (Haiku/Sonnet/Opus regexes).

---

## Notes *(optional)*

- **Dedicated spec (issue #503 delegated the choice):** the issue names
  `llm-agents/model-provider-api-key.spec.ts` as the spec file, but its Notes
  delegate "dedicated spec vs promotion of existing coverage" to the author.
  The existing file only proves Anthropic is *listed*; the three §7.3 bullets
  need configure + select + switch. A dedicated `anthropic-provider.spec.ts`
  under `model-provider/` follows the family precedent (§7.2/§7.4/§7.6 all
  chose dedicated specs) and gives §7.3 a provider-centric home.
- **How a model option is matched (#1459/#1461, 1.12.0.dev26):** Test 3's switch
  and the shared `provider-setup` helpers resolve a model by the option's
  **identity** — `data-value` (`${provider}::${model}`), falling back to
  `data-testid` (`${provider}-${model}-option`) — through
  `tests/helpers/provider-setup/model-option.ts`. Never by the option's text:
  dev26 added a `sr-only` position counter inside every option
  (`modelInput.optionPosition` → `"9 of 90"`), so `textContent` is
  `"claude-haiku-4-5\n9 of 90"` and an anchored `^model$` matcher resolves
  nothing. When it does not resolve, the failure mode is now split: an absence
  the helper **established** (picker enumerated, model in neither the options
  nor the provider panel's `llm-toggle-*` list) raises `MODEL_NOT_AVAILABLE`
  and skips, carrying the option count, the per-provider breakdown and the
  nearest offered ids; a model the picker IS offering, or an empty picker,
  raises `MODEL_PICKER_DEFECT` and **fails** — no spec may skip on it.
- **Model resolution from `models.json`:** Haiku/Sonnet/Opus are resolved by
  family regex from the collected catalog (preferring current, non-deprecated
  names, e.g. `claude-haiku-4-5`, `claude-sonnet-5`, `claude-opus-4-8`), so
  catalog updates don't break the spec. A family missing from the catalog
  skips with a reason.
- **Why Opus is selection-only:** executing all three families triples LLM
  cost per run (and Opus is the most expensive tier) for no extra mechanism
  coverage — the switch mechanism is identical per family and
  execution-after-switch is already proven on Sonnet.
- **Zero-credit trap (found live during #503; the gate was only added in #1415):**
  a valid-but-unfunded key passes Langflow's configure/validate and lists all 12
  Claude models, but every real inference fails with "credit balance is too low".
  The reason is in the backend: `validate_model_provider_key`
  (`lfx/base/models/unified_models.py`) does make a real `llm.invoke("test")`
  with `max_tokens=1`, but it only raises when the error message contains `401`,
  `authentication` or `api key` — every other failure hits a bare `return`
  ("allow saving despite minor errors"). A drained account raises
  `credit balance is too low`, which matches none of those, so
  `POST /api/v1/models/validate-provider` answers `{valid: true}` and the
  configure step passes. **This note used to claim the spec "requires an active
  provider (providers.json)" — it did not.** Nothing here read `providers.json`
  until #1415; the mechanism was documented but never implemented, and the cost
  was measured on the 2026-07-27 daily
  ([run 30261409427](https://github.com/oriontech-me/langflow-e2e/actions/runs/30261409427)),
  where the Anthropic account was drained: Test 1 passed, Test 2 hard-failed
  3/3, and Test 3 never ran (serial mode skips after a failure). Tests 2–3 now
  gate on `providerSkipGate("anthropic")`.
- **Flow cleanup (id-scoped):** Tests 2–3 create a flow via
  `SimpleAgentTemplatePage.load()`, which does NO cleanup (post-#553 contract —
  the id is discarded by the POM). The spec tracks every
  `POST /api/v1/flows` → 201 id fired during load and deletes them by id in
  `test.afterEach` (transient ids 404 harmlessly — `deleteFlow` treats 404 as
  done). Never a name-based or delete-all cleanup (cross-worker wiper class,
  #553/#520).
- **Per-run sentinel** proves *this* execution produced the output; echo is
  logged, not asserted (family convention — see Test 2 step 6).
- **Shared global key:** the Anthropic key is global and persists across runs.
  Test 1 is idempotent — it re-saves and asserts the request outcomes, not a
  fresh start.
- **A `2xx` from `validate-provider` is not an authentication verdict (#1829).**
  `POST /api/v1/models/validate-provider` answers `200` in **both** directions and
  puts the verdict in the body. Measured on `1.13.0.dev8`, one call per key on the
  same instance (#1823 measured the same on `dev9`):

  | key | HTTP | body | latency |
  |---|---|---|---|
  | live | `200` | `{"valid":true,"error":null}` | 0.70 s |
  | rejected | `200` | `{"valid":false,"error":"Invalid API key for Anthropic"}` | 0.23 s |

  The frontend then gates the write on that body
  (`useProviderConfiguration.ts` → `handleSaveAllVariables`:
  `const isValid = await validateCredentials(); if (!isValid …) return;`), so a
  rejected key produces **no** `/variables/` request at all. Until #1829 this test
  asserted `validateResp.ok()`, which is `true` for a rejected key, and awaited
  both responses concurrently — so the only half that could fail was the
  `/variables/` waiter, as a 60 s timeout carrying no cause. On the 2026-09-11
  daily that shape cost the run an unreviewed `@stable` removal (commit
  `883047fc`) on a test whose logic was correct.
  **It did not cost the collector's sweep budget, and an earlier version of this
  bullet said it did** (corrected in #1867). That run (`34599745145`) hard-failed
  **two** tests — this one and `collect providers status and models from UI` — and
  their common cause is the dead key, not this assertion's shape: the collector is
  a separate instrument, with its own ceiling (`collect-models.ts`
  `CREDENTIAL_SAVE_TIMEOUT_MS = 240_000`, so the figure quoted here was not its
  budget either) and its own fix (#1823's remedy (i)). Nothing in #1829 or #1867
  recovers it.
- **Why the gate is per test, not per file (#1415, mechanism from #1029;
  rationale corrected in #1829):** only Tests 2–3 make a live completion call, so
  only they are gated. Test 1 keeps the env-presence gate on purpose, and the
  reason holds for **one** of the two ways an account can be unusable:
  - **drained** — the backend code path above answers `{valid: true}` and the save
    proceeds, so Test 1 still covers the Settings save path on a day the account
    is dry; gating it would trade real coverage for nothing. This is the asymmetry
    #1333 settled for the OpenAI copy of the same bug, confirmed for Anthropic in
    two independent ways: the shared backend code path, and the 2026-07-27 daily,
    where Test 1 passed on the drained account while Test 2 hard-failed.
  - **rejected (401)** — the product correctly refuses to persist the credential,
    so Test 1 **cannot** pass however healthy Langflow is. That is the test
    working, not a gap: the remedy is a new key, and the spec's job is to say so
    in under a second with the provider's own message rather than to skip.
    `providerSkipGate` does not separate the two states — it skips on any provider
    ill-health, giving back exactly the coverage #1415 kept. The discriminator
    that does separate them is the `validate-provider` body, which step 5 now
    asserts.

  **Resilience, not a root-cause fix** — the account still has to be funded for
  §7.3.2/§7.3.3 to be exercised at all. The per-key fallback once proposed for
  that (**#976**) was closed **not planned** — a drained key is resolved by a
  top-up, not by a second credential — so the standing remedies are the daily's
  provider rotation (**#1185**) and the keyless `any-completion` routing
  (**#1187**).
- **The completion wait (#2123).** The Playground run waited with
  `isVisible({ timeout: 10000 })` on the Stop button. That call does not wait
  (Playwright ignores the option), so the wait was skipped, and the reply was
  then read **once** with `innerText()`. On `1.13.0.dev28` the bot bubble
  mounts empty ~400 ms after Send, so `reply.length > 0` could fail on a healthy
  Anthropic run. The run now sends through `tests/helpers/ui/playground-turn.ts`.
  #2157 lifted the quarantine on Tests 2 and 3 after 4 clean runs of the
  file on `1.14.0.dev49` with a live Anthropic key (PR #2638's E2E job, every
  test passing on its first attempt).
- **The sentinel is logged, not asserted — and Haiku often declines it.** In
  those 4 runs Test 2 (on `claude-haiku-4-5`) answered with a refusal instead
  of the token 3 times ("I can't repeat arbitrary tokens…"), while Test 3's
  Sonnet echoed it 4/4. Test 2 passes on the non-empty reply plus the Claude
  model selection, which is the family convention; the log line says which
  case a run hit.
