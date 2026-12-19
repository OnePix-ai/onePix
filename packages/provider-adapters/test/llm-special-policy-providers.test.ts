import {
  lstat,
  mkdtemp,
  mkdir,
  open,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ModelDescriptor,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import * as providerAdapters from "@onepix/provider-adapters";
import {
  buildLlmChatRequest,
  assertProfileMatchesTemplate,
  codecFor,
  createLlmRegistration,
  createProviderFailure,
  createProfileFromTemplate,
  LlmTextAdapter,
  listLlmProtocolBindings,
  parseBoundedProviderJson,
  providerTemplateById,
  ProviderConcurrencyRegistry,
  type LlmProtocolBinding,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "@onepix/provider-adapters/node";

import {
  freezeLlmValue,
  snapshotLlmData,
} from "../src/llm/runtime-snapshot.js";
import { openAiCompatibleLlmBinding } from "../src/llm/openai-compatible-binding.js";

const PROVIDER_IDS = [
  "google-gemini",
  "alibaba-qwen",
  "minimax",
  "azure-openai",
  "cloudflare-workers-ai",
  "pollinations",
] as const;
const providerIdSchema = z.enum(PROVIDER_IDS);
type SpecialProviderId = z.infer<typeof providerIdSchema>;

const FIXTURE_ROOT = fileURLToPath(new URL(
  "../../../tests/fixtures/providers/llm/",
  import.meta.url,
));
const EVIDENCE_PATH = fileURLToPath(new URL(
  "./fixtures/llm-binding-evidence-v1.json",
  import.meta.url,
));
const PROFILE_ID = "provider_profile_01j50000000000000000000000" as ProviderProfileId;
const CREDENTIAL_REF = "credential_01j50000000000000000000000" as const;
const SECOND_PROFILE_ID = "provider_profile_01j50000000000000000000001" as ProviderProfileId;
const SNAPSHOT_ID = `provider_snapshot_${"5".repeat(64)}` as ProviderSnapshotId;
const MAX_FIXTURE_BYTES = 64 * 1024;

const canonicalPathSchema = z.string().refine((value) =>
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.includes("//") &&
  !value.endsWith("/") &&
  !/[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value)
);
const placementSchema = z.union([
  z.object({ kind: z.literal("bearer") }).strict(),
  z.object({
    kind: z.literal("header-api-key"),
    name: z.enum(["api-key", "x-goog-api-key"]),
  }).strict(),
]);
const expectedFailureSchema = z.object({
  code: z.enum([
    "AUTHENTICATION_FAILED",
    "CANCELLED",
    "CONFIG_INVALID",
    "PERMISSION_DENIED",
    "RATE_LIMITED",
    "TIMEOUT",
    "UPSTREAM_REJECTED",
    "UPSTREAM_UNAVAILABLE",
    "OUTPUT_INVALID",
  ]),
  phase: z.enum(["cancel", "configure", "connect", "decode", "submit"]),
  retry_after_ms: z.number().int().nonnegative().max(60_000).optional(),
  retryable: z.boolean(),
}).strict();
const ordinaryStatusCaseSchema = z.object({
  body: z.string().max(1_024),
  expected: expectedFailureSchema,
  headers: z.object({}).strict(),
  kind: z.literal("http-status"),
  name: z.enum(["bad-request", "authentication", "permission", "server"]),
  status: z.union([z.literal(400), z.literal(401), z.literal(403), z.literal(500)]),
}).strict();
const rateLimitCaseSchema = z.object({
  body: z.string().max(1_024),
  expected: expectedFailureSchema,
  headers: z.object({ "retry-after": z.string().regex(/^(?:0|[1-9][0-9]{0,2})$/u) }).strict(),
  kind: z.literal("http-status"),
  name: z.literal("rate-limit"),
  status: z.literal(429),
}).strict();
const responseCaseSchema = z.object({
  body: z.string().max(16_384),
  expected: expectedFailureSchema,
  headers: z.object({}).strict(),
  kind: z.literal("response"),
  name: z.enum(["malformed-json", "duplicate-keys", "multiple-choices"]),
  status: z.literal(200),
}).strict();
const transportCaseSchema = z.object({
  expected: expectedFailureSchema,
  kind: z.literal("transport"),
  name: z.literal("timeout"),
}).strict();
const cancellationCaseSchema = z.object({
  expected: expectedFailureSchema,
  kind: z.literal("cancellation"),
  name: z.literal("cancellation"),
}).strict();
const oversizedCaseSchema = z.object({
  body: z.object({
    byte: z.number().int().min(0).max(255),
    length: z.number().int().min(1024 * 1024 + 1).max(8 * 1024 * 1024),
  }).strict(),
  expected: expectedFailureSchema,
  headers: z.object({}).strict(),
  kind: z.literal("oversized-status"),
  name: z.literal("oversized-non2xx"),
  status: z.union([z.literal(401), z.literal(403), z.literal(429), z.literal(500)]),
}).strict();
const errorCaseSchema = z.union([
  ordinaryStatusCaseSchema,
  rateLimitCaseSchema,
  responseCaseSchema,
  transportCaseSchema,
  cancellationCaseSchema,
  oversizedCaseSchema,
]);
const fixtureSchema = z.object({
  authority: z.object({
    binding: z.object({
      auth: z.enum(["bearer", "api-key"]),
      base_path: z.string().max(64),
      chat_path: canonicalPathSchema,
      codec: z.enum(["openai-chat", "azure-openai-v1", "cloudflare-openai"]),
      credential_placement: placementSchema,
      endpoint_policy: z.enum(["fixed-https", "resource-https"]),
      models_path: canonicalPathSchema.nullable(),
      stream: z.literal(false),
    }).strict(),
    template: z.object({
      allowed_origins: z.array(z.string().url()).min(1).max(3).optional(),
      credential_kind: z.enum(["bearer", "api-key"]),
      default_origin: z.string().url(),
      endpoint_kind: z.literal("https"),
    }).strict(),
  }).strict(),
  config: z.object({ account_id: z.string().optional() }).strict(),
  endpoint_origin: z.string().url(),
  error_cases: z.array(errorCaseSchema).length(11),
  model_id: z.string().min(1).max(256),
  protocol_source: z.object({
    reviewed_at: z.literal("2026-08-15"),
    url: z.string().url(),
  }).strict(),
  request: z.object({
    body: z.string().min(1).max(16_384),
    credential_placement: placementSchema,
    headers: z.object({
      accept: z.literal("application/json"),
      "content-type": z.literal("application/json"),
    }).strict(),
    method: z.literal("POST"),
    target: z.string().url(),
  }).strict(),
  response: z.object({
    body: z.string().min(1).max(16_384),
    expected: z.object({
      adapter: z.object({ id: z.literal("llm-text"), version: z.literal("1.0.0") }).strict(),
      diagnostics: z.tuple([]),
      response: z.string(),
      response_format: z.literal("text"),
      usage: z.object({
        input_tokens: z.number().int().nonnegative(),
        output_tokens: z.number().int().nonnegative(),
        total_tokens: z.number().int().nonnegative(),
      }).strict(),
    }).strict(),
    headers: z.object({}).strict(),
    status: z.literal(200),
  }).strict(),
  template_id: providerIdSchema,
  template_version: z.literal(1),
}).strict().superRefine((fixture, context) => {
  const names = fixture.error_cases.map(({ name }) => name);
  const expectedNames = [
    "bad-request",
    "authentication",
    "permission",
    "rate-limit",
    "server",
    "malformed-json",
    "duplicate-keys",
    "multiple-choices",
    "timeout",
    "cancellation",
    "oversized-non2xx",
  ];
  if (names.length !== new Set(names).size ||
      expectedNames.some((name) => !names.includes(name as typeof names[number]))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Incomplete error matrix" });
  }
});
type SpecialFixture = z.infer<typeof fixtureSchema>;

const evidenceSchema = z.object({
  providers: z.array(z.object({
    binding: z.object({
      auth: z.enum(["bearer", "api-key", "none", "optional-bearer"]),
      base_path: z.string().max(64),
      chat_path: canonicalPathSchema,
      codec: z.enum(["openai-chat", "azure-openai-v1", "cloudflare-openai"]),
      credential_placement: placementSchema.nullable(),
      endpoint_policy: z.enum([
        "fixed-https",
        "resource-https",
        "https-or-loopback",
        "loopback",
      ]),
      models_path: canonicalPathSchema.nullable(),
      stream: z.literal(false),
    }).strict(),
    provider_id: z.string(),
    reviewed_at: z.literal("2026-08-15"),
    sources: z.object({
      auth: z.array(z.string().url()).min(1).max(4),
      base_path: z.array(z.string().url()).min(1).max(4),
      chat_path: z.array(z.string().url()).min(1).max(4),
      codec: z.array(z.string().url()).min(1).max(4),
      models_path: z.array(z.string().url()).min(1).max(4),
      origin: z.array(z.string().url()).min(1).max(4),
    }).strict(),
    template: z.object({
      allowed_origins: z.array(z.string().url()).min(1).max(3).optional(),
      credential_kind: z.enum(["bearer", "api-key", "none"]),
      default_origin: z.string().url(),
      endpoint_kind: z.enum(["https", "local-http"]),
    }).strict(),
    template_id: z.string(),
    template_version: z.literal(1),
  }).strict()).length(20),
  schema_version: z.literal(1),
}).strict();

const evidence = evidenceSchema.parse(parseBoundedProviderJson(
  new Uint8Array(await readFile(EVIDENCE_PATH)),
));

function parseFixture(value: unknown): SpecialFixture {
  return freezeLlmValue(fixtureSchema.parse(snapshotLlmData(value)));
}

async function loadFixture(
  providerIdValue: unknown,
  fixtureRoot = FIXTURE_ROOT,
  afterValidation: (manifestPath: string) => Promise<void> = async () => undefined,
): Promise<SpecialFixture> {
  const providerId = providerIdSchema.parse(providerIdValue);
  if (!isAbsolute(fixtureRoot)) throw new TypeError("Special LLM fixture root is invalid");
  const rootInfo = await lstat(fixtureRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new TypeError("Special LLM fixture root is invalid");
  }
  const canonicalRoot = await realpath(fixtureRoot);
  if (resolve(fixtureRoot) !== canonicalRoot) {
    throw new TypeError("Special LLM fixture root is invalid");
  }
  const providerDirectory = resolve(canonicalRoot, providerId);
  const manifestPath = resolve(providerDirectory, "manifest.json");
  if (
    !providerDirectory.startsWith(`${canonicalRoot}${sep}`) ||
    !manifestPath.startsWith(`${providerDirectory}${sep}`)
  ) {
    throw new TypeError("Special LLM fixture path is invalid");
  }
  const directoryInfo = await lstat(providerDirectory);
  const manifestInfo = await lstat(manifestPath, { bigint: true });
  if (
    !directoryInfo.isDirectory() ||
    directoryInfo.isSymbolicLink() ||
    !manifestInfo.isFile() ||
    manifestInfo.isSymbolicLink() ||
    manifestInfo.size <= 0n ||
    manifestInfo.size > BigInt(MAX_FIXTURE_BYTES) ||
    await realpath(providerDirectory) !== providerDirectory ||
    await realpath(manifestPath) !== manifestPath
  ) {
    throw new TypeError("Special LLM fixture path is invalid");
  }
  const manifestHandle = await open(
    manifestPath,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
  );
  let bytes: Uint8Array;
  try {
    const openedInfo = await manifestHandle.stat({ bigint: true });
    if (
      !openedInfo.isFile() ||
      openedInfo.dev !== manifestInfo.dev ||
      openedInfo.ino !== manifestInfo.ino ||
      openedInfo.size !== manifestInfo.size
    ) {
      throw new TypeError("Special LLM fixture changed before read");
    }
    await afterValidation(manifestPath);
    bytes = new Uint8Array(await manifestHandle.readFile());
    const openedAfterRead = await manifestHandle.stat({ bigint: true });
    const rootAfterRead = await lstat(fixtureRoot);
    const directoryAfterRead = await lstat(providerDirectory);
    const manifestAfterRead = await lstat(manifestPath, { bigint: true });
    if (
      BigInt(bytes.byteLength) !== openedInfo.size ||
      openedAfterRead.dev !== openedInfo.dev ||
      openedAfterRead.ino !== openedInfo.ino ||
      openedAfterRead.size !== openedInfo.size ||
      openedAfterRead.mtimeNs !== openedInfo.mtimeNs ||
      openedAfterRead.ctimeNs !== openedInfo.ctimeNs ||
      rootAfterRead.dev !== rootInfo.dev ||
      rootAfterRead.ino !== rootInfo.ino ||
      !rootAfterRead.isDirectory() ||
      rootAfterRead.isSymbolicLink() ||
      directoryAfterRead.dev !== directoryInfo.dev ||
      directoryAfterRead.ino !== directoryInfo.ino ||
      !directoryAfterRead.isDirectory() ||
      directoryAfterRead.isSymbolicLink() ||
      manifestAfterRead.dev !== openedInfo.dev ||
      manifestAfterRead.ino !== openedInfo.ino ||
      !manifestAfterRead.isFile() ||
      manifestAfterRead.isSymbolicLink() ||
      await realpath(fixtureRoot) !== canonicalRoot ||
      await realpath(providerDirectory) !== providerDirectory ||
      await realpath(manifestPath) !== manifestPath
    ) {
      throw new TypeError("Special LLM fixture changed during read");
    }
  } finally {
    await manifestHandle.close();
  }
  const fixture = parseFixture(parseBoundedProviderJson(bytes));
  if (fixture.template_id !== providerId) {
    throw new TypeError("Special LLM fixture identity is invalid");
  }
  return fixture;
}

function bindingFor(providerId: SpecialProviderId): LlmProtocolBinding {
  const binding = listLlmProtocolBindings().find(({ provider_id }) =>
    provider_id === providerId
  );
  if (binding === undefined) throw new TypeError("Missing special LLM binding");
  return binding;
}

function profileFor(
  fixture: SpecialFixture,
  profileId: ProviderProfileId = PROFILE_ID,
): SafeProviderProfileV4 {
  const base = createProfileFromTemplate({
    alias: `${fixture.template_id}-policy`,
    profile_id: profileId,
    template_id: fixture.template_id,
  });
  return safeProviderProfileV4Schema.parse({
    ...base,
    config: { ...base.config, ...fixture.config },
    credential_ref: CREDENTIAL_REF,
    enabled: true,
    endpoint: {
      ...base.endpoint,
      origin: fixture.endpoint_origin,
    },
    models: [{ ...base.models[0], model_id: fixture.model_id }],
  });
}

function requestFor(profile: SafeProviderProfileV4): TextGenerationRequest {
  return {
    correlation_id: "correlation_01j50000000000000000000000",
    max_output_tokens: 64,
    prompt: "Return one quiet city.",
    response_format: "text",
    selection: {
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
    task_id: "task_01j50000000000000000000000",
    temperature: 0.25,
  };
}

function facts(binding: LlmProtocolBinding): SpecialFixture["authority"]["binding"] {
  const {
    provider_id: _providerId,
    template_id: _templateId,
    template_version: _templateVersion,
    ...bindingFacts
  } = binding;
  return fixtureSchema.shape.authority.shape.binding.parse(bindingFacts);
}

function responseFrom(
  body: string | Uint8Array,
  status: number,
  headers: Readonly<Record<string, string>>,
): ProviderHttpResponse {
  return {
    body: typeof body === "string" ? new TextEncoder().encode(body) : body,
    headers,
    status,
  };
}

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #next = 1;

  now(): number {
    return this.nowMs;
  }

  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#next;
    this.#next += 1;
    this.timers.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.timers.delete(handle);
  }
}

type HttpScript = ProviderHttpResponse | ProviderOperationError |
  ((input: ProviderHttpRequestInput) => Promise<ProviderHttpResponse>);

class ScriptedHttp {
  readonly requests: ProviderHttpRequestInput[] = [];
  readonly scripts: HttpScript[];

  constructor(...scripts: HttpScript[]) {
    this.scripts = [...scripts];
  }

  async request(
    input: ProviderHttpRequestInput,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new TypeError("Unexpected HTTP request");
    if (script instanceof ProviderOperationError) throw script;
    return typeof script === "function" ? script(input) : script;
  }
}

function adapterFor(
  fixture: SpecialFixture,
  http: ScriptedHttp,
  options: {
    clock?: ManualClock;
    concurrency?: ProviderConcurrencyRegistry;
    profile?: SafeProviderProfileV4;
  } = {},
): { adapter: LlmTextAdapter; clock: ManualClock; profile: SafeProviderProfileV4 } {
  const profile = options.profile ?? profileFor(fixture);
  const clock = options.clock ?? new ManualClock();
  return {
    adapter: new LlmTextAdapter(
      profile,
      profile.models[0]!,
      bindingFor(fixture.template_id),
      {
        clock,
        concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
        http,
        snapshot_id: SNAPSHOT_ID,
      },
    ),
    clock,
    profile,
  };
}

async function expectFailure(
  promise: Promise<unknown>,
  expected: z.infer<typeof expectedFailureSchema>,
): Promise<ProviderOperationError> {
  const error: unknown = await promise.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: expected });
  if (!(error instanceof ProviderOperationError)) {
    throw new TypeError("Expected provider operation failure");
  }
  return error;
}

function providerCoreTimeout(): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code: "TIMEOUT",
    correlation_id: "correlation_00000000000000000000000000",
    detail: "Provider operation failed",
    phase: "connect",
    provider_id: "provider-core",
    retryable: true,
  }));
}

const temporaryRoots: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) =>
    rm(path, { force: true, recursive: true })
  ));
});

describe("special-policy LLM provider authority", () => {
  it("keeps the six-item fixture set exact", async () => {
    const fixtures = await Promise.all(PROVIDER_IDS.map((providerId) =>
      loadFixture(providerId)
    ));
    expect(fixtures.map(({ template_id }) => template_id)).toEqual(PROVIDER_IDS);
  });

  it.each(PROVIDER_IDS)("locks %s fixture, evidence, binding, and template", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const binding = bindingFor(providerId);
    const template = providerTemplateById(providerId);
    const providerEvidence = evidence.providers.find((candidate) =>
      candidate.provider_id === providerId
    );
    expect(providerEvidence).toBeDefined();
    expect(facts(binding)).toEqual(fixture.authority.binding);
    expect(providerEvidence?.binding).toEqual(fixture.authority.binding);
    expect(template?.profile_defaults.credential_kind).toBe(
      fixture.authority.template.credential_kind,
    );
    expect(template?.profile_defaults.endpoint).toMatchObject({
      kind: fixture.authority.template.endpoint_kind,
      origin: fixture.authority.template.default_origin,
    });
    expect(providerEvidence?.template).toEqual({
      allowed_origins: fixture.authority.template.allowed_origins,
      credential_kind: fixture.authority.template.credential_kind,
      default_origin: fixture.authority.template.default_origin,
      endpoint_kind: fixture.authority.template.endpoint_kind,
    });
    expect(Object.values(providerEvidence!.sources).flat()).toContain(
      fixture.protocol_source.url,
    );
  });

  it("exports the finite codecFor API", () => {
    expect(providerAdapters).toHaveProperty("codecFor");
  });

  it("binds an exact detached binding and snapshots hostile codec profile inputs", async () => {
    const fixture = await loadFixture("azure-openai");
    const profile = profileFor(fixture);
    const mutableBinding = { ...bindingFor("azure-openai") };
    const codec = codecFor(mutableBinding);
    expect(Object.isFrozen(codec)).toBe(true);
    expect(codec.id).toBe("azure-openai-v1");
    mutableBinding.chat_path = "/admin";
    expect(codec.chatTarget(profile).href).toBe(fixture.request.target);

    let getterReads = 0;
    const accessor = Object.defineProperty({ ...profile }, "config", {
      enumerable: true,
      get() {
        getterReads += 1;
        return profile.config;
      },
    });
    expect(() => codec.chatTarget(accessor)).toThrow(TypeError);
    expect(getterReads).toBe(0);

    for (const forged of [
      { ...bindingFor("azure-openai"), base_path: "/v1" },
      { ...bindingFor("azure-openai"), codec: "openai-chat" as const },
      { ...bindingFor("azure-openai"), template_version: 2 },
    ]) {
      expect(() => Reflect.apply(codecFor, undefined, [forged])).toThrow(TypeError);
    }
  });

  it("rejects profiles outside the binding's exact template authority", async () => {
    const openAiBinding = listLlmProtocolBindings().find(({ provider_id }) =>
      provider_id === "openai"
    );
    if (openAiBinding === undefined) throw new TypeError("Missing OpenAI binding");
    const minimaxProfile = profileFor(await loadFixture("minimax"));
    const customBase = createProfileFromTemplate({
      alias: "custom-authority",
      profile_id: SECOND_PROFILE_ID,
      template_id: "openai-compatible",
    });
    const customProfile = safeProviderProfileV4Schema.parse({
      ...customBase,
      credential_ref: CREDENTIAL_REF,
      enabled: true,
      endpoint: {
        kind: "https",
        origin: "https://custom-authority.example",
        proxy: null,
      },
      models: [{ ...customBase.models[0], model_id: "custom-model" }],
      result_origins: ["https://custom-authority.example"],
    });
    const moonshotBase = createProfileFromTemplate({
      alias: "moonshot-authority",
      profile_id: PROFILE_ID,
      template_id: "moonshot",
    });
    const moonshotProfile = safeProviderProfileV4Schema.parse({
      ...moonshotBase,
      credential_ref: CREDENTIAL_REF,
      enabled: true,
      models: [{ ...moonshotBase.models[0], model_id: "moonshot-v1-8k" }],
    });
    const legacyCustomProfile = safeProviderProfileV4Schema.parse({
      ...customProfile,
      models: customProfile.models.map((model) => ({
        ...model,
        provider_id: "fixture-provider",
      })),
      provider_id: "fixture-provider",
    });

    const openAiCodec = codecFor(openAiBinding);
    expect(() => openAiCodec.chatTarget(minimaxProfile)).toThrow(TypeError);
    expect(() => openAiCodec.chatTarget(customProfile)).toThrow(TypeError);
    const customCodec = codecFor(openAiCompatibleLlmBinding);
    expect(() => customCodec.chatTarget(moonshotProfile)).toThrow(TypeError);
    expect(customCodec.chatTarget(customProfile).href).toBe(
      "https://custom-authority.example/v1/chat/completions",
    );
    expect(customCodec.chatTarget(legacyCustomProfile).href).toBe(
      "https://custom-authority.example/v1/chat/completions",
    );
  });

  it.each(PROVIDER_IDS)("builds the reviewed canonical %s chat request", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const request = buildLlmChatRequest(
      bindingFor(providerId),
      profileFor(fixture),
      requestFor(profileFor(fixture)),
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    expect(request.method).toBe(fixture.request.method);
    if (!("target" in request)) throw new TypeError("Expected canonical request target");
    expect(request.target.href).toBe(fixture.request.target);
    expect(new TextDecoder().decode(request.body)).toBe(fixture.request.body);
    expect(request.credential?.placements).toEqual([
      fixture.request.credential_placement,
    ]);
  });
});

describe("closed special endpoint policies", () => {
  it("pins Azure resource origin policy in template authority", async () => {
    const fixture = await loadFixture("azure-openai");
    const template = providerTemplateById("azure-openai");
    expect(template.editable_fields).toContainEqual({
      endpoint_policy: "single-label-https-suffix",
      hostname_suffixes: ["openai.azure.com", "services.ai.azure.com"],
      kind: "origin",
      name: "origin",
      placeholder: "https://resource.openai.azure.com",
    });
    const profile = profileFor(fixture);
    for (const origin of [
      "https://northwind.openai.azure.com",
      "https://northwind.services.ai.azure.com",
    ]) {
      expect(assertProfileMatchesTemplate({
        ...profile,
        endpoint: { kind: "https", origin, proxy: null },
      })).toMatchObject({ endpoint: { origin } });
    }
    for (const origin of [
      "https://evil.invalid",
      "https://northwind.openai.azure.com.evil.invalid",
      "https://nested.northwind.openai.azure.com",
    ]) {
      expect(() => assertProfileMatchesTemplate({
        ...profile,
        endpoint: { kind: "https", origin, proxy: null },
      })).toThrow(TypeError);
    }
  });

  it("uses a dedicated workspace policy for Qwen and closed origins for MiniMax", async () => {
    for (const providerId of ["alibaba-qwen", "minimax"] as const) {
      const fixture = await loadFixture(providerId);
      const template = providerTemplateById(providerId);
      expect(template?.editable_fields).toContainEqual({
        kind: "origin",
        name: "origin",
        ...(providerId === "alibaba-qwen" ? { endpoint_policy: "bailian-chat" } : { options: fixture.authority.template.allowed_origins! }),
      });
    }
  });

  it("keeps Cloudflare on the direct account route without gateway or raw paths", async () => {
    const fixture = await loadFixture("cloudflare-workers-ai");
    const template = providerTemplateById("cloudflare-workers-ai");
    expect(template?.editable_fields.map(({ name }) => name)).toEqual([
      "concurrency",
      "total_timeout_ms",
      "base_path",
      "account_id",
      "model_id",
    ]);
    expect(JSON.stringify(template)).not.toContain("gateway_id");
    expect(template?.editable_fields.some((field) =>
      field.kind === "single-line" &&
      (field.name === "base_path" || field.name === "chat_path")
    )).toBe(false);
    expect(fixture.request.target).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${fixture.config.account_id}/ai/v1/chat/completions`,
    );
  });

  it("keeps Google x-goog-api-key, Xiaomi-independent Azure api-key, and Pollinations Bearer", async () => {
    const google = await loadFixture("google-gemini");
    const azure = await loadFixture("azure-openai");
    const pollinations = await loadFixture("pollinations");
    expect(google.request.credential_placement).toEqual({
      kind: "header-api-key",
      name: "x-goog-api-key",
    });
    expect(azure.request.credential_placement).toEqual({
      kind: "header-api-key",
      name: "api-key",
    });
    expect(pollinations.request.credential_placement).toEqual({ kind: "bearer" });
  });
});

describe("special-policy LLM runtime table", () => {
  it.each(PROVIDER_IDS)("sends exact %s bytes and decodes strict success", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const http = new ScriptedHttp(responseFrom(
      fixture.response.body,
      fixture.response.status,
      fixture.response.headers,
    ));
    const { adapter, clock, profile } = adapterFor(fixture, http);
    const binding = bindingFor(providerId);
    expect(assertProfileMatchesTemplate(profile)).toEqual(profile);
    expect(createLlmRegistration(profile, binding, {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    }).profile_id).toBe(profile.profile_id);

    await expect(adapter.generate(
      requestFor(profile),
      new AbortController().signal,
    )).resolves.toEqual({ ...fixture.response.expected, reported_model_id: JSON.parse(fixture.response.body).model });
    expect(http.requests).toHaveLength(1);
    const sent = http.requests[0]!;
    expect("target" in sent ? sent.target.href : undefined).toBe(fixture.request.target);
    expect(sent.method).toBe(fixture.request.method);
    expect(sent.headers).toEqual(fixture.request.headers);
    expect(new TextDecoder().decode(sent.body)).toBe(fixture.request.body);
    expect(sent.credential?.placements).toEqual([
      fixture.request.credential_placement,
    ]);
    expect(sent.credential?.purpose).toMatchObject({
      authorization: fixture.authority.binding.auth,
      profile_id: profile.profile_id,
      provider_id: providerId,
    });
    expect(sent).not.toHaveProperty("origin");
    expect(sent).not.toHaveProperty("path");
    expect(sent).not.toHaveProperty("query");
    expect(JSON.stringify(fixture)).not.toContain(CREDENTIAL_REF);
  });

  it.each(PROVIDER_IDS)("maps the complete redacted %s error matrix", async (providerId) => {
    const fixture = await loadFixture(providerId);
    for (const errorCase of fixture.error_cases) {
      let response: ProviderHttpResponse | ProviderOperationError | undefined;
      const controller = new AbortController();
      if (errorCase.kind === "cancellation") {
        controller.abort();
      } else if (errorCase.kind === "transport") {
        response = providerCoreTimeout();
      } else if (errorCase.kind === "oversized-status") {
        const body = new Uint8Array(errorCase.body.length);
        body.fill(errorCase.body.byte);
        response = responseFrom(body, errorCase.status, errorCase.headers);
      } else {
        response = responseFrom(errorCase.body, errorCase.status, errorCase.headers);
      }
      const http = response === undefined ? new ScriptedHttp() : new ScriptedHttp(response);
      const { adapter, profile } = adapterFor(fixture, http);
      const error = await expectFailure(
        adapter.generate(requestFor(profile), controller.signal),
        errorCase.expected,
      );
      expect(error.failure).toMatchObject({
        adapter: { id: "llm-text", version: "1.0.0" },
        provider_id: providerId,
      });
      expect(JSON.stringify(error)).not.toContain("fixture-private-body");
      expect(JSON.stringify(error)).not.toContain(fixture.request.target);
      expect(JSON.stringify(error)).not.toContain(CREDENTIAL_REF);
      expect(http.requests).toHaveLength(errorCase.kind === "cancellation" ? 0 : 1);
    }
  });

  it.each(PROVIDER_IDS)("uses only the reviewed %s model catalog path", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const binding = bindingFor(providerId);
    const profile = profileFor(fixture);
    const http = binding.models_path === null
      ? new ScriptedHttp()
      : new ScriptedHttp(responseFrom(JSON.stringify({
        data: [{ id: fixture.model_id, object: "model" }],
        object: "list",
      }), 200, {}));
    const { adapter } = adapterFor(fixture, http, { profile });
    if (binding.models_path === null) {
      await expectFailure(
        adapter.testConnection(new AbortController().signal),
        { code: "CONFIG_INVALID", phase: "configure", retryable: false },
      );
      expect(http.requests).toHaveLength(0);
    } else {
      await expect(adapter.testConnection(new AbortController().signal))
        .resolves.toBeUndefined();
      expect(http.requests).toHaveLength(1);
      const sent = http.requests[0]!;
      expect("target" in sent ? sent.target.href : undefined).toBe(
        `${fixture.endpoint_origin}${binding.base_path}${binding.models_path}`,
      );
    }
  });

  it("accepts every closed Qwen and MiniMax origin and rejects every other HTTPS origin", async () => {
    for (const providerId of ["alibaba-qwen", "minimax"] as const) {
      const fixture = await loadFixture(providerId);
      const profile = profileFor(fixture);
      for (const origin of fixture.authority.template.allowed_origins!) {
        const selected = safeProviderProfileV4Schema.parse({
          ...profile,
          endpoint: { kind: "https", origin, proxy: null },
        });
        const input = buildLlmChatRequest(
          bindingFor(providerId),
          selected,
          requestFor(selected),
          { deadline_at_ms: 10_000, now_ms: 0 },
        );
        expect("target" in input ? input.target.origin : undefined).toBe(origin);
      }
      expect(() => buildLlmChatRequest(
        bindingFor(providerId),
        safeProviderProfileV4Schema.parse({
          ...profile,
          endpoint: { kind: "https", origin: "https://evil.invalid", proxy: null },
        }),
        requestFor(profile),
        { deadline_at_ms: 10_000, now_ms: 0 },
      )).toThrow(TypeError);
    }
  });

  it("rejects Azure attacker origins and Cloudflare ambiguous accounts before HTTP", async () => {
    const azure = await loadFixture("azure-openai");
    const azureProfile = profileFor(azure);
    const cloudflare = await loadFixture("cloudflare-workers-ai");
    const cloudflareProfile = profileFor(cloudflare);
    const badAzureOrigins = [
      "https://resource.openai.azure.com",
      "https://evil.invalid",
      "https://northwind.openai.azure.com.evil.invalid",
      "https://nested.northwind.openai.azure.com",
      "https://user@northwind.openai.azure.com",
      "https://northwind.openai.azure.com/path",
      "https://northwind.openai.azure.com?api-version=preview",
      "https://northwind.openai.azure.com#fragment",
      "https://*.openai.azure.com",
      "https://xn--nwind-9za.openai.azure.com",
    ];
    for (const origin of badAzureOrigins) {
      const http = new ScriptedHttp();
      const clock = new ManualClock();
      expect(() => new LlmTextAdapter(
        { ...azureProfile, endpoint: { kind: "https", origin, proxy: null } },
        azureProfile.models[0]!,
        bindingFor("azure-openai"),
        {
          clock,
          concurrency: new ProviderConcurrencyRegistry(clock),
          http,
          snapshot_id: SNAPSHOT_ID,
        },
      )).toThrow(TypeError);
      expect(http.requests).toHaveLength(0);
    }
    for (const accountId of [
      "replace-with-account-id",
      "",
      "../admin",
      "account/id",
      "account%2Fid",
      "account\\id",
      "account?id",
      "account#id",
      "account id",
      "a".repeat(65),
    ]) {
      const candidate = {
        ...cloudflareProfile,
        config: { ...cloudflareProfile.config, account_id: accountId },
      };
      const http = new ScriptedHttp();
      const clock = new ManualClock();
      try {
        const adapter = new LlmTextAdapter(
          candidate,
          candidate.models[0]!,
          bindingFor("cloudflare-workers-ai"),
          {
            clock,
            concurrency: new ProviderConcurrencyRegistry(clock),
            http,
            snapshot_id: SNAPSHOT_ID,
          },
        );
        await expectFailure(
          adapter.generate(requestFor(cloudflareProfile), new AbortController().signal),
          { code: "CONFIG_INVALID", phase: "configure", retryable: false },
        );
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
      }
      expect(http.requests).toHaveLength(0);
    }
  });

  it.each(PROVIDER_IDS)("rejects forged %s authority before HTTP", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const profile = profileFor(fixture);
    const binding = bindingFor(providerId);
    const model = profile.models[0]!;
    const http = new ScriptedHttp();
    const clock = new ManualClock();
    const dependencies = {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    };
    const badPlacement = binding.auth === "api-key"
      ? { kind: "bearer" as const }
      : { kind: "header-api-key" as const, name: "api-key" as const };
    const attempts: Array<readonly [SafeProviderProfileV4, ModelDescriptor, LlmProtocolBinding]> = [
      [{ ...profile, config: { ...profile.config, base_path: "/admin" } }, model, binding],
      [{ ...profile, template_version: 2 }, model, binding],
      [{ ...profile, adapter: { id: "forged", version: "1.0.0" } }, model, binding],
      [profile, { ...model, model_id: "forged-model" }, binding],
      [profile, model, { ...binding, chat_path: "/responses" }],
      [profile, model, {
        ...binding,
        codec: binding.codec === "openai-chat"
          ? "azure-openai-v1" as const
          : "openai-chat" as const,
      }],
      [profile, model, { ...binding, credential_placement: badPlacement }],
    ];
    for (const [candidateProfile, candidateModel, candidateBinding] of attempts) {
      expect(() => new LlmTextAdapter(
        candidateProfile,
        candidateModel,
        candidateBinding,
        dependencies,
      )).toThrow(TypeError);
    }
    expect(http.requests).toHaveLength(0);
  });

  it("contains hostile profile boundaries without executing accessors", async () => {
    const fixture = await loadFixture("cloudflare-workers-ai");
    const profile = profileFor(fixture);
    const binding = bindingFor("cloudflare-workers-ai");
    const clock = new ManualClock();
    const http = new ScriptedHttp();
    const dependencies = {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    };
    let getterReads = 0;
    const accessor = Object.defineProperty({ ...profile }, "config", {
      enumerable: true,
      get() {
        getterReads += 1;
        return profile.config;
      },
    });
    const proxy = new Proxy(profile, {
      ownKeys() {
        throw new Error("hostile proxy");
      },
    });
    const symbol = { ...profile, [Symbol("route")]: "/admin" };
    const nonEnumerable = Object.defineProperty({ ...profile }, "route", {
      value: "/admin",
    });
    const cyclicConfig: Record<string, unknown> = { ...profile.config };
    cyclicConfig.self = cyclicConfig;
    for (const candidate of [
      accessor,
      proxy,
      symbol,
      nonEnumerable,
      { ...profile, config: cyclicConfig },
    ]) {
      expect(() => Reflect.construct(LlmTextAdapter, [
        candidate,
        profile.models[0]!,
        binding,
        dependencies,
      ])).toThrow(TypeError);
    }
    expect(getterReads).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("detaches mutable caller authority and isolates two same-provider/model profiles", async () => {
    const fixture = await loadFixture("cloudflare-workers-ai");
    const firstProfile = profileFor(fixture);
    const secondProfile = profileFor(fixture, SECOND_PROFILE_ID);
    const mutableConfig = { ...firstProfile.config };
    const mutableEndpoint = { ...firstProfile.endpoint };
    const mutableModel = { ...firstProfile.models[0]! };
    const mutableProfile = {
      ...firstProfile,
      config: mutableConfig,
      endpoint: mutableEndpoint,
      models: [mutableModel],
    };
    const mutableBinding = { ...bindingFor("cloudflare-workers-ai") };
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const calls: ProviderHttpRequestInput[] = [];
    const resolvers: Array<(response: ProviderHttpResponse) => void> = [];
    const http = {
      request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
        calls.push(input);
        return new Promise((resolveResponse) => resolvers.push(resolveResponse));
      },
    };
    const first = new LlmTextAdapter(
      mutableProfile,
      mutableModel,
      mutableBinding,
      { clock, concurrency, http, snapshot_id: SNAPSHOT_ID },
    );
    const second = new LlmTextAdapter(
      secondProfile,
      secondProfile.models[0]!,
      bindingFor("cloudflare-workers-ai"),
      { clock, concurrency, http, snapshot_id: SNAPSHOT_ID },
    );
    mutableConfig.account_id = "mutated-account";
    mutableEndpoint.origin = "https://evil.invalid";
    mutableModel.model_id = "mutated-model";
    mutableBinding.chat_path = "/admin";

    const firstPending = first.generate(requestFor(firstProfile), new AbortController().signal);
    const secondPending = second.generate(requestFor(secondProfile), new AbortController().signal);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const success = responseFrom(
      fixture.response.body,
      fixture.response.status,
      fixture.response.headers,
    );
    for (const resolveResponse of resolvers) resolveResponse(success);
    await expect(Promise.all([firstPending, secondPending])).resolves.toHaveLength(2);
    expect(calls.map((request) => request.credential?.purpose.profile_id)).toEqual([
      PROFILE_ID,
      SECOND_PROFILE_ID,
    ]);
    expect(calls.map((request) => "target" in request ? request.target.href : undefined))
      .toEqual([fixture.request.target, fixture.request.target]);
  });
});

describe("special-policy fixture loader security", () => {
  it.each([
    "../google-gemini",
    "google-gemini/../../minimax",
    "/tmp/google-gemini",
    "GOOGLE-GEMINI",
  ])("rejects path escape or non-canonical identity %s", async (providerId) => {
    await expect(loadFixture(providerId)).rejects.toThrow();
  });

  it("rejects symlinked fixture directories", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-special-")));
    temporaryRoots.push(root);
    const target = join(root, "target");
    await mkdir(target);
    await writeFile(join(target, "manifest.json"), "{}");
    await symlink(target, join(root, "google-gemini"), "dir");
    await expect(loadFixture("google-gemini", root)).rejects.toThrow(/fixture path/iu);
  });

  it("rejects a fixture root reached through a symlinked ancestor", async () => {
    const fixture = await loadFixture("google-gemini");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-special-")));
    temporaryRoots.push(root);
    const authorityParent = join(root, "authority");
    const authorityRoot = join(authorityParent, "fixtures");
    const providerDirectory = join(authorityRoot, "google-gemini");
    await mkdir(providerDirectory, { recursive: true });
    await writeFile(join(providerDirectory, "manifest.json"), JSON.stringify(fixture));
    const aliasParent = join(root, "alias");
    await symlink(authorityParent, aliasParent, "dir");
    await expect(loadFixture("google-gemini", join(aliasParent, "fixtures")))
      .rejects.toThrow(/fixture root/iu);
  });

  it("rejects malformed, oversized, unknown, and external-reference manifests", async () => {
    const fixture = await loadFixture("google-gemini");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-special-")));
    temporaryRoots.push(root);
    const providerDirectory = join(root, "google-gemini");
    await mkdir(providerDirectory);
    const manifestPath = join(providerDirectory, "manifest.json");
    await writeFile(manifestPath, "{");
    await expect(loadFixture("google-gemini", root)).rejects.toThrow();
    await writeFile(manifestPath, "x".repeat(MAX_FIXTURE_BYTES + 1));
    await expect(loadFixture("google-gemini", root)).rejects.toThrow(/fixture path/iu);
    for (const extra of [
      { external: "../outside.json" },
      { fixture_url: "https://example.invalid/fixture.json" },
    ]) {
      await writeFile(manifestPath, JSON.stringify({ ...fixture, ...extra }));
      await expect(loadFixture("google-gemini", root)).rejects.toThrow();
    }
  });

  it("rejects a same-size symlink replacement between validation and read", async () => {
    const fixture = await loadFixture("google-gemini");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-special-")));
    temporaryRoots.push(root);
    const providerDirectory = join(root, "google-gemini");
    await mkdir(providerDirectory);
    const manifestPath = join(providerDirectory, "manifest.json");
    const externalPath = join(root, "external.json");
    const fixtureBytes = JSON.stringify(fixture);
    await writeFile(manifestPath, fixtureBytes);
    await writeFile(externalPath, fixtureBytes);

    await expect(loadFixture("google-gemini", root, async (validatedPath) => {
      await rm(validatedPath);
      await symlink(externalPath, validatedPath);
    })).rejects.toThrow(/fixture (?:changed|path)/iu);
  });

  it("rejects accessors, proxies, symbols, cycles, and non-plain fixture objects", async () => {
    const fixture = await loadFixture("google-gemini");
    let getterReads = 0;
    const accessor = Object.defineProperty({ ...fixture }, "template_id", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "google-gemini";
      },
    });
    const cyclic: Record<string, unknown> = { ...fixture };
    cyclic.self = cyclic;
    const hostile = [
      accessor,
      { ...fixture, [Symbol("external")]: true },
      Object.assign(Object.create({ inherited: true }), fixture),
      new Proxy(fixture, { ownKeys: () => { throw new Error("external path"); } }),
      cyclic,
    ];
    for (const candidate of hostile) expect(() => parseFixture(candidate)).toThrow();
    expect(getterReads).toBe(0);
  });

  it("returns detached deeply frozen fixture data", async () => {
    const fixture = await loadFixture("google-gemini");
    expect(Object.isFrozen(fixture)).toBe(true);
    expect(Object.isFrozen(fixture.request)).toBe(true);
    expect(Object.isFrozen(fixture.error_cases)).toBe(true);
    expect(Object.isFrozen(fixture.error_cases[0])).toBe(true);
    expect(dirname(resolve(FIXTURE_ROOT, fixture.template_id, "manifest.json")))
      .toBe(resolve(FIXTURE_ROOT, "google-gemini"));
  });
});
