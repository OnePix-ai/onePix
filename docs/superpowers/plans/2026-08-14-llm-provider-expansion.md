# LLM Provider Expansion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the approved twenty named LLM provider templates and production Text adapters on top of the completed profile-scoped provider foundation.

**Architecture:** A reviewed `LlmProtocolBinding` pins route, authentication, endpoint, request, response, and model-catalog behavior for each template. A strict OpenAI-compatible kernel handles the common non-streaming Chat Completions shape; small binding-specific codecs handle Azure, Cloudflare, local proxy, and other genuine protocol differences without route guessing or vendor SDKs.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod 4, Vitest 4, injected Undici HTTP transport, React 19, Electron, Playwright, local scripted fixture server.

## Global Constraints

- Complete the Provider Multi-Instance Foundation plan and its clean-checkpoint commands before this plan.
- Product-facing spelling remains exactly `onePix`; do not introduce alternate spellings.
- Implement all production code and fixtures inside onePix TypeScript workspaces; add no sidecar, interpreter command, alternate-language source, vendor SDK runtime, or cross-repository dependency.
- Public domain, application, Pipeline, model-port, and Agent contracts remain provider-neutral.
- Renderer never supplies raw routes, headers, protocol bindings, secrets, result origins, or arbitrary request JSON.
- Remote endpoints are exact HTTPS origins; local endpoints are exact `http://127.0.0.1:<port>` origins with redirects rejected.
- Shared code may normalize common OpenAI-compatible fields, but each template version owns an explicit protocol binding and contract fixture.
- Before freezing each binding, verify route, authentication, request, and response fields against that provider's current official API documentation; record the reviewed URL and date in the test fixture manifest, never in runtime selection logic.
- Text remains bounded non-streaming request/response; no chat history, tool calling, reasoning trace, or streaming UI is added.
- Every adapter uses injected transport, cancellation, deadlines, retry policy, redaction, and per-profile concurrency.
- Production never silently changes profile, provider, model, route, or authentication placement.
- Standard tests make no public or paid network request.

## File Structure

New focused units:

- `packages/provider-adapters/src/llm/binding.ts`: strict `LlmProtocolBinding` contract and exact binding key.
- `packages/provider-adapters/src/llm/catalog.ts`: twenty immutable template bindings.
- `packages/provider-adapters/src/llm/request.ts`: bounded common chat request construction.
- `packages/provider-adapters/src/llm/response.ts`: strict common response and usage decoding.
- `packages/provider-adapters/src/llm/adapter.ts`: Text port operation lifecycle.
- `packages/provider-adapters/src/llm/registration.ts`: profile-pinned Registry registration.
- `packages/provider-adapters/src/llm/provider-codecs/`: only codecs whose wire protocol differs from the common kernel.
- `tests/fixtures/providers/llm/`: repository-owned request, response, and error fixtures, one directory per binding.
- `apps/desktop/src/utility/provider/llm-composition.ts`: Utility-only registration composition.

---

### Task 1: Define closed authentication and path-prefix contracts

**Files:**
- Modify: `packages/model-ports/src/provider/credential.ts`
- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/provider-adapters/src/http/contracts.ts`
- Create: `packages/provider-adapters/src/http/request-target.ts`
- Modify: `packages/provider-adapters/src/node/http-transport.ts`
- Test: `packages/provider-adapters/test/request-target.test.ts`
- Test: `packages/provider-adapters/test/http-transport.test.ts`
- Test: `apps/desktop/test/provider-credential-service.test.ts`

**Interfaces:**
- `CredentialPurpose.authorization` becomes `"bearer" | "api-key"`.
- `CredentialPlacement` adds fixed variants `header-api-key` and `query-api-key`; the binding owns the exact approved name and query use.
- Produces `composeProviderRequestTarget(origin, basePath, operationPath): URL`.
- Profile config stores normalized `base_path`, never a full operation route.

- [ ] **Step 1: Write failing credential/path security tests**

```ts
it("composes a canonical provider path without traversal or query injection", () => {
  expect(composeProviderRequestTarget("https://api.example", "/v1", "/chat/completions").href)
    .toBe("https://api.example/v1/chat/completions");
  expect(() => composeProviderRequestTarget("https://api.example", "/v1/../admin", "/chat/completions"))
    .toThrow();
});

it("accepts only binding-owned API-key placements", () => {
  expect(credentialPlacementSchema.safeParse({ kind: "header-api-key", name: "x-goog-api-key" }).success)
    .toBe(true);
  expect(credentialPlacementSchema.safeParse({ kind: "header-api-key", name: "x-attacker" }).success)
    .toBe(false);
});
```

- [ ] **Step 2: Run focused tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/request-target.test.ts packages/provider-adapters/test/http-transport.test.ts apps/desktop/test/provider-credential-service.test.ts`

Expected: FAIL because safe base paths and fixed API-key placements are absent.

- [ ] **Step 3: Implement canonical targets and closed placements**

```ts
export const credentialPlacementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bearer") }).strict(),
  z.object({ kind: z.literal("header-api-key"), name: z.enum([
    "api-key", "ocp-apim-subscription-key", "x-goog-api-key", "xi-api-key",
  ]) }).strict(),
  z.object({ kind: z.literal("query-api-key"), name: z.literal("key") }).strict(),
  existingKlingPlacementSchema,
  existingBodyPlacementSchemas,
]);
```

Reject percent-encoded separators, dot segments, duplicate slashes, query,
fragment, credentials, and non-canonical encoding in base paths. The HTTP
transport receives a fully composed safe URL from adapter code and continues to
reject redirects.

- [ ] **Step 4: Run focused security tests and typecheck**

Run the command from Step 2 again.

Expected: PASS.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit auth and request-target infrastructure**

```bash
git add packages/model-ports/src/provider packages/provider-adapters/src/http packages/provider-adapters/src/node/http-transport.ts packages/provider-adapters/test apps/desktop/test/provider-credential-service.test.ts
git commit -m "feat: constrain provider auth and request paths"
```

---

### Task 2: Define LLM protocol bindings and all twenty templates

**Files:**
- Create: `packages/provider-adapters/src/llm/binding.ts`
- Create: `packages/provider-adapters/src/llm/catalog.ts`
- Create: `packages/provider-adapters/src/llm/index.ts`
- Modify: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Test: `packages/provider-adapters/test/llm-binding-catalog.test.ts`

**Interfaces:**
- Produces `llmProtocolBindingSchema`, `LlmProtocolBinding`, `llmBindingKey(templateId, templateVersion)`.
- Produces `listLlmProtocolBindings(): readonly LlmProtocolBinding[]`.
- Produces `llmProtocolBindingForProfile(profile): LlmProtocolBinding`.

- [ ] **Step 1: Write failing exact-catalog tests**

```ts
it("contains the exact approved LLM template set", () => {
  expect(listLlmProtocolBindings().map(({ provider_id }) => provider_id)).toEqual([
    "aihubmix", "aimlapi", "alibaba-qwen", "azure-openai",
    "cloudflare-workers-ai", "deepseek", "evolink", "google-gemini",
    "groq", "litellm-proxy", "minimax", "modelscope", "moonshot",
    "ollama", "oneapi", "openai", "pollinations", "volcengine-ark",
    "xai", "xiaomi-mimo",
  ]);
});

it.each(listLlmProtocolBindings())("pins every route and auth policy: $template_id", (binding) => {
  expect(binding.chat_path.startsWith("/")).toBe(true);
  expect(binding.stream).toBe(false);
  expect(binding.credential_placement).not.toEqual(expect.objectContaining({ name: expect.stringMatching(/^x-(?!goog)/u) }));
});
```

- [ ] **Step 2: Run catalog tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/llm-binding-catalog.test.ts`

Expected: FAIL because the LLM binding catalog does not exist.

- [ ] **Step 3: Implement the immutable binding catalog**

```ts
interface LlmProtocolBinding {
  readonly auth: "bearer" | "api-key" | "none" | "optional-bearer";
  readonly base_path: string;
  readonly chat_path: string;
  readonly codec: "openai-chat" | "azure-openai-v1" | "cloudflare-openai";
  readonly endpoint_policy: "fixed-https" | "resource-https" | "https-or-loopback" | "loopback";
  readonly models_path: string | null;
  readonly provider_id: string;
  readonly stream: false;
  readonly template_id: string;
  readonly template_version: 1;
}
```

Add exact templates for OpenAI, Moonshot AI, Gemini, DeepSeek, Qwen, Azure
OpenAI, Volcengine Ark, xAI, MiniMax, MiMo, Cloudflare Workers AI, ModelScope,
AiHubMix, AIMLAPI, EvoLink, Ollama, OneAPI, LiteLLM Proxy, Groq, and
Pollinations. Provider-issued model IDs remain strict editable identifiers or
explicit model-catalog results; binding code never infers protocol from a model
name.

- [ ] **Step 4: Run catalog and base-template tests**

Run: `pnpm vitest run packages/provider-adapters/test/llm-binding-catalog.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts`

Expected: PASS with exactly twenty named LLM bindings plus the separate custom
OpenAI-compatible template already provided by the foundation.

- [ ] **Step 5: Commit the LLM catalog**

```bash
git add packages/provider-adapters/src/llm packages/provider-adapters/src/catalog/provider-templates.ts packages/provider-adapters/src/index.ts packages/provider-adapters/test/llm-binding-catalog.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts
git commit -m "feat: catalog named llm providers"
```

---

### Task 3: Extract a strict OpenAI-compatible chat kernel

**Files:**
- Create: `packages/provider-adapters/src/llm/request.ts`
- Create: `packages/provider-adapters/src/llm/response.ts`
- Create: `packages/provider-adapters/src/llm/adapter.ts`
- Create: `packages/provider-adapters/src/llm/registration.ts`
- Modify: `packages/provider-adapters/src/openai-compatible/text-adapter.ts`
- Modify: `packages/provider-adapters/src/openai-compatible/schemas.ts`
- Test: `packages/provider-adapters/test/llm-openai-kernel.test.ts`
- Test: `packages/provider-adapters/test/openai-compatible-text.test.ts`

**Interfaces:**
- Produces `buildLlmChatRequest(binding, request): ProviderHttpRequest`.
- Produces `parseLlmChatResponse(binding, bytes): TextGenerationResult`.
- Produces `LlmTextAdapter implements TextGenerationPort`.
- Produces `createLlmRegistration(profile, binding, dependencies): ProviderAdapterRegistration`.
- Existing custom OpenAI-compatible adapter delegates to the kernel without changing its public registration API.

- [ ] **Step 1: Write failing common-kernel tests**

```ts
it("builds one bounded non-streaming Chat Completions request", () => {
  expect(buildLlmChatRequest(binding, request)).toMatchObject({
    method: "POST",
    path: "/v1/chat/completions",
    json: { model: request.model, stream: false },
  });
});

it("rejects duplicate keys, extra choices, non-stop output, and oversized JSON", () => {
  expect(() => parseLlmChatResponse(binding, duplicateKeyBytes)).toThrow();
  expect(() => parseLlmChatResponse(binding, twoChoiceBytes)).toThrow();
  expect(() => parseLlmChatResponse(binding, oversizedBytes)).toThrow();
});
```

- [ ] **Step 2: Run kernel tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/llm-openai-kernel.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts`

Expected: FAIL because the shared binding-driven kernel is absent.

- [ ] **Step 3: Implement request, response, and operation lifecycle**

Limit provider JSON to 1 MiB and nesting depth 64, retain duplicate-key
rejection, require exactly one assistant choice, map optional token usage, and
validate result model/content through the Text port schema. Use
`executeProviderOperation` with the profile's limits, snapshot/profile
concurrency key, task signal, strict idempotency semantics, and redacted
provider failures.

```ts
export class LlmTextAdapter implements TextGenerationPort {
  async generate(request: TextGenerationRequest, signal: AbortSignal): Promise<TextGenerationResult> {
    const parsed = textGenerationRequestSchema.parse(request);
    return executeProviderOperation(operationFor(this.profile, parsed), signal, async () => {
      const response = await this.http.request(
        buildLlmChatRequest(this.binding, this.profile, parsed),
        signal,
      );
      return parseLlmChatResponse(this.binding, parsed, response);
    });
  }
}
```

- [ ] **Step 4: Verify the kernel and old adapter compatibility**

Run the command from Step 2 again.

Expected: PASS; existing custom adapter fixtures remain byte-for-byte valid.

- [ ] **Step 5: Commit the shared chat kernel**

```bash
git add packages/provider-adapters/src/llm packages/provider-adapters/src/openai-compatible packages/provider-adapters/test/llm-openai-kernel.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts
git commit -m "refactor: share strict llm chat kernel"
```

---

### Task 4: Implement fixed-origin bearer-compatible provider bindings

**Files:**
- Create fixture directories under `tests/fixtures/providers/llm/` for `openai`, `moonshot`, `deepseek`, `volcengine-ark`, `xai`, `xiaomi-mimo`, `modelscope`, `aihubmix`, `aimlapi`, `evolink`, and `groq`
- Modify: `packages/provider-adapters/src/llm/catalog.ts`
- Modify: `packages/provider-adapters/src/llm/adapter.ts`
- Test: `packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts`

**Interfaces:**
- All eleven bindings use the common kernel with binding-owned exact origin, base path, chat path, model path, and bearer placement.
- Fixture manifest shape is `{ request, response, error_cases, protocol_source: { reviewed_at, url }, template_id, template_version }` with strict JSON files and an official-source HTTPS URL.

- [ ] **Step 1: Add failing table-driven protocol tests**

```ts
it.each(FIXED_BEARER_BINDINGS)("matches the reviewed request fixture: $template_id", async ({ template_id }) => {
  const fixture = await loadLlmFixture(template_id);
  const result = await adapterFor(template_id, fixture.transport).generate(TEXT_REQUEST, signal);
  expect(fixture.transport.requests).toEqual([fixture.request]);
  expect(result.text).toBe(fixture.expected_text);
});
```

Each fixture includes success, 400, 401, 403, 429 with bounded `Retry-After`,
500, malformed JSON, duplicate keys, multiple choices, timeout,
and cancellation.

- [ ] **Step 2: Run the provider table and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts`

Expected: FAIL until all eleven binding fixtures and catalog entries match.

- [ ] **Step 3: Complete exact binding metadata and error normalization**

Use only binding fields to compose target and credentials. Provider error bodies
are never surfaced. Map status through the common failure taxonomy; accept no
redirect and no response schema selected by provider/model string inspection.

```ts
export const FIXED_BEARER_BINDINGS = Object.freeze(
  listLlmProtocolBindings().filter((binding) =>
    binding.auth === "bearer" &&
    binding.endpoint_policy === "fixed-https" &&
    binding.codec === "openai-chat"
  ),
);
```

- [ ] **Step 4: Run the complete fixed-bearer table**

Run the command from Step 2 again.

Expected: PASS for all table rows and error cases.

- [ ] **Step 5: Commit fixed-origin providers**

```bash
git add packages/provider-adapters/src/llm tests/fixtures/providers/llm packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts
git commit -m "feat: add fixed-origin llm providers"
```

---

### Task 5: Implement Google, Qwen, MiniMax, Azure, Cloudflare, and Pollinations policies

**Files:**
- Create: `packages/provider-adapters/src/llm/provider-codecs/azure-openai-v1.ts`
- Create: `packages/provider-adapters/src/llm/provider-codecs/cloudflare-openai.ts`
- Create: `packages/provider-adapters/src/llm/provider-codecs/index.ts`
- Modify: `packages/provider-adapters/src/llm/catalog.ts`
- Create fixture directories for `google-gemini`, `alibaba-qwen`, `minimax`, `azure-openai`, `cloudflare-workers-ai`, and `pollinations`
- Test: `packages/provider-adapters/test/llm-special-policy-providers.test.ts`

**Interfaces:**
- Google binding pins its approved API-key placement.
- Qwen and MiniMax pin regional endpoint enum values; Renderer cannot enter a free-form regional route.
- Azure profile requires strict resource origin and deployment/model field; codec pins v1 path and `api-key` placement.
- Cloudflare profile requires bounded `account_id` and `gateway_id`; codec constructs the reviewed account/gateway path.
- Pollinations pins optional-auth behavior without treating arbitrary missing credentials as valid for other templates.

- [ ] **Step 1: Write failing policy-specific tests**

```ts
it("constructs Azure and Cloudflare routes from validated identifiers only", () => {
  expect(azureTarget(azureProfile)).toBe("https://resource.openai.azure.com/openai/v1/chat/completions");
  expect(cloudflareTarget(cloudflareProfile)).toBe(
    "https://gateway.ai.cloudflare.com/v1/account-id/gateway-id/compat/chat/completions",
  );
  expect(() => cloudflareTarget({ ...cloudflareProfile, config: { account_id: "../admin" } })).toThrow();
});
```

- [ ] **Step 2: Run special-policy tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/llm-special-policy-providers.test.ts`

Expected: FAIL because the codecs and strict config fields are absent.

- [ ] **Step 3: Implement thin codecs and closed profile validation**

Codecs may change only target construction, required headers, and explicitly
documented response envelope differences. They reuse the common bounded JSON,
Text result, operation, retry, cancellation, and redaction code. Strict config
identifiers use safe ASCII patterns and byte limits; no identifier may contain
slash, percent, query, fragment, whitespace, or control characters.

```ts
export function codecFor(binding: LlmProtocolBinding): LlmProviderCodec {
  switch (binding.codec) {
    case "openai-chat": return openAiChatCodec;
    case "azure-openai-v1": return azureOpenAiV1Codec;
    case "cloudflare-openai": return cloudflareOpenAiCodec;
  }
}
```

- [ ] **Step 4: Run all special-policy fixtures**

Run the command from Step 2 again.

Expected: PASS for six providers and every negative fixture.

- [ ] **Step 5: Commit special-policy providers**

```bash
git add packages/provider-adapters/src/llm/provider-codecs packages/provider-adapters/src/llm/catalog.ts tests/fixtures/providers/llm packages/provider-adapters/test/llm-special-policy-providers.test.ts
git commit -m "feat: add policy-specific llm providers"
```

---

### Task 6: Implement exact-loopback and proxy LLM providers

**Files:**
- Modify: `packages/provider-adapters/src/llm/catalog.ts`
- Modify: `packages/provider-adapters/src/llm/registration.ts`
- Create fixture directories for `ollama`, `oneapi`, and `litellm-proxy`
- Test: `packages/provider-adapters/test/llm-local-proxy-providers.test.ts`
- Test: `packages/provider-adapters/test/endpoint-policy.test.ts`

**Interfaces:**
- Ollama permits exact loopback HTTP and no required credential.
- OneAPI and LiteLLM Proxy permit exact HTTPS or exact loopback and an optional bearer secret fixed per profile.
- No adapter starts, imports, or manages a proxy runtime.

- [ ] **Step 1: Add failing local/proxy security tests**

```ts
it.each(["http://localhost:11434", "http://192.168.1.4:11434", "http://127.0.0.1:11434/path"])(
  "rejects unsafe local endpoint %s",
  (origin) => expect(() => profileFor("ollama", origin)).toThrow(),
);

it("accepts exact loopback and sends no Authorization for credential-free Ollama", async () => {
  await adapter.generate(TEXT_REQUEST, signal);
  expect(transport.requests[0]?.headers.authorization).toBeUndefined();
});
```

- [ ] **Step 2: Run local/proxy tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/llm-local-proxy-providers.test.ts packages/provider-adapters/test/endpoint-policy.test.ts`

Expected: FAIL until these bindings accept only the new exact loopback endpoint.

- [ ] **Step 3: Implement local/proxy registrations**

Use the same injected HTTP transport and common chat kernel. Reject redirects,
DNS hosts, IPv6 aliases, LAN IPs, Unix sockets, proxy environment variables,
and user-supplied headers. Optional credentials are resolved only when the
profile contains a credential reference and are never synthesized.

```ts
export function assertLlmEndpoint(binding: LlmProtocolBinding, profile: SafeProviderProfile): void {
  if (binding.endpoint_policy === "loopback" && profile.endpoint.kind !== "local-http") {
    throw new TypeError("LLM endpoint policy mismatch");
  }
  if (binding.endpoint_policy === "https-or-loopback" &&
      profile.endpoint.kind !== "https" && profile.endpoint.kind !== "local-http") {
    throw new TypeError("LLM endpoint policy mismatch");
  }
}
```

- [ ] **Step 4: Run local/proxy protocol and security tests**

Run the command from Step 2 again.

Expected: PASS.

- [ ] **Step 5: Commit local/proxy providers**

```bash
git add packages/provider-adapters/src/llm tests/fixtures/providers/llm packages/provider-adapters/test/llm-local-proxy-providers.test.ts packages/provider-adapters/test/endpoint-policy.test.ts
git commit -m "feat: add local and proxy llm providers"
```

---

### Task 7: Compose all LLM registrations in Utility by template identity

**Files:**
- Create: `apps/desktop/src/utility/provider/llm-composition.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/standard-services.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`

**Interfaces:**
- Produces `createUtilityLlmRegistration({ profile, snapshot, concurrency, http }): ProviderAdapterRegistration` and delegates protocol construction to `createLlmRegistration`.
- Dispatches by exact `template_id + template_version`, then verifies matching adapter/binding.
- Connection tests and Text resolution remain keyed by `profile_id`.

- [ ] **Step 1: Write failing Utility composition tests**

```ts
it("builds and resolves every enabled LLM template", async () => {
  for (const profile of enabledLlmProfiles()) {
    const host = hostFor(profile);
    expect((await host.listConnectionCapabilities()).map(({ profile_id }) => profile_id))
      .toContain(profile.profile_id);
    expect(host.retainCurrent().resolveText(selectionFor(profile))).toBeDefined();
  }
});

it("keeps two OpenAI profiles on separate connection and concurrency state", async () => {
  await Promise.all([host.testConnection(PROFILE_A, signal), host.testConnection(PROFILE_B, signal)]);
  expect(observedCredentialProfiles).toEqual([PROFILE_A, PROFILE_B]);
});
```

- [ ] **Step 2: Run Utility host tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility/agent-service.test.ts`

Expected: FAIL because Utility recognizes only the previous fixed adapter identities.

- [ ] **Step 3: Implement exact template composition**

Remove adapter-name chains for the new LLM family from `host.ts`; the focused
composition unit resolves the binding, validates the profile, creates the
registration, and returns one connection capability. Dormant disabled profiles
perform validation only and never acquire credentials or create network state.

```ts
export function createUtilityLlmRegistration(input: UtilityLlmRegistrationInput): ProviderAdapterRegistration {
  const binding = llmProtocolBindingForProfile(input.profile);
  return createLlmRegistration(input.profile, binding, {
    concurrency: input.concurrency,
    http: input.http,
    snapshot_id: input.snapshot.snapshot_id,
  });
}
```

- [ ] **Step 4: Run Utility composition and task execution tests**

Run the command from Step 2 again.

Expected: PASS for all twenty templates and same-provider multi-instance cases.

- [ ] **Step 5: Commit Utility LLM composition**

```bash
git add apps/desktop/src/utility/provider/llm-composition.ts apps/desktop/src/utility/provider/host.ts apps/desktop/src/utility/provider/index.ts apps/desktop/src/utility/index.ts apps/desktop/test
git commit -m "feat: compose llm profiles in utility"
```

---

### Task 8: Add per-profile model refresh and settings support

**Files:**
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/provider-utility-client.test.ts`
- Test: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`
- Test: `apps/desktop/test/provider-settings.test.tsx`

**Interfaces:**
- Adds `provider:model-refresh` command/event and `providers.refreshModels(profile_id)` preload method.
- Produces `ProviderModelCatalogRefresh = { profile_id; models; stale: false }`.
- Refresh creates a complete snapshot candidate and follows prepare -> persist -> activate.

- [ ] **Step 1: Add failing refresh isolation tests**

```ts
it("refreshes models for one profile without mutating its sibling", async () => {
  const refreshed = await coordinator.refreshModels(PROFILE_A);
  expect(refreshed.profile_id).toBe(PROFILE_A);
  expect(settings.current().profiles.find(isProfile(PROFILE_B))?.models).toEqual(MODELS_B);
});
```

Add request/response tests rejecting a provider ID, endpoint, or raw model list
from Renderer input.

- [ ] **Step 2: Run refresh boundary tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx`

Expected: FAIL because only workflow refresh exists.

- [ ] **Step 3: Implement explicit bounded model refresh**

Only bindings with a reviewed `models_path` support refresh. Parse at most
10,000 strict model entries and 1 MiB JSON, filter IDs through `modelIdSchema`,
sort/deduplicate, and keep the last valid model set on failure. A refresh does
not enable the profile or set a default.

```ts
const providerModelRefreshCommandSchema = z.object({
  profile_id: providerProfileIdSchema,
  request_id: requestIdSchema,
  schema_version: z.literal(1),
  timestamp: isoDateTimeSchema,
  type: z.literal("provider.model-refresh"),
}).strict();

export async function refreshLlmModels(profile: SafeProviderProfile, signal: AbortSignal) {
  const binding = llmProtocolBindingForProfile(profile);
  if (binding.models_path === null) throw new TypeError("Model refresh is unsupported");
  return parseBoundedModelCatalog(await requestModelCatalog(profile, binding, signal));
}
```

- [ ] **Step 4: Run refresh and settings tests**

Run the command from Step 2 again.

Expected: PASS; each row's refresh state is keyed by `profile_id`.

- [ ] **Step 5: Commit per-profile model refresh**

```bash
git add packages/contracts apps/desktop/src/utility apps/desktop/src/main apps/desktop/src/preload apps/desktop/src/renderer/src/features/settings apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test
git commit -m "feat: refresh llm models per profile"
```

---

### Task 9: Seal the LLM provider matrix and desktop flow

**Files:**
- Create: `tests/contract/llm-provider-matrix.test.ts`
- Modify: `tests/contract/provider-verification-fixture-matrix.test.ts`
- Modify: `tests/contract/provider-verification-production-boundaries.test.ts`
- Modify: `tests/e2e/provider-settings.electron.spec.ts`
- Modify: `tests/e2e/quick-create.electron.spec.ts`
- Modify: `scripts/run-provider-core-tests.mjs`
- Modify: `scripts/run-provider-verification-tests.mjs`

**Interfaces:**
- Matrix requires exactly twenty named LLM bindings, one success fixture, and the full error/cancellation set per binding.
- E2E diagnostics expose only safe profile ID, provider ID, model ID, and snapshot ID.

- [ ] **Step 1: Write failing completeness tests**

```ts
expect(llmMatrix.bindings).toHaveLength(20);
for (const binding of llmMatrix.bindings) {
  expect(binding.cases).toEqual(expect.arrayContaining([
    "success", "bad-request", "auth", "permission", "rate-limit",
    "server", "malformed", "oversized", "timeout", "cancelled",
  ]));
}
```

- [ ] **Step 2: Run matrix and E2E tests to capture RED**

Run: `pnpm vitest run tests/contract/llm-provider-matrix.test.ts tests/contract/provider-verification-fixture-matrix.test.ts tests/contract/provider-verification-production-boundaries.test.ts`

Expected: FAIL until every binding is included by the gates.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts`

Expected: FAIL until a named LLM profile can be created, selected, restarted,
and observed through safe diagnostics.

- [ ] **Step 3: Wire the exact matrix into existing provider gates**

Do not create a second generic test runner. Extend the current provider-core and
provider-verification runners with the exact new test files and preserve their
timeouts, reporters, coverage configuration, evidence paths, and fail-closed
behavior.

```js
const LLM_PROVIDER_TESTS = Object.freeze([
  "packages/provider-adapters/test/llm-binding-catalog.test.ts",
  "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
  "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
  "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
  "tests/contract/llm-provider-matrix.test.ts",
]);
```

- [ ] **Step 4: Run the complete LLM gate**

Run: `pnpm typecheck`

Expected: PASS.

Run: `pnpm test:provider-core`

Expected: PASS.

Run: `pnpm test:provider-verification`

Expected: PASS with all twenty bindings represented.

Run: `pnpm quality:self-contained -- --enforce`

Expected: exit 0 with no findings.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts`

Expected: PASS.

- [ ] **Step 5: Commit the LLM verification gate**

```bash
git add tests/contract tests/e2e scripts/run-provider-core-tests.mjs scripts/run-provider-verification-tests.mjs
git commit -m "test: seal llm provider expansion"
```

## LLM Completion Checkpoint

Before starting the direct TTS plan, run from a clean worktree:

```bash
pnpm typecheck
pnpm test:provider-core
pnpm test:provider-verification
pnpm test:standard-pipeline
pnpm quality:self-contained -- --enforce
git status --short
```

Expected: every command exits 0 and `git status --short` is empty. Review the
twenty-binding matrix, two-instance Text execution test, connection/model
refresh isolation tests, and safe desktop trace as the Slice B evidence bundle.
