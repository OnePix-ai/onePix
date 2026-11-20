import { constants as fsConstants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type CredentialLease,
  type CredentialPurpose,
  type CredentialRef,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  buildLlmChatRequest,
  createProfileFromTemplate,
  createLlmRegistration,
  LlmTextAdapter,
  listLlmProtocolBindings,
  parseBoundedProviderJson,
  providerTemplateById,
  ProviderConcurrencyRegistry,
  type LlmProtocolBinding,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  ProviderEndpointPolicy,
  ProviderHttpTransport,
  type ProviderHttpRequestInput,
  type ProviderHttpResponse,
} from "@onepix/provider-adapters/node";
import * as publicNodeProviderAdapters from "@onepix/provider-adapters/node";

import { composeProviderRequestTarget } from "../src/http/request-target.js";
import { withProviderHttpTransportRequestExecutor } from
  "../src/internal/provider-http-transport-test-seam.js";
import { buildLlmModelsRequest } from "../src/llm/request.js";
import { openAiCompatibleLlmBinding } from
  "../src/llm/openai-compatible-binding.js";
import { freezeLlmValue, snapshotLlmData } from "../src/llm/runtime-snapshot.js";

const PROVIDER_IDS = ["litellm-proxy", "ollama", "oneapi"] as const;
const providerIdSchema = z.enum(PROVIDER_IDS);
type LocalProviderId = z.infer<typeof providerIdSchema>;

const FIXTURE_ROOT = fileURLToPath(new URL(
  "../../../tests/fixtures/providers/llm/",
  import.meta.url,
));
const EVIDENCE_PATH = fileURLToPath(new URL(
  "./fixtures/llm-binding-evidence-v1.json",
  import.meta.url,
));
const PROFILE_ID = "provider_profile_01j60000000000000000000000" as ProviderProfileId;
const SECOND_PROFILE_ID = "provider_profile_01j60000000000000000000001" as ProviderProfileId;
const CREDENTIAL_REF = "credential_01j60000000000000000000000" as const;
const SECOND_CREDENTIAL_REF = "credential_01j60000000000000000000001" as const;
const SNAPSHOT_ID = `provider_snapshot_${"6".repeat(64)}` as ProviderSnapshotId;
const MAX_FIXTURE_BYTES = 64 * 1024;
const temporaryRoots: string[] = [];

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { force: true, recursive: true });
  }
});

const canonicalPathSchema = z.string().refine((value) =>
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.includes("//") &&
  !value.endsWith("/") &&
  !/[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value)
);
const bearerPlacementSchema = z.object({ kind: z.literal("bearer") }).strict();
const bindingFactsSchema = z.object({
  auth: z.enum(["none", "optional-bearer"]),
  base_path: z.literal("/v1"),
  chat_path: z.literal("/chat/completions"),
  codec: z.literal("openai-chat"),
  credential_placement: bearerPlacementSchema.nullable(),
  endpoint_policy: z.enum(["loopback", "https-or-loopback"]),
  models_path: canonicalPathSchema.nullable(),
  redirect_policy: z.literal("reject"),
  stream: z.literal(false),
}).strict();
const fixtureSchema = z.object({
  authority: z.object({
    binding: bindingFactsSchema,
    template: z.object({
      credential_kind: z.enum(["none", "bearer"]),
      credential_required: z.boolean().optional(),
      default_origin: z.string(),
      endpoint_kind: z.literal("local-http"),
    }).strict(),
  }).strict(),
  credential_modes: z.array(z.enum(["none", "bearer"])).min(1).max(2),
  endpoint_origin: z.string(),
  https_origin: z.string().url().nullable(),
  model_id: z.string().min(1).max(256),
  protocol_source: z.object({
    reviewed_at: z.literal("2026-08-15"),
    url: z.string().url(),
  }).strict(),
  request: z.object({
    body: z.string().min(1).max(16_384),
    credential_placement: bearerPlacementSchema.nullable(),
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
}).strict();
type LocalFixture = z.infer<typeof fixtureSchema>;

const evidenceSchema = z.object({
  providers: z.array(z.object({
    binding: z.unknown(),
    provider_id: z.string(),
    sources: z.record(z.string(), z.array(z.string().url())),
    template: z.object({
      credential_kind: z.string(),
      default_origin: z.string(),
      endpoint_kind: z.string(),
    }).passthrough(),
  }).passthrough()),
}).passthrough();

const evidence = evidenceSchema.parse(parseBoundedProviderJson(
  new Uint8Array(await readFile(EVIDENCE_PATH)),
));

async function loadFixture(
  providerIdValue: unknown,
  fixtureRoot = FIXTURE_ROOT,
  afterValidation: (manifestPath: string) => Promise<void> = async () => undefined,
): Promise<LocalFixture> {
  const providerId = providerIdSchema.parse(providerIdValue);
  if (!isAbsolute(fixtureRoot)) throw new TypeError("Fixture root is invalid");
  const rootInfo = await lstat(fixtureRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new TypeError("Fixture root is invalid");
  }
  const canonicalRoot = await realpath(fixtureRoot);
  if (resolve(fixtureRoot) !== canonicalRoot) throw new TypeError("Fixture root is invalid");
  const providerDirectory = resolve(canonicalRoot, providerId);
  const manifestPath = resolve(providerDirectory, "manifest.json");
  if (
    !providerDirectory.startsWith(`${canonicalRoot}${sep}`) ||
    dirname(manifestPath) !== providerDirectory
  ) {
    throw new TypeError("Fixture path is invalid");
  }
  const directoryInfo = await lstat(providerDirectory);
  const before = await lstat(manifestPath, { bigint: true });
  if (
    !directoryInfo.isDirectory() ||
    directoryInfo.isSymbolicLink() ||
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.size < 1n ||
    before.size > BigInt(MAX_FIXTURE_BYTES) ||
    await realpath(providerDirectory) !== providerDirectory ||
    await realpath(manifestPath) !== manifestPath
  ) {
    throw new TypeError("Fixture path is invalid");
  }
  const handle = await open(manifestPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
      throw new TypeError("Fixture changed before read");
    }
    await afterValidation(manifestPath);
    const bytes = new Uint8Array(await handle.readFile());
    const after = await handle.stat({ bigint: true });
    const rootAfter = await lstat(fixtureRoot);
    const directoryAfter = await lstat(providerDirectory);
    const manifestAfter = await lstat(manifestPath, { bigint: true });
    if (
      BigInt(bytes.byteLength) !== opened.size ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      after.mtimeNs !== opened.mtimeNs ||
      after.ctimeNs !== opened.ctimeNs ||
      rootAfter.dev !== rootInfo.dev ||
      rootAfter.ino !== rootInfo.ino ||
      !rootAfter.isDirectory() ||
      rootAfter.isSymbolicLink() ||
      directoryAfter.dev !== directoryInfo.dev ||
      directoryAfter.ino !== directoryInfo.ino ||
      !directoryAfter.isDirectory() ||
      directoryAfter.isSymbolicLink() ||
      manifestAfter.dev !== opened.dev ||
      manifestAfter.ino !== opened.ino ||
      !manifestAfter.isFile() ||
      manifestAfter.isSymbolicLink() ||
      await realpath(fixtureRoot) !== canonicalRoot ||
      await realpath(providerDirectory) !== providerDirectory ||
      await realpath(manifestPath) !== manifestPath
    ) {
      throw new TypeError("Fixture changed during read");
    }
    const fixture = freezeLlmValue(fixtureSchema.parse(
      snapshotLlmData(parseBoundedProviderJson(bytes)),
    ));
    if (fixture.template_id !== providerId) throw new TypeError("Fixture identity is invalid");
    return fixture;
  } finally {
    await handle.close();
  }
}

function bindingFor(providerId: LocalProviderId): LlmProtocolBinding {
  const binding = listLlmProtocolBindings().find((candidate) =>
    candidate.provider_id === providerId
  );
  if (binding === undefined) throw new TypeError("Missing local LLM binding");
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
  fixture: LocalFixture,
  options: {
    credential?: boolean;
    credentialRef?: typeof CREDENTIAL_REF | typeof SECOND_CREDENTIAL_REF;
    origin?: string;
    profileId?: ProviderProfileId;
  } = {},
): SafeProviderProfileV4 {
  const base = createProfileFromTemplate({
    alias: `${fixture.template_id}-local`,
    profile_id: options.profileId ?? PROFILE_ID,
    template_id: fixture.template_id,
  });
  const origin = options.origin ?? fixture.endpoint_origin;
  return safeProviderProfileV4Schema.parse({
    ...base,
    ...(options.credential
      ? { credential_ref: options.credentialRef ?? CREDENTIAL_REF }
      : {}),
    enabled: true,
    endpoint: origin.startsWith("https://")
      ? { kind: "https", origin, proxy: null }
      : { kind: "local-http", origin, proxy: null },
    models: [{ ...base.models[0], model_id: fixture.model_id }],
  });
}

function requestFor(profile: SafeProviderProfileV4): TextGenerationRequest {
  return {
    correlation_id: "correlation_01j60000000000000000000000",
    max_output_tokens: 64,
    prompt: "Return one quiet city.",
    response_format: "text",
    selection: {
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
    task_id: "task_01j60000000000000000000000",
    temperature: 0.25,
  };
}

function responseFrom(fixture: LocalFixture): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(fixture.response.body),
    headers: fixture.response.headers,
    status: fixture.response.status,
  };
}

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  #next = 1;
  readonly timers = new Map<number, () => void>();
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#next++;
    this.timers.set(handle, callback);
    return handle;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
}

class ScriptedHttp {
  readonly requests: ProviderHttpRequestInput[] = [];
  constructor(readonly response: ProviderHttpResponse) {}
  async request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    return this.response;
  }
}

describe("local/proxy LLM fixture authority", () => {
  it("locks the exact three fixtures to evidence, binding, and template authority", async () => {
    expect(PROVIDER_IDS).toEqual(["litellm-proxy", "ollama", "oneapi"]);
    for (const providerId of PROVIDER_IDS) {
      const fixture = await loadFixture(providerId);
      const binding = bindingFor(providerId);
      const template = providerTemplateById(providerId);
      const official = evidence.providers.find((item) => item.provider_id === providerId);
      expect(official).toBeDefined();
      const { redirect_policy: redirectPolicy, ...protocolFacts } = fixture.authority.binding;
      expect(redirectPolicy).toBe("reject");
      expect(protocolFacts).toEqual(
        bindingFactsSchema.omit({ redirect_policy: true }).parse(official!.binding),
      );
      expect(bindingFacts(binding)).toEqual(fixture.authority.binding);
      expect(template.profile_defaults).toMatchObject({
        credential_kind: fixture.authority.template.credential_kind,
        endpoint: {
          kind: fixture.authority.template.endpoint_kind,
          origin: fixture.authority.template.default_origin,
        },
      });
      expect(Object.values(official!.sources).flat()).toContain(fixture.protocol_source.url);
      expect(Object.isFrozen(fixture)).toBe(true);
    }
  });

  it.each([
    "http://localhost:11434",
    "http://127.0.0.1",
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:011434",
    "http://127.0.0.1:11434/",
    "http://127.0.0.1:11434/path",
    "http://127.0.0.1:11434?query=1",
    "http://127.0.0.1:11434#fragment",
    "http://user@127.0.0.1:11434",
    "http://192.168.1.4:11434",
    "http://[::1]:11434",
    "http://[::ffff:127.0.0.1]:11434",
    "unix:///tmp/provider.sock",
  ])("rejects non-canonical local origin %s", async (origin) => {
    const fixture = await loadFixture("ollama");
    const base = profileFor(fixture);
    expect(safeProviderProfileV4Schema.safeParse({
      ...base,
      endpoint: { kind: "local-http", origin, proxy: null },
    }).success).toBe(false);
  });

  it("routes OneAPI and LiteLLM through a configured proxy only for HTTPS endpoints", async () => {
    const ollama = await loadFixture("ollama");
    expect(() => assertProfileMatchesTemplate({
      ...profileFor(ollama),
      endpoint: { kind: "https", origin: "https://ollama.example", proxy: null },
    })).toThrow(TypeError);
    for (const providerId of ["oneapi", "litellm-proxy"] as const) {
      const fixture = await loadFixture(providerId);
      const httpsProfile = profileFor(fixture, { origin: fixture.https_origin! });
      expect(assertProfileMatchesTemplate(httpsProfile)).toEqual(httpsProfile);
      const proxied = assertProfileMatchesTemplate({
        ...httpsProfile,
        endpoint: {
          kind: "https",
          origin: httpsProfile.endpoint.origin,
          proxy: { origin: "https://proxy.example" },
        },
      });
      expect(buildLlmChatRequest(
        bindingFor(providerId),
        proxied,
        requestFor(proxied),
        { deadline_at_ms: 10_000, now_ms: 0 },
      ).proxy).toEqual({ origin: "https://proxy.example" });
    }
  });

  it.each(PROVIDER_IDS)("builds exact credential and redirect policy for %s", async (providerId) => {
    const fixture = await loadFixture(providerId);
    for (const mode of fixture.credential_modes) {
      const profile = profileFor(fixture, { credential: mode === "bearer" });
      const request = buildLlmChatRequest(
        bindingFor(providerId),
        profile,
        requestFor(profile),
        { deadline_at_ms: 10_000, now_ms: 0 },
      );
      expect("target" in request ? request.target.href : undefined).toBe(fixture.request.target);
      expect(new TextDecoder().decode(request.body)).toBe(fixture.request.body);
      expect(request.redirectPolicy).toBe("reject");
      expect(request.proxy).toBeNull();
      expect(request).not.toHaveProperty("query");
      if (mode === "bearer") {
        expect(request.credential).toMatchObject({
          placements: [{ kind: "bearer" }],
          purpose: { profile_id: profile.profile_id, provider_id: providerId },
        });
      } else {
        expect(request).not.toHaveProperty("credential");
      }
    }
  });

  it.each(PROVIDER_IDS)("runs %s through the shared bounded adapter", async (providerId) => {
    const fixture = await loadFixture(providerId);
    const profile = profileFor(fixture, {
      credential: fixture.credential_modes.includes("bearer"),
    });
    const http = new ScriptedHttp(responseFrom(fixture));
    const clock = new ManualClock();
    const adapter = new LlmTextAdapter(
      profile,
      profile.models[0]!,
      bindingFor(providerId),
      {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        http,
        snapshot_id: SNAPSHOT_ID,
      },
    );
    const registration = createLlmRegistration(profile, bindingFor(providerId), {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      snapshot_id: SNAPSHOT_ID,
    });
    expect(registration.descriptor).toMatchObject({
      provider_id: providerId,
      transport_kinds: [profile.endpoint.kind],
    });
    await expect(adapter.generate(
      requestFor(profile),
      new AbortController().signal,
    )).resolves.toEqual({ ...fixture.response.expected, reported_model_id: JSON.parse(fixture.response.body).model });
    expect(http.requests).toHaveLength(1);
  });
});

describe("local/proxy fixture loader security", () => {
  it.each(["../ollama", "ollama/../../oneapi", "/tmp/ollama", "OLLAMA"])(
    "rejects path escape or non-canonical identity %s",
    async (providerId) => {
      await expect(loadFixture(providerId)).rejects.toThrow();
    },
  );

  it("rejects a symlinked provider directory", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-local-")));
    temporaryRoots.push(root);
    const target = join(root, "target");
    await mkdir(target);
    await writeFile(join(target, "manifest.json"), "{}");
    await symlink(target, join(root, "ollama"), "dir");
    await expect(loadFixture("ollama", root)).rejects.toThrow(/fixture path/iu);
  });

  it("rejects a fixture root reached through a symlinked ancestor", async () => {
    const fixture = await loadFixture("ollama");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-local-")));
    temporaryRoots.push(root);
    const authorityParent = join(root, "authority");
    const providerDirectory = join(authorityParent, "fixtures", "ollama");
    await mkdir(providerDirectory, { recursive: true });
    await writeFile(join(providerDirectory, "manifest.json"), JSON.stringify(fixture));
    const aliasParent = join(root, "alias");
    await symlink(authorityParent, aliasParent, "dir");
    await expect(loadFixture("ollama", join(aliasParent, "fixtures")))
      .rejects.toThrow(/fixture root/iu);
  });

  it("rejects malformed, oversized, unknown, and external-reference manifests", async () => {
    const fixture = await loadFixture("ollama");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-local-")));
    temporaryRoots.push(root);
    const providerDirectory = join(root, "ollama");
    await mkdir(providerDirectory);
    const manifestPath = join(providerDirectory, "manifest.json");
    await writeFile(manifestPath, "{");
    await expect(loadFixture("ollama", root)).rejects.toThrow();
    await writeFile(manifestPath, "x".repeat(MAX_FIXTURE_BYTES + 1));
    await expect(loadFixture("ollama", root)).rejects.toThrow(/fixture path/iu);
    for (const extra of [
      { external: "../outside.json" },
      { fixture_url: "https://example.invalid/fixture.json" },
    ]) {
      await writeFile(manifestPath, JSON.stringify({ ...fixture, ...extra }));
      await expect(loadFixture("ollama", root)).rejects.toThrow();
    }
  });

  it("rejects a same-size symlink replacement after validation", async () => {
    const fixture = await loadFixture("ollama");
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-llm-local-")));
    temporaryRoots.push(root);
    const providerDirectory = join(root, "ollama");
    await mkdir(providerDirectory);
    const manifestPath = join(providerDirectory, "manifest.json");
    const externalPath = join(root, "external.json");
    const bytes = JSON.stringify(fixture);
    await writeFile(manifestPath, bytes);
    await writeFile(externalPath, bytes);

    await expect(loadFixture("ollama", root, async (validatedPath) => {
      await rm(validatedPath);
      await symlink(externalPath, validatedPath);
    })).rejects.toThrow(/fixture (?:changed|path)/iu);
  });
});

describe("unforgeable local LLM transport authority", () => {
  it.each([
    ["ollama", false],
    ["oneapi", false],
    ["oneapi", true],
    ["litellm-proxy", false],
    ["litellm-proxy", true],
  ] as const)(
    "injects only the exact optional bearer for %s credential=%s",
    async (providerId, credential) => {
      const fixture = await loadFixture(providerId);
      const profile = profileFor(fixture, { credential });
      const request = buildLlmChatRequest(
        bindingFor(providerId), profile, requestFor(profile),
        { deadline_at_ms: 10_000, now_ms: 0 },
      );
      const resolved: Array<{
        purpose: CredentialPurpose;
        reference: CredentialRef;
      }> = [];
      const urls: string[] = [];
      const headers: Array<Readonly<Record<string, string>>> = [];
      const transport = new ProviderHttpTransport(
        withProviderHttpTransportRequestExecutor({
          credentialResolver: {
            async resolve(reference, purpose) {
              resolved.push({ purpose, reference });
              return secretLease("local-proxy-secret");
            },
          },
          endpointPolicy: new ProviderEndpointPolicy({
            lookup: async () => {
              throw new Error("Local LLM authority must not perform DNS");
            },
          }),
        }, async (url, options) => {
          urls.push(String(url));
          headers.push((options as {
            readonly headers: Readonly<Record<string, string>>;
          }).headers);
          return {
            body: (async function* () {
              yield new TextEncoder().encode(fixture.response.body);
            })(),
            headers: {},
            statusCode: 200,
          } as never;
        }),
      );

      await expect(transport.request(
        request,
        new AbortController().signal,
      )).resolves.toMatchObject({ status: 200 });
      expect(urls).toEqual([fixture.request.target]);
      expect(urls[0]).not.toContain("?");
      if (credential) {
        expect(resolved).toEqual([{
          purpose: {
            authorization: "bearer",
            kind: "provider-http",
            profile_id: profile.profile_id,
            provider_id: profile.provider_id,
          },
          reference: CREDENTIAL_REF,
        }]);
        expect(headers[0]).toMatchObject({
          authorization: "Bearer local-proxy-secret",
        });
      } else {
        expect(resolved).toEqual([]);
        expect(headers[0]).not.toHaveProperty("authorization");
      }
    },
  );

  it("authorizes only an internally composed Ollama target and rejects its redirect once", async () => {
    const fixture = await loadFixture("ollama");
    const profile = profileFor(fixture);
    const modelsRequest = buildLlmModelsRequest(
      bindingFor("ollama"),
      profile,
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    expect(modelsRequest.redirectPolicy).toBe("reject");
    let executorCalls = 0;
    let lookups = 0;
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() { throw new Error("Credential resolution was not expected"); },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => {
            lookups += 1;
            return [{ address: "127.0.0.1", family: 4 }];
          },
        }),
      }, async () => {
        executorCalls += 1;
        return {
          body: (async function* () {})(),
          headers: { location: "/v1/models" },
          statusCode: 307,
        } as never;
      }),
    );
    await expect(transport.request(
      modelsRequest,
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    expect(executorCalls).toBe(1);
    expect(lookups).toBe(0);
  });

  it("rejects public-composer, serialized, and post-composition-mutated loopback targets", async () => {
    const fixture = await loadFixture("ollama");
    const profile = profileFor(fixture);
    const original = buildLlmModelsRequest(
      bindingFor("ollama"), profile,
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    if (!("target" in original)) throw new TypeError("Expected canonical request");
    let executorCalls = 0;
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() { throw new Error("Credential resolution was not expected"); },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      }, async () => {
        executorCalls += 1;
        return {
          body: (async function* () {})(),
          headers: {},
          statusCode: 200,
        } as never;
      }),
    );
    const publicTarget = composeProviderRequestTarget(
      fixture.endpoint_origin,
      "/v1",
      "/models",
    );
    await expect(transport.request(
      { ...original, target: publicTarget },
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });

    const serialized = { ...original, target: original.target.href };
    await expect(transport.request(
      serialized as never,
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });

    const mutable = buildLlmModelsRequest(
      bindingFor("ollama"), profile,
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    if (!("target" in mutable)) throw new TypeError("Expected canonical request");
    mutable.target.pathname = "/admin";
    await expect(transport.request(
      mutable,
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(executorCalls).toBe(0);
  });

  it("does not grant Task6 loopback authority to the custom compatible binding", async () => {
    const base = createProfileFromTemplate({
      alias: "custom-local",
      profile_id: PROFILE_ID,
      template_id: "openai-compatible",
    });
    const profile = safeProviderProfileV4Schema.parse({
      ...base,
      credential_ref: CREDENTIAL_REF,
      enabled: true,
      endpoint: {
        kind: "local-http",
        origin: "http://127.0.0.1:11434",
        proxy: null,
      },
      result_origins: [],
    });
    const request = buildLlmChatRequest(
      openAiCompatibleLlmBinding,
      profile,
      requestFor(profile),
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    expect(request).not.toHaveProperty("redirectPolicy");
    let executorCalls = 0;
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() { return secretLease("custom-secret"); },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      }, async () => {
        executorCalls += 1;
        return {
          body: (async function* () {})(),
          headers: {},
          statusCode: 200,
        } as never;
      }),
    );
    await expect(transport.request(
      request,
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(executorCalls).toBe(0);
  });

  it("does not transfer local authority when redirect or operation semantics change", async () => {
    const fixture = await loadFixture("ollama");
    const profile = profileFor(fixture);
    const original = buildLlmModelsRequest(
      bindingFor("ollama"), profile,
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    let executorCalls = 0;
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() { throw new Error("Credential resolution was not expected"); },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      }, async () => {
        executorCalls += 1;
        return {
          body: (async function* () {})(),
          headers: {},
          statusCode: 200,
        } as never;
      }),
    );
    const { redirectPolicy: _redirectPolicy, ...withoutRedirect } = original;
    for (const candidate of [
      withoutRedirect,
      {
        ...original,
        method: "POST" as const,
        operation: "non-idempotent-submit" as const,
      },
    ]) {
      await expect(transport.request(
        candidate,
        new AbortController().signal,
      )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(executorCalls).toBe(0);
  });

  it("binds local authority to exact credential absence or profile-owned bearer", async () => {
    const ollamaFixture = await loadFixture("ollama");
    const oneApiFixture = await loadFixture("oneapi");
    const ollamaProfile = profileFor(ollamaFixture);
    const first = profileFor(oneApiFixture, {
      credential: true,
      credentialRef: CREDENTIAL_REF,
      origin: "http://127.0.0.1:3101",
      profileId: PROFILE_ID,
    });
    const second = profileFor(oneApiFixture, {
      credential: true,
      credentialRef: SECOND_CREDENTIAL_REF,
      origin: "http://127.0.0.1:3102",
      profileId: SECOND_PROFILE_ID,
    });
    const optionalNone = profileFor(oneApiFixture, {
      credential: false,
      origin: "http://127.0.0.1:3103",
      profileId: PROFILE_ID,
    });
    const ollamaRequest = buildLlmModelsRequest(
      bindingFor("ollama"), ollamaProfile,
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    const firstRequest = buildLlmChatRequest(
      bindingFor("oneapi"), first, requestFor(first),
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    const secondRequest = buildLlmChatRequest(
      bindingFor("oneapi"), second, requestFor(second),
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    const optionalNoneRequest = buildLlmChatRequest(
      bindingFor("oneapi"), optionalNone, requestFor(optionalNone),
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    if (firstRequest.credential === undefined || secondRequest.credential === undefined) {
      throw new TypeError("Expected profile-owned bearer requests");
    }
    const { credential: _firstCredential, ...firstWithoutCredential } = firstRequest;
    const queryCredential = {
      credential_ref: CREDENTIAL_REF,
      placements: [{ kind: "query-api-key" as const, name: "key" as const }],
      purpose: {
        authorization: "api-key" as const,
        kind: "provider-http" as const,
        profile_id: first.profile_id,
        provider_id: first.provider_id,
      },
    };
    let resolverCalls = 0;
    let executorCalls = 0;
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() {
            resolverCalls += 1;
            return secretLease("grafted-secret");
          },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      }, async () => {
        executorCalls += 1;
        return {
          body: (async function* () {})(),
          headers: {},
          statusCode: 200,
        } as never;
      }),
    );

    for (const candidate of [
      { ...ollamaRequest, credential: firstRequest.credential },
      { ...firstRequest, credential: secondRequest.credential },
      { ...optionalNoneRequest, credential: firstRequest.credential },
      firstWithoutCredential,
      { ...firstRequest, credential: queryCredential },
    ]) {
      await expect(transport.request(
        candidate,
        new AbortController().signal,
      )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(resolverCalls).toBe(0);
    expect(executorCalls).toBe(0);
  });

  it("contains canonical request accessors and reflection traps without executing them", async () => {
    const fixture = await loadFixture("ollama");
    const profile = profileFor(fixture);
    const original = buildLlmModelsRequest(
      bindingFor("ollama"), profile,
      { deadline_at_ms: 10_000, now_ms: 0 },
    );
    let getterReads = 0;
    let executorCalls = 0;
    const accessor = { ...original };
    Object.defineProperty(accessor, "method", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "GET";
      },
    });
    const reflectionTrap = new Proxy({ ...original }, {
      getOwnPropertyDescriptor() {
        throw new Error("request-reflection-secret");
      },
    });
    const transport = new ProviderHttpTransport(
      withProviderHttpTransportRequestExecutor({
        credentialResolver: {
          async resolve() { throw new Error("Credential resolution was not expected"); },
        },
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      }, async () => {
        executorCalls += 1;
        return {
          body: (async function* () {})(),
          headers: {},
          statusCode: 200,
        } as never;
      }),
    );

    for (const candidate of [accessor, reflectionTrap]) {
      const failure = await transport.request(
        candidate,
        new AbortController().signal,
      ).catch((value: unknown) => value);
      expect(failure).toMatchObject({ failure: { code: "CONFIG_INVALID" } });
      expect(JSON.stringify(failure)).not.toContain("request-reflection-secret");
    }
    expect(getterReads).toBe(0);
    expect(executorCalls).toBe(0);
  });

  it("keeps two OneAPI profiles isolated by endpoint, credential purpose, and semaphore", async () => {
    const fixture = await loadFixture("oneapi");
    const first = profileFor(fixture, {
      credential: true,
      credentialRef: CREDENTIAL_REF,
      origin: "http://127.0.0.1:3101",
      profileId: PROFILE_ID,
    });
    const second = profileFor(fixture, {
      credential: true,
      credentialRef: SECOND_CREDENTIAL_REF,
      origin: "http://127.0.0.1:3102",
      profileId: SECOND_PROFILE_ID,
    });
    const requests: ProviderHttpRequestInput[] = [];
    const releases: Array<(response: ProviderHttpResponse) => void> = [];
    const http = {
      request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
        requests.push(input);
        return new Promise((resolvePromise) => releases.push(resolvePromise));
      },
    };
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const adapters = [first, second].map((profile) => new LlmTextAdapter(
      profile,
      profile.models[0]!,
      bindingFor("oneapi"),
      { clock, concurrency, http, snapshot_id: SNAPSHOT_ID },
    ));
    const pending = adapters.map((adapter, index) => adapter.generate(
      requestFor(index === 0 ? first : second),
      new AbortController().signal,
    ));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((request) =>
      "target" in request ? request.target.origin : undefined
    )).toEqual(["http://127.0.0.1:3101", "http://127.0.0.1:3102"]);
    expect(requests.map((request) => request.credential?.purpose.profile_id)).toEqual([
      PROFILE_ID,
      SECOND_PROFILE_ID,
    ]);
    for (const release of releases) release(responseFrom(fixture));
    await expect(Promise.all(pending)).resolves.toHaveLength(2);
  });

  it("does not expose internal loopback authority or any runtime-management API", () => {
    expect(ProviderOperationError).toBeDefined();
    for (const name of [
      "composeLocalProviderRequestTarget",
      "createLocalProviderHttpGrant",
      "spawnProviderRuntime",
      "startOllama",
      "startLiteLlm",
    ]) {
      expect(publicNodeProviderAdapters).not.toHaveProperty(name);
    }
  });
});

function secretLease(secret: string): CredentialLease {
  return {
    async use<Result>(consumer: (value: Uint8Array) => Promise<Result>): Promise<Result> {
      const bytes = new TextEncoder().encode(secret);
      try {
        return await consumer(bytes);
      } finally {
        bytes.fill(0);
      }
    },
  };
}
