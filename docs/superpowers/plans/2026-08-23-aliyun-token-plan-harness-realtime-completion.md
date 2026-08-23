# Alibaba Token Plan Harness, Realtime, And Completion Implementation Plan

> **Execution:** Follow `superpowers:executing-plans` task by task. Every runtime
> behavior change starts with a failing test and ends with the narrow gate named
> in that task.

**Goal:** Complete the Personal Token Plan integration with provider-managed
Harness tools, verified real-time speech, renderer-safe session controls, and a
single completion gate for every supported category.

**Architecture:** Harness is an opt-in planning transport through Alibaba's
Responses API; it does not add commands to the onePix tool registry. Realtime
speech uses a typed Utility-owned WebSocket session and becomes selectable only
after a genuine protocol handshake fixture or live verification. Durable Agent
work still enters the deterministic kernel through `pipeline.execute`.

**Tech Stack:** TypeScript, Zod, Vitest, Electron typed IPC, WebSocket, React,
pnpm quality scripts.

---

## Global Constraints

- Preserve the exact product spelling `onePix` and Chinese name `一素`.
- Never expose credentials, raw provider payloads, signed URLs, audio bytes, or
  WebSocket frames to Renderer logs or persisted Agent traces.
- Provider-managed Harness tools are data-producing model features only. They
  cannot invoke onePix commands, write files, launch processes, or bypass
  `pipeline.execute`.
- Use `store: false` for Alibaba Responses requests and closed, catalog-backed
  tool names only.
- Keep realtime disabled in the production catalog until the protocol
  verification artifact records an accepted handshake for the exact model.
- Do not weaken existing no-network and executable-tool tests for ordinary Agent
  planning profiles.

### Task 1: Add Provider-Neutral Managed-Tool Contracts

**Files:**
- Modify: `packages/model-ports/src/generation/text.ts`
- Modify: `packages/model-ports/src/index.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Test: `packages/model-ports/test/generation.test.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`

**Interfaces:**
- Consumes: a scope-bound Agent planning lease from the foundation plan.
- Produces: closed managed-tool names, budgets, sanitized citations, and optional
  Responses-capable text port resolution.

- [ ] **Step 1: Write failing contract tests**

Cover these exact rules:

```ts
managedToolNameSchema.parse("web_search");
managedToolNameSchema.parse("web_extractor");
managedToolNameSchema.parse("code_interpreter");
managedToolNameSchema.parse("web_search_image");
managedToolNameSchema.parse("image_search");

expect(() => managedToolNameSchema.parse("shell")).toThrow();
expect(() => managedToolBudgetSchema.parse({ max_calls: 0 })).toThrow();
expect(() => managedToolBudgetSchema.parse({ max_calls: 9 })).toThrow();
```

Require citation URLs to use `https:`, titles to be bounded single-line text,
and provider trace entries to contain only tool name, status, elapsed time,
result count, and sanitized citations. Add a registry test proving the managed
port cannot resolve from a Direct lease.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/provider-adapters/test/registry.test.ts --reporter=dot
```

Expected: FAIL because the contracts and resolver do not exist.

- [ ] **Step 3: Implement the smallest provider-neutral surface**

Add:

```ts
type ManagedToolName =
  | "web_search"
  | "web_extractor"
  | "code_interpreter"
  | "web_search_image"
  | "image_search";

interface ManagedToolBudget {
  readonly max_calls: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
}

interface ManagedTextGenerationPort extends TextGenerationPort {
  generateManaged(request: ManagedTextGenerationRequest): Promise<ManagedTextGenerationResult>;
}
```

Keep these contracts provider-neutral and export only the schemas and types
required by adapters and Agent runtime. Resolve this optional port only from an
`agent-interactive` lease.

- [ ] **Step 4: Run the narrow gate and typecheck**

```bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/provider-adapters/test/registry.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/model-ports/src/generation/text.ts packages/model-ports/src/index.ts packages/provider-adapters/src/core/registry.ts packages/model-ports/test/generation.test.ts packages/provider-adapters/test/registry.test.ts
git commit -m "feat: define provider managed text tools"
```

### Task 2: Implement The Alibaba Responses Codec

**Files:**
- Create: `packages/provider-adapters/src/token-plan/responses-codec.ts`
- Create: `packages/provider-adapters/test/token-plan-responses-codec.test.ts`
- Modify: `packages/provider-adapters/src/token-plan/index.ts`

**Interfaces:**
- Consumes: Task 1 contracts and catalog model/tool compatibility.
- Produces: strict `/responses` requests and sanitized outputs without transport.

- [ ] **Step 1: Write failing request/response fixture tests**

Assert the encoded body has exactly `model`, `input`, `tools`, `store: false`,
and bounded generation controls. Assert:

- tool type strings match the five official names;
- a tool unsupported by the selected catalog model is rejected before I/O;
- unknown provider response fields are ignored, not persisted;
- text, citations, tool status, and usage are decoded;
- raw code-interpreter source/output and provider request IDs never enter the
  durable trace object;
- malformed output items return `provider_response_invalid`.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-responses-codec.test.ts --reporter=dot
```

Expected: FAIL because the codec is absent.

- [ ] **Step 3: Implement strict codec functions**

Add pure `encodeAlibabaResponsesRequest` and
`decodeAlibabaResponsesResponse`. Derive the compatibility decision only from
the repository catalog binding. Do not accept arbitrary tool objects or forward
unrecognized request fields.

- [ ] **Step 4: Run codec and package gates**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-responses-codec.test.ts --reporter=dot
pnpm --filter @onepix/provider-adapters test
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/responses-codec.ts packages/provider-adapters/src/token-plan/index.ts packages/provider-adapters/test/token-plan-responses-codec.test.ts
git commit -m "feat: encode aliyun responses requests"
```

### Task 3: Add Harness Transport To The Unified Registration

**Files:**
- Create: `packages/provider-adapters/src/token-plan/managed-text-adapter.ts`
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Modify: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Test: `packages/provider-adapters/test/token-plan-managed-text.test.ts`
- Test: `packages/provider-adapters/test/provider-template-catalog.test.ts`

**Interfaces:**
- Consumes: Responses codec, scoped credential resolver, HTTP transport.
- Produces: `POST {compatibleBase}/responses` managed text port.

- [ ] **Step 1: Write failing adapter tests**

Use a recording transport and prove:

- the path is `/compatible-mode/v1/responses` exactly once;
- Bearer auth remains Utility-only;
- `store` is always `false`, even if input attempts otherwise;
- the five tools are filtered by model compatibility;
- retries cover only safe pre-response transport failures and 429/5xx;
- logs and thrown errors redact authorization, prompts, excerpts, and URLs with
  query strings;
- Direct scope cannot resolve or execute this adapter.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-managed-text.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts --reporter=dot
```

Expected: FAIL because the registration has no managed port.

- [ ] **Step 3: Implement and compose**

Reuse the foundation adapter's URL joining, timeout, retry, and redaction
helpers. Advertise `managed_tools` only on exact model bindings and only in the
`agent-interactive` invocation scope.

- [ ] **Step 4: Run adapter gates**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-managed-text.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts packages/provider-adapters/test/registry.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/managed-text-adapter.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/src/catalog/provider-templates.ts packages/provider-adapters/test/token-plan-managed-text.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts
git commit -m "feat: register aliyun harness transport"
```

### Task 4: Make Harness An Explicit Agent Planning Option

**Files:**
- Modify: `packages/agent-contracts/src/runtime.ts`
- Modify: `packages/agent-runtime/src/model-bridge.ts`
- Modify: `packages/agent-runtime/src/openai-agents-planning-adapter.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Test: `packages/agent-runtime/test/model-bridge.test.ts`
- Test: `packages/agent-runtime/test/openai-agents-planning-adapter.test.ts`
- Test: `packages/agent-runtime/test/boundary.test.ts`

**Interfaces:**
- Consumes: exact Agent planning profile, opt-in managed tools, bounded budget.
- Produces: managed Responses planning while preserving onePix command authority.

- [ ] **Step 1: Write failing boundary tests**

Prove ordinary planning still rejects `request.tools`, Token Plan planning uses
only the managed port when explicitly enabled, and managed tool output is plain
model context rather than an executable onePix command. Reject unknown tool
names, unbounded calls, Direct profiles, and model/tool mismatches. Verify the
system prompt says provider-managed research may return untrusted data and that
all state changes still require registered onePix commands.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-runtime/test/boundary.test.ts --reporter=dot
```

Expected: FAIL because planning has no managed-tool branch.

- [ ] **Step 3: Implement opt-in selection**

Add a closed `managed_tools` selection and budget to the Agent run request.
Resolve the managed port from the already scoped lease. Persist only the
sanitized trace schema from Task 1. Do not translate managed tool calls into
`ToolCommandAdapter` inputs.

- [ ] **Step 4: Run Agent gates**

```bash
pnpm exec vitest run packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-runtime/test/boundary.test.ts packages/agent-execution/test/tool-command-adapter.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS, including the pre-existing executable-tool rejection tests.

- [ ] **Step 5: Commit**

```bash
git add packages/agent-contracts/src/runtime.ts packages/agent-runtime/src/model-bridge.ts packages/agent-runtime/src/openai-agents-planning-adapter.ts packages/agent-runtime/src/index.ts packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/agent-runtime/test/boundary.test.ts
git commit -m "feat: opt agents into aliyun harness tools"
```

### Task 5: Define Real-Time Speech Contracts

**Files:**
- Create: `packages/model-ports/src/speech/realtime.ts`
- Modify: `packages/model-ports/src/provider/descriptor.ts`
- Modify: `packages/model-ports/src/provider/template.ts`
- Modify: `packages/model-ports/src/speech/index.ts`
- Modify: `packages/model-ports/src/index.ts`
- Test: `packages/model-ports/test/generation.test.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`

**Interfaces:**
- Consumes: repository-owned model catalog and Agent invocation scope.
- Produces: typed session configuration/events plus a host-only realtime port.

- [ ] **Step 1: Write failing schema tests**

Cover bounded sample rates, PCM formats, voice names, turn detection values,
session duration, input chunk size, and the exact event union:

```ts
type RealtimeSpeechEvent =
  | { type: "session.ready" }
  | { type: "input.accepted"; sequence: number }
  | { type: "transcript.delta"; text: string }
  | { type: "transcript.completed"; text: string }
  | { type: "audio.delta"; bytes: Uint8Array }
  | { type: "response.completed" }
  | { type: "error"; code: RealtimeSpeechErrorCode };
```

Reject binary audio in persistable event schemas. Add the
`realtime-speech` provider capability but require `agent-interactive` scope and
a verified catalog binding.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/model-ports/test/provider-contracts.test.ts --reporter=dot
```

Expected: FAIL because the capability and contracts do not exist.

- [ ] **Step 3: Implement the contracts**

Expose `openSession`, typed `sendAudio`, typed `finishInput`, and idempotent
`close`. Keep WebSocket, Electron, and browser types out of the package.

- [ ] **Step 4: Run model-port gates**

```bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/model-ports/test/provider-contracts.test.ts --reporter=dot
pnpm --filter @onepix/model-ports test
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/model-ports/src/speech/realtime.ts packages/model-ports/src/speech/index.ts packages/model-ports/src/provider/descriptor.ts packages/model-ports/src/provider/template.ts packages/model-ports/src/index.ts packages/model-ports/test/generation.test.ts packages/model-ports/test/provider-contracts.test.ts
git commit -m "feat: define realtime speech model port"
```

### Task 6: Implement The Utility-Owned Realtime Session

**Files:**
- Create: `packages/provider-adapters/src/token-plan/realtime-codec.ts`
- Create: `packages/provider-adapters/src/token-plan/realtime-adapter.ts`
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Test: `packages/provider-adapters/test/token-plan-realtime.test.ts`

**Interfaces:**
- Consumes: WebSocket factory, `sk-sp-` credential, verified model binding.
- Produces: model-port session using the Beijing `api-ws/v1/realtime` endpoint.

- [ ] **Step 1: Write failing session tests with a fake socket**

Assert the exact URL includes one encoded `model` query parameter, auth is a
header rather than a query value, readiness waits for the documented server
event, audio is chunked and sequence checked, server and local close are
idempotent, and secrets/frames never reach logs. Cover connect timeout,
handshake rejection, malformed events, provider error, cancellation, and
backpressure.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-realtime.test.ts --reporter=dot
```

Expected: FAIL because the codec and adapter are absent.

- [ ] **Step 3: Implement codec and adapter**

Inject a minimal socket factory so package tests need no network or DOM.
Construct only:

```text
wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=<catalog-model>
```

Map provider frames immediately to model-port events and discard raw frames.
Register only when the model binding has `protocol_status: "verified"`.

- [ ] **Step 4: Run adapter and leak gates**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-realtime.test.ts packages/provider-adapters/test/registry.test.ts --reporter=dot
pnpm provider-adapters:secret-leak:gate
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/realtime-codec.ts packages/provider-adapters/src/token-plan/realtime-adapter.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/test/token-plan-realtime.test.ts
git commit -m "feat: add aliyun realtime speech session"
```

### Task 7: Add A Genuine Protocol Verification Gate

**Files:**
- Create: `scripts/verify-aliyun-token-plan-realtime.mjs`
- Create: `scripts/quality/token-plan/realtime-protocol-audit.mjs`
- Create: `docs/quality/aliyun-token-plan-realtime-protocol.json`
- Modify: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Modify: `package.json`
- Test: `packages/provider-adapters/test/provider-template-catalog.test.ts`

**Interfaces:**
- Consumes: optional `ALIYUN_TOKEN_PLAN_API_KEY` in an explicit operator run.
- Produces: a secret-free, reviewable handshake evidence record.

- [ ] **Step 1: Write a failing catalog/audit test**

Require realtime bindings to remain unavailable when evidence is absent,
expired, uses another host/model, or lacks the exact accepted client and server
event names. The JSON evidence may contain only schema version, host, model,
event names, verified timestamp, result, and a SHA-256 digest of the sanitized
transcript; never credentials or raw frames.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/provider-template-catalog.test.ts --reporter=dot
node scripts/quality/token-plan/realtime-protocol-audit.mjs
```

Expected: FAIL because no verifier or admissible evidence exists.

- [ ] **Step 3: Implement verifier and fail-closed catalog projection**

The verifier performs a real authenticated handshake only when explicitly run,
validates the first accepted server event, closes immediately, redacts all
output, and atomically writes the sanitized evidence file. Normal builds never
initiate this network call. Catalog projection reads the reviewed evidence and
otherwise exposes `protocol-verification-required` instead of the capability.

- [ ] **Step 4: Run offline audit; run live verification only with a key**

```bash
pnpm token-plan:realtime:protocol:audit
pnpm exec vitest run packages/provider-adapters/test/provider-template-catalog.test.ts --reporter=dot
pnpm typecheck
```

If an operator supplies a real key, additionally run:

```bash
ALIYUN_TOKEN_PLAN_API_KEY='<operator-provided-secret>' pnpm token-plan:realtime:verify
```

Expected: offline audit PASS. Production realtime remains disabled until a live
verification artifact passes review.

- [ ] **Step 5: Commit**

```bash
git add scripts/verify-aliyun-token-plan-realtime.mjs scripts/quality/token-plan/realtime-protocol-audit.mjs docs/quality/aliyun-token-plan-realtime-protocol.json packages/provider-adapters/src/catalog/provider-templates.ts packages/provider-adapters/test/provider-template-catalog.test.ts package.json
git commit -m "test: gate aliyun realtime protocol"
```

### Task 8: Add Typed Realtime IPC And A Deterministic Session Pipeline

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/ipc-renderer-port.ts`
- Create: `apps/desktop/src/utility/provider/realtime-composition.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Create: `packages/pipelines/src/realtime-conversation/contracts.ts`
- Create: `packages/pipelines/src/realtime-conversation/definition.ts`
- Modify: `packages/pipelines/src/index.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Create: `packages/pipelines/test/realtime-conversation.test.ts`

**Interfaces:**
- Consumes: verified realtime registration and Agent-scoped pipeline task.
- Produces: opaque session IDs and sanitized transcript checkpoints.

- [ ] **Step 1: Write failing boundary and recovery tests**

Prove Renderer sees no credential, socket, filesystem path, raw provider frame,
or unrestricted channel. Accept audio only as bounded typed chunks associated
with an opaque session ID. Persist transcript text and lifecycle state but not
audio bytes. On restart, close the abandoned live session and recover from the
last transcript checkpoint without claiming the conversation is still live.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts packages/pipelines/test/realtime-conversation.test.ts --reporter=dot
```

Expected: FAIL because the typed session surface is absent.

- [ ] **Step 3: Implement host composition and Pipeline**

Main validates typed IPC and delegates to Utility. Utility owns leases and
sessions. The Pipeline records `opening`, `ready`, `streaming`, `completed`,
`cancelled`, or sanitized `failed` checkpoints and enforces the internal Agent
invocation-scope claim.

- [ ] **Step 4: Run boundary gates**

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/utility-runtime.test.ts packages/pipelines/test/realtime-conversation.test.ts --reporter=dot
pnpm desktop:renderer-boundary:gate
pnpm test:deterministic-core
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/ipc.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/preload/ipc-renderer-port.ts apps/desktop/src/utility/provider/realtime-composition.ts apps/desktop/src/utility/runtime.ts packages/pipelines/src/realtime-conversation/contracts.ts packages/pipelines/src/realtime-conversation/definition.ts packages/pipelines/src/index.ts packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts packages/pipelines/test/realtime-conversation.test.ts
git commit -m "feat: execute realtime speech through pipeline"
```

### Task 9: Add Harness And Realtime Controls To The UI

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/provider-settings.test.tsx`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Consumes: filtered catalog, planning defaults, protocol status, typed IPC.
- Produces: explicit managed-tool consent and fail-closed realtime controls.

- [ ] **Step 1: Write failing renderer tests**

Test Chinese and English copy for Personal-plan restrictions, separate Agent
planning selection, model/tool compatibility, managed-tool budget, untrusted
web-result notice, and realtime protocol status. Realtime controls must be
disabled with `protocol-verification-required`; no hidden control may call an
unverified session channel. Direct/Batch selectors must not show this provider.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx --reporter=dot
```

Expected: FAIL because the controls and copy do not exist.

- [ ] **Step 3: Implement renderer-only presentation and typed calls**

Render tool toggles only from the catalog projection. Default all tools off and
use the smallest supported call budget. Show citations as inert HTTPS links and
never render provider HTML. Stream audio only through the typed preload port.

- [ ] **Step 4: Run renderer gates**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx --reporter=dot
pnpm desktop:renderer-boundary:gate
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx
git commit -m "feat: expose token plan agent controls"
```

### Task 10: Complete Cross-Category End-To-End Evidence

**Files:**
- Create: `apps/desktop/test/e2e/aliyun-token-plan-provider.e2e.test.ts`
- Create: `scripts/quality/token-plan/completion-audit.mjs`
- Create: `scripts/run-token-plan-completion-gate.mjs`
- Create: `docs/quality/aliyun-token-plan-completion.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: all three Token Plan implementation plans.
- Produces: one offline release gate and an optional secret-safe live probe.

- [ ] **Step 1: Write a failing cross-category E2E test**

From the settings surface create one Token Plan profile and prove the catalog
projects exact text, vision, image, video, TTS, ASR, realtime status, and Harness
bindings. Run fixture transports through text, vision, image, video polling,
TTS, transcription, Harness, and the verified/disabled realtime branch. Prove
the same profile is absent from Direct and Batch selectors and usable as the
Agent planning default.

- [ ] **Step 2: Write the failing completion audit**

Map every design requirement to tests or a checked artifact. Require all three
plan gates, Alibaba Qwen regression tests, V5 migration tests, scope-denial
tests, secret-leak scans, renderer-boundary checks, deterministic-core tests,
typecheck, and `git diff --check`. Reject generated files containing `sk-sp-`,
Authorization values, signed URLs, or raw media.

- [ ] **Step 3: Run and confirm RED**

```bash
pnpm exec vitest run apps/desktop/test/e2e/aliyun-token-plan-provider.e2e.test.ts --reporter=dot
node scripts/quality/token-plan/completion-audit.mjs
```

Expected: FAIL until the aggregate runner and evidence record are complete.

- [ ] **Step 4: Implement the aggregate runner and completion record**

Add `token-plan:gate`. The gate is offline and deterministic by default. An
optional live probe may use an operator-provided key but must never be required
for CI or commit secret-bearing output. Record realtime as either verified with
reviewed evidence or deliberately unavailable with the exact fail-closed
reason.

- [ ] **Step 5: Run the full release gate**

```bash
pnpm token-plan:foundation:gate
pnpm token-plan:media-speech:gate
pnpm token-plan:gate
pnpm test
pnpm typecheck
git diff --check
```

Expected: all commands PASS. No credential, provider payload, raw media, or
unsigned completion claim is present in the worktree.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/test/e2e/aliyun-token-plan-provider.e2e.test.ts scripts/quality/token-plan/completion-audit.mjs scripts/run-token-plan-completion-gate.mjs docs/quality/aliyun-token-plan-completion.md package.json
git commit -m "test: complete aliyun token plan integration"
```
