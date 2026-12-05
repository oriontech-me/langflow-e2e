# MCP Client – Agent Using MCPTools

**Last validated:** Langflow 1.14.x (nightly `1.14.0.dev48`, #2627)

---

## What this test validates *(required)*

Validates that an LLM agent can discover and call an MCP tool mid-conversation via the MCPTools component. The agent receives a prompt instructing it to call the `echo` tool and the test verifies the echoed value appears in the Playground response. This is the primary real-world use case for MCP client: a user builds a flow where the agent has access to external tools via MCP.

> **Proofs #1 and #2 asserted the wrong surface until #1793.** They read
> `div-tools_tools_metadata` and `tool_echo` with an unscoped `.last()`, on the
> stated premise that *"this DOM only exists after the agent invoked a tool"*.
> **That premise is false.** Both test ids come from
> `parameterRenderComponent/components/ToolsComponent/index.tsx` — the
> `tools_metadata` **field of the MCPTools node on the canvas**, which stays
> mounted behind the Playground modal and is matched by an unscoped locator
> (Playwright visibility is a bounding box, not "on top"). They enumerate the
> tools **attached** to the component and exist **before any run**.
>
> Measured on the sibling spec at `1.12.1` (#1451 / PR #1792): an agent
> instructed never to call a tool still rendered the block and the chips, with
> no `tool_use` persisted, and the equivalent assertions **passed**. Proof #3
> was the only one that could fail — which is why the spec was weakened rather
> than useless, and why the gap went unnoticed.
>
> **Measured here, closing the open half of #1793: both old proofs were
> no-ops, not merely unsound.** On `1.12.1` with the `everything` server
> registered and the agent asked *"What is 2+2? Answer with the number only. Do
> not use any tool."*, at the assertion point:
> `div-tools_tools_metadata` **visible**, `tool_echo` **visible**,
> `tool-status-done` count **0**. The canvas chips enumerate every attached
> tool — `tool_echo`, `tool_get-env`, `tool_get-resource-links`,
> `tool_get-annotated-message` from the server plus the template's own
> `tool_fetch_content` / `tool_perform_search` — with no invocation involved.
>
> One force-failure is worth recording because it did NOT fail, and the reason
> is the #1187 lesson rather than a weak assertion: instructing the agent
> *"You MUST NOT call any tool, ever. Reply with exactly: hello mcp"* still
> produced `tool-status-done` = 1 reading `ECHO` — the model called the tool
> anyway. A mutation on the model's CHOICE is not a mutation on the assertion;
> the prompt that needs no tool is.

---

## Tags *(required)*

`@stable` `@mcp` `@agents` `@regression`

---

## Step by step *(required)*

1. Load the Simple Agent template with this spec's **own** `loadAgent` (parameterized by `models.json`) — *not* `SimpleAgentTemplatePage.load()`, for the reason in *Why this spec loads the agent itself* below — then block until the Agent node's persisted **provider binding** has settled
2. Delete any existing `everything` MCP server via API, then register via JSON tab
3. Poll `GET /api/v2/mcp/servers?action_count=true` until `toolsCount` is non-null
4. Add MCPTools component to canvas
5. Enable tool mode on MCPTools (`tool-mode-button`) — verify "toolset" label appears
6. Connect MCPTools toolset output handle → Agent tools input handle
7. Poll `GET /api/v1/flows/{id}` (`waitForToolsetPersisted`) until the **stored** flow holds exactly one MCPTools node with `tool_mode: true` and an edge from it to the Agent's `tools` input — see *Why the test waits for the stored flow* below (#2541)
8. Open Playground and send: `"Use the 'echo' tool to echo: hello world"` (not `hello mcp`; see *Why the payload is `hello world`* below)
9. The atomic send runs inside `sendAndAwaitPlaygroundTurn` (`send` option): the turn mounts, then `button-stop` clears and `button-send` returns
10. **Proof #1** — the Playground shows a **completed tool step** (`tool-status-done`): the agent actually called a tool, it did not hallucinate a text-only answer
11. **Proof #2** — the row carrying that step names `echo`
12. **Proof #3** — the last AI chat message (`[data-testid^="chat-message-AI-"]`) contains `"hello world"` — the echoed payload made the full round-trip and was surfaced to the user

---

## Validation criterion *(required)*

- The Playground renders a tool-invocation block for the `echo` tool (Proofs #1–#2) AND the agent's final response contains `"hello world"` (Proof #3) — together confirming the MCP echo tool was called and its result returned to the user.
- **Precondition, asserted rather than assumed:** before the Playground is opened, the persisted Agent node names the **provider** of the requested model. A failure here is reported with the shared verdict taxonomy (`settled` / `default-provider` / `no-model` / `read-failed` / …) rather than a bare mismatch, so a run that never managed to read the flow is not reported as a wrong binding (#1371, the `read-failed` distinction #1261 needed).
- **Second precondition, also asserted (#2541):** before the prompt is sent, the stored flow carries the MCP toolset (node in tool mode, wired to the Agent's `tools`). A failure here names the last state read (`no-mcp-node` / `tool-mode-off` / `no-edge-to-agent-tools`) and the autosave interval, and the prompt is never sent.

> **1.12 rendering (why the locators changed).** Through ~1.11 the tool call surfaced as a `.cursor-pointer` accordion row reading `"Called tool ECHO"`; on 1.12 the Playground renders it as a **testid** `tool_echo` inside `div-tools_tools_metadata` under an **"Agent Steps"** block, and the AI message container moved from `div-chat-message` to `chat-message-AI-<text>`. The tool round-trip itself is unchanged and healthy — verified on `1.12.0.dev0` via `GET /api/v1/monitor/messages` (`content_blocks: ["tool_use|text|text"]`, `tool_use name=echo`, `text="Echo: hello mcp"`). The old text-based selectors were stale drift (#894), not a product regression.

---

## External dependencies *(required)*

- `src/frontend/src/pages/FlowPage/components/flowSidebarComponent/components/McpSidebarGroup.tsx` — `sidebar-add-mcp-server-button` and MCP component list
- `src/frontend/src/modals/addMcpServerModal/index.tsx` — JSON tab; testids `json-tab`, `json-input`, `add-mcp-server-button`
- `src/backend/base/langflow/api/v2/mcp.py` — `GET /api/v2/mcp/servers?action_count=true` and `DELETE /api/v2/mcp/servers/{name}`
- `src/frontend/src/components/core/parameterRenderComponent/components/mcpComponent/index.tsx` — tool mode toggle and toolset handle
- `src/frontend/src/components/core/chatComponents/ToolCallCard.tsx` — renders the per-call step asserted by Proofs #1–#2: a status test id beside the tool title, one of `tool-status-done`, `tool-status-error` or `tool-status-running`, mounted by `src/frontend/src/components/core/chatComponents/ContentBlockDisplay.tsx` only under `if (run.item.type === "tool_use")`
- `src/frontend/src/components/core/chatComponents/toolStatus.ts` — derives `error | done | running`, with `error` winning over a duration; only `done` satisfies Proof #1
- npm package `@modelcontextprotocol/server-everything` — launched via `npx`
- `tests/helpers/flows/agent-credential-settle.ts` — the shared probe, verdict taxonomy and failure formatter this spec's load guard settles on (#1274/#1371). Only the pure functions are shared; the wait loop is this spec's own
- `src/backend/base/langflow/services/auth/service.py` — `AuthService.validate_tool_call`, which authorizes every tool call against the **stored** flow (#2541)
- `src/frontend/src/hooks/flows/use-autosave-flow.ts` — the debounced autosave that carries the canvas edits to the stored flow, `auto_saving_interval` after the last edit
- `tests/helpers/flows/autosave-interval.ts` — the run's resolved autosave interval and save budgets, which size the wait in step 7
- `tests/helpers/mcp/wait-for-toolset-persisted.ts` — the wait in step 7 and its stored-flow predicate, shared with `mcp-client-agent-gemini-tool-regression.spec.ts` (#2576)
- `tests/helpers/flows/load-template-by-name.ts` — loads the Simple Agent template and returns the created flow id
- `tests/helpers/provider-setup/` — provider env key validation and model parameterization

---

## What this test does not cover *(optional)*

- Multiple agents using different MCP servers simultaneously
- MCP resources and prompts (not exposed in MCPTools UI)

---

## Preconditions *(optional)*

- Langflow running at `PLAYWRIGHT_BASE_URL`
- `npx` available on the system PATH
- LLM provider API key configured (any provider in `models.json`)
- `tests/collect-models.spec.ts` run beforehand to populate `models.json`

---

## Notes *(optional)*

- MCP server registration happens after the template loads; server data lives in a separate DB table and survives flow teardown.
- The test is parameterized: one describe block is generated per active provider in `models.json`. Run with `--workers=1` to prevent parallel workers from deleting each other's flows.

### Why the test waits for the stored flow before sending (#2541)

The Playground runs the frontend's in-memory graph, but each tool call is authorized against the flow **in the database**: `AuthService.validate_tool_call` re-reads it and refuses the call when the tool's node is not there. The refusal reaches the agent as `Tool settings changed or are unavailable. Start a new run before calling this tool.`, and the Playground shows `Tool error — ERROR USING ECHO`.

Steps 4–6 change the canvas only. They reach the database through the debounced autosave, `auto_saving_interval` after the last edit (`5000` ms on `1.14.0.dev35`), and the prompt used to be sent inside that window.

Measured on `1.14.0.dev35`, with the check instrumented to record which condition denied and the stored flow polled every 0.5 s:

| Run | Refused calls | Outcome |
|---|---|---|
| anthropic `claude-haiku-4-5`, no wait | 3, all "MCP node not in the stored flow" | failed: the agent gave up within ~3 s |
| openai `gpt-4o-mini`, no wait | 2, same reason, before the save landed | passed: its third call came after the save |
| anthropic `claude-haiku-4-5`, with the wait | 0, in 5 of 5 runs (flow settled after ~5.3 s) | passed |

So the outcome depended on how long the model kept retrying, which is why it read as an anthropic-only failure. It was not a Langflow version regression: `1.14.0.dev26`, which passed on 2026-11-13, failed the same way on 2026-11-23. That the model's retry behaviour is what changed between those dates is the likeliest reading, not a measured one.

The wait checks the node (the only condition measured to deny), its tool mode (also checked by `validate_tool_call`) and the edge to the Agent's `tools` input. The edge is not an authorization condition; it is checked because it is the last canvas edit, so the save that carries it carries the others. The wait does not check the node's `tools_metadata` row (tag, name, status, approval actions), which `validate_tool_call` also matches when the field exists or the caller reports metadata configured; no run denied on it. A refusal with this step green would point there.

The wait reads the **API**, unlike `node-config-guard.ts`, which reads the widget because the run executes the in-memory graph. The question here is what the *authorization* reads, and that is the stored flow.

### Why this spec loads the agent itself, and what its guard settles on (#1371)

This spec does **not** call `SimpleAgentTemplatePage.load()`, and until #1371 this
document said three times that it did — in step 1, in the dependency list and here.
That staleness is part of how the defect below survived two sweeps: a reader checking
whether this spec used the shared, already-migrated guard would read the doc, see the
page object named, and conclude it did.

**Why it loads the agent itself.** `SimpleAgentTemplatePage.load()` always runs
`providerSetupMap[provider]`, which opens the Model Providers panel. That panel used to
enable *every* model of the provider, and each enable is a live synchronous credential
validation inside the request, on the single worker the lanes pin — 0.75 to 3.2 s per
model measured on `1.13.0.dev8`, so a whole-panel batch blocked the backend for 28 to
93 s and sometimes died on gunicorn's timeout (#922/#927/#1679). Since #1679 the setup
enables the one model it picks, so the saving is smaller than it was; skipping the panel
is still cheaper, and it also avoids the post-close picker refresh.
This spec's `selectPinnedModel` picks the pinned model straight from the Agent dropdown
and falls back to the shared setup only when the model is not offered. Adopting `load()`
outright would delete the divergence at the cost of that, so the guard is re-pointed onto
the shared axis while the cheap load path stays.

**What the guard settles on.** The **provider of the persisted model**
(`model.value[0].provider`), never `template.api_key.value`. Upstream
[#14311](https://github.com/langflow-ai/langflow/pull/14311) (*"stop automatic provider
field binding"*, on the 1.12 line since 2026-08-04) deleted the block that wrote the
credential variable name into `api_key`; measured on `1.12.0.dev18`/`dev19` it reads
`{value: "", load_from_db: false}` from mount onward on **every** build, for every
provider. A guard waiting for that transition cannot settle — it can only spend its
budget and fail. This spec carried the last surviving assertion on that field, missed by
#1274 (which migrated the shared helper and 19 `@stable` specs with it) and by #1334
(whose sweep grepped `credential:`, a spelling this copy does not use).

The provider is not a weaker proxy for the credential: with `api_key` empty the runtime
resolves the key **from** it — `instantiation.py` reads `model.value[0].provider` and
calls `get_api_key_for_provider`, which falls through to
`get_provider_secret_variable_key(provider)`. #1334 proved that causally: dropping only
that provider's own credential turns the run into `401 … Incorrect API key provided:
EMPTY` while the binding is unchanged.

The race #751 exists for is unchanged and still real, which is why the guard is
re-pointed rather than deleted: a freshly mounted Agent node carries the selector's
default (`claude-opus-5` / Anthropic) and only later flips to the requested model, so a
caller that reaches the Playground in between runs the wrong provider's model.

- **Test title changed in #1184 when `MODEL_TEST_ID` is set.** This spec used to carry its own copy of the target resolver, and that copy labelled the pinned target `model:<id>` rather than `<provider> / <id>`. Under the shared `resolveTestTargets()` it matches every other parametrized spec:

  | | Describe title with `MODEL_TEST_ID=gpt-4o-mini` |
  |---|---|
  | Before | `MCP Client – Agent using MCPTools [model:gpt-4o-mini]` |
  | After | `MCP Client – Agent using MCPTools [openai / gpt-4o-mini]` |

  The new title is the better one — it names the provider, which the old one hid — but it is a **change of test identity**, and identity is the key for `results.json` and `spec-durations.json`. So this test's history on the pinned lanes starts fresh: `pr-validation.yml` pins today (#1169), and `daily-stable.yml` will once #1185 lands. Recorded here rather than discovered later from a duration outlier or a reset flake rate.
- Handle testids for the connection step: `handle-mcp-shownode-toolset-right` (MCPTools output — normalized to `mcp`, not `mcp tools`) and `handle-agent-shownode-tools-left` (Agent tools input).

### Why the payload is `hello world` (#2627)

Until #2627 the prompt asked the agent to echo `hello mcp`. #2617 measured that Google's
content filter sometimes ends Gemini's answer to that payload at `"Echo: hello m"`, with
`finish_reason: PROHIBITED_CONTENT`: 3 of 60 direct API calls from inside the
`1.14.0.dev47` image (`gemini-flash-latest`, served as `gemini-3.8-flash`), against 0 of
60 with `hello world`. The measurement and its limits are in
`mcp-client-agent-gemini-tool-regression.md`, *Provider content filter*; #2624 changed
that spec's payload.

This spec sends the same prompt to every provider variant, the Google one included, so it
had the same exposure: an intermittent first-attempt failure of Proof #3 whose reply is a
strict prefix of the tool output, the shape #2176 and #2617 both chased. The payload is
shared, so the change applies to every variant.

What did not change:

- Proofs #1 and #2 never depended on the payload. `hello world` is a phrase a model can
  produce without any tool, which is why Proof #1 asserts a completed tool step and does
  not infer one from the reply.
- Proof #3 does not name a content-filter stop the way the sibling's step 9 does. If the
  filter fires on `hello world`, Proof #3 fails with its generic message; the `llm` span of
  the run's trace carries `generation_info.finish_reason`, which tells the two apart.
- The `hello mcp` quoted earlier in this document (the #1793 force-failure, the 1.12
  rendering note) records measurements made with the old payload, and stays as measured.
