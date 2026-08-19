import {
  EdgeSpeechAdapter,
  safeProviderProfileV4Schema,
  type ModelDescriptor,
  type NetworkCapability,
  type SafeProviderProfileV4,
  type SpeechArtifactWriterPort,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
  type SpeechTransportPort,
  type VerifiedEdgeSpeechProbePort,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import { ProviderSpeechAdapter } from "./provider-speech-adapter.js";

const ADAPTER = { id: "edge-speech", version: "1.0.0" } as const;
const ENDPOINT_ORIGIN = "https://speech.platform.bing.com";
const MODEL_ID = "edge-read-aloud";
const PROVIDER_ID = "edge-speech";

export interface EdgeSpeechRegistrationDependencies {
  readonly artifactWriter: SpeechArtifactWriterPort;
  readonly connectionProbe: (signal: AbortSignal) => Promise<void>;
  readonly network: NetworkCapability;
  readonly probe: VerifiedEdgeSpeechProbePort;
  readonly transport: SpeechTransportPort;
}

export function createEdgeSpeechRegistration(
  profile: SafeProviderProfileV4,
  dependencies: EdgeSpeechRegistrationDependencies,
): ProviderAdapterRegistration {
  const pinnedProfile = pinProfile(profile);
  const pinnedModel = pinnedProfile.models[0]!;
  const profileJson = canonicalProviderJson(pinnedProfile);
  const runtime = pinDependencies(dependencies);

  return Object.freeze({
    connection: Object.freeze({
      mode: "remote-safe" as const,
      probe: runtime.connectionProbe,
    }),
    createSpeech(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperationalContext(
        context.profile,
        model,
        pinnedModel,
        profileJson,
      );
      const edge = new EdgeSpeechAdapter({
        artifactWriter: runtime.artifactWriter,
        network: runtime.network,
        probe: runtime.probe,
        retry: {
          base_delay_ms: pinnedProfile.limits.retry_base_delay_ms,
          max_attempts: Math.min(pinnedProfile.limits.max_attempts, 3),
          max_elapsed_ms: pinnedProfile.limits.total_timeout_ms,
        },
        transport: runtime.transport,
      });
      const normalized: SpeechSynthesisPort = Object.freeze({
        async synthesize(
          request: SpeechSynthesisRequest,
          signal: AbortSignal,
        ): Promise<SpeechSynthesisResult> {
          const result = await edge.synthesize(request, signal);
          return Object.freeze({
            ...result,
            adapter: ADAPTER,
            diagnostics: result.diagnostics.map((diagnostic) =>
              Object.freeze({ ...diagnostic, adapter: ADAPTER })
            ),
          });
        },
      });
      return new ProviderSpeechAdapter({
        adapter: ADAPTER,
        inner: normalized,
        model_id: pinnedModel.model_id,
        provider_id: pinnedProfile.provider_id,
      });
    },
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["speech"] as const),
      config_schema_version: 1 as const,
      display_name: pinnedProfile.display_name,
      provider_id: pinnedProfile.provider_id,
      transport_kinds: Object.freeze(["websocket"] as const),
    }),
    dispose() {},
    models: pinnedProfile.models,
    profile_id: pinnedProfile.profile_id,
  });
}

function pinProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    const model = parsed.models[0];
    if (
      parsed.provider_id !== PROVIDER_ID ||
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.credential_kind !== "none" ||
      parsed.credential_ref !== undefined ||
      parsed.endpoint.kind !== "edge-speech" ||
      parsed.endpoint.origin !== ENDPOINT_ORIGIN ||
      parsed.endpoint.proxy !== null ||
      parsed.result_origins.length !== 0 ||
      parsed.models.length !== 1 ||
      model === undefined ||
      model.provider_id !== PROVIDER_ID ||
      model.adapter.id !== ADAPTER.id ||
      model.adapter.version !== ADAPTER.version ||
      model.model_id !== MODEL_ID ||
      model.version !== ADAPTER.version ||
      !model.verified ||
      !sameStrings(model.capabilities, ["speech"]) ||
      !sameStrings(model.input_modalities, ["text"]) ||
      !sameStrings(model.output_modalities, ["audio"]) ||
      Object.keys(model.parameter_schema).length !== 0
    ) {
      throw invalidRegistration();
    }
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch {
    throw invalidRegistration();
  }
}

function pinDependencies(
  dependencies: EdgeSpeechRegistrationDependencies,
): EdgeSpeechRegistrationDependencies {
  if (
    dependencies === null ||
    typeof dependencies !== "object" ||
    dependencies.artifactWriter === null ||
    typeof dependencies.artifactWriter !== "object" ||
    typeof dependencies.artifactWriter.write !== "function" ||
    typeof dependencies.connectionProbe !== "function" ||
    dependencies.network === null ||
    typeof dependencies.network !== "object" ||
    typeof dependencies.network.probe !== "function" ||
    typeof dependencies.probe !== "function" ||
    dependencies.transport === null ||
    typeof dependencies.transport !== "object" ||
    typeof dependencies.transport.synthesize !== "function"
  ) {
    throw invalidRegistration();
  }
  const artifactWriter = dependencies.artifactWriter;
  const write = artifactWriter.write;
  const network = dependencies.network;
  const networkProbe = network.probe;
  const transport = dependencies.transport;
  const synthesize = transport.synthesize;
  return Object.freeze({
    artifactWriter: Object.freeze({
      write: (...args: Parameters<SpeechArtifactWriterPort["write"]>) =>
        Reflect.apply(write, artifactWriter, args),
    }),
    connectionProbe: dependencies.connectionProbe,
    network: Object.freeze({
      probe: (...args: Parameters<NetworkCapability["probe"]>) =>
        Reflect.apply(networkProbe, network, args),
    }),
    probe: dependencies.probe,
    transport: Object.freeze({
      synthesize: (...args: Parameters<SpeechTransportPort["synthesize"]>) =>
        Reflect.apply(synthesize, transport, args),
    }),
  });
}

function assertOperationalContext(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  pinnedModel: ModelDescriptor,
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      canonicalProviderJson(parsed) !== profileJson ||
      canonicalProviderJson(model) !== canonicalProviderJson(pinnedModel)
    ) {
      throw invalidRegistration();
    }
  } catch {
    throw invalidRegistration();
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every(
    (value, index) => value === right[index],
  );
}

function invalidRegistration(): TypeError {
  return new TypeError("Edge Speech registration configuration is invalid");
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}
