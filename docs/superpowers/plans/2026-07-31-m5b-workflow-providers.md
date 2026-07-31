# M5B Workflow Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add production ComfyUI and RunningHub workflow execution through the common Provider Registry with immutable workflow bundles, safe resource materialization, exact cancellation semantics, and a flat inline settings flow.

**Architecture:** Extend the M5A provider core with a safe `WorkflowDescriptor` catalog and Utility-only executable `WorkflowBundle` records. ComfyUI uses a dedicated loopback HTTP/WebSocket transport; RunningHub uses the pinned HTTPS transport with transport-bound JSON credential injection, explicit metadata refresh, non-retried submission, and verified output materialization. All execution continues through `WorkflowExecutionPort` and the deterministic Standard pipeline.

**Tech Stack:** TypeScript 7, Node.js 24, Electron 43, React 19, Zod 4, Undici 7, ws 8, Vitest 4, Playwright 1.61, pnpm 11.

## Global Constraints

- Release code and packages must not invoke or bundle Python or depend on `../Pixelle-Video` at runtime.
- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, or unrestricted storage.
- Renderer code must not receive Node access, credentials, raw workflow graphs, remote workflow IDs, signed URLs, filesystem paths, or direct provider transports.
- Agent planning may read safe workflow descriptors but must execute only through a validated `CreativePlan` and deterministic Pipeline.
- Provider Registry construction is deterministic and performs no network I/O.
- Production execution never falls back to fixtures, another workflow, model, or provider.
- ComfyUI origins are exact `http://127.0.0.1:<port>` origins with no proxy, redirects, DNS, hostname aliases, path, query, fragment, or embedded credentials.
- RunningHub submission is non-idempotent and is never retried after an ambiguous transmitted request.
- RunningHub descriptors advertise `supports_cancel: false` until an official target-specific cancel API is implemented and fixture-verified.
- Settings remain one compact page with at most one inline-expanded row and no modal, wizard, secondary settings route, nested window, or card inside a card.
- Implementation tasks run focused local tests only. Run the consolidated local gate once after all M5B tasks pass; do not push or trigger GitHub Actions during task iteration.

---

## File Structure

New workflow-provider code is grouped by responsibility:

```text
packages/model-ports/src/provider/workflow-descriptor.ts
  safe workflow catalog identity and schema

packages/provider-adapters/src/workflow/contracts.ts
  injected task binding, resource, materialization, and bundle contracts
packages/provider-adapters/src/workflow/bundle.ts
  strict immutable bundle parsing and hashing
packages/provider-adapters/src/workflow/compiler.ts
  ComfyUI title DSL and RunningHub metadata compilation

packages/provider-adapters/src/comfyui/
  protocol schemas, adapter, and registration
packages/provider-adapters/src/runninghub/
  protocol schemas, metadata refresh, adapter, and registration
packages/provider-adapters/src/node/comfyui-transport.ts
  exact-loopback HTTP/WebSocket implementation

packages/testing/src/provider-fixture/websocket.ts
  bounded scripted WebSocket fixture behavior

resources/workflows/source/{runninghub,selfhost}/
  reviewed byte-identical imported source files
resources/workflows/manifest.json
  frozen path, byte-size, and SHA-256 inventory
resources/workflows/compiled/catalog.json
  generated safe catalog and local ComfyUI bundles

apps/desktop/src/utility/provider/workflow-resources.ts
  task-scoped ResourceRef reading and ArtifactStore materialization
apps/desktop/src/utility/provider/workflow-catalog.ts
  packaged resource loading and persisted RunningHub mapping overlay
```

Existing large files are changed only at their established composition points.

---

### Task 1: Safe Workflow Descriptor Contracts

**Files:**
- Create: `packages/model-ports/src/provider/workflow-descriptor.ts`
- Modify: `packages/model-ports/src/provider/descriptor.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Modify: `packages/model-ports/src/provider/registry.ts`
- Modify: `packages/model-ports/src/index.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`

**Interfaces:**
- Consumes: `AdapterIdentity`, `StrictJsonRecord`, `CapabilitySelection`, and `WorkflowExecutionPort` from existing M2/M5A contracts.
- Produces: `WorkflowDescriptor`, `workflowDescriptorSchema`, `workflowIdSchema`, and `ProviderRegistrySnapshot.resolveWorkflow(selection, workflowId)`.

- [ ] **Step 1: Write descriptor rejection and Registry signature tests**

Add tests that parse one complete descriptor, reject an uppercase/remote/path-like workflow ID, reject a non-SHA-256 digest, reject duplicate capabilities, reject unknown fields, and compile a fake `ProviderRegistrySnapshot` with the two-argument resolver:

```ts
const descriptor = workflowDescriptorSchema.parse({
  adapter: { id: "comfyui", version: "1.0.0" },
  capabilities: ["image"],
  digest: "a".repeat(64),
  display_name: "Flux image",
  model_id: "workflow-runtime",
  parameter_schema: { type: "object" },
  provider_id: "comfyui.local",
  supports_cancel: true,
  version: "1.0.0",
  workflow_id: "image-flux",
});
expect(Object.isFrozen(descriptor)).toBe(false);
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `pnpm vitest run packages/model-ports/test/provider-contracts.test.ts`

Expected: FAIL because `workflowDescriptorSchema` and the exact workflow resolver signature do not exist.

- [ ] **Step 3: Implement the strict workflow descriptor**

Use this public shape and add a duplicate-capability refinement:

```ts
export interface WorkflowDescriptor {
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ("image" | "video" | "speech")[];
  readonly digest: string;
  readonly display_name: string;
  readonly model_id: string;
  readonly parameter_schema: StrictJsonRecord;
  readonly provider_id: string;
  readonly supports_cancel: boolean;
  readonly version: string;
  readonly workflow_id: string;
}

export const workflowIdSchema = z.string()
  .regex(/^[a-z][a-z0-9-]{0,127}$/u);
```

Change both snapshot and lease interfaces to:

```ts
resolveWorkflow(
  selection: CapabilitySelection,
  workflowId: string,
): WorkflowExecutionPort;
```

- [ ] **Step 4: Export the contracts and run GREEN**

Run: `pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/model-ports/test/index.test.ts`

Expected: PASS with strict unknown-key rejection and the two-argument resolver compiled.

- [ ] **Step 5: Commit the contract**

```bash
git add packages/model-ports/src/provider packages/model-ports/src/index.ts packages/model-ports/test
git commit -m "feat: define workflow provider descriptors"
```

---

### Task 2: Versioned Provider Endpoint Profiles

**Files:**
- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/model-ports/src/provider/credential.ts`
- Modify: `packages/provider-adapters/src/core/snapshot.ts`
- Modify: `packages/provider-adapters/src/openai-compatible/registration.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/provider-settings-migration.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/shared/settings-sanitizer.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`
- Test: `packages/provider-adapters/test/snapshot.test.ts`
- Test: `apps/desktop/test/provider-settings-migration.test.ts`
- Test: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Consumes: exact HTTPS origin policy, `LocalServiceCapability` origin rules, and atomic snapshot storage.
- Produces: `ProviderEndpoint`, `providerEndpointSchema`, canonical `ProviderConfigSnapshotBody` schema version 2, and `migrateProviderSnapshotBody(value)`.

- [ ] **Step 1: Write v1 migration and endpoint-union tests**

Cover a lossless v1 HTTPS migration, local ComfyUI without credentials, local proxy rejection, `localhost` rejection, HTTPS-without-credential rejection, and stable snapshot hashes:

```ts
expect(migrateProviderSnapshotBody(v1Body)).toEqual({
  ...expectedV2Body,
  schema_version: 2,
});

expect(providerEndpointSchema.parse({
  kind: "comfyui-local",
  origin: "http://127.0.0.1:8188",
  progress: "websocket",
  proxy: null,
})).toBeDefined();
```

- [ ] **Step 2: Run focused migration tests and verify RED**

Run: `pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts apps/desktop/test/provider-settings-migration.test.ts packages/contracts/test/ipc.test.ts`

Expected: FAIL because schema version 2 and endpoint discrimination are absent.

- [ ] **Step 3: Implement the endpoint union and canonical v2 snapshot**

Replace top-level `origin`/`proxy` in canonical profiles with:

```ts
export type ProviderEndpoint =
  | { readonly kind: "https"; readonly origin: string; readonly proxy: SafeProviderProxy | null }
  | { readonly kind: "comfyui-local"; readonly origin: string; readonly progress: "http" | "websocket"; readonly proxy: null };
```

Keep a strict legacy v1 input schema private to migration. Make `createProviderConfigSnapshot` hash only the canonical v2 body. Require credentials only for enabled HTTPS profiles. ComfyUI registration in Task 7, where workflow capabilities are available, requires concurrency `1` before advertising safe running-task cancellation.

- [ ] **Step 4: Migrate Main persistence and renderer-safe IPC**

Parse persisted JSON through `migrateProviderSnapshotBody`, write schema version 2 only after a successful prepared commit, and expose `endpoint` plus `credential_configured` over IPC. Do not expose `credential_ref`.

- [ ] **Step 5: Update the OpenAI-compatible adapter to consume HTTPS endpoints**

Pin and validate `profile.endpoint.kind === "https"`; pass `endpoint.origin` and `endpoint.proxy` to existing requests without changing M5A retry behavior.

- [ ] **Step 6: Run the focused profile suite and verify GREEN**

Run: `pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/provider-settings-service.test.ts packages/contracts/test/ipc.test.ts`

Expected: PASS; v1 files migrate, canonical v2 hashes are stable, and M5A HTTPS behavior is unchanged.

- [ ] **Step 7: Commit the profile migration**

```bash
git add packages/model-ports packages/provider-adapters packages/contracts apps/desktop/src/main apps/desktop/src/shared apps/desktop/test
git commit -m "feat: version provider endpoint profiles"
```

---

### Task 3: Auditable Workflow Source Import And Compiler

**Files:**
- Modify: `packages/model-ports/src/provider/workflow-descriptor.ts`
- Modify: `packages/model-ports/test/provider-contracts.test.ts`
- Create: `scripts/import-workflows.mjs`
- Create: `scripts/compile-workflows.mjs`
- Create: `packages/provider-adapters/src/workflow/contracts.ts`
- Create: `packages/provider-adapters/src/workflow/bundle.ts`
- Create: `packages/provider-adapters/src/workflow/compiler.ts`
- Create: `packages/provider-adapters/src/workflow/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Modify: `package.json`
- Generate: `resources/workflows/source/runninghub/*.json`
- Generate: `resources/workflows/source/selfhost/*.json`
- Generate: `resources/workflows/manifest.json`
- Generate: `resources/workflows/compiled/catalog.json`
- Test: `packages/provider-adapters/test/workflow-bundle.test.ts`
- Test: `tests/contract/workflow-assets.contract.test.ts`

**Interfaces:**
- Consumes: frozen inventory `reference/python/tests/fixtures/workflows/expected-inventory.json` and development-only source `../Pixelle-Video/workflows`.
- Produces: strict `WorkflowBundle` unions, `compileComfyUiBundle(source)`, `compileRunningHubSource(source)`, and reproducible `workflow:import:check` / `workflow:compile:check` scripts.
- Produces: exported `WorkflowCatalogEntry` / `workflowCatalogEntrySchema` safe metadata with exactly six `ready` selfhost entries, 21 `mapping-required` RunningHub entries, and two selfhost `unsupported-output` analysis entries.

- [ ] **Step 1: Write source inventory and compiler tests**

Assert exactly 29 sorted entries, 21 RunningHub wrappers, eight selfhost graphs, byte-size/digest equality, duplicate-key rejection, depth/count/string bounds, required/input-field/upload/output title mapping, stable IDs, honest availability counts, and deterministic canonical digests:

```ts
expect(manifest.entries).toHaveLength(29);
expect(manifest.entries.filter(({ provider }) => provider === "runninghub")).toHaveLength(21);
expect(manifest.entries.filter(({ provider }) => provider === "selfhost")).toHaveLength(8);
expect(catalog.entries.filter(({ availability }) => availability === "ready")).toHaveLength(6);
expect(catalog.entries.filter(({ availability }) => availability === "mapping-required")).toHaveLength(21);
expect(catalog.entries.filter(({ availability }) => availability === "unsupported-output")).toHaveLength(2);
expect(compileComfyUiBundle(graph).descriptor.workflow_id).toBe("image-flux");
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/workflow-bundle.test.ts tests/contract/workflow-assets.contract.test.ts`

Expected: FAIL because workflow sources, strict bundle contracts, and scripts are absent.

- [ ] **Step 3: Implement strict bundle schemas and compilers**

Define discriminated bundles and explicit bindings:

```ts
export type WorkflowBundle = ComfyUiWorkflowBundle | RunningHubWorkflowBundle;

export interface WorkflowInputBinding {
  readonly input_field: string;
  readonly node_id: string;
  readonly parameter: string;
  readonly required: boolean;
  readonly source: "artifact" | "parameter" | "resource";
}
```

Clone values before substitution, reject prototype keys, and build `parameter_schema` from parsed bindings. In the compatibility DSL, the segment after the first dot is one exact ComfyUI `inputs` key, not an arbitrary nested object path. The reviewed output allowlist maps `SaveImage`, `SaveVideo`, `SaveAudio`, `VHS_SaveVideo`, `VHS_SaveAudio`, `SaveAudioMP3`, and `VHS_VideoCombine` to their fixed media kinds; filename heuristics and arbitrary custom output classes are rejected. RunningHub repository sources compile to `mapping-required` descriptors plus a digest-bound remote reference; they do not invent `nodeInfoList` mappings. The two selfhost analysis sources without an audio/image/video output binding compile to `unsupported-output` catalog entries and are not executable bundles.

- [ ] **Step 4: Implement the importer and reproducible compiler scripts**

`import-workflows.mjs --check` compares committed onePix source bytes to the frozen inventory and never reads the sibling repository or writes. `--write --accept-reviewed-output` is the only mode that reads `../Pixelle-Video/workflows`; it copies only listed relative files and emits a sorted manifest. `compile-workflows.mjs --check` compares generated canonical JSON to committed output; its write mode requires the same acceptance flag.

- [ ] **Step 5: Import and compile the reviewed assets**

Run: `node scripts/import-workflows.mjs --write --accept-reviewed-output`

Expected: 29 files copied, all hashes match the frozen inventory, and no unlisted source is read.

Run: `node scripts/compile-workflows.mjs --write --accept-reviewed-output`

Expected: the safe catalog and local bundles are generated deterministically.

- [ ] **Step 6: Verify check mode from committed outputs**

Run: `pnpm workflow:import:check && pnpm workflow:compile:check && pnpm vitest run packages/provider-adapters/test/workflow-bundle.test.ts tests/contract/workflow-assets.contract.test.ts`

Expected: PASS without writing files or reading the sibling repository in either check command.

- [ ] **Step 7: Commit workflow assets and compiler**

```bash
git add package.json scripts resources/workflows packages/provider-adapters/src/workflow packages/provider-adapters/test/workflow-bundle.test.ts tests/contract/workflow-assets.contract.test.ts
git commit -m "feat: import and compile reviewed workflows"
```

---

### Task 4: Exact Workflow Registry Resolution

**Files:**
- Modify: `packages/model-ports/src/provider/registry.ts`
- Modify: `packages/model-ports/test/provider-contracts.test.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/provider-adapters/src/core/index.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`

**Interfaces:**
- Consumes: `WorkflowDescriptor`, `ProviderAdapterRegistration.workflows`, `createWorkflow(model, workflow, context)`, and two-argument `resolveWorkflow` from Tasks 1 and 3.
- Produces: `ProviderRegistrySnapshot.workflow_catalog`, immutable ready-workflow indexing, and exact Provider Registry workflow resolution.

- [ ] **Step 1: Write exact-resolution and lease-lifetime tests**

Cover sorted ready-only `workflow_catalog` output, duplicate workflow rejection, provider/model/adapter mismatch, missing factory, disabled profile, unverified model, capability mismatch, unknown workflow, missing or mismatched `selection.workflow_id`, exact workflow default validation, released lease, and old-snapshot retention after activation.

```ts
const port = registry.resolveWorkflow(
  { provider_id: "comfyui.local", model_id: "workflow-runtime", workflow_id: "image-flux" },
  "image-flux",
);
expect(port).toBe(workflowPort);
```

- [ ] **Step 2: Run the Registry suite and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/registry.test.ts`

Expected: FAIL because workflow registrations are not indexed or resolved.

- [ ] **Step 3: Implement immutable workflow indexing**

Extend `FrozenRegistration` with a frozen workflow map and factory. Validate every workflow against the registration descriptor and registered model, then index with:

```ts
function workflowKey(providerId: string, modelId: string, workflowId: string): string {
  return `${providerId}\u0000${modelId}\u0000${workflowId}`;
}
```

Never fall back to another model or workflow. Add the safe `workflow_catalog` separately from the model catalog so M5A model consumers remain stable. Require `selection.workflow_id` to exist and equal the explicit `workflowId` argument.

- [ ] **Step 4: Implement lease forwarding and capability validation**

Forward both resolver arguments through retained leases and require `createWorkflow`, enabled profile, verified model, model `workflow` capability, and an exact descriptor match. A configured workflow default must include `workflow_id` and resolve to exactly one ready workflow descriptor.

- [ ] **Step 5: Run Registry tests and verify GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/registry.test.ts packages/provider-adapters/test/snapshot.test.ts`

Expected: PASS; old leases keep their pinned workflow factory until release.

- [ ] **Step 6: Commit Registry workflow support**

```bash
git add packages/provider-adapters/src/core packages/provider-adapters/test/registry.test.ts
git commit -m "feat: resolve exact workflow registrations"
```

---

### Task 5: Workflow Runtime Primitives And Credential Placement

**Files:**
- Modify: `packages/model-ports/src/provider/credential.ts`
- Modify: `packages/provider-adapters/src/http/contracts.ts`
- Modify: `packages/provider-adapters/src/node/http-transport.ts`
- Create: `packages/provider-adapters/src/workflow/task-bindings.ts`
- Modify: `packages/provider-adapters/src/workflow/contracts.ts`
- Test: `packages/provider-adapters/test/http-transport.test.ts`
- Test: `packages/provider-adapters/test/workflow-runtime.test.ts`
- Test: `tests/contract/provider-http.contract.test.ts`

**Interfaces:**
- Consumes: single-use `CredentialLease`, task-owned generation refs, M5A endpoint policy, and canonical JSON.
- Produces: structured JSON credential placement, `WorkflowTaskBindingStore`, `WorkflowResourceResolver`, and `WorkflowResultMaterializer` ports shared by both adapters.

- [ ] **Step 1: Write structured credential and ownership tests**

Cover `Bearer` preservation, `apiKey` JSON injection, duplicate `apiKey` rejection, plaintext zeroing, observer redaction, body-size limits after injection, task/ref mismatch, duplicate external refs, and one-time completion removal.

```ts
await http.request({
  credential: {
    credential_ref: "credential_00000000000000000000000000",
    placements: [
      { kind: "bearer" },
      { field: "apiKey", kind: "json-string" },
    ],
    purpose,
  },
  json: { taskId: "remote-1" },
  // existing route, limit, and operation fields
}, signal);
```

- [ ] **Step 2: Run the focused runtime tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/http-transport.test.ts packages/provider-adapters/test/workflow-runtime.test.ts tests/contract/provider-http.contract.test.ts`

Expected: FAIL because structured JSON secret placement and task bindings are absent.

- [ ] **Step 3: Implement structured JSON credential injection at the transport boundary**

Make raw `body` and structured `json` mutually exclusive. Permit only the reviewed JSON field name `apiKey` and the Bearer scheme, reject duplicate placements or a pre-existing field, inject every requested placement from one `CredentialLease.use`, canonical-encode after injection, send, then overwrite the encoded byte buffer. Observers receive method/idempotency metadata only.

- [ ] **Step 4: Implement shared task-scoped runtime contracts**

Use these injected ports:

```ts
export interface WorkflowResourceResolver {
  resolve(input: { readonly ref: GenerationResourceRef; readonly task_id: string }, signal: AbortSignal): Promise<ResolvedWorkflowResource>;
}

export interface WorkflowResultMaterializer {
  materialize(input: WorkflowMaterializeRequest, signal: AbortSignal): Promise<GenerationArtifactRef>;
}
```

`WorkflowTaskBindingStore` binds adapter, external reference, task, client ID,
snapshot ID, workflow digest, and submission time. Reject duplicate or
cross-task reads and expose explicit `bind`, `require`, and `complete` methods.

- [ ] **Step 5: Run runtime and M5A regression tests and verify GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/http-transport.test.ts packages/provider-adapters/test/workflow-runtime.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts tests/contract/provider-http.contract.test.ts`

Expected: PASS with OpenAI Bearer behavior unchanged and no plaintext secret in observations or failures.

- [ ] **Step 6: Commit shared workflow runtime support**

```bash
git add packages/model-ports/src/provider/credential.ts packages/provider-adapters/src/http packages/provider-adapters/src/node/http-transport.ts packages/provider-adapters/src/workflow packages/provider-adapters/test tests/contract/provider-http.contract.test.ts
git commit -m "feat: add secure workflow runtime primitives"
```

---

### Task 6: Scripted HTTP And WebSocket Fixture Server

**Files:**
- Modify: `packages/testing/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `packages/testing/src/provider-fixture/websocket.ts`
- Modify: `packages/testing/src/provider-fixture/server.ts`
- Modify: `packages/testing/src/provider-fixture/index.ts`
- Test: `packages/testing/test/provider-fixture.test.ts`

**Interfaces:**
- Consumes: existing bounded scripted HTTP fixture server and locked `ws@8.21.0` / `@types/ws@8.18.1` packages.
- Produces: bounded WebSocket routes, captured client messages, scripted JSON/binary frames, delays, abrupt closes, and wait-for-request utilities.

- [ ] **Step 1: Add direct fixture dependencies from the offline store**

Run: `pnpm --filter @onepix/testing add ws@8.21.0 --offline`

Run: `pnpm --filter @onepix/testing add --save-dev @types/ws@8.18.1 --offline`

Expected: only `packages/testing/package.json` and `pnpm-lock.yaml` dependency edges change; no package is downloaded.

- [ ] **Step 2: Write WebSocket fixture bounds and lifecycle tests**

Cover exact path matching, frame ordering, delayed frames, unrelated messages, client abort, abrupt close, maximum routes/frames/bytes, request capture, waiter cleanup, and server close with live sockets.

```ts
const fixture = await startProviderFixture({
  routes: [{ method: "POST", path: "/prompt", responses: [success] }],
  websocket_routes: [{
    path: "/ws",
    frames: [{ delay_ms: 0, json: { type: "execution_success", data: { prompt_id: "p1" } } }],
  }],
});
```

- [ ] **Step 3: Run fixture tests and verify RED**

Run: `pnpm vitest run packages/testing/test/provider-fixture.test.ts`

Expected: FAIL because `websocket_routes` is rejected.

- [ ] **Step 4: Implement the bounded WebSocket fixture layer**

Attach `WebSocketServer({ noServer: true })` to the existing HTTP server upgrade event. Parse the exact pathname and bounded query separately, reject unknown routes, cap route/frame/client/message counts, and ensure `fixture.close()` terminates all clients before closing HTTP.

- [ ] **Step 5: Run fixture tests and verify GREEN**

Run: `pnpm vitest run packages/testing/test/provider-fixture.test.ts`

Expected: PASS with all existing HTTP scripts unchanged.

- [ ] **Step 6: Commit fixture WebSocket support**

```bash
git add packages/testing pnpm-lock.yaml
git commit -m "test: add scripted provider websocket fixtures"
```

---

### Task 7: ComfyUI Local Workflow Adapter

**Files:**
- Create: `packages/provider-adapters/src/comfyui/schemas.ts`
- Create: `packages/provider-adapters/src/comfyui/adapter.ts`
- Create: `packages/provider-adapters/src/comfyui/registration.ts`
- Create: `packages/provider-adapters/src/comfyui/index.ts`
- Create: `packages/provider-adapters/src/node/comfyui-transport.ts`
- Modify: `packages/provider-adapters/src/node/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Test: `packages/provider-adapters/test/comfyui-workflow.test.ts`

**Interfaces:**
- Consumes: immutable ComfyUI bundles, exact local endpoint profile, `LocalServiceCapability`, task binding store, materializer, concurrency registry, and fixture WebSocket server.
- Produces: `ComfyUiWorkflowAdapter`, `ComfyUiLocalTransport`, and `createComfyUiRegistration`.

- [ ] **Step 1: Write complete ComfyUI protocol tests**

Cover parameter cloning/binding, required parameters, upload binding, `POST /prompt`, HTTP history collection, matching WebSocket success/error/interruption, unrelated prompt rejection, socket-loss HTTP fallback, bounded output count, `/view` materialization, pending delete, sole-owned running interrupt, unsafe interrupt rejection, deadline, abort, concurrency, and redacted failures.

```ts
const submission = await adapter.submit(request, signal);
expect(submission.external_task_ref).toBe("prompt_01");
expect(fixture.requestsFor("POST", "/prompt")).toHaveLength(1);
```

- [ ] **Step 2: Run the ComfyUI suite and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/comfyui-workflow.test.ts`

Expected: FAIL because the ComfyUI adapter and local transport are absent.

- [ ] **Step 3: Implement strict schemas and exact-loopback transport**

Parse prompt, history, queue, output, and documented WebSocket events with strict bounded schemas. The Node transport accepts only a nominal capability for the configured exact loopback origin, creates relative routes internally, follows no redirects, reads no proxy variables, and closes all response bodies/sockets on abort.

- [ ] **Step 4: Implement submit and collect without resubmission**

Clone the pinned graph, apply compiled bindings, submit once, validate `prompt_id`, bind it to the task, and collect only matching events/history. On WebSocket loss, continue bounded polling of `/history/{prompt_id}` without calling `/prompt` again.

- [ ] **Step 5: Implement ownership-aware cancellation and output materialization**

Delete an exact owned pending prompt with `/queue`. Call `/interrupt` only when profile concurrency is `1` and queue inspection proves the exact owned prompt is the sole running item; otherwise throw `CANCEL_UNSAFE`. Convert validated `/view` fields into a local materializer request and return only its task-owned artifact ref.

- [ ] **Step 6: Run the ComfyUI suite and verify GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/registry.test.ts packages/testing/test/provider-fixture.test.ts`

Expected: PASS; no test observes a request to an arbitrary host, another prompt, or an unsafe global interrupt.

- [ ] **Step 7: Commit the ComfyUI adapter**

```bash
git add packages/provider-adapters/src/comfyui packages/provider-adapters/src/node packages/provider-adapters/src/index.ts packages/provider-adapters/test/comfyui-workflow.test.ts
git commit -m "feat: execute local ComfyUI workflows"
```

---

### Task 8: RunningHub Metadata And Workflow Adapter

**Files:**
- Create: `packages/provider-adapters/src/runninghub/schemas.ts`
- Create: `packages/provider-adapters/src/runninghub/metadata.ts`
- Create: `packages/provider-adapters/src/runninghub/adapter.ts`
- Create: `packages/provider-adapters/src/runninghub/registration.ts`
- Create: `packages/provider-adapters/src/runninghub/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Test: `packages/provider-adapters/test/runninghub-workflow.test.ts`

**Interfaces:**
- Consumes: HTTPS endpoint profile, JSON credential placement, source-bound RunningHub bundle, task resource resolver, result materializer, task bindings, and current documented RunningHub endpoints.
- Produces: `refreshRunningHubWorkflow`, `RunningHubWorkflowAdapter`, and `createRunningHubRegistration`.

- [ ] **Step 1: Write metadata refresh and protocol matrix tests**

Cover strict metadata compilation, source-digest binding, stale mapping rejection, image/video/audio upload, upload filename opacity, create success, codes 813/804/success/805, unknown code rejection, malformed bodies, signed-URL rejection by materializer, bounded poll timing, exact one submit, ambiguous submission, persisted-task reconciliation, unsupported cancellation without network I/O, concurrency, abort, and redaction.

```ts
await expect(adapter.cancel(cancelRequest, signal)).rejects.toMatchObject({
  failure: { code: "CAPABILITY_UNAVAILABLE" },
});
expect(fixture.requestCount()).toBe(0);
```

- [ ] **Step 2: Run the RunningHub suite and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/runninghub-workflow.test.ts`

Expected: FAIL because metadata refresh and the RunningHub adapter are absent.

- [ ] **Step 3: Implement explicit metadata refresh**

Call only `POST /api/openapi/getJsonApiFormat` on the explicit refresh action, parse bounded node metadata, compile `nodeInfoList` bindings, bind the result to provider/source/workflow digests, and return an immutable candidate bundle. Do not mutate Registry state or persist inside the adapter.

- [ ] **Step 4: Implement upload, one-shot submission, and output polling**

Use `/task/openapi/upload`, `/task/openapi/create`, and `/task/openapi/outputs`. Inject the documented `apiKey` JSON field and any required Bearer header only at the HTTP transport boundary from one credential lease. Mark create as `non-idempotent-submit`; map a transmitted timeout/disconnect/malformed response to `SUBMISSION_UNKNOWN` and make no second create request.

- [ ] **Step 5: Implement reconciliation and materialization**

Poll only a valid persisted `taskId`. Treat 813 as queued, 804 as running, code 0 with a validated non-empty data list as success, and documented terminal errors as failure. Pass URLs only to the injected provider-specific result materializer.

- [ ] **Step 6: Implement truthful cancellation metadata**

Set every RunningHub descriptor `supports_cancel: false`. Implement `cancel()` as a local `CAPABILITY_UNAVAILABLE` failure with no transport call.

- [ ] **Step 7: Run RunningHub and shared runtime tests and verify GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/runninghub-workflow.test.ts packages/provider-adapters/test/http-transport.test.ts packages/provider-adapters/test/workflow-runtime.test.ts`

Expected: PASS with one and only one create request in every ambiguous-submission scenario.

- [ ] **Step 8: Commit the RunningHub adapter**

```bash
git add packages/provider-adapters/src/runninghub packages/provider-adapters/src/index.ts packages/provider-adapters/test/runninghub-workflow.test.ts
git commit -m "feat: execute RunningHub workflows safely"
```

---

### Task 9: Utility Composition, Resource Materialization, And Standard Flow

**Files:**
- Create: `apps/desktop/src/utility/provider/workflow-resources.ts`
- Create: `apps/desktop/src/utility/provider/workflow-catalog.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: `apps/desktop/src/utility/standard/visual-service.ts`
- Modify: `electron-builder.yml`
- Test: `apps/desktop/test/provider-workflow-host.test.ts`
- Test: `tests/integration/standard-provider.test.ts`
- Test: `tests/integration/standard-media.test.ts`

**Interfaces:**
- Consumes: both provider registrations, packaged workflow catalog, ResourceStore/ArtifactStore/media policy, Registry leases, and Standard visual workflow methods.
- Produces: Utility-owned workflow catalog overlay, task-scoped upload/materialization, and production Standard workflow capability registration.

- [ ] **Step 1: Write Utility ownership and snapshot-integration tests**

Cover packaged catalog loading, no sibling path access, local bundle selection, RunningHub mapping overlay, stale overlay rejection, resource task mismatch, output origin/redirect/type/size rejection, ArtifactStore commit, old lease behavior after settings activation, and Standard image/video workflow publication.

- [ ] **Step 2: Run Utility integration tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts tests/integration/standard-provider.test.ts tests/integration/standard-media.test.ts`

Expected: FAIL because Utility composes only OpenAI-compatible registrations.

- [ ] **Step 3: Implement packaged catalog and persisted mapping overlay**

Resolve packaged resources from the application resource root, parse through strict bundle schemas, and overlay only an atomically stored RunningHub mapping whose source and workflow digests match. Registry preparation remains offline.

- [ ] **Step 4: Implement task-scoped upload and result materialization**

Resolve only request-owned refs. Use existing download, DNS/IP, redirect, byte, media probe, and ArtifactStore policies for remote output. Use the exact local capability for ComfyUI `/view`. Return only committed task-owned `ArtifactRef` records.

- [ ] **Step 5: Register workflow providers and connect Standard services**

Build OpenAI-compatible, ComfyUI, and RunningHub registrations by adapter identity. Pass `workflow_id` to the Registry resolver, preserve leases for running tasks, and register `StandardCapabilityDescriptor` values directly from safe workflow descriptors. Do not branch on provider identity in `StandardVisualService`.

- [ ] **Step 6: Package workflow resources**

Add only `resources/workflows/manifest.json` and required compiled/internal source assets to the Utility application package. Verify Renderer bundles do not contain graph JSON or RunningHub remote IDs.

- [ ] **Step 7: Run Utility and Standard tests and verify GREEN**

Run: `pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts tests/integration/standard-provider.test.ts tests/integration/standard-media.test.ts tests/contract/m4-boundaries.contract.test.ts`

Expected: PASS with published artifacts newly committed to the requesting task and no production fixture fallback.

- [ ] **Step 8: Commit Utility workflow integration**

```bash
git add apps/desktop/src/utility apps/desktop/test/provider-workflow-host.test.ts tests/integration electron-builder.yml
git commit -m "feat: compose workflow providers in utility runtime"
```

---

### Task 10: Typed Refresh IPC And Flat Provider Settings UI

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/styles.css`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `tests/e2e/provider-settings.electron.spec.ts`

**Interfaces:**
- Consumes: renderer-safe endpoint/profile unions, explicit Utility metadata refresh, safe workflow availability state, and atomic configuration coordinator.
- Produces: `provider:workflow-refresh` typed IPC and one continuous provider edit/test/refresh/save flow.

- [ ] **Step 1: Write IPC authorization and Renderer interaction tests**

Cover malformed refresh requests, sender authorization, one in-flight action per row, local credential/proxy hiding, RunningHub refresh enablement, stale mapping status, secret clearing, inline errors, one expanded row, keyboard order, no dialog/modal role, and long-label containment.

```ts
expect(screen.queryByRole("dialog")).toBeNull();
expect(screen.getAllByTestId("provider-editor")).toHaveLength(1);
await user.click(screen.getByRole("button", { name: "Refresh workflows" }));
```

- [ ] **Step 2: Run focused IPC and Renderer tests and verify RED**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer-app.test.tsx`

Expected: FAIL because refresh IPC and transport-specific controls are absent.

- [ ] **Step 3: Implement typed refresh IPC and atomic activation**

Accept only a `profile_id`, authorize the sender, keep credentials in Main/Utility bridges, produce a safe availability summary, persist the compiled RunningHub mapping atomically, then prepare and activate a new Registry snapshot. Existing task leases remain unchanged.

- [ ] **Step 4: Refactor the inline editor by endpoint kind**

Keep the existing list/row/form structure. Render an endpoint mode control, loopback URL and HTTP/WebSocket mode for ComfyUI, exact HTTPS/proxy/API key and refresh state for RunningHub, and existing OpenAI fields for HTTPS text. Place refresh, test, and save together in the row action strip using Lucide icons and tooltips.

- [ ] **Step 5: Add compact responsive styles without nested cards**

Use stable grid tracks and responsive wrapping at 390px. Keep card radius at or below 8px, letter spacing `0`, no viewport-scaled type, no decorative gradient/orb, and no text overlap. Long labels use `overflow-wrap: anywhere` or accessible ellipsis.

- [ ] **Step 6: Run component and Electron E2E tests and verify GREEN**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer-app.test.tsx`

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts`

Expected: PASS with no modal or secondary settings window and with all actions reachable in one keyboard sequence.

- [ ] **Step 7: Capture desktop and mobile-width visual evidence**

Use the Electron E2E fixture to save screenshots at 1280px and 390px. Inspect for overlap, clipped controls, nested panels, broken focus indication, and long-name overflow; adjust the same stylesheet until both are clean.

- [ ] **Step 8: Commit the typed settings flow**

```bash
git add packages/contracts apps/desktop/src/main apps/desktop/src/preload apps/desktop/src/renderer apps/desktop/test tests/e2e/provider-settings.electron.spec.ts
git commit -m "feat: add inline workflow provider settings"
```

---

### Task 11: M5B Local Evidence Gate And Milestone Integration

**Files:**
- Create: `scripts/m5b-audit.mjs`
- Create: `scripts/run-m5b-tests.mjs`
- Create: `scripts/run-m5b-coverage.mjs`
- Create: `scripts/run-m5b-repeat.mjs`
- Create: `vitest.m5b-coverage.config.ts`
- Create: `tests/contract/m5b-boundaries.contract.test.ts`
- Create: `tests/contract/m5b-package.contract.test.ts`
- Create: `tests/contract/m5b-audit.test.ts`
- Create: `tests/smoke/workflow-providers.smoke.spec.ts`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `.superpowers/sdd/progress.md`
- Modify: `docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md`

**Interfaces:**
- Consumes: all Tasks 1-10 and inherited M2-M5A checks.
- Produces: one consolidated, local, candidate-bound M5B result without a push or GitHub Actions run.

- [ ] **Step 1: Write failing boundary, package, and audit tests**

Assert no Electron/React/provider SDK dependency in stable contracts; no Node/credential/graph/remote ID in Renderer; no Python, fixture grants, sibling paths, or raw secrets in production packages; exact 29-workflow inventory; honest cancellation metadata; and required local evidence files bound to `git rev-parse HEAD`.

- [ ] **Step 2: Run the new contract tests and verify RED**

Run: `pnpm vitest run tests/contract/m5b-boundaries.contract.test.ts tests/contract/m5b-package.contract.test.ts tests/contract/m5b-audit.test.ts`

Expected: FAIL because gate scripts and candidate evidence are absent.

- [ ] **Step 3: Implement local M5B scripts and coverage policy**

Add scripts:

```json
{
  "m5b:audit": "node scripts/m5b-audit.mjs",
  "test:m5b": "node scripts/run-m5b-tests.mjs",
  "test:m5b:coverage": "node scripts/run-m5b-coverage.mjs",
  "test:m5b:repeat": "node scripts/run-m5b-repeat.mjs"
}
```

Measure `packages/provider-adapters/src/{workflow,comfyui,runninghub}/**/*.ts` at minimum 85% lines and 80% branches. The repeat runner executes deterministic submit/collect/cancel/ambiguous-submission scenarios 20 times without provider network access.

- [ ] **Step 4: Run focused audit and package checks**

Run: `pnpm workflow:import:check && pnpm workflow:compile:check && pnpm test:m5b:coverage && pnpm test:m5b:repeat && pnpm m5b:audit`

Expected: PASS with candidate-bound local evidence and zero external provider requests.

- [ ] **Step 5: Run the single consolidated local milestone gate**

Run: `pnpm check`

Run: `pnpm test:m5b`

Run: `pnpm --filter @onepix/desktop build`

Run: `pnpm package:current`

Expected: typecheck, all M2-M5B tests, Electron E2E, coverage, repeats, build, and current-platform package smoke pass. This is the only full local regression in M5B.

- [ ] **Step 6: Review the complete M5B diff and update truthful progress**

Inspect: `git diff 2d35012c84ca8bc4b0e208c26db13ffab29125af...HEAD --stat`

Update README, SDD progress, and master plan to say M5B is locally complete only when Step 5 passed. Keep M5 incomplete until M5C-M5E pass and retain the GitHub Actions budget/evidence status without claiming trusted CI.

- [ ] **Step 7: Commit the M5B local candidate**

```bash
git add package.json scripts vitest.m5b-coverage.config.ts tests README.md .superpowers/sdd/progress.md docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md
git commit -m "test: seal M5B local workflow provider gate"
```

- [ ] **Step 8: Merge locally without pushing or starting CI**

Merge the reviewed M5B branch into the local migration branch using the repository's non-interactive Git workflow. Record the resulting local candidate SHA for M5C. Do not push, create a new PR run, re-run the existing PR checks, or dispatch GitHub Actions.

---

## Self-Review Result

- Spec coverage: all design requirements map to Tasks 1-11, including the 29-workflow inventory, Registry exactness, both provider lifecycles, cancellation truthfulness, resource ownership, settings flow, packaging, and Local-first gate.
- Placeholder scan: every task names concrete files, interfaces, failure behavior, commands, and expected red/green outcomes.
- Type consistency: `WorkflowDescriptor`, two-argument `resolveWorkflow`, schema-version-2 endpoints, bundle types, resource/materializer ports, and Registry factory names remain identical across producer and consumer tasks.
- CI policy: no task pushes or starts GitHub Actions; only Task 11 runs the full local M5B regression, and cross-platform CI remains deferred to the unified M5B-M8 candidate.
