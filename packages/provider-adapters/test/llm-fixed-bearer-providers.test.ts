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
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  createLlmRegistration,
  createProfileFromTemplate,
  createProviderFailure,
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

const PROVIDER_IDS = [
  "openai",
  "moonshot",
  "deepseek",
  "volcengine-ark",
  "xai",
  "xiaomi-mimo",
  "modelscope",
  "aihubmix",
  "aimlapi",
  "evolink",
  "groq",
] as const;
const providerIdSchema = z.enum(PROVIDER_IDS);
type FixedProviderId = z.infer<typeof providerIdSchema>;

const MAX_FIXTURE_BYTES = 64 * 1024;
const FIXTURE_ROOT = fileURLToPath(new URL(
  "../../../tests/fixtures/providers/llm/",
  import.meta.url,
));
const EVIDENCE_PATH = fileURLToPath(new URL(
  "./fixtures/llm-binding-evidence-v1.json",
  import.meta.url,
));
const SNAPSHOT_ID = `provider_snapshot_${"4".repeat(64)}` as ProviderSnapshotId;
const CREDENTIAL_REF = "credential_01j40000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j40000000000000000000000" as const;
const SECOND_PROFILE_ID = "provider_profile_01j40000000000000000000001" as const;

const canonicalPathSchema = z.string().refine((value) =>
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.includes("//") &&
  !value.endsWith("/") &&
  !/[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value)
);
const placementSchema = z.union([
  z.object({ kind: z.literal("bearer") }).strict(),
  z.object({ kind: z.literal("header-api-key"), name: z.literal("api-key") }).strict(),
]);
const bindingFactsSchema = z.object({
  auth: z.enum(["bearer", "api-key"]),
  base_path: z.string().max(64),
  chat_path: canonicalPathSchema,
  codec: z.literal("openai-chat"),
  credential_placement: placementSchema,
  endpoint_policy: z.literal("fixed-https"),
  models_path: canonicalPathSchema.nullable(),
  stream: z.literal(false),
}).strict();
const templateFactsSchema = z.object({
  adapter: z.object({ id: z.literal("llm-text"), version: z.literal("1.0.0") }).strict(),
  credential_kind: z.enum(["bearer", "api-key"]),
  default_origin: z.string().url().refine((value) => value.startsWith("https://")),
  endpoint_kind: z.literal("https"),
}).strict();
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
    binding: bindingFactsSchema,
    template: templateFactsSchema,
  }).strict(),
  error_cases: z.array(errorCaseSchema).length(11),
  model_id: z.string().min(1).max(256),
  protocol_source: z.object({
    reviewed_at: z.literal("2026-08-15"),
    url: z.string().url().refine((value) => value.startsWith("https://")),
  }).strict(),
  request: z.object({
    body: z.string().min(1).max(16_384),
    credential_placement: placementSchema,
    headers: z.object({
      accept: z.literal("application/json"),
      "content-type": z.literal("application/json"),
    }).strict(),
    method: z.literal("POST"),
    target: z.string().url().refine((value) => value.startsWith("https://")),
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
type LlmFixture = z.infer<typeof fixtureSchema>;

const evidenceSourceSchema = z.array(z.string().url().refine((value) =>
  value.startsWith("https://")
)).min(1).max(4);
const evidenceBindingSchema = z.object({
  auth: z.enum(["bearer", "api-key", "none", "optional-bearer"]),
  base_path: z.string().max(64),
  chat_path: canonicalPathSchema,
  codec: z.enum(["openai-chat", "azure-openai-v1", "cloudflare-openai"]),
  credential_placement: z.union([
    z.object({ kind: z.literal("bearer") }).strict(),
    z.object({
      kind: z.literal("header-api-key"),
      name: z.enum(["api-key", "x-goog-api-key"]),
    }).strict(),
  ]).nullable(),
  endpoint_policy: z.enum([
    "fixed-https",
    "resource-https",
    "https-or-loopback",
    "loopback",
  ]),
  models_path: canonicalPathSchema.nullable(),
  stream: z.literal(false),
}).strict();
const evidenceSchema = z.object({
  providers: z.array(z.object({
    binding: evidenceBindingSchema,
    provider_id: z.string(),
    reviewed_at: z.literal("2026-08-15"),
    sources: z.object({
      auth: evidenceSourceSchema,
      base_path: evidenceSourceSchema,
      chat_path: evidenceSourceSchema,
      codec: evidenceSourceSchema,
      models_path: evidenceSourceSchema,
      origin: evidenceSourceSchema,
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

function parseFixture(value: unknown): LlmFixture {
  return freezeLlmValue(fixtureSchema.parse(snapshotLlmData(value)));
}

async function loadFixture(
  templateIdValue: unknown,
  fixtureRoot = FIXTURE_ROOT,
  afterValidation: (manifestPath: string) => Promise<void> = async () => undefined,
): Promise<LlmFixture> {
  const templateId = providerIdSchema.parse(templateIdValue);
  if (!isAbsolute(fixtureRoot)) throw new TypeError("LLM fixture root is invalid");
  const rootInfo = await lstat(fixtureRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new TypeError("LLM fixture root is invalid");
  }
  const canonicalRoot = await realpath(fixtureRoot);
  if (resolve(fixtureRoot) !== canonicalRoot) {
    throw new TypeError("LLM fixture root is invalid");
  }
  const providerDirectory = resolve(canonicalRoot, templateId);
  const manifestPath = resolve(providerDirectory, "manifest.json");
  if (
    !providerDirectory.startsWith(`${canonicalRoot}${sep}`) ||
    !manifestPath.startsWith(`${providerDirectory}${sep}`)
  ) {
    throw new TypeError("LLM fixture path is invalid");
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
    throw new TypeError("LLM fixture path is invalid");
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
      throw new TypeError("LLM fixture changed before read");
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
      throw new TypeError("LLM fixture changed during read");
    }
  } finally {
    await manifestHandle.close();
  }
  const fixture = parseFixture(parseBoundedProviderJson(bytes));
  if (fixture.template_id !== templateId) {
    throw new TypeError("LLM fixture identity is invalid");
  }
  return fixture;
}

const evidence = evidenceSchema.parse(parseBoundedProviderJson(
  new Uint8Array(await readFile(EVIDENCE_PATH)),
));

function bindingFor(providerId: FixedProviderId): LlmProtocolBinding {
  const binding = listLlmProtocolBindings().find((candidate) =>
    candidate.provider_id === providerId
  );
  if (binding === undefined) throw new TypeError("Missing LLM binding");
  return binding;
}

function bindingFacts(binding: LlmProtocolBinding): z.infer<typeof bindingFactsSchema> {
  const {
    provider_id: _providerId,
    template_id: _templateId,
    template_version: _templateVersion,
    ...facts
  } = binding;
  return bindingFactsSchema.parse(facts);
}

function profileFor(
  fixture: LlmFixture,
  profileId: string = PROFILE_ID,
): SafeProviderProfileV4 {
  const base = createProfileFromTemplate({
    alias: `${fixture.template_id}-${profileId === PROFILE_ID ? "primary" : "secondary"}`,
    profile_id: profileId,
    template_id: fixture.template_id,
  });
  const model: ModelDescriptor = {
    ...base.models[0]!,
    model_id: fixture.model_id,
  };
  return safeProviderProfileV4Schema.parse({
    ...base,
    credential_ref: CREDENTIAL_REF,
    enabled: true,
    models: [model],
  });
}

function requestFor(profile: SafeProviderProfileV4): TextGenerationRequest {
  return {
    correlation_id: "correlation_01j40000000000000000000000",
    max_output_tokens: 64,
    prompt: "Return one quiet city.",
    response_format: "text",
    selection: {
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
    task_id: "task_01j40000000000000000000000",
    temperature: 0.25,
  };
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
    this.timers.delete(handle as number);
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
  fixture: LlmFixture,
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
  const error = await promise.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: expected });
  return error as ProviderOperationError;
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

describe("fixed-origin common-codec fixture authority", () => {
  it("contains exactly the eleven Task 4 providers", async () => {
    const fixtures = await Promise.all(PROVIDER_IDS.map((providerId) =>
      loadFixture(providerId)
    ));
    expect(fixtures.map(({ template_id }) => template_id)).toEqual(PROVIDER_IDS);
  });

  it.each(PROVIDER_IDS)(
    "matches fixture, official evidence, binding, and template authority: %s",
    async (providerId) => {
      const fixture = await loadFixture(providerId);
      const binding = bindingFor(providerId);
      const template = providerTemplateById(providerId);
      const official = evidence.providers.find((entry) => entry.provider_id === providerId);
      expect(official).toBeDefined();
      expect(fixture.authority.binding).toEqual(official!.binding);
      expect(fixture.authority.binding).toEqual(bindingFacts(binding));
      expect(fixture.authority.template).toEqual({
        ...official!.template,
        adapter: { id: "llm-text", version: "1.0.0" },
      });
      expect(fixture.authority.template).toEqual({
        adapter: template.profile_defaults.adapter,
        credential_kind: template.profile_defaults.credential_kind,
        default_origin: template.profile_defaults.endpoint.origin,
        endpoint_kind: template.profile_defaults.endpoint.kind,
      });
      expect(Object.values(official!.sources).flat()).toContain(
        fixture.protocol_source.url,
      );
      expect(fixture.protocol_source.reviewed_at).toBe(official!.reviewed_at);
      expect(binding.codec).toBe("openai-chat");
      expect(binding.endpoint_policy).toBe("fixed-https");
    },
  );

  it("keeps Xiaomi MiMo on its reviewed API-key header placement", async () => {
    const fixture = await loadFixture("xiaomi-mimo");
    expect(fixture.authority.binding).toMatchObject({
      auth: "api-key",
      credential_placement: { kind: "header-api-key", name: "api-key" },
    });
    expect(fixture.request.credential_placement).toEqual({
      kind: "header-api-key",
      name: "api-key",
    });
    for (const providerId of PROVIDER_IDS.filter((id) => id !== "xiaomi-mimo")) {
      expect((await loadFixture(providerId)).request.credential_placement)
        .toEqual({ kind: "bearer" });
    }
  });
});

describe("fixed-origin common-codec runtime table", () => {
  it.each(PROVIDER_IDS)(
    "builds exact bytes and decodes strict success for %s",
    async (providerId) => {
      const fixture = await loadFixture(providerId);
      const http = new ScriptedHttp(responseFrom(
        fixture.response.body,
        fixture.response.status,
        fixture.response.headers,
      ));
      const { adapter, clock, profile } = adapterFor(fixture, http);
      const binding = bindingFor(providerId);
      expect(assertProfileMatchesTemplate(profile)).toEqual(profile);
      const registration = createLlmRegistration(profile, binding, {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        http,
        snapshot_id: SNAPSHOT_ID,
      });
      expect(registration.profile_id).toBe(profile.profile_id);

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
      expect(fixture.request.headers).not.toHaveProperty("authorization");
      expect(JSON.stringify(fixture)).not.toContain(CREDENTIAL_REF);
    },
  );

  it.each(PROVIDER_IDS)("maps the complete redacted error matrix for %s", async (providerId) => {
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

  it.each(PROVIDER_IDS)("uses only the reviewed model catalog path for %s", async (providerId) => {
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
      expect("target" in http.requests[0]! ? http.requests[0]!.target.href : undefined)
        .toBe(`${fixture.authority.template.default_origin}${binding.base_path}${binding.models_path}`);
    }
  });

  it.each(PROVIDER_IDS)("rejects forged authority before HTTP for %s", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const profile = profileFor(fixture);
    if (profile.endpoint.kind !== "https") {
      throw new TypeError("Fixed-origin LLM fixture produced a non-HTTPS profile");
    }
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
      [{ ...profile, endpoint: { ...profile.endpoint, origin: "https://evil.invalid" } }, model, binding],
      [{ ...profile, config: { ...profile.config, base_path: "/admin" } }, model, binding],
      [{ ...profile, template_version: 2 }, model, binding],
      [{ ...profile, adapter: { id: "forged", version: "1.0.0" } }, model, binding],
      [profile, { ...model, model_id: "forged-model" }, binding],
      [profile, model, { ...binding, chat_path: "/responses" }],
      [profile, model, { ...binding, credential_placement: badPlacement }],
    ];
    for (const [candidateProfile, candidateModel, candidateBinding] of attempts) {
      expect(() => new LlmTextAdapter(
        candidateProfile,
        candidateModel,
        candidateBinding,
        dependencies,
      )).toThrowError(new TypeError("LLM adapter configuration is invalid"));
    }
    expect(http.requests).toHaveLength(0);
  });

  it("isolates two OpenAI profiles with the same provider and model", async () => {
    const fixture = await loadFixture("openai");
    const firstProfile = profileFor(fixture);
    const secondProfile = profileFor(fixture, SECOND_PROFILE_ID);
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    let resolveFirst: ((response: ProviderHttpResponse) => void) | undefined;
    let resolveSecond: ((response: ProviderHttpResponse) => void) | undefined;
    const calls: ProviderHttpRequestInput[] = [];
    const http = {
      request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
        calls.push(input);
        return new Promise((resolveResponse) => {
          if (calls.length === 1) resolveFirst = resolveResponse;
          else resolveSecond = resolveResponse;
        });
      },
    };
    const first = new LlmTextAdapter(
      firstProfile,
      firstProfile.models[0]!,
      bindingFor("openai"),
      { clock, concurrency, http, snapshot_id: SNAPSHOT_ID },
    );
    const second = new LlmTextAdapter(
      secondProfile,
      secondProfile.models[0]!,
      bindingFor("openai"),
      { clock, concurrency, http, snapshot_id: SNAPSHOT_ID },
    );
    const firstPending = first.generate(
      requestFor(firstProfile),
      new AbortController().signal,
    );
    const secondPending = second.generate(
      requestFor(secondProfile),
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const success = responseFrom(
      fixture.response.body,
      fixture.response.status,
      fixture.response.headers,
    );
    resolveFirst?.(success);
    resolveSecond?.(success);
    await expect(Promise.all([firstPending, secondPending])).resolves.toHaveLength(2);
    expect(calls.map((request) => request.credential?.purpose.profile_id)).toEqual([
      PROFILE_ID,
      SECOND_PROFILE_ID,
    ]);
  });
});

describe("fixed-origin fixture loader security", () => {
  it.each(["../openai", "openai/../../groq", "/tmp/openai", "OPENAI"])(
    "rejects path escape or non-canonical identity %s",
    async (templateId) => {
      await expect(loadFixture(templateId)).rejects.toThrow();
    },
  );

  it("rejects symlinked fixture directories", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-fixture-")));
    temporaryRoots.push(root);
    const target = join(root, "target");
    await mkdir(target);
    await writeFile(join(target, "manifest.json"), "{}");
    await symlink(target, join(root, "openai"), "dir");
    await expect(loadFixture("openai", root)).rejects.toThrow(/fixture path/iu);
  });

  it("rejects a fixture root reached through a symlinked ancestor", async () => {
    const fixture = await loadFixture("openai");
    const temporaryRoot = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-llm-fixture-")),
    );
    temporaryRoots.push(temporaryRoot);
    const authorityParent = join(temporaryRoot, "authority");
    const authorityRoot = join(authorityParent, "fixtures");
    const providerDirectory = join(authorityRoot, "openai");
    await mkdir(providerDirectory, { recursive: true });
    await writeFile(join(providerDirectory, "manifest.json"), JSON.stringify(fixture));
    const aliasParent = join(temporaryRoot, "alias");
    await symlink(authorityParent, aliasParent, "dir");

    await expect(loadFixture("openai", join(aliasParent, "fixtures")))
      .rejects.toThrow(/fixture root/iu);
  });

  it("rejects malformed, oversized, and unknown-field manifests", async () => {
    const fixture = await loadFixture("openai");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-fixture-")));
    temporaryRoots.push(root);
    const providerDirectory = join(root, "openai");
    await mkdir(providerDirectory);
    const manifestPath = join(providerDirectory, "manifest.json");

    await writeFile(manifestPath, "{");
    await expect(loadFixture("openai", root)).rejects.toThrow();
    await writeFile(manifestPath, "x".repeat(MAX_FIXTURE_BYTES + 1));
    await expect(loadFixture("openai", root)).rejects.toThrow(/fixture path/iu);
    await writeFile(manifestPath, JSON.stringify({ ...fixture, external: "../outside.json" }));
    await expect(loadFixture("openai", root)).rejects.toThrow();
  });

  it("rejects a same-size symlink replacement between validation and read", async () => {
    const fixture = await loadFixture("openai");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-fixture-")));
    temporaryRoots.push(root);
    const providerDirectory = join(root, "openai");
    await mkdir(providerDirectory);
    const manifestPath = join(providerDirectory, "manifest.json");
    const externalPath = join(root, "external.json");
    const fixtureBytes = JSON.stringify(fixture);
    await writeFile(manifestPath, fixtureBytes);
    await writeFile(externalPath, fixtureBytes);

    await expect(loadFixture("openai", root, async (validatedPath) => {
      await rm(validatedPath);
      await symlink(externalPath, validatedPath);
    })).rejects.toThrow(/fixture (?:changed|path)/iu);
  });

  it("rejects accessors, proxies, symbols, and non-plain fixture objects", async () => {
    const fixture = await loadFixture("openai");
    let getterReads = 0;
    const accessor = Object.defineProperty({ ...fixture }, "template_id", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "openai";
      },
    });
    const hostile = [
      accessor,
      { ...fixture, [Symbol("external")]: true },
      Object.assign(Object.create({ inherited: true }), fixture),
      new Proxy(fixture, { ownKeys: () => { throw new Error("external path"); } }),
    ];
    for (const candidate of hostile) expect(() => parseFixture(candidate)).toThrow();
    expect(getterReads).toBe(0);
  });

  it("returns detached deeply frozen fixture data", async () => {
    const fixture = await loadFixture("openai");
    expect(Object.isFrozen(fixture)).toBe(true);
    expect(Object.isFrozen(fixture.request)).toBe(true);
    expect(Object.isFrozen(fixture.error_cases)).toBe(true);
    expect(Object.isFrozen(fixture.error_cases[0])).toBe(true);
    expect(dirname(resolve(FIXTURE_ROOT, fixture.template_id, "manifest.json")))
      .toBe(resolve(FIXTURE_ROOT, "openai"));
  });
});
