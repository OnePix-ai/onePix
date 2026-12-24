import { readdir, readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  ProviderOperationError,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createProviderFailure,
  listLlmProtocolBindings,
  LlmTextAdapter,
  parseBoundedProviderJson,
  ProviderConcurrencyRegistry,
  providerTemplateById,
  type LlmProtocolBinding,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "@onepix/provider-adapters/node";

// @ts-expect-error The provider-core runner is an executable repository policy module.
import { PROVIDER_CORE_TESTS } from "../../scripts/run-provider-core-tests.runtime.mjs";
// @ts-expect-error The verification fixture matrix is an executable repository policy module.
import { PROVIDER_VERIFICATION_FIXTURE_TEST_FILES } from "../../scripts/quality/provider-verification/fixture-matrix.mjs";

const LLM_PROVIDER_TESTS = Object.freeze([
  "packages/provider-adapters/test/llm-binding-catalog.test.ts",
  "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
  "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
  "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
  "tests/contract/llm-provider-matrix.test.ts",
]);
const MATRIX_CASES = Object.freeze([
  "success",
  "bad-request",
  "auth",
  "permission",
  "rate-limit",
  "server",
  "malformed",
  "oversized",
  "timeout",
  "cancelled",
] as const);
type MatrixCase = typeof MATRIX_CASES[number];

const FIXTURE_ROOT = new URL("../fixtures/providers/llm/", import.meta.url);
const SNAPSHOT_ID = `provider_snapshot_${"9".repeat(64)}` as ProviderSnapshotId;
interface SuccessFixture {
  readonly model_id: string;
  readonly response: { readonly body: string };
  readonly template_id: string;
  readonly template_version: 1;
}

function plainDataRecord(value: unknown): ReadonlyMap<string, unknown> {
  try {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("LLM matrix fixture projection is invalid");
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("LLM matrix fixture projection is invalid");
    }
    const keys = Reflect.ownKeys(value);
    const entries: Array<readonly [string, unknown]> = [];
    for (const key of keys) {
      if (typeof key !== "string") {
        throw new TypeError("LLM matrix fixture projection is invalid");
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !("value" in descriptor) ||
        descriptor.enumerable !== true
      ) {
        throw new TypeError("LLM matrix fixture projection is invalid");
      }
      entries.push(Object.freeze([key, descriptor.value] as const));
    }
    return new Map(entries);
  } catch {
    throw new TypeError("LLM matrix fixture projection is invalid");
  }
}

function parseSuccessFixtureProjection(value: unknown): SuccessFixture {
  const fixture = plainDataRecord(value);
  const response = plainDataRecord(fixture.get("response"));
  const modelId = fixture.get("model_id");
  const body = response.get("body");
  const templateId = fixture.get("template_id");
  const templateVersion = fixture.get("template_version");
  if (
    typeof modelId !== "string" ||
    modelId.length < 1 ||
    modelId.length > 256 ||
    typeof body !== "string" ||
    body.length < 1 ||
    body.length > 16_384 ||
    typeof templateId !== "string" ||
    templateId.length < 1 ||
    templateId.length > 64 ||
    templateVersion !== 1
  ) {
    throw new TypeError("LLM matrix fixture projection is invalid");
  }
  return Object.freeze({
    model_id: modelId,
    response: Object.freeze({ body }),
    template_id: templateId,
    template_version: 1 as const,
  });
}

class ImmediateClock implements ProviderSemaphoreClock {
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  now(): number {
    return Date.now();
  }

  setTimeout(callback: () => void, _delayMs: number): unknown {
    return setTimeout(callback, 0);
  }
}

class MatrixHttp {
  requests = 0;

  constructor(
    readonly operation: (
      input: ProviderHttpRequestInput,
    ) => Promise<ProviderHttpResponse>,
  ) {}

  request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
    this.requests += 1;
    return this.operation(input);
  }
}

function indexedId(prefix: "credential" | "provider_profile", index: number): string {
  return `${prefix}_01j9${String(index).padStart(22, "0")}`;
}

function enabledProfile(
  binding: LlmProtocolBinding,
  fixture: SuccessFixture,
  index: number,
): SafeProviderProfileV4 {
  const created = createProfileFromTemplate({
    alias: `Matrix ${binding.provider_id}`,
    profile_id: indexedId("provider_profile", index + 1) as ProviderProfileId,
    template_id: binding.template_id,
  });
  const candidate = {
    ...created,
    config: binding.provider_id === "cloudflare-workers-ai"
      ? { ...created.config, account_id: "matrix-account" }
      : created.config,
    enabled: true,
    endpoint: binding.provider_id === "azure-openai"
      ? {
          kind: "https" as const,
          origin: "https://matrix.openai.azure.com",
          proxy: null,
        }
      : created.endpoint,
    // Each fixture configures one manual model, even when the template ships a catalog.
    models: [{
      ...created.models[0]!,
      model_id: fixture.model_id,
      verified: true,
    }],
  };
  return assertProfileMatchesTemplate(created.credential_kind === "none"
    ? candidate
    : {
        ...candidate,
        credential_ref: indexedId("credential", index + 1),
      });
}

function requestFor(profile: SafeProviderProfileV4): TextGenerationRequest {
  return {
    correlation_id: "correlation_01j90000000000000000000000",
    max_output_tokens: 64,
    prompt: "Return one quiet city.",
    response_format: "text",
    selection: {
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
    task_id: "task_01j90000000000000000000000",
    temperature: 0.25,
  };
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

function responseFor(
  matrixCase: MatrixCase,
  fixture: SuccessFixture,
): ProviderHttpResponse | ProviderOperationError {
  const headers = matrixCase === "rate-limit" ? { "retry-after": "1" } : {};
  if (matrixCase === "timeout") return providerCoreTimeout();
  if (matrixCase === "success") {
    return {
      body: new TextEncoder().encode(fixture.response.body),
      headers,
      status: 200,
    };
  }
  if (matrixCase === "malformed") {
    return { body: new TextEncoder().encode("{"), headers, status: 200 };
  }
  if (matrixCase === "oversized") {
    return { body: new Uint8Array(1_048_577), headers, status: 200 };
  }
  if (matrixCase === "cancelled") {
    return { body: new Uint8Array(), headers, status: 200 };
  }
  const status = ({
    "bad-request": 400,
    auth: 401,
    permission: 403,
    "rate-limit": 429,
    server: 500,
  } as Partial<Record<MatrixCase, number>>)[matrixCase];
  if (status === undefined) {
    throw new TypeError("LLM matrix response case is invalid");
  }
  return {
    body: new TextEncoder().encode("fixture-private-body"),
    headers,
    status,
  };
}

function expectedCode(matrixCase: Exclude<MatrixCase, "success">): string {
  return {
    "bad-request": "UPSTREAM_REJECTED",
    auth: "AUTHENTICATION_FAILED",
    cancelled: "CANCELLED",
    malformed: "OUTPUT_INVALID",
    oversized: "OUTPUT_INVALID",
    permission: "PERMISSION_DENIED",
    "rate-limit": "RATE_LIMITED",
    server: "UPSTREAM_UNAVAILABLE",
    timeout: "TIMEOUT",
  }[matrixCase];
}

async function fixtureFor(binding: LlmProtocolBinding): Promise<SuccessFixture> {
  const directory = new URL(`${binding.template_id}/`, FIXTURE_ROOT);
  expect(await readdir(directory)).toEqual(["manifest.json"]);
  const bytes = new Uint8Array(await readFile(new URL("manifest.json", directory)));
  const fixture = parseSuccessFixtureProjection(parseBoundedProviderJson(bytes));
  expect(fixture).toMatchObject({
    template_id: binding.template_id,
    template_version: binding.template_version,
  });
  expect(typeof fixture.model_id).toBe("string");
  expect(typeof fixture.response?.body).toBe("string");
  return fixture;
}

const bindings = listLlmProtocolBindings();
const matrix = bindings.flatMap((binding, index) =>
  MATRIX_CASES.map((matrixCase) => ({ binding, index, matrixCase }))
);

async function runMatrixCase(
  binding: LlmProtocolBinding,
  index: number,
  matrixCase: MatrixCase,
): Promise<void> {
  const fixture = await fixtureFor(binding);
  const profile = enabledProfile(binding, fixture, index);
  expect(profile.models.map(model => model.model_id)).toEqual([fixture.model_id]);
  const response = responseFor(matrixCase, fixture);
  const http = new MatrixHttp(async () => {
    if (response instanceof ProviderOperationError) throw response;
    return response;
  });
  const clock = new ImmediateClock();
  const adapter = new LlmTextAdapter(profile, profile.models[0]!, binding, {
    clock,
    concurrency: new ProviderConcurrencyRegistry(clock),
    http,
    snapshot_id: SNAPSHOT_ID,
  });
  const controller = new AbortController();
  if (matrixCase === "cancelled") controller.abort();

  if (matrixCase === "success") {
    await expect(adapter.generate(requestFor(profile), controller.signal))
      .resolves.toMatchObject({
        adapter: { id: "llm-text", version: "1.0.0" },
        response_format: "text",
      });
  } else {
    await expect(adapter.generate(requestFor(profile), controller.signal))
      .rejects.toMatchObject({ failure: {
        code: expectedCode(matrixCase),
        provider_id: binding.provider_id,
      } });
  }
  expect(http.requests).toBe(matrixCase === "cancelled" ? 0 : 1);
}

describe("LLM provider matrix", () => {
  it("projects fixture facts without executing hostile object behavior", () => {
    let getterReads = 0;
    const accessorFixture = Object.defineProperty({
      model_id: "safe-model",
      response: { body: "{}" },
      template_id: "safe-template",
      template_version: 1,
    }, "unexpected", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "secret";
      },
    });
    expect(() => parseSuccessFixtureProjection(accessorFixture)).toThrow(TypeError);
    expect(getterReads).toBe(0);

    const symbolFixture = {
      model_id: "safe-model",
      response: { body: "{}" },
      template_id: "safe-template",
      template_version: 1,
      [Symbol("secret")]: "secret",
    };
    expect(() => parseSuccessFixtureProjection(symbolFixture)).toThrow(TypeError);

    const hiddenFixture = Object.defineProperty({
      model_id: "safe-model",
      response: { body: "{}" },
      template_id: "safe-template",
      template_version: 1,
    }, "hidden", { enumerable: false, value: "secret" });
    expect(() => parseSuccessFixtureProjection(hiddenFixture)).toThrow(TypeError);

    for (const trap of ["getPrototypeOf", "ownKeys", "getOwnPropertyDescriptor"] as const) {
      const hostileFixture = new Proxy({}, {
        [trap]() {
          throw new Error(`hostile ${trap}`);
        },
      });
      expect(() => parseSuccessFixtureProjection(hostileFixture)).toThrow(TypeError);
    }
  });

  it("is wired into the exact existing provider runners", () => {
    expect(LLM_PROVIDER_TESTS).toHaveLength(5);
    expect([...PROVIDER_CORE_TESTS]).toEqual(
      expect.arrayContaining([...LLM_PROVIDER_TESTS]),
    );
    expect(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES)
      .toEqual(expect.arrayContaining([...LLM_PROVIDER_TESTS]));
  });

  it("has exactly twenty named bindings and ten closed cases per binding", () => {
    expect(bindings).toHaveLength(20);
    expect(matrix).toHaveLength(200);
    expect(new Set(bindings.map(({ provider_id }) => provider_id)).size).toBe(20);
    for (const binding of bindings) {
      expect(matrix.filter((entry) => entry.binding === binding)
        .map(({ matrixCase }) => matrixCase)).toEqual(MATRIX_CASES);
      expect(providerTemplateById(binding.template_id)).toMatchObject({
        provider_id: binding.provider_id,
        template_id: binding.template_id,
        template_version: binding.template_version,
      });
    }
  });

  it("rejects duplicate model IDs in a Bailian profile", async () => {
    const index = bindings.findIndex(binding => binding.provider_id === "alibaba-qwen");
    const binding = bindings[index]!;
    const profile = enabledProfile(binding, await fixtureFor(binding), index);
    const model = profile.models[0]!;
    expect(() => assertProfileMatchesTemplate({ ...profile, models: [model, { ...model }] }))
      .toThrow("Provider profile does not match its template");
  });

  for (const { binding, index, matrixCase } of matrix) {
    it(`seals ${binding.provider_id} ${matrixCase}`, () =>
      runMatrixCase(binding, index, matrixCase));
  }
});
