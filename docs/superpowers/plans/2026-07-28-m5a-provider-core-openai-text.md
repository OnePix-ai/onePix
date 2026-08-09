# M5A Provider Core + OpenAI-compatible Text Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the first production provider vertical slice: versioned Provider contracts and Registry snapshots, secure credential and HTTP transport boundaries, an OpenAI-compatible Text adapter, deterministic task binding, a flat desktop configuration flow, and complete offline M5A evidence.

**Architecture:** Main owns encrypted provider profiles and a credential MessagePort host; Utility owns immutable Provider Registry snapshots, injected transport, adapters, and task leases. Standard tasks persist and retain one safe snapshot, resolve Text through that lease, and continue to use the same provider/model/defaults across configuration changes and resume.

**Tech Stack:** Node.js 24, pnpm 11 workspaces, TypeScript 7 strict mode, Zod 4.4.3, Undici 7.28.0, json-dup-key-validator 1.0.3, Electron 43.1.0, React 19, Vitest 4, Playwright 1.61, existing atomic persistence and M2-M4 pipeline contracts.

## Global Constraints

- Product-facing identity remains `onePix` / `一素`; npm packages use `@onepix/*`.
- Node is `>=24 <26`; pnpm is `>=11 <12`; TypeScript remains `7.0.2`.
- `pnpm-workspace.yaml` `allowBuilds` remains limited to `electron`, `electron-winstaller`, and `esbuild`.
- Provider adapters may not import Electron, React, PipelineRunner, Agent framework packages, vendor SDKs, or unrestricted filesystem APIs.
- Main owns encrypted credentials. Renderer receives only `credential_configured`; vendor adapters never receive plaintext credential values.
- Production Provider endpoints require an exact configured HTTPS origin. Loopback HTTP is accepted only through an injected test capability; ComfyUI local authority remains separate M5B work.
- Registry construction performs no external I/O. Test Connection is an explicit user command.
- Provider updates prepare a Utility candidate before Main persists, then activate that exact candidate; task starts fail closed until persisted and active snapshot IDs match.
- Every Standard task binds one canonical Provider snapshot before its first provider call; active/resumed tasks never switch to the latest settings.
- Production has no deterministic, alternate-model, or alternate-provider fallback.
- Pull requests contact no paid service. Offline Fixture Server tests cover the complete error matrix.
- `@onepix/provider-adapters` coverage is at least 85% lines and 80% branches.
- Provider setup stays in one Settings page with a flat list, one inline-expanded row, adjacent Test/Save actions, and no nested modal or secondary window.
- M5A completion does not imply M5 completion. M5 remains blocked until M5B-M5E and genuine trusted evidence pass.
- Existing M2, M3, and M4 local gates must not regress. Missing or Actions-budget-blocked trusted evidence is never counted as PASS.
- Follow strict TDD for every runtime change. A task is not complete until its focused tests, typecheck, and diff check pass.

## File Structure

New or focused ownership:

```text
packages/model-ports/src/provider/
  descriptor.ts       provider/model/catalog schemas
  credential.ts       opaque refs, purposes, non-serializable leases
  failure.ts          safe provider failure taxonomy and typed error
  snapshot.ts         safe profile/default/snapshot schemas
  registry.ts         typed Registry snapshot and lease ports

packages/model-ports/src/generation/vision.ts
  provider-neutral Vision Analysis request/result port

packages/provider-adapters/src/core/
  canonical-json.ts   deterministic safe JSON
  snapshot.ts         SHA-256 snapshot creation and validation
  operation.ts        retry/deadline/idempotency executor
  semaphore.ts        fair cancellation-aware concurrency
  registry.ts         immutable Registry and atomic manager

packages/provider-adapters/src/http/
  contracts.ts        bounded typed HTTP request/response
  endpoint-policy.ts  exact-origin and address authorization

packages/provider-adapters/src/node/
  http-transport.ts   Undici transport, proxy, redirect, credential handling

packages/provider-adapters/src/openai-compatible/
  schemas.ts          strict Chat Completions and Models response schemas
  text-adapter.ts     TextGenerationPort and Test Connection implementation
  registration.ts     descriptor/model registration factory

packages/testing/src/provider-fixture/
  server.ts           scripted loopback fixture server
  capability.ts       test-only exact-origin authorization
  index.ts            narrow test exports

packages/persistence/src/provider-snapshot-store.ts
  task-bound safe snapshot atomic persistence

apps/desktop/src/main/
  provider-credential-service.ts
  provider-settings-service.ts
  provider-settings-migration.ts
  provider-credential-bridge-host.ts
  provider-utility-client.ts

apps/desktop/src/utility/provider/
  credential-bridge-client.ts
  host.ts

apps/desktop/src/shared/provider-credential-bridge.ts
  Main/Utility-only MessagePort protocol; never exported to Renderer

apps/desktop/src/renderer/src/features/settings/
  ProviderSettings.tsx

scripts/
  run-m5a-tests.mjs
  run-m5a-coverage.mjs
  run-m5a-canonical.mjs
  run-m5a-repeat.mjs
  m5a-network-guard.mjs
  m5a-audit.mjs
```

---

### Task 1: Provider, Vision, Failure, Credential, And Snapshot Contracts

**Files:**
- Create: `packages/model-ports/src/provider/descriptor.ts`
- Create: `packages/model-ports/src/provider/credential.ts`
- Create: `packages/model-ports/src/provider/failure.ts`
- Create: `packages/model-ports/src/provider/snapshot.ts`
- Create: `packages/model-ports/src/provider/registry.ts`
- Create: `packages/model-ports/src/provider/index.ts`
- Create: `packages/model-ports/src/generation/vision.ts`
- Modify: `packages/model-ports/src/generation/text.ts`
- Modify: `packages/model-ports/src/generation/index.ts`
- Modify: `packages/model-ports/src/index.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`
- Test: `packages/model-ports/test/generation.test.ts`
- Test: `packages/model-ports/test/index.test.ts`

**Interfaces:**
- Consumes: existing `CapabilitySelection`, `AdapterIdentity`, `ResourceRef`, `TaskId`, `StrictJsonRecord`, and strict Text result schemas.
- Produces: `ProviderDescriptor`, `ModelDescriptor`, `SafeProviderProfile`,
  `ProviderProfileDraft`, `ProviderConfigSnapshot`, `CredentialResolverPort`,
  `ProviderFailure`, `ProviderOperationError`, `ProviderRegistrySnapshot`,
  `ProviderRegistryLease`, `VisionAnalysisPort`, and optional
  `TextTokenUsage`.

- [ ] **Step 1: Add failing strict-contract tests**

```ts
it("parses one safe provider snapshot and rejects secrets or unresolved defaults", () => {
  const profile = safeProviderProfileSchema.parse({
    adapter: { id: "openai-compatible", version: "1.0.0" },
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "Text",
    enabled: true,
    limits: {
      concurrency: 2,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000,
      max_attempts: 3,
      retry_base_delay_ms: 250,
      retry_max_delay_ms: 5_000,
      total_timeout_ms: 60_000,
    },
    models: [TEXT_MODEL],
    origin: "https://provider.example",
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "openai-compatible",
    proxy: null,
  });
  expect(providerConfigSnapshotBodySchema.parse({
    defaults: {
      text: { model_id: TEXT_MODEL.model_id, provider_id: profile.provider_id },
    },
    profiles: [profile],
    revision: 1,
    schema_version: 1,
  }).profiles).toHaveLength(1);
  expect(() => safeProviderProfileSchema.parse({
    ...profile,
    api_key: "must-not-cross",
  })).toThrow();
});

it("defines bounded Vision requests and strict shared token usage", () => {
  expect(visionAnalysisRequestSchema.parse({
    correlation_id: "correlation_01j00000000000000000000000",
    inputs: [{ kind: "image", resource: RESOURCE }],
    max_output_tokens: 1024,
    prompt: "Describe the subject.",
    response_format: "json",
    selection: { model_id: "qwen-vl", provider_id: "dashscope" },
    task_id: "task_01j00000000000000000000000",
    temperature: 0,
  }).inputs).toHaveLength(1);
  expect(() => textTokenUsageSchema.parse({
    input_tokens: 4,
    output_tokens: 3,
    total_tokens: 8,
  })).toThrow();
});
```

- [ ] **Step 2: Run the focused tests and confirm RED**

Run:

```bash
pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/model-ports/test/generation.test.ts packages/model-ports/test/index.test.ts
```

Expected: FAIL because the provider and Vision modules and exports do not exist.

- [ ] **Step 3: Implement strict schemas and interfaces**

Use these exact public shapes:

```ts
export const providerCapabilitySchema = z.enum([
  "text", "vision", "image", "video", "speech", "workflow",
]);
export const modelModalitySchema = z.enum([
  "text", "image", "video", "audio", "json",
]);
export const credentialRefSchema = z.string()
  .regex(/^credential_[a-z0-9]{26}$/u);
export const providerSnapshotIdSchema = z.string()
  .regex(/^provider_snapshot_[a-f0-9]{64}$/u);
export const providerProfileIdSchema = z.string()
  .regex(/^provider_profile_[a-z0-9]{26}$/u);

export type ProviderProfileId = z.infer<typeof providerProfileIdSchema>;
export type ProviderSnapshotId = z.infer<typeof providerSnapshotIdSchema>;

export interface ProviderExecutionLimits {
  readonly concurrency: number;
  readonly connect_timeout_ms: number;
  readonly first_byte_timeout_ms: number;
  readonly idle_timeout_ms: number;
  readonly max_attempts: number;
  readonly retry_base_delay_ms: number;
  readonly retry_max_delay_ms: number;
  readonly total_timeout_ms: number;
}

export interface SafeProviderProxy {
  readonly origin: string;
}

export interface SafeProviderProfile {
  readonly adapter: AdapterIdentity;
  readonly credential_ref?: CredentialRef;
  readonly display_name: string;
  readonly enabled: boolean;
  readonly limits: ProviderExecutionLimits;
  readonly models: readonly ModelDescriptor[];
  readonly origin: string;
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
  readonly proxy: SafeProviderProxy | null;
}

export interface CredentialLease {
  use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T>;
}

export interface CredentialPurpose {
  readonly authorization: "bearer";
  readonly kind: "provider-http";
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

export interface CredentialResolverPort {
  resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}

export interface ProviderRegistrySnapshot {
  readonly catalog: readonly ModelDescriptor[];
  readonly defaults: ProviderCapabilityDefaults;
  readonly snapshot: ProviderConfigSnapshot;
  readonly snapshot_id: ProviderSnapshotId;
  resolveText(selection: CapabilitySelection): TextGenerationPort;
  resolveVision(selection: CapabilitySelection): VisionAnalysisPort;
  resolveImage(selection: CapabilitySelection): ImageGenerationPort;
  resolveVideo(selection: CapabilitySelection): VideoGenerationPort;
  resolveSpeech(selection: CapabilitySelection): SpeechSynthesisPort;
  resolveWorkflow(selection: CapabilitySelection): WorkflowExecutionPort;
  retain(): ProviderRegistryLease;
}

export interface ProviderRegistryLease extends ProviderRegistrySnapshot {
  release(): void;
}
```

Implement `ProviderFailureCode` and phases exactly as the approved design.
`ProviderOperationError` stores one frozen parsed `ProviderFailure`, uses the
fixed message `"Provider operation failed"`, and never copies an unknown cause.

Implement `ProviderConfigSnapshotBody` as
`{ schema_version: 1, revision, defaults, profiles }`; the full snapshot adds
`snapshot_id`. Refine every default so it resolves to one enabled model with
the requested capability.

Export `ProviderProfileDraft` from
`safeProviderProfileSchema.omit({ profile_id: true }).extend({
profile_id: providerProfileIdSchema.optional() })`. A missing ID requests one
from Main's injected generator; an existing ID updates only that exact profile.
`credential_ref` is optional only while a profile is disabled. Enabling,
testing, or selecting a profile as a default requires a configured reference.

Implement `TextTokenUsage` as non-negative safe integers with
`total_tokens === input_tokens + output_tokens`. Add optional `usage` to both
Text result variants.

Implement Vision request limits from the design and result variants matching
Text result semantics.

- [ ] **Step 4: Export contracts without widening package boundaries**

`packages/model-ports/src/provider/index.ts` exports only public schemas/types.
`packages/model-ports/src/index.ts` adds:

```ts
export * from "./provider/index.js";
```

`generation/index.ts` exports Vision and token usage. Keep
`modelPortsPackageVersion = 1`.

- [ ] **Step 5: Run GREEN checks**

Run:

```bash
pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/model-ports/test/generation.test.ts packages/model-ports/test/index.test.ts
pnpm typecheck
git diff --check
```

Expected: all focused tests pass; TypeScript and diff checks are clean.

- [ ] **Step 6: Commit**

```bash
git add packages/model-ports
git commit -m "feat: define M5 provider contracts"
```

---

### Task 2: Provider Adapter Package And Canonical Snapshot Identity

**Files:**
- Create: `packages/provider-adapters/package.json`
- Create: `packages/provider-adapters/src/core/canonical-json.ts`
- Create: `packages/provider-adapters/src/core/snapshot.ts`
- Create: `packages/provider-adapters/src/core/index.ts`
- Create: `packages/provider-adapters/src/json-dup-key-validator.d.ts`
- Create: `packages/provider-adapters/src/index.ts`
- Create: `packages/provider-adapters/src/node/index.ts`
- Create: `packages/provider-adapters/test/snapshot.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Test: `tests/contract/m5a-boundaries.contract.test.ts`

**Interfaces:**
- Consumes: `ProviderConfigSnapshotBody` and `providerConfigSnapshotSchema` from Task 1.
- Produces: `canonicalProviderJson(value)`, `createProviderConfigSnapshot(body)`, and the `@onepix/provider-adapters` workspace package.

- [ ] **Step 1: Add RED snapshot and boundary tests**

```ts
it("derives the full snapshot id from canonical safe content", () => {
  const first = createProviderConfigSnapshot(BODY);
  const second = createProviderConfigSnapshot({
    profiles: [...BODY.profiles],
    defaults: { ...BODY.defaults },
    revision: BODY.revision,
    schema_version: 1,
  });
  expect(first).toEqual(second);
  expect(first.snapshot_id).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
});

it("keeps provider adapters free of forbidden imports and direct global fetch", async () => {
  const source = await readProviderAdapterSources();
  expect(source).not.toMatch(
    /from\s+["'](?:electron|react|@onepix\/agent-contracts|openai|dashscope-sdk)["']/u,
  );
  expect(source).not.toMatch(/\bglobalThis\.fetch\b|\bfetch\s*\(/u);
});
```

- [ ] **Step 2: Run and confirm RED**

Run:

```bash
pnpm vitest run packages/provider-adapters/test/snapshot.test.ts tests/contract/m5a-boundaries.contract.test.ts
```

Expected: FAIL because the workspace package and test paths do not exist.

- [ ] **Step 3: Scaffold the package with exact dependencies**

`packages/provider-adapters/package.json`:

```json
{
  "name": "@onepix/provider-adapters",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./node": "./src/node/index.ts"
  },
  "dependencies": {
    "@onepix/application": "workspace:*",
    "@onepix/domain": "workspace:*",
    "@onepix/model-ports": "workspace:*",
    "@onepix/resources": "workspace:*",
    "json-dup-key-validator": "1.0.3",
    "undici": "7.28.0",
    "zod": "4.4.3"
  }
}
```

Add `@onepix/provider-adapters: "workspace:*"` to root devDependencies and run:

```bash
pnpm install --lockfile-only
```

Expected: lockfile records the new workspace importer; `allowBuilds` is
unchanged.

- [ ] **Step 4: Implement canonical JSON and SHA-256 identity**

```ts
export function createProviderConfigSnapshot(
  value: ProviderConfigSnapshotBody,
): ProviderConfigSnapshot {
  const body = providerConfigSnapshotBodySchema.parse(value);
  const digest = createHash("sha256")
    .update(canonicalProviderJson(body), "utf8")
    .digest("hex");
  return Object.freeze(providerConfigSnapshotSchema.parse({
    ...body,
    snapshot_id: `provider_snapshot_${digest}`,
  }));
}
```

`canonicalProviderJson` accepts only null, booleans, finite numbers, strings,
arrays, and plain records; it sorts record keys, preserves array order, rejects
cycles/prototypes/undefined, and emits UTF-8 JSON without whitespace.

- [ ] **Step 5: Run GREEN checks**

```bash
pnpm vitest run packages/provider-adapters/test/snapshot.test.ts tests/contract/m5a-boundaries.contract.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-lock.yaml packages/provider-adapters tests/contract/m5a-boundaries.contract.test.ts
git commit -m "feat: add provider adapter foundation"
```

---

### Task 3: Safe Provider Failures And Idempotency-aware Retry

**Files:**
- Create: `packages/provider-adapters/src/core/failure.ts`
- Create: `packages/provider-adapters/src/core/operation.ts`
- Modify: `packages/provider-adapters/src/core/index.ts`
- Test: `packages/provider-adapters/test/failure.test.ts`
- Test: `packages/provider-adapters/test/operation.test.ts`

**Interfaces:**
- Consumes: `ProviderFailure`, `ProviderFailureCode`, `ProviderOperationError`, and existing generation diagnostic sanitizer.
- Produces: `createProviderFailure(input)`, `normalizeProviderThrown(value, context)`, and `executeProviderOperation(request)`.

- [ ] **Step 1: Add RED failure and retry tests**

Cover every approved code and these exact retry cases:

```ts
it("does not retry an ambiguous non-idempotent submit", async () => {
  const run = vi.fn().mockRejectedValue(providerError("SUBMISSION_UNKNOWN", true));
  await expect(executeProviderOperation({
    clock,
    operation: run,
    policy: POLICY,
    semantics: "non-idempotent-submit",
    signal: new AbortController().signal,
    sleeper,
  })).rejects.toMatchObject({
    failure: { code: "SUBMISSION_UNKNOWN", retryable: false },
  });
  expect(run).toHaveBeenCalledTimes(1);
});

it("caps Retry-After by the remaining deadline", async () => {
  const run = vi.fn()
    .mockRejectedValueOnce(providerError("RATE_LIMITED", true, 60_000))
    .mockResolvedValue("ok");
  await expect(executeProviderOperation({
    clock,
    operation: run,
    policy: { ...POLICY, deadline_at_ms: 1_500 },
    semantics: "read",
    signal: new AbortController().signal,
    sleeper,
  })).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });
  expect(sleeper.sleep).not.toHaveBeenCalled();
});
```

Also assert unknown thrown objects containing credentials, paths, URLs, and raw
bodies become one generic `UPSTREAM_UNAVAILABLE` record with none of those
values.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/failure.test.ts packages/provider-adapters/test/operation.test.ts
```

- [ ] **Step 3: Implement safe failure creation**

`createProviderFailure` parses through `providerFailureSchema`, routes `detail`
through `redactGenerationDetail`, and fixes retryability:

```ts
const neverRetry = new Set<ProviderFailureCode>([
  "CONFIG_INVALID",
  "CAPABILITY_UNAVAILABLE",
  "AUTHENTICATION_FAILED",
  "PERMISSION_DENIED",
  "QUOTA_EXCEEDED",
  "SUBMISSION_UNKNOWN",
  "OUTPUT_INVALID",
  "CANCELLED",
]);
```

Unknown thrown values are not stringified. They map to detail
`"Provider operation failed"`.

- [ ] **Step 4: Implement the operation executor**

```ts
export type ProviderOperationSemantics =
  | "read"
  | "idempotent-submit"
  | "non-idempotent-submit";

export interface ProviderOperationRequest<T> {
  readonly clock: { now(): number };
  readonly operation: (attempt: number) => Promise<T>;
  readonly policy: ProviderRetryPolicy;
  readonly semantics: ProviderOperationSemantics;
  readonly signal: AbortSignal;
  readonly sleeper: {
    sleep(delayMs: number, signal: AbortSignal): Promise<void>;
  };
}

export interface ProviderRetryPolicy {
  readonly deadline_at_ms: number;
  readonly initial_delay_ms: number;
  readonly max_attempts: number;
  readonly max_delay_ms: number;
}
```

Attempts are 1-based. Retry only safe retryable failures, never exceed
`max_attempts`, clamp exponential delay to `max_delay_ms`, honor valid
`retry_after_ms`, and check cancellation/deadline before operation and sleep.
Only `idempotent-submit` may retry submission.

- [ ] **Step 5: Run GREEN checks**

```bash
pnpm vitest run packages/provider-adapters/test/failure.test.ts packages/provider-adapters/test/operation.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 6: Commit**

```bash
git add packages/provider-adapters/src/core packages/provider-adapters/test
git commit -m "feat: add provider retry and failure policy"
```

---

### Task 4: Fair Cancellation-aware Provider Concurrency

**Files:**
- Create: `packages/provider-adapters/src/core/semaphore.ts`
- Modify: `packages/provider-adapters/src/core/index.ts`
- Test: `packages/provider-adapters/test/semaphore.test.ts`

**Interfaces:**
- Consumes: Provider operation clocks/signals.
- Produces: `FairProviderSemaphore` and `ProviderConcurrencyRegistry.run(key, limit, request)`.

- [ ] **Step 1: Add RED concurrency tests**

```ts
it("starts waiters FIFO and releases permits after rejection", async () => {
  const semaphore = new FairProviderSemaphore(2, clock);
  const order: number[] = [];
  const jobs = [0, 1, 2, 3].map((index) =>
    semaphore.run({ deadline_at_ms: 10_000, signal }, async () => {
      order.push(index);
      if (index === 1) throw new Error("fixed failure");
      await gates[index].promise;
      return index;
    }),
  );
  await settle();
  expect(order).toEqual([0, 1, 2]);
  gates[0].resolve();
  await settle();
  expect(order).toEqual([0, 1, 2, 3]);
  await Promise.allSettled(jobs);
  expect(semaphore.active).toBe(0);
  expect(semaphore.queued).toBe(0);
});
```

Add cancellation-before-queue, cancellation-while-queued, deadline-while-
queued, callback throw, double settlement, and limit mismatch tests.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/semaphore.test.ts
```

- [ ] **Step 3: Implement FIFO permit ownership**

The release callback is idempotent and private to one acquisition. Abort
listeners and deadline timers are removed on every settlement. The concurrency
registry keys semaphores by `${snapshot_id}:${provider_id}:${capability}` and
rejects an attempt to reuse a key with a different limit.

```ts
export interface ProviderPermitRequest {
  readonly deadline_at_ms: number;
  readonly signal: AbortSignal;
}

export class ProviderConcurrencyRegistry {
  run<T>(
    key: `${ProviderSnapshotId}:${string}:${ProviderCapability}`,
    limit: number,
    request: ProviderPermitRequest,
    operation: () => Promise<T>,
  ): Promise<T>;
}
```

- [ ] **Step 4: Run GREEN checks**

```bash
pnpm vitest run packages/provider-adapters/test/semaphore.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/core packages/provider-adapters/test/semaphore.test.ts
git commit -m "feat: bound provider concurrency"
```

---

### Task 5: Exact-origin HTTP Transport, Proxy, And Credential Lease

**Files:**
- Create: `packages/provider-adapters/src/http/contracts.ts`
- Create: `packages/provider-adapters/src/http/endpoint-policy.ts`
- Create: `packages/provider-adapters/src/http/index.ts`
- Create: `packages/provider-adapters/src/node/http-transport.ts`
- Modify: `packages/provider-adapters/src/node/index.ts`
- Test: `packages/provider-adapters/test/endpoint-policy.test.ts`
- Test: `packages/provider-adapters/test/http-transport.test.ts`

**Interfaces:**
- Consumes: `CredentialResolverPort`, retry/concurrency primitives, `classifyDownloadTarget`, Undici `request`, `Agent`, `Client`, and `ProxyAgent`.
- Produces: `ProviderHttpTransport.request(input, signal)`,
  `ProviderEndpointPolicy.authorize(origin, signal): Promise<AuthorizedOrigin>`,
  and bounded `ProviderHttpResponse`.

- [ ] **Step 1: Add RED endpoint and transport tests**

Required endpoint cases:

```ts
it.each([
  "http://provider.example",
  "https://user:pass@provider.example",
  "https://provider.example/path",
  "https://127.0.0.1",
  "https://10.0.0.1",
  "https://[::1]",
])("rejects unsafe production origin %s", async (origin) => {
  await expect(policy.authorize(origin, signal)).rejects.toMatchObject({
    failure: { code: "CONFIG_INVALID" },
  });
});
```

Required transport cases: exact path/method, no caller Authorization header,
body/header/response byte bounds, connect/first-byte/idle/total timeout,
cancellation, no HTTPS downgrade, redirect count, no environment proxy,
explicit HTTPS proxy selection, private/proxy-rebinding rejection, provider credential lease,
lease release on every result, DNS answer changes between authorization and
connect, and sanitized Undici failures.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/endpoint-policy.test.ts packages/provider-adapters/test/http-transport.test.ts
```

- [ ] **Step 3: Define the bounded transport contract**

```ts
export interface ProviderHttpRequest {
  readonly authorization?: {
    readonly credential_ref: CredentialRef;
    readonly purpose: CredentialPurpose;
    readonly scheme: "bearer";
  };
  readonly body?: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly limits: ProviderHttpLimits;
  readonly method: "GET" | "POST";
  readonly operation: ProviderOperationSemantics;
  readonly origin: string;
  readonly path: string;
  readonly proxy: SafeProviderProxy | null;
}

export type ProviderHttpLimits = Pick<
  ProviderExecutionLimits,
  | "connect_timeout_ms"
  | "first_byte_timeout_ms"
  | "idle_timeout_ms"
  | "total_timeout_ms"
>;

export interface ProviderHttpResponse {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
}

export interface AuthorizedOrigin {
  readonly addresses: readonly {
    readonly address: string;
    readonly family: 4 | 6;
  }[];
  readonly origin: string;
}
```

Reject paths not matching `^/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$`, fragments,
absolute URLs, CR/LF headers, caller Authorization/Cookie headers, request body
over 1 MiB, response over 8 MiB, and more than three redirects.

- [ ] **Step 4: Implement endpoint policy**

Normalize the origin with `new URL`, require an empty path/query/hash and
`https:` in production, resolve all addresses through an injected lookup, and
reject if any answer is loopback, private, link-local, multicast, documentation,
unspecified, or malformed. Return a frozen normalized origin plus the complete
validated address set. Apply the same production rule to `SafeProviderProxy`
origins. A test-only injected grant may authorize one exact
`http://127.0.0.1:${server.port}` origin supplied by the loopback fixture and
cannot authorize a proxy.

```ts
const answers = await lookup(url.hostname, { all: true });
const addresses = answers.map(parseAndAuthorizeAddress);
return Object.freeze({
  addresses: Object.freeze(addresses),
  origin: url.origin,
});
```

- [ ] **Step 5: Implement Undici transport**

Use `undici.request`, a per-origin `Agent`, and a `ProxyAgent` only when the
snapshot contains a validated proxy. Force Undici `maxRedirections: 0` and run
a manual loop capped by `MAX_PROVIDER_REDIRECTS = 3`. A redirect is accepted
only for 307/308, the same exact configured origin, and the same authorized
operation path; re-run endpoint authorization and rebuild the pinned dispatcher
on every hop. The Agent connector uses a custom lookup that can return only the
`AuthorizedOrigin.addresses` from that authorization, preventing a second DNS
lookup from rebinding to a private address. Resolve credentials inside
`lease.use`, construct the bearer header only for the request call, and never
store it in metadata. For a proxy, authorize and pin the proxy origin
separately and create the `ProxyAgent` with a `clientFactory` whose `Client`
uses that pinned lookup; never read proxy environment variables. Consume bodies
with an explicit byte counter and abort when the limit is exceeded.

```ts
const authorized = await endpointPolicy.authorize(input.origin, signal);
const dispatcher = dispatcherFor(authorized, input.proxy);
return authorization === undefined
  ? sendBounded(input, dispatcher, signal)
  : credentialResolver.resolve(
      authorization.credential_ref,
      authorization.purpose,
      signal,
    ).then((lease) => lease.use((secret) =>
      sendBounded(withBearer(input, secret), dispatcher, signal)));
```

- [ ] **Step 6: Run GREEN checks**

```bash
pnpm vitest run packages/provider-adapters/test/endpoint-policy.test.ts packages/provider-adapters/test/http-transport.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 7: Commit**

```bash
git add packages/provider-adapters/src/http packages/provider-adapters/src/node packages/provider-adapters/test
git commit -m "feat: add secure provider HTTP transport"
```

---

### Task 6: Immutable Provider Registry And Atomic Manager

**Files:**
- Create: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/provider-adapters/src/core/index.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`

**Interfaces:**
- Consumes: Provider snapshot contracts, concrete adapter registrations, concurrency registry, and typed capability ports.
- Produces: `ProviderAdapterRegistration`,
  `ImmutableProviderRegistrySnapshot implements ProviderRegistrySnapshot`, and
  `ProviderRegistryManager`.

- [ ] **Step 1: Add RED Registry tests**

```ts
it("pins old leases while swapping new tasks to the candidate snapshot", () => {
  const manager = new ProviderRegistryManager(build(SNAPSHOT_A));
  const oldLease = manager.retainCurrent();
  manager.activate(build(SNAPSHOT_B));
  const newLease = manager.retainCurrent();
  expect(oldLease.snapshot_id).toBe(SNAPSHOT_A.snapshot_id);
  expect(newLease.snapshot_id).toBe(SNAPSHOT_B.snapshot_id);
  oldLease.release();
  expect(disposeA).toHaveBeenCalledTimes(1);
  newLease.release();
});
```

Also test duplicate provider/model rejection, invalid defaults, disabled
profiles, unverified model defaults, deterministic catalog sorting,
capability mismatch, model mismatch, double release, failed candidate build
preserving current, restoring an old safe snapshot, and all non-Text resolvers
returning typed `CAPABILITY_UNAVAILABLE`.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/registry.test.ts
```

- [ ] **Step 3: Implement adapter registration**

```ts
export interface ProviderAdapterRegistration {
  readonly descriptor: ProviderDescriptor;
  readonly models: readonly ModelDescriptor[];
  createText?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): TextGenerationPort;
  dispose(): void;
}

export interface ProviderAdapterContext {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly snapshot_id: ProviderSnapshotId;
}
```

Registry construction is synchronous and local. Freeze descriptors, catalog,
defaults, and registration maps. `resolveText` requires exact provider/model
identity, enabled profile, `text` capability, verified descriptor, and matching
adapter identity.

- [ ] **Step 4: Implement leases and atomic activation**

`retainCurrent()` increments one snapshot count. `activate(candidate)` marks the
previous snapshot retired and disposes it only when its count reaches zero.
`release()` is idempotent. Candidate build errors occur before activation.

```ts
activate(candidate: ImmutableProviderRegistrySnapshot): void {
  const previous = this.#current;
  this.#current = candidate;
  previous.retire();
}

retainCurrent(): ProviderRegistryLease {
  return this.#current.retain();
}
```

- [ ] **Step 5: Run GREEN checks**

```bash
pnpm vitest run packages/provider-adapters/test/registry.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 6: Commit**

```bash
git add packages/provider-adapters/src/core packages/provider-adapters/test/registry.test.ts
git commit -m "feat: add immutable provider registry"
```

---

### Task 7: Task-bound Provider Snapshot Persistence

**Files:**
- Create: `packages/persistence/src/provider-snapshot-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Modify: `packages/persistence/package.json`
- Test: `packages/persistence/test/provider-snapshot-store.test.ts`

**Interfaces:**
- Consumes: existing guarded atomic JSON helpers, `TaskId`, and `ProviderConfigSnapshot`.
- Produces: `FsProviderSnapshotStore.saveForTask`, `loadForTask`, and `removeForTask`.

- [ ] **Step 1: Add RED persistence tests**

```ts
it("round-trips only a digest-valid safe snapshot under the owned task", async () => {
  const store = new FsProviderSnapshotStore(root);
  await store.saveForTask(TASK_ID, SNAPSHOT);
  await expect(store.loadForTask(TASK_ID)).resolves.toEqual(SNAPSHOT);
  expect(await readFile(join(root, TASK_ID, "provider-snapshot.json"), "utf8"))
    .not.toMatch(/api.?key|authorization|provider-secret/iu);
});
```

Add tests for missing task, task ID traversal, malformed UTF-8/JSON, wrong
snapshot digest, unknown key, symlink/hard-link replacement, concurrent
save/remove serialization, interrupted task retention, and idempotent removal.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run packages/persistence/test/provider-snapshot-store.test.ts
```

- [ ] **Step 3: Add the model-ports dependency**

`packages/persistence/package.json` adds:

```json
"@onepix/model-ports": "workspace:*"
```

Run `pnpm install --lockfile-only`.

- [ ] **Step 4: Implement the store**

Use the existing `validateTasksRoot`, task lock, directory guard,
`writeAtomicJson`, and bounded `readAtomicJson`. Recompute
`createProviderConfigSnapshot` identity without making Persistence depend on
provider-adapters: inject a `ProviderSnapshotVerifier` into the constructor.

```ts
export interface ProviderSnapshotVerifier {
  verify(value: unknown): ProviderConfigSnapshot;
}
```

Production passes the provider-core verifier; tests pass the same function.

- [ ] **Step 5: Run GREEN checks**

```bash
pnpm vitest run packages/persistence/test/provider-snapshot-store.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 6: Commit**

```bash
git add packages/persistence pnpm-lock.yaml
git commit -m "feat: persist task provider snapshots"
```

---

### Task 8: Versioned Provider Settings, Credentials, And Legacy Migration

**Files:**
- Create: `apps/desktop/src/main/provider-credential-service.ts`
- Create: `apps/desktop/src/main/provider-settings-service.ts`
- Create: `apps/desktop/src/main/provider-settings-migration.ts`
- Modify: `apps/desktop/src/main/settings-service.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Test: `apps/desktop/test/provider-credential-service.test.ts`
- Test: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `apps/desktop/test/provider-settings-migration.test.ts`
- Modify: `apps/desktop/test/settings-service.test.ts`

**Interfaces:**
- Consumes: existing `CredentialService`, atomic file adapter, safe profile/snapshot contracts, injected ID generator, and snapshot creator.
- Produces: `PersistentProviderCredentialService`, `PersistentProviderSettingsService.prepareUpsert`, `commitPrepared`, `discardPrepared`, and `migrateLegacyProviderSettings`.

- [ ] **Step 1: Add RED credential bundle tests**

```ts
it("creates immutable refs and resolves copied bytes without echoing secrets", async () => {
  const service = createProviderCredentialService();
  const first = await service.set(PROFILE_ID, "openai-compatible", "first-secret");
  const second = await service.set(PROFILE_ID, "openai-compatible", "second-secret");
  expect(first).not.toBe(second);
  const bytes = await service.resolve(first, PURPOSE);
  expect(new TextDecoder().decode(bytes)).toBe("first-secret");
  bytes.fill(0);
  expect(await service.configured(second)).toBe(true);
  expect(JSON.stringify(await service.summary())).not.toContain("secret");
});
```

Test unavailable encryption, corrupt bundle, duplicate generated ref, invalid
provider, size 0/65537, concurrent writes, retained old refs, unknown ref, and
sanitized failures.

- [ ] **Step 2: Add RED settings and migration tests**

Assert credential-first/profile-last update ordering, monotonic revision,
canonical snapshot, exact HTTPS origin, model/default validation, prepared
candidate remaining unpersisted until `commitPrepared`, discard preserving the
current snapshot, failed write preserving the current snapshot, proxy without
userinfo, and no secret in `providers.json`.

For a clean install, assert one disabled OpenAI-compatible starter profile is
created with an injected profile ID, no credential reference, no defaults, and
no network access.

Migration fixture:

```ts
await legacySettings.update({
  api_key: "legacy-secret",
  provider_url: "https://legacy.example",
  theme: "dark",
});
const result = await migrateLegacyProviderSettings(dependencies);
expect(result).toMatchObject({ migrated: true });
expect((await providers.list())[0]).toMatchObject({
  enabled: false,
  origin: "https://legacy.example",
  provider_id: "openai-compatible",
});
expect(await ordinarySettings.get()).toEqual({ theme: "dark" });
expect(await legacyCredentials.load()).toBe("{}");
```

- [ ] **Step 3: Run and confirm RED**

```bash
pnpm vitest run apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/settings-service.test.ts
```

- [ ] **Step 4: Implement versioned credential storage**

Encrypted plaintext is one strict JSON bundle:

```ts
interface ProviderCredentialBundleV1 {
  readonly records: Readonly<Record<CredentialRef, {
    readonly profile_id: ProviderProfileId;
    readonly provider_id: string;
    readonly secret: string;
  }>>;
  readonly schema_version: 1;
}
```

`set` creates a fresh injected opaque ID, validates before encryption, serializes
writes, binds the record to exact profile/provider identity, and never returns
secret content. `resolve` requires the same identity in `CredentialPurpose` and
returns a fresh byte copy. M5A exposes no delete command; old refs remain
available for interrupted-task resume.

- [ ] **Step 5: Implement safe Provider settings**

Store `ProviderConfigSnapshotBody` in `providers.json`; call
`createProviderConfigSnapshot` on read and update. `prepareUpsert` validates a
credential reference and returns an opaque in-memory candidate without writing
or publishing it. `commitPrepared` atomically writes that candidate safe file
and only then publishes the new in-memory snapshot; `discardPrepared` forgets
it. Unknown, reused, or superseded prepared IDs fail with `CONFIG_INVALID`. A
failed or discarded candidate does not alter the current snapshot.

```ts
export interface PreparedProviderSettingsUpdate {
  readonly prepared_settings_id: string;
  readonly profile: SafeProviderProfile;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface PersistentProviderSettingsService {
  current(): ProviderConfigSnapshot;
  prepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate>;
  commitPrepared(
    prepared_settings_id: string,
  ): Promise<PreparedProviderSettingsUpdate>;
  discardPrepared(prepared_settings_id: string): void;
}
```

Serialize preparation/commit/discard as one update lane and retain only one
bounded candidate. `commitPrepared` accepts the current candidate exactly once.
On first read with no Provider file, atomically create the disabled starter
profile locally; do not assign `defaults.text` until the user saves an enabled,
verified Text model.

- [ ] **Step 6: Separate generic Settings and migrate legacy values**

Refactor `PersistentSettingsService` to ordinary settings only and reject/drop
all sensitive keys. Run migration once during Main startup before registering
IPC. Commit the provider profile and new encrypted bundle before removing
`provider_url` from ordinary settings and overwriting the legacy encrypted blob
with `{}`. Re-running migration is idempotent.

```ts
const migrated = await migrateLegacyProviderSettings({
  credentials,
  legacyCredentials,
  ordinarySettings,
  providers,
});
await startProviderUtility(migrated.snapshot);
registerIpcHandlers();
```

- [ ] **Step 7: Run GREEN checks**

```bash
pnpm vitest run apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/settings-service.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/src/main apps/desktop/test
git commit -m "feat: persist provider profiles and credentials"
```

---

### Task 9: Scripted Provider Fixture Server

**Files:**
- Create: `packages/testing/package.json`
- Create: `packages/testing/src/provider-fixture/capability.ts`
- Create: `packages/testing/src/provider-fixture/server.ts`
- Create: `packages/testing/src/provider-fixture/index.ts`
- Create: `packages/testing/src/index.ts`
- Create: `packages/testing/test/provider-fixture.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: Node `http`, strict fixture scripts, and endpoint policy test grants.
- Produces: `startProviderFixtureServer(script)`, `ProviderFixtureServer`, and `createFixtureEndpointPolicy(origin)`.

- [ ] **Step 1: Add RED fixture lifecycle tests**

```ts
it("scripts ordered responses and records only sanitized request metadata", async () => {
  const server = await startProviderFixtureServer({
    routes: [{
      method: "POST",
      path: "/v1/chat/completions",
      responses: [{ json: SUCCESS, status: 200 }],
    }],
  });
  try {
    const response = await request(`${server.origin}/v1/chat/completions`, {
      body: JSON.stringify({ prompt: "private prompt" }),
      headers: { authorization: "Bearer fixture-secret" },
      method: "POST",
    });
    expect(response.statusCode).toBe(200);
    expect(server.requests()).toEqual([{
      authorization_configured: true,
      body_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      body_size: expect.any(Number),
      method: "POST",
      path: "/v1/chat/completions",
    }]);
    expect(JSON.stringify(server.requests())).not.toMatch(/fixture-secret|private prompt/u);
  } finally {
    await server.close();
  }
});
```

Add tests for ephemeral loopback only, close-before-headers, delayed headers,
chunk delay, partial close, stalled body, malformed raw body, exact route
counts, unexpected route failure, and idempotent close.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run packages/testing/test/provider-fixture.test.ts
```

- [ ] **Step 3: Scaffold the test-only package**

`@onepix/testing` exports only fixture helpers and has `zod: 4.4.3`. Add it to
root devDependencies, never to `apps/desktop` dependencies. Run
`pnpm install --lockfile-only`.

```json
{
  "name": "@onepix/testing",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./provider-fixture": "./src/provider-fixture/index.ts"
  },
  "dependencies": {
    "zod": "4.4.3"
  }
}
```

- [ ] **Step 4: Implement scripted responses**

Bind explicitly to `127.0.0.1` port `0`; reject any non-loopback result. Script
responses support:

```ts
type ProviderFixtureResponse =
  | { readonly status: number; readonly json: unknown; readonly headers?: Record<string, string> }
  | { readonly status: number; readonly raw: Uint8Array; readonly headers?: Record<string, string> }
  | { readonly close_before_headers: true }
  | { readonly status: number; readonly chunks: readonly FixtureChunk[] };
```

`FixtureChunk` has bytes, delay_ms, and optional close_after. Record only method,
path, safe content headers, authorization presence, byte size, and SHA-256.

- [ ] **Step 5: Run GREEN checks**

```bash
pnpm vitest run packages/testing/test/provider-fixture.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 6: Commit**

```bash
git add packages/testing package.json pnpm-lock.yaml
git commit -m "test: add provider fixture server"
```

---

### Task 10: OpenAI-compatible Models Probe And Text Adapter

**Files:**
- Create: `packages/provider-adapters/src/openai-compatible/schemas.ts`
- Create: `packages/provider-adapters/src/openai-compatible/text-adapter.ts`
- Create: `packages/provider-adapters/src/openai-compatible/registration.ts`
- Create: `packages/provider-adapters/src/openai-compatible/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Test: `packages/provider-adapters/test/openai-compatible-text.test.ts`
- Test: `tests/contract/provider-http.contract.test.ts`

**Interfaces:**
- Consumes: Text contracts, safe profiles/models, HTTP transport, operation executor, Fixture Server.
- Produces: `parseBoundedProviderJson(body)`,
  `OpenAiCompatibleTextAdapter`,
  `createOpenAiCompatibleRegistration(profile, dependencies)`, and
  `testConnection(signal)`.

- [ ] **Step 1: Add RED success mapping tests**

```ts
it("maps one exact non-streaming Chat Completions request", async () => {
  const result = await adapter.generate(TEXT_REQUEST, signal);
  expect(result).toEqual({
    adapter: { id: "openai-compatible", version: "1.0.0" },
    diagnostics: [],
    response: "Quiet city",
    response_format: "text",
    usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
  });
  expect(fixture.requests()).toContainEqual(expect.objectContaining({
    method: "POST",
    path: "/v1/chat/completions",
  }));
  expect(capturedBody()).toEqual({
    max_tokens: TEXT_REQUEST.max_output_tokens,
    messages: [{ content: TEXT_REQUEST.prompt, role: "user" }],
    model: TEXT_REQUEST.selection.model_id,
    n: 1,
    stream: false,
    temperature: TEXT_REQUEST.temperature,
  });
});
```

Add JSON-object mapping with `response_format: { type: "json_object" }`,
Models probe, model absent, JSON support absent, and optional usage.

- [ ] **Step 2: Add the complete RED error matrix**

Use Fixture Server cases for 401, 403, 429 valid/invalid/oversized
Retry-After, 500/502/503/504, close, partial/stalled/oversized body, malformed
JSON, duplicate sensitive keys, zero/multiple choices, tool-call-only,
refusal-only, truncated JSON, JSON string, non-finite/negative/mismatched usage,
cancellation during request/backoff, timeout, redirect downgrade, and upstream
body containing a key/path/signed URL.

```ts
it.each([
  [401, "AUTHENTICATION_FAILED", false],
  [403, "PERMISSION_DENIED", false],
  [429, "RATE_LIMITED", true],
  [500, "UPSTREAM_UNAVAILABLE", true],
  [502, "UPSTREAM_UNAVAILABLE", true],
  [503, "UPSTREAM_UNAVAILABLE", true],
  [504, "UPSTREAM_UNAVAILABLE", true],
])("maps HTTP %i to %s", async (status, code, retryable) => {
  fixture.enqueue({ json: { error: "fixture" }, status });
  await expect(adapter.generate(TEXT_REQUEST, signal)).rejects.toMatchObject({
    failure: { code, retryable },
  });
});
```

- [ ] **Step 3: Run and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/openai-compatible-text.test.ts tests/contract/provider-http.contract.test.ts
```

- [ ] **Step 4: Implement strict protocol schemas**

Accept exactly one choice with `finish_reason: "stop"` and one assistant string
content. Reject unknown top-level/choice/message keys except the explicitly
accepted OpenAI-compatible fields:

```ts
const chatCompletionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(),
      role: z.literal("assistant"),
    }).strict(),
  }).strict()).length(1),
  model: z.string().min(1).max(256),
  usage: usageSchema.optional(),
}).strict();
```

`parseBoundedProviderJson` decodes UTF-8 fatally, rejects more than 64 nested
arrays/objects, and calls `json-dup-key-validator.parse(text, false)` so
duplicate keys fail before Zod. The local declaration file exposes only that
two-argument `parse` signature. The Models probe accepts strict
`{ data: [{ id, object: "model" }], object: "list" }` and confirms the
configured model exactly.

- [ ] **Step 5: Implement Text generation and failure mapping**

Map `max_output_tokens` to `max_tokens`, force `n: 1` and `stream: false`, add
JSON response format only for a verified descriptor that declares it, parse
output through existing strict result schemas, and never retain request/response
bodies.

HTTP mapping is exact: 401 authentication, 403 permission, 429 rate limit,
5xx unavailable, malformed 2xx output invalid, cancellation cancelled.

```ts
const parsed = chatCompletionSchema.safeParse(
  parseBoundedProviderJson(response.body),
);
if (!parsed.success) {
  throw new ProviderOperationError(createProviderFailure({
    adapter: { id: "openai-compatible", version: "1.0.0" },
    code: "OUTPUT_INVALID",
    correlation_id: request.correlation_id,
    detail: "Provider output was invalid",
    model_id: request.selection.model_id,
    phase: "decode",
    provider_id: profile.provider_id,
    retryable: false,
  }));
}
const content = parsed.data.choices[0].message.content;
return textGenerationResultSchema.parse({
  adapter: { id: "openai-compatible", version: "1.0.0" },
  diagnostics: [],
  response: request.response_format === "json"
    ? strictJsonValueSchema.parse(parseBoundedProviderJson(
        new TextEncoder().encode(content),
      ))
    : content,
  response_format: request.response_format,
  usage: parsed.data.usage,
});
```

- [ ] **Step 6: Run GREEN checks**

```bash
pnpm vitest run packages/provider-adapters/test/openai-compatible-text.test.ts tests/contract/provider-http.contract.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 7: Commit**

```bash
git add packages/provider-adapters/src/openai-compatible packages/provider-adapters/test/openai-compatible-text.test.ts tests/contract/provider-http.contract.test.ts
git commit -m "feat: add OpenAI-compatible text adapter"
```

---

### Task 11: Main-to-Utility Credential MessagePort Bridge

**Files:**
- Create: `apps/desktop/src/shared/provider-credential-bridge.ts`
- Create: `apps/desktop/src/main/provider-credential-bridge-host.ts`
- Create: `apps/desktop/src/utility/provider/credential-bridge-client.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/main/utility-supervisor.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Test: `apps/desktop/test/provider-credential-bridge.test.ts`
- Test: `apps/desktop/test/electron-utility-child.test.ts`
- Test: `apps/desktop/test/utility-supervisor.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`

**Interfaces:**
- Consumes: `PersistentProviderCredentialService`, Electron MessageChannelMain, Utility transfer-port patterns, Credential Resolver contracts.
- Produces: `ProviderCredentialBridgeHost` and `ProviderCredentialBridgeClient implements CredentialResolverPort`.

- [ ] **Step 1: Add RED bridge security and lifecycle tests**

```ts
it("transfers one secret lease without placing bytes in UtilityCommand or logs", async () => {
  const lease = await client.resolve(CREDENTIAL_REF, PURPOSE, signal);
  await lease.use(async (bytes) => {
    expect(new TextDecoder().decode(bytes)).toBe("provider-secret");
  });
  expect(host.resolveCalls).toEqual([{ reference: CREDENTIAL_REF, purpose: PURPOSE }]);
  expect(JSON.stringify(commands)).not.toContain("provider-secret");
  expect(JSON.stringify(events)).not.toContain("provider-secret");
});
```

Add unknown ref, wrong authorization/provider/profile, request timeout, cancellation,
malformed message, duplicate response, client dispose, host dispose, Utility
crash/restart, transferred ArrayBuffer ownership, byte overwrite after callback,
callback rejection, and no Renderer/shared-contract export tests.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/electron-utility-child.test.ts apps/desktop/test/utility-supervisor.test.ts apps/desktop/test/utility-runtime.test.ts
```

- [ ] **Step 3: Define the Main/Utility-only protocol**

The transferred port protocol is not part of `@onepix/contracts` IPC exports:

```ts
type CredentialBridgeRequest =
  | { request_id: string; reference: CredentialRef; purpose: CredentialPurpose; type: "credential.resolve" }
  | { request_id: string; type: "credential.cancel" };

type CredentialBridgeResponse =
  | { request_id: string; secret: Uint8Array; type: "credential.resolved" }
  | { error: { code: string; message: string }; request_id: string; type: "credential.failed" };
```

The utility command schema adds only safe
`{ type: "credential.bridge", request_id, schema_version, timestamp }` and the
MessagePort is transferred out-of-band.

- [ ] **Step 4: Implement host and client**

Host validates ref/purpose against Provider Credential Service and sends a
fresh encoded byte array with transferable ownership. It fills its source copy
in `finally`. Client tracks bounded request IDs, converts one resolved response
to a single-use lease, fills received bytes after callback, and disposes all
pending requests on port close.

```ts
const source = await credentials.resolve(request.reference, request.purpose);
const transferred = new Uint8Array(source);
try {
  port.postMessage({
    request_id: request.request_id,
    secret: transferred,
    type: "credential.resolved",
  }, [transferred.buffer]);
} finally {
  source.fill(0);
}
```

- [ ] **Step 5: Wire Utility child and supervisor**

Add `transferCredentialPort(command, port)` alongside the existing render
transfer method. Transfer one fresh channel after Utility readiness on every
child generation. Never reuse a port after Utility crash.

```ts
const { port1, port2 } = new MessageChannelMain();
credentialBridgeHost.attach(port1);
utilityChild.transferCredentialPort(credentialBridgeCommand(clock), port2);
supervisor.onGenerationDisposed(() => credentialBridgeHost.dispose());
```

- [ ] **Step 6: Run GREEN checks**

```bash
pnpm vitest run apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/electron-utility-child.test.ts apps/desktop/test/utility-supervisor.test.ts apps/desktop/test/utility-runtime.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 7: Commit**

```bash
git add packages/contracts/src/utility.ts apps/desktop/src/shared apps/desktop/src/main apps/desktop/src/utility/provider apps/desktop/src/utility/runtime.ts apps/desktop/test
git commit -m "feat: bridge provider credentials to utility"
```

---

### Task 12: Utility Provider Host, Snapshot Activation, And Connection Test

**Files:**
- Create: `apps/desktop/src/utility/provider/host.ts`
- Create: `apps/desktop/src/utility/provider/index.ts`
- Create: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/provider-utility-client.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`
- Test: `packages/contracts/test/utility.test.ts`

**Interfaces:**
- Consumes: Credential bridge, Provider Registry Manager, HTTP transport, OpenAI registration, Utility Supervisor.
- Produces: `UtilityProviderHost.prepareSnapshot(snapshot)`,
  `activatePrepared(prepared_id)`, `discardPrepared(prepared_id)`,
  `applyStartupSnapshot(snapshot)`, `testConnection(profile_id, signal)`,
  `retainCurrent`, `restore`, and matching Main `ProviderUtilityClient`
  methods.

- [ ] **Step 1: Add RED two-phase activation tests**

```ts
it("prepares without activation and activates only the selected token", async () => {
  const prepared = await host.prepareSnapshot(SNAPSHOT_A);
  expect(host.currentSnapshotId()).toBeNull();
  await expect(host.activatePrepared(prepared.prepared_id)).resolves.toEqual({
    snapshot_id: SNAPSHOT_A.snapshot_id,
  });
  await expect(host.prepareSnapshot(INVALID_SNAPSHOT)).rejects.toMatchObject({
    code: "CONFIG_INVALID",
  });
  expect(host.currentSnapshotId()).toBe(SNAPSHOT_A.snapshot_id);
});
```

Add discard-before-activation, unknown/reused/superseded prepared ID, one
bounded candidate, initial no-capability state, local no-I/O construction, old
snapshot restore, connection probe success/failure/cancel/timeout, duplicate
request ID, Utility restart reapply, malformed safe snapshot, and sanitized
Utility event tests.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/contracts/test/utility.test.ts
```

- [ ] **Step 3: Add safe Utility commands/events**

Add `preparedProviderRegistryIdSchema` with
`/^provider_prepared_[a-z0-9]{26}$/u` and these return types:

```ts
export interface PreparedProviderRegistry {
  readonly prepared_id: string;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ProviderActivationResult {
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ProviderConnectionTestResult {
  readonly model_id: string;
  readonly provider_id: string;
}

export interface ProviderUtilityControl {
  prepareSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderRegistry>;
  activatePrepared(
    prepared_id: string,
  ): Promise<ProviderActivationResult>;
  discardPrepared(prepared_id: string): Promise<void>;
  applyStartupSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult>;
  testConnection(
    profile_id: ProviderProfileId,
    signal: AbortSignal,
  ): Promise<ProviderConnectionTestResult>;
}

export interface ProviderUtilityClient extends ProviderUtilityControl {
  restartAndApply(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult>;
}
```

Add commands:

```ts
{ type: "provider.prepare", snapshot, request_id, schema_version: 1, timestamp }
{ type: "provider.activate", prepared_id, request_id, schema_version: 1, timestamp }
{ type: "provider.discard", prepared_id, request_id, schema_version: 1, timestamp }
{ type: "provider.test", profile_id, request_id, schema_version: 1, timestamp }
```

Add events:

```ts
{ type: "provider.prepared", prepared_id, snapshot_id, request_id, schema_version: 1, timestamp }
{ type: "provider.activated", snapshot_id, request_id, schema_version: 1, timestamp }
{ type: "provider.discarded", prepared_id, request_id, schema_version: 1, timestamp }
{ type: "provider.tested", model_id, provider_id, request_id, schema_version: 1, timestamp }
{ type: "provider.failed", error: ipcError, request_id, schema_version: 1, timestamp }
```

None may contain credentials, prompt, response body, or full endpoint URL.

- [ ] **Step 4: Implement Utility host**

Build candidate registrations and HTTP transport from a parsed safe snapshot
plus the credential resolver. Build performs no network. Keep one opaque,
bounded prepared candidate; activation atomically installs only that candidate,
and discard invalidates its token without touching the active Registry.
`applyStartupSnapshot` is an internal prepare-then-activate helper for a
persisted startup snapshot. `testConnection` selects one profile and performs
bounded authenticated `GET /v1/models`. `retainCurrent` and `restore` delegate
to the Registry Manager.

```ts
async prepareSnapshot(
  snapshot: ProviderConfigSnapshot,
): Promise<PreparedProviderRegistry> {
  const candidate = buildRegistry(snapshot, this.#dependencies);
  const prepared_id = this.#ids.preparedProviderRegistryId();
  this.#prepared?.registry.dispose();
  this.#prepared = { prepared_id, registry: candidate };
  return { prepared_id, snapshot_id: candidate.snapshot_id };
}
```

- [ ] **Step 5: Implement Main client and startup activation**

`ProviderUtilityClient` correlates prepare/activate/discard/test requests over
Supervisor, times out after fixed bounds, and sanitizes all failures. Main
attaches the credential port, applies the persisted startup snapshot through
prepare then activate, waits for `provider.activated`, and only then exposes
Provider/Test and task-start IPC. After Utility restart, mark Provider
readiness false, attach a fresh bridge, reapply the persisted snapshot, verify
its active ID, and restore readiness. No task-start IPC succeeds while the
persisted and active snapshot IDs differ.

```ts
async applyStartupSnapshot(
  snapshot: ProviderConfigSnapshot,
): Promise<ProviderActivationResult> {
  const prepared = await this.prepareSnapshot(snapshot);
  return this.activatePrepared(prepared.prepared_id);
}
```

- [ ] **Step 6: Run GREEN checks**

```bash
pnpm vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/contracts/test/utility.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 7: Commit**

```bash
git add packages/contracts apps/desktop/src/main apps/desktop/src/utility apps/desktop/test
git commit -m "feat: activate provider snapshots in utility"
```

---

### Task 13: Standard Task Snapshot Lease And Provider Failure Mapping

**Files:**
- Modify: `packages/pipelines/src/standard/contracts.ts`
- Modify: `packages/pipelines/src/standard/definition.ts`
- Modify: `packages/pipelines/src/standard/steps/finalize.ts`
- Modify: `packages/pipelines/test/standard-definition.test.ts`
- Modify: `packages/pipelines/test/standard-post-production.test.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: `apps/desktop/src/utility/standard/content-service.ts`
- Test: `apps/desktop/test/standard-services.test.ts`
- Test: `apps/desktop/test/standard-services-adversarial.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`
- Test: `tests/integration/standard-provider.test.ts`

**Interfaces:**
- Consumes: `UtilityProviderHost`, `FsProviderSnapshotStore`, Registry leases, Standard defaults, Pipeline execution adapter.
- Produces: `StandardProviderSnapshotTrace`,
  `createStandardDefinition({ provider_snapshot })`,
  `UtilityStandardTaskServiceFactory.create(lease): ProviderTaskContext`, and
  task-scoped `ProviderTaskContext`.

- [ ] **Step 1: Add RED task pinning tests**

```ts
it("keeps task A on snapshot A while task B starts on snapshot B", async () => {
  const taskA = execution.start(TASK_A, REQUEST, observerA);
  await firstProviderCall.started;
  const prepared = await providers.prepareSnapshot(SNAPSHOT_B);
  await providers.activatePrepared(prepared.prepared_id);
  const taskB = execution.start(TASK_B, REQUEST, observerB);
  firstProviderCall.release();
  await Promise.all([taskA, taskB]);
  expect(providerCallsFor(TASK_A)).toUseSnapshot(SNAPSHOT_A.snapshot_id);
  expect(providerCallsFor(TASK_B)).toUseSnapshot(SNAPSHOT_B.snapshot_id);
});
```

Add save-before-first-call, resume exact old snapshot, missing snapshot,
missing old credential, terminal snapshot removal, interrupted retention,
cancel during acquire, service factory failure, lease release on every terminal
path, deterministic fixture isolation, no production fallback, checkpoint
context containing the snapshot trace, and final task metadata config containing
the same ID and digest.

- [ ] **Step 2: Add RED failure mapping tests**

Assert exact safe `OnePixErrorRecord` mapping for configuration, capability,
authentication, permission, quota, rate limit, network, timeout, 5xx, invalid
output, and cancellation. Assert `retryable` follows Provider failure and
serialized events contain no secret/upstream body/path/URL.

```ts
it.each([
  ["CONFIG_INVALID", "CONFIG_MISSING"],
  ["CAPABILITY_UNAVAILABLE", "CONFIG_MISSING"],
  ["AUTHENTICATION_FAILED", "AUTH_FAILED"],
  ["PERMISSION_DENIED", "PROVIDER_REJECTED"],
  ["QUOTA_EXCEEDED", "PROVIDER_REJECTED"],
  ["RATE_LIMITED", "PROVIDER_RATE_LIMITED"],
  ["NETWORK_UNAVAILABLE", "PROVIDER_TRANSIENT"],
  ["TIMEOUT", "PROVIDER_TRANSIENT"],
  ["UPSTREAM_UNAVAILABLE", "PROVIDER_TRANSIENT"],
  ["OUTPUT_INVALID", "PROVIDER_REJECTED"],
  ["CANCELLED", "TASK_CANCELLED"],
])("maps %s to %s without Provider detail", (providerCode, onePixCode) => {
  expect(mapProviderFailure(providerFailure(providerCode))).toMatchObject({
    code: onePixCode,
  });
});
```

- [ ] **Step 3: Run and confirm RED**

```bash
pnpm vitest run apps/desktop/test/standard-services.test.ts apps/desktop/test/standard-services-adversarial.test.ts apps/desktop/test/utility-runtime.test.ts tests/integration/standard-provider.test.ts
```

- [ ] **Step 4: Add an explicit Standard snapshot trace**

Add this strict, frozen shape to the Standard context:

```ts
export interface StandardProviderSnapshotTrace {
  readonly provider_snapshot_id: ProviderSnapshotId;
  readonly provider_snapshot_sha256: string;
}
```

`provider_snapshot_sha256` is exactly the 64 lowercase hex characters following
`provider_snapshot_` in the ID. Change
`createStandardDefinition(options?: StandardDefinitionOptions)` so
`options.provider_snapshot` is written into the initial context and therefore
every Pipeline checkpoint. The no-argument form writes `null` only for existing
M2-M4 deterministic fixtures; Utility production composition must pass a
non-null trace. During finalization, copy the two safe trace values into the
task metadata `config` record without replacing storyboard configuration.

- [ ] **Step 5: Create task-scoped Standard services**

Refactor shared media/render/speech services once, then create only the content
overlay per task:

```ts
export interface ProviderTaskContext {
  readonly definition: StandardDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: StandardServices;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface UtilityStandardTaskServiceFactory {
  create(
    lease: ProviderRegistryLease,
  ): ProviderTaskContext;
}
```

The factory derives and validates the trace from `lease.snapshot_id`, passes it
to `createStandardDefinition`, and creates the content overlay. The overlay
reads `lease.defaults.text`, calls `lease.resolveText(selection)`, and preserves
existing versioned Standard prompts and result validation.

- [ ] **Step 6: Bind snapshot lifecycle in pipeline execution**

Before runner creation:

1. start: retain current Registry, atomically save its snapshot for task;
2. resume: load exact task snapshot, restore/retain it;
3. build the task context and require a non-null snapshot trace;
4. run/resume;
5. release lease in `finally`;
6. remove task snapshot only for completed/failed/cancelled terminal outcome;
7. leave it on Utility process interruption.

```ts
const lease = resume
  ? await providers.restore(await snapshots.loadForTask(taskId))
  : providers.retainCurrent();
if (!resume) await snapshots.saveForTask(taskId, lease.snapshot);
const task = standardTaskServices.create(lease);
try {
  return resume
    ? await runner.resume({ definition: task.definition, services: task.services, signal, taskId })
    : await runner.run({ definition: task.definition, input, services: task.services, signal, taskId });
} finally {
  task.lease.release();
}
```

- [ ] **Step 7: Implement safe Provider-to-Pipeline mapping**

`StandardContentService` catches only `ProviderOperationError`; unknown values
remain generic workflow failure. Map approved Provider codes to fixed
`OnePixErrorRecord` messages without copying Provider detail.

```ts
const providerCodeMap: Readonly<Record<ProviderFailureCode, OnePixErrorCode>> = {
  AUTHENTICATION_FAILED: "AUTH_FAILED",
  CANCELLED: "TASK_CANCELLED",
  CAPABILITY_UNAVAILABLE: "CONFIG_MISSING",
  CONFIG_INVALID: "CONFIG_MISSING",
  DOWNLOAD_FAILED: "PROVIDER_TRANSIENT",
  NETWORK_UNAVAILABLE: "PROVIDER_TRANSIENT",
  OUTPUT_INVALID: "PROVIDER_REJECTED",
  PERMISSION_DENIED: "PROVIDER_REJECTED",
  QUOTA_EXCEEDED: "PROVIDER_REJECTED",
  RATE_LIMITED: "PROVIDER_RATE_LIMITED",
  SUBMISSION_UNKNOWN: "PROVIDER_REJECTED",
  TIMEOUT: "PROVIDER_TRANSIENT",
  UPSTREAM_REJECTED: "PROVIDER_REJECTED",
  UPSTREAM_UNAVAILABLE: "PROVIDER_TRANSIENT",
};
```

- [ ] **Step 8: Run GREEN checks**

```bash
pnpm vitest run packages/pipelines/test/standard-definition.test.ts packages/pipelines/test/standard-post-production.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/standard-services-adversarial.test.ts apps/desktop/test/utility-runtime.test.ts tests/integration/standard-provider.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 9: Commit**

```bash
git add packages/pipelines apps/desktop/src/utility apps/desktop/test tests/integration/standard-provider.test.ts
git commit -m "feat: bind provider snapshots to standard tasks"
```

---

### Task 14: Typed Provider IPC, Main Handlers, And Preload API

**Files:**
- Create: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Modify: `apps/desktop/src/shared/settings-sanitizer.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `tests/contract/ipc.contract.test.ts`
- Test: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Provider settings/credential services and Provider Utility Client.
- Produces: `ProviderConfigurationCoordinator` and fixed `providers` Preload
  methods for list, upsert, credential set, test, and catalog.

- [ ] **Step 1: Add RED IPC contract tests**

Add exact channels:

```ts
providerList: "provider:list",
providerUpsert: "provider:upsert",
providerCredentialSet: "provider:credential-set",
providerTest: "provider:test",
providerCatalog: "provider:catalog",
```

Assert strict requests/responses, secret accepted only by credential-set
request, secret absent from every response, unknown keys rejected, URL/userinfo
rejected, model/default mismatch rejected, credential references rejected from
Renderer drafts/responses, and no dynamic channel.

- [ ] **Step 2: Add RED Main/Preload tests**

```ts
it("exposes fixed provider methods and never echoes the credential", async () => {
  const api = createOnePixApi(port);
  await expect(api.providers.setCredential(PROFILE_ID, "provider-secret"))
    .resolves.toEqual({ credential_configured: true });
  expect(JSON.stringify(port.invocations.at(-1))).toContain("provider-secret");
  expect(JSON.stringify(await api.providers.list())).not.toContain("provider-secret");
  expect(Object.keys(api.providers)).toEqual([
    "catalog", "list", "setCredential", "test", "upsert",
  ]);
});
```

Test trusted sender, destroyed/navigated sender, Utility unavailable,
prepare-before-persist, persist-before-activate, response-after-activate,
persist failure discarding the Utility candidate, activation failure blocking
task start until restart/reapply, connection test correlation/cancel/timeout,
failed save preserving active Utility snapshot, and sanitized errors.

- [ ] **Step 3: Run and confirm RED**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts tests/contract/ipc.contract.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

- [ ] **Step 4: Implement typed contracts and handlers**

Create `ProviderConfigurationCoordinator.apply(draft)` as the only ordinary
Provider update path. It serializes writes, calls settings `prepareUpsert`,
sends the candidate snapshot to Utility `prepareSnapshot`, atomically commits
the ordinary snapshot with settings `commitPrepared`, activates the matching
Utility token, verifies active and persisted snapshot IDs match, and only then
returns the safe profile. If Utility preparation or persistence fails, discard
both prepared candidates and leave the current snapshot active.

If activation fails after persistence, mark Provider readiness false so new
task-start IPC fails closed, restart Utility, attach a fresh credential bridge,
apply the persisted snapshot through prepare then activate, and verify matching
IDs before restoring readiness. Return the original caller a sanitized failure
without claiming that the interrupted update succeeded.

```ts
async apply(draft: ProviderProfileDraft): Promise<SafeProviderProfile> {
  const settingsCandidate = await this.#settings.prepareUpsert(draft);
  let utilityCandidate: PreparedProviderRegistry | undefined;
  let persisted = false;
  try {
    utilityCandidate = await this.#utility.prepareSnapshot(
      settingsCandidate.snapshot,
    );
    await this.#settings.commitPrepared(
      settingsCandidate.prepared_settings_id,
    );
    persisted = true;
    const active = await this.#utility.activatePrepared(
      utilityCandidate.prepared_id,
    );
    this.#readiness.assertMatching(
      settingsCandidate.snapshot.snapshot_id,
      active.snapshot_id,
    );
    return settingsCandidate.profile;
  } catch {
    try {
      if (!persisted) {
        this.#settings.discardPrepared(
          settingsCandidate.prepared_settings_id,
        );
        if (utilityCandidate !== undefined) {
          await this.#utility.discardPrepared(utilityCandidate.prepared_id);
        }
      } else {
        this.#readiness.markUnready();
        const persistedSnapshot = this.#settings.current();
        const restored = await this.#utility.restartAndApply(persistedSnapshot);
        this.#readiness.assertMatching(
          persistedSnapshot.snapshot_id,
          restored.snapshot_id,
        );
        this.#readiness.markReady();
      }
    } catch {
      // Readiness remains false after any post-persistence recovery failure.
    }
    throw new Error("Provider configuration update failed");
  }
}
```

`provider:upsert` accepts a Renderer-safe draft with no `credential_ref`; Main
merges the current internal reference before calling the coordinator.
`provider:credential-set` stores a new immutable ref, replaces the current
profile's internal reference through the same coordinator, and returns only
`{ credential_configured: true }`. If coordination fails before persistence,
the new encrypted record remains unreachable and no profile points to it.
`provider:test` calls Utility explicitly and requires a configured profile.

- [ ] **Step 5: Implement frozen Preload surface**

Add:

```ts
providers: Object.freeze({
  catalog,
  list,
  setCredential,
  test,
  upsert,
})
```

Each method validates request before invoke and response after invoke. Keep raw
IPC, filesystem, credential resolver, Utility commands, and MessagePorts
unexposed.

- [ ] **Step 6: Run GREEN checks**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts tests/contract/ipc.contract.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 7: Commit**

```bash
git add packages/contracts apps/desktop/src/main apps/desktop/src/preload apps/desktop/src/shared apps/desktop/test tests/contract/ipc.contract.test.ts
git commit -m "feat: expose typed provider setup IPC"
```

---

### Task 15: Flat Codex-style Provider Settings UI

**Files:**
- Create: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Test: `tests/e2e/provider-settings.electron.spec.ts`

**Interfaces:**
- Consumes: `window.onePix.providers` typed methods.
- Produces: one flat Provider list with one inline editor, adjacent Test/Save actions, and no secret echo.

- [ ] **Step 1: Add RED interaction tests**

```tsx
it("keeps one inline provider editor and clears the secret after save", async () => {
  renderWorkbench();
  await screen.findByRole("button", { name: "OpenAI-compatible Text" });
  await userEvent.click(screen.getByRole("button", { name: "OpenAI-compatible Text" }));
  expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
  await userEvent.type(screen.getByLabelText("API key"), "provider-secret");
  await userEvent.click(screen.getByRole("button", { name: "Save provider" }));
  await screen.findByText("Provider saved");
  expect(screen.getByLabelText("API key")).toHaveProperty("value", "");
  expect(document.body.textContent).not.toContain("provider-secret");
});
```

Add list/load failure, only-one-expanded row, keyboard focus order, model
selection, JSON capability checkbox, URL/timeout/concurrency/proxy validation,
save pending duplicate prevention, test pending duplicate prevention, inline
success/error, edits during in-flight request, unmount race, and no nested
`dialog`/`details` inside provider editor.

- [ ] **Step 2: Add RED layout and Electron E2E assertions**

At `1280x800` and `390x844`, assert:

```ts
expect(await page.locator("[data-provider-settings]").count()).toBe(1);
expect(await page.locator("[role=dialog]").count()).toBe(0);
expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
expect(await overlappingRects(page, [
  "[data-provider-row]",
  "[data-provider-actions]",
])).toEqual([]);
```

E2E submits a known secret, saves, tests the fixture connection, reloads, and
scans DOM plus Renderer-visible diagnostics for that secret.

- [ ] **Step 3: Run and confirm RED**

```bash
pnpm vitest run apps/desktop/test/renderer-app.test.tsx
pnpm vitest run --config vitest.renderer-layout.config.ts
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts
```

- [ ] **Step 4: Implement the component**

Use Lucide `ChevronDown`, `KeyRound`, `PlugZap`, and `Save` icons. Provider row
button controls one `aria-expanded` inline editor. Fields are Base URL, Model
ID, JSON response support, timeout, concurrency, optional proxy URL, and API
key. Test Connection and Save Provider are adjacent. Use text only for command
labels, no instructional feature copy.

The save flow is:

1. capture current draft and secret;
2. if secret non-empty, call `setCredential`;
3. call `upsert`;
4. clear secret only after both succeed;
5. show one row-level status;
6. keep newer edits if an older request completes.

```tsx
<section data-provider-settings>
  <ul className="provider-list">
    {profiles.map((profile) => (
      <li className="provider-row" data-provider-row key={profile.profile_id}>
        <button
          aria-expanded={expandedId === profile.profile_id}
          onClick={() => setExpandedId((current) =>
            current === profile.profile_id ? null : profile.profile_id)}
          type="button"
        >
          <span>{profile.display_name}</span>
          <ChevronDown aria-hidden="true" />
        </button>
        {expandedId === profile.profile_id
          ? <ProviderEditor
              data-provider-editor
              onSave={saveProvider}
              onTest={testProvider}
              profile={profile}
            />
          : null}
      </li>
    ))}
  </ul>
</section>
```

- [ ] **Step 5: Implement restrained responsive CSS**

Use the existing neutral workbench palette, 4-8px radii, stable grid tracks,
44px minimum interactive height on compact view, no viewport-scaled font size,
no gradient/orb decoration, and one-column inline editor below 720px. Ensure
long unbroken model IDs use `overflow-wrap: anywhere`.

```css
.provider-editor__fields {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr) minmax(160px, 0.5fr);
}

.provider-actions {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.provider-model-label {
  overflow-wrap: anywhere;
}

@media (max-width: 720px) {
  .provider-editor__fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .provider-row button,
  .provider-actions button,
  .provider-editor input {
    min-height: 44px;
  }
}
```

- [ ] **Step 6: Run GREEN checks and inspect screenshots**

```bash
pnpm vitest run apps/desktop/test/renderer-app.test.tsx
pnpm vitest run --config vitest.renderer-layout.config.ts
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts
pnpm typecheck
git diff --check
```

Open the generated `1280x800` and `390x844` screenshots and verify actions,
labels, statuses, and the next page band remain visible without overlap.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/src/renderer apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout.electron.spec.ts tests/e2e/provider-settings.electron.spec.ts
git commit -m "feat: add inline provider settings"
```

---

### Task 16: M5A Offline Gates, Coverage, Canonical Repeat, Packaging, And Audit

**Files:**
- Create: `scripts/m5a-network-guard.mjs`
- Create: `scripts/run-m5a-tests.mjs`
- Create: `scripts/run-m5a-coverage.mjs`
- Create: `scripts/run-m5a-canonical.mjs`
- Create: `scripts/run-m5a-repeat.mjs`
- Create: `scripts/m5a-audit.mjs`
- Create: `vitest.m5a-coverage.config.ts`
- Create: `tests/contract/m5a-gate-runner.test.ts`
- Create: `tests/contract/m5a-audit.test.ts`
- Create: `tests/contract/m5a-package.contract.test.ts`
- Create: `tests/smoke/providers.smoke.spec.ts`
- Modify: `package.json`
- Modify: `apps/desktop/package.json`
- Modify: `apps/desktop/electron.vite.config.ts`
- Modify: `scripts/verify-package.mjs`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `tests/contract/m2-boundaries.contract.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: all M5A focused tests, existing M4 process/evidence helpers, package verifier, Fixture Server, and Git identity.
- Produces: `test:m5a`, `test:m5a:coverage`, `test:m5a:canonical`, `test:m5a:repeat`, `m5a:audit`, candidate-bound local evidence, and opt-in real Text smoke.

- [ ] **Step 1: Add RED gate and packaging contract tests**

Freeze the exact M5A focused test list, command order, 20-run requirement,
coverage include/exclude set, candidate/snapshot hash fields, no shell command
shims, and audit rejection of stale/dirty/forged evidence.

Packaging assertions:

```ts
expect(mainExternalizeExclude).toContain("@onepix/provider-adapters");
expect(mainExternalizeExclude).toContain("undici");
expect(mainExternalizeExclude).not.toContain("@onepix/testing");
expect(packagedSource).not.toMatch(
  /provider-fixture|ONEPIX_M5A_FIXTURE|fixture-secret|raw_provider_response/u,
);
```

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts
```

- [ ] **Step 3: Add root commands and coverage**

Add:

```json
"m5a:audit": "node scripts/m5a-audit.mjs",
"test:m5a": "node scripts/run-m5a-tests.mjs",
"test:m5a:canonical": "node scripts/run-m5a-canonical.mjs",
"test:m5a:coverage": "node scripts/run-m5a-coverage.mjs",
"test:m5a:repeat": "node scripts/run-m5a-repeat.mjs"
```

Coverage includes all `packages/provider-adapters/src/**/*.ts` except narrow
barrel files and enforces branches 80, lines 85, statements 85, functions 85.
It also includes changed model-port provider/Vision contracts, Provider
snapshot persistence, and desktop Provider host/bridge/services for reporting
without lowering the adapter thresholds.

- [ ] **Step 4: Implement non-external network guard**

The Node preload guard denies every non-loopback socket/DNS target and records
allowed loopback connections. M5A test runners require Fixture Server tests to
bind `127.0.0.1`; no hostname or wildcard interface is accepted. The runner
fails if any non-loopback attempt occurs or if the audit output is missing.

```js
export function authorizeTestTarget(host, port) {
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1) {
    externalAttempts += 1;
    throw new Error("M5A external network denied");
  }
  loopbackAttempts += 1;
}
```

- [ ] **Step 5: Implement canonical and 20-run evidence**

Canonical command order:

1. `pnpm test:m5a`
2. `pnpm test:m5a:coverage`
3. `pnpm vitest run tests/integration/standard-provider.test.ts`
4. `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`
5. `pnpm vitest run --config vitest.renderer-layout.config.ts`
6. `pnpm --filter @onepix/desktop build`
7. `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts`

Each attempt records candidate SHA, dirty=false, Node/pnpm versions, platform,
architecture, safe snapshot ID, command exit codes/hashes, loopback connection
count, external connection count zero, and PASS. The repeat runner verifies all
20 attempt files and a hash-bound summary; no attempt may be reused.

```js
export const canonicalCommands = Object.freeze([
  ["pnpm", ["test:m5a"]],
  ["pnpm", ["test:m5a:coverage"]],
  ["pnpm", ["vitest", "run", "tests/integration/standard-provider.test.ts"]],
  ["pnpm", ["vitest", "run", "apps/desktop/test/renderer-app.test.tsx"]],
  ["pnpm", ["vitest", "run", "--config", "vitest.renderer-layout.config.ts"]],
  ["pnpm", ["--filter", "@onepix/desktop", "build"]],
  ["pnpm", ["playwright", "test", "tests/e2e/provider-settings.electron.spec.ts"]],
]);
```

- [ ] **Step 6: Harden production packaging**

Bundle `@onepix/provider-adapters`, `undici`, and required provider model-port
code into Main/Utility output. Keep `@onepix/testing` root-dev-only and absent
from desktop dependencies and package. Extend verifier scans for fixture
capability names, Authorization values, known key patterns, raw bodies, and
unexpected provider test assets.

```ts
externalizeDeps: {
  exclude: [
    "@onepix/model-ports",
    "@onepix/provider-adapters",
    "json-dup-key-validator",
    "undici",
  ],
}
```

- [ ] **Step 7: Add opt-in real Text smoke without making it a PR gate**

`tests/smoke/providers.smoke.spec.ts` runs only when
`ONEPIX_LIVE_TEXT_PROVIDER=1` and `ONEPIX_LIVE_TEXT_ORIGIN`,
`ONEPIX_LIVE_TEXT_MODEL`, and `ONEPIX_LIVE_TEXT_API_KEY` exist. It performs
Models probe plus one bounded text request and reports only
provider/model/adapter identity, phase PASS/FAIL, token counts, and duration. It
never snapshots prompt/output. A skipped or missing-secret smoke is not
accepted by `m5a:audit` as trusted evidence.

```ts
const liveEnabled = process.env.ONEPIX_LIVE_TEXT_PROVIDER === "1";
const LIVE_PROMPT = "Return the word ready.";
test.skip(!liveEnabled, "live Text Provider smoke is opt-in");
test("models probe and one text request", async () => {
  const result = await runLiveTextSmoke(readLiveTextEnvironment(), LIVE_PROMPT);
  expect(result).toMatchObject({ phase: "PASS" });
  expect(JSON.stringify(result)).not.toContain(LIVE_PROMPT);
});
```

- [ ] **Step 8: Run GREEN contract checks**

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts
pnpm typecheck
git diff --check
```

- [ ] **Step 9: Commit**

```bash
git add package.json apps/desktop/package.json apps/desktop/electron.vite.config.ts scripts vitest.m5a-coverage.config.ts tests/contract tests/smoke README.md
git commit -m "test: seal M5A provider gates"
```

---

### Task 17: Full Local Verification, Review, Evidence Report, And Candidate Commit

**Files:**
- Create: `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/progress.md`
- Create: `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/local-verification-report.md`
- Modify only if evidence requires correction: files owned by Tasks 1-16

**Interfaces:**
- Consumes: committed Task 1-16 outputs and every M2-M5A gate.
- Produces: a reviewed M5A candidate with complete local evidence and an honest trusted-evidence status.

- [ ] **Step 1: Initialize the execution ledger**

Record the plan path, design path, branch, base commit, task commit hashes,
review outcomes, current candidate, commands, and unresolved blockers. Mark
M3/M4 trusted evidence and GitHub Actions budget as separate external blockers.

- [ ] **Step 2: Run the focused M5A sequence**

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:m5a
pnpm test:m5a:coverage
pnpm test:m5a:canonical
pnpm test:m5a:repeat
```

Expected: all commands exit 0; repeat verifies exactly 20 fresh attempts;
coverage meets adapter thresholds; external connection count is zero.

- [ ] **Step 3: Run existing regression gates**

```bash
pnpm check
pnpm test:m2
pnpm test:m2:coverage
pnpm test:m3
pnpm test:m3:visual
pnpm test:m4
pnpm test:m4:coverage
pnpm test:m4:canonical
```

Expected: no M2-M4 regression. Do not rerun the expensive M4 20-repeat unless a
change touches M4 runner/evidence semantics; if it does, run
`pnpm test:m4:repeat`.

- [ ] **Step 4: Build, package, smoke, and inspect**

```bash
pnpm --filter @onepix/desktop build
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
pnpm m5a:audit
```

Expected: package contains production provider code and no fixture package,
credential, raw response, legacy-source runtime, or unexpected process. Audit reports
`LOCAL_PASS`; trusted/RC state remains blocked unless genuine candidate-bound
evidence exists.

- [ ] **Step 5: Inspect visual artifacts**

Open the latest Provider Settings screenshots at `1280x800` and `390x844`.
Record no overlap, clipping, nested dialog, horizontal scroll, inaccessible
action, or secret echo. Record exact screenshot paths and dimensions in the
report.

- [ ] **Step 6: Run two-stage review for every implementation task**

For each Task 1-16:

1. fresh spec reviewer checks only that task against the approved design/plan;
2. fresh quality reviewer checks bugs, security, maintainability, and tests;
3. Critical, Important, and Minor findings are either fixed and re-reviewed or
   recorded as an explicit unresolved blocker;
4. close reviewers after their gate returns.

- [ ] **Step 7: Run one final full-diff review**

Review from the M5A base commit through candidate HEAD. Verify no missing
provider slice, silent fixture fallback, credential leak, snapshot drift,
unbounded retry, arbitrary network/file API, nested settings flow, or weak
evidence acceptance remains.

- [ ] **Step 8: Write the local verification report**

Include candidate SHA, exact commands/exit codes, test counts, coverage,
canonical/repeat summary hashes, package verification, screenshot inspection,
review findings/fixes, M2-M4 regressions, and trusted evidence blockers. Status
is one of:

```text
LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED
LOCAL_PASS / TRUSTED_EVIDENCE_PASS
LOCAL_FAILED
```

- [ ] **Step 9: Commit evidence-bound corrections and report updates**

Before staging, compare `git status --short` with the Task 1-16 owned-file
lists. Stop and resolve ownership if any unrelated tracked path appears.

```bash
git add package.json pnpm-lock.yaml README.md \
  packages/model-ports packages/provider-adapters packages/testing packages/persistence \
  apps/desktop scripts vitest.m5a-coverage.config.ts tests
git commit -m "feat: complete M5A provider core"
```

If the report/ledger paths are ignored local evidence, do not force-add them.

- [ ] **Step 10: Verify final repository state**

```bash
git status --short --branch
git diff --check HEAD^..HEAD
git log -12 --oneline --decorate
```

Expected: tracked worktree clean, all intended commits visible, and no claim
that M5B-M5E or trusted M5 is complete.

---

## Spec Coverage Map

| Approved design section | Implemented by |
| --- | --- |
| 1. Purpose | Tasks 1, 6, 10, 13, and 16 |
| 2. Current State And Entry Conditions | Tasks 16 and 17 |
| 3. Milestone Decomposition | Global Constraints and Task 17 completion boundary |
| 4. Scope | Tasks 1-17; M5B-M5E exclusions remain explicit |
| 5. Chosen Approach | Tasks 2, 6, 8, 10, 12, and 13 |
| 6. Architecture And Dependency Direction | Tasks 8 and 11-14 |
| 7. Stable Contracts | Tasks 1-7 |
| 8. Configuration And Credential Lifecycle | Tasks 8, 11, 12, and 14 |
| 9. Registry Snapshot And Task Semantics | Tasks 6, 7, 12, and 13 |
| 10. Provider Core | Tasks 2-6 |
| 11. Provider Failure Contract | Tasks 3, 10, and 13 |
| 12. OpenAI-compatible Text Adapter | Tasks 9 and 10 |
| 13. Standard Pipeline Integration | Task 13 |
| 14. Desktop IPC And User Experience | Tasks 14 and 15 |
| 15. Agent-ready Integration | Tasks 1, 6, 13, and boundary checks in Task 16 |
| 16. Testing Strategy | Tasks 9-17 |
| 17. Verification And Gates | Tasks 16 and 17 |
| 18. Delivery And Review Boundaries | Task 17 and every task-local commit gate |
