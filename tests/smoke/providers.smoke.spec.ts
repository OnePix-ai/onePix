import { lookup } from "node:dns/promises";

import type {
  CredentialResolverPort,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  OpenAiCompatibleTextAdapter,
  ProviderConcurrencyRegistry,
  ProviderEndpointPolicy,
  ProviderHttpTransport,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters/node";
import { expect, test } from "vitest";

const LIVE_PROMPT = "Return the word ready.";
const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;

interface LiveTextEnvironment {
  readonly apiKey: string;
  readonly model: string;
  readonly origin: string;
}

export function readLiveTextEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): LiveTextEnvironment | undefined {
  if (environment.ONEPIX_LIVE_TEXT_PROVIDER !== "1") return undefined;
  const origin = environment.ONEPIX_LIVE_TEXT_ORIGIN;
  const model = environment.ONEPIX_LIVE_TEXT_MODEL;
  const apiKey = environment.ONEPIX_LIVE_TEXT_API_KEY;
  if (
    typeof origin !== "string" ||
    origin === "" ||
    typeof model !== "string" ||
    model === "" ||
    typeof apiKey !== "string" ||
    apiKey === ""
  ) {
    return undefined;
  }
  const url = new URL(origin);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new TypeError("Live Text Provider origin is invalid");
  }
  return Object.freeze({ apiKey, model, origin: url.origin });
}

export async function runLiveTextSmoke(
  environment: LiveTextEnvironment,
  prompt: string,
) {
  const startedAt = Date.now();
  const model = {
    adapter: ADAPTER,
    capabilities: ["text"],
    input_modalities: ["text"],
    model_id: environment.model,
    output_modalities: ["text"],
    parameter_schema: {},
    provider_id: "live-text",
    verified: true,
    version: "live",
  } as const;
  const profile: SafeProviderProfileV4 = {
    adapter: ADAPTER,
    alias: "live-text",
    config: {},
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "Live Text smoke",
    enabled: true,
    limits: {
      concurrency: 1,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 15_000,
      idle_timeout_ms: 15_000,
      max_attempts: 1,
      retry_base_delay_ms: 100,
      retry_max_delay_ms: 100,
      total_timeout_ms: 20_000,
    },
    models: [model],
    endpoint: { kind: "https", origin: environment.origin, proxy: null },
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: model.provider_id,
    result_origins: [environment.origin],
    template_id: "openai-compatible",
    template_version: 1,
  };
  const credentialResolver: CredentialResolverPort = {
    async resolve() {
      return Object.freeze({
        async use<Value>(
          consumer: (secret: Uint8Array) => Promise<Value>,
        ): Promise<Value> {
          const secret = new TextEncoder().encode(environment.apiKey);
          try {
            return await consumer(secret);
          } finally {
            secret.fill(0);
          }
        },
      });
    },
  };
  const clock: ProviderSemaphoreClock = {
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  };
  const endpointPolicy = new ProviderEndpointPolicy({
    lookup: async (hostname) => {
      const answers = await lookup(hostname, { all: true });
      return answers.map(({ address, family }) => ({
        address,
        family: family === 6 ? 6 as const : 4 as const,
      }));
    },
  });
  const adapter = new OpenAiCompatibleTextAdapter(profile, model, {
    clock,
    concurrency: new ProviderConcurrencyRegistry(clock),
    http: new ProviderHttpTransport({ credentialResolver, endpointPolicy }),
    snapshot_id: `provider_snapshot_${"0".repeat(64)}`,
  });
  const signal = AbortSignal.timeout(20_000);
  await adapter.testConnection(signal);
  const result = await adapter.generate({
    correlation_id: "correlation_01j00000000000000000000000",
    max_output_tokens: 8,
    prompt,
    response_format: "text",
    selection: {
      model_id: environment.model,
      profile_id: profile.profile_id,
      provider_id: model.provider_id,
    },
    task_id: "task_01j00000000000000000000000",
    temperature: 0,
  }, signal);
  const usage = result.usage ?? {
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
  };
  return Object.freeze({
    adapter: `${ADAPTER.id}@${ADAPTER.version}`,
    durationMs: Date.now() - startedAt,
    model: environment.model,
    phase: "PASS" as const,
    provider: model.provider_id,
    tokenCounts: Object.freeze({
      input: usage.input_tokens,
      output: usage.output_tokens,
      total: usage.total_tokens,
    }),
  });
}

const liveEnvironment = readLiveTextEnvironment();
test.skipIf(liveEnvironment === undefined)("models probe and one text request", async () => {
  if (liveEnvironment === undefined) {
    throw new Error("Live Text Provider environment is incomplete");
  }
  const result = await runLiveTextSmoke(liveEnvironment, LIVE_PROMPT);
  expect(result).toMatchObject({ phase: "PASS" });
  const serialized = JSON.stringify(result);
  expect(serialized).not.toContain(LIVE_PROMPT);
  expect(serialized).not.toContain(liveEnvironment.apiKey);
  expect(result).not.toHaveProperty("response");
});
