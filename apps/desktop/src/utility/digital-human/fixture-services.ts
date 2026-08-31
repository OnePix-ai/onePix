import { setTimeout as delay } from "node:timers/promises";

import type { ArtifactStore, CapabilitySelection } from "@onepix/application";
import {
  providerConfigSnapshotSchema,
  providerSnapshotIdSchema,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
  type TextGenerationPort,
} from "@onepix/model-ports";
import type {
  DigitalHumanServices,
  StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from
  "../asset-based/generation-media-store.js";
import type {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import type { DigitalHumanImageNormalizer } from "./image-normalizer.js";
import { createUtilityDigitalHumanTaskServiceFactory } from "./services.js";

export interface UtilityFixtureDigitalHumanServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly fixtureCapabilityAudit?: ((operation: string) => void) | undefined;
  readonly generationMedia: Pick<UtilityGenerationMediaStore, "resolve">;
  readonly ids: { nextCorrelationId(): string };
  readonly imageNormalizer: DigitalHumanImageNormalizer;
  readonly media: Pick<StandardMediaService, "probe">;
  readonly standard: StandardServices;
}

const fixtureSnapshotId = providerSnapshotIdSchema.parse(
  `provider_snapshot_${"0".repeat(64)}`,
);
const fixtureImageSelection = Object.freeze({
  model_id: "wan2.7-image",
  profile_id: "provider_profile_00000000000000000000000001",
  provider_id: "dashscope",
});
const fixtureVideoSelection = Object.freeze({
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_00000000000000000000000002",
  provider_id: "dashscope",
});
const fixtureTextSelection = Object.freeze({
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
});
const fixtureSpeechSelection = fixtureTextSelection;

const snapshot = deepFreeze(providerConfigSnapshotSchema.parse({
  agent_defaults: {},
  defaults: {
    speech: fixtureSpeechSelection,
    text: fixtureTextSelection,
  },
  profiles: [
    fixtureProfile(
      fixtureTextSelection.profile_id,
      fixtureTextSelection.provider_id,
      fixtureTextSelection.model_id,
      ["speech", "text"],
    ),
    fixtureProfile(
      "provider_profile_00000000000000000000000001",
      "dashscope",
      "wan2.7-image",
      ["image"],
    ),
    fixtureProfile(
      "provider_profile_00000000000000000000000002",
      "dashscope",
      "wan2.7-r2v-2026-06-12",
      ["video"],
    ),
  ],
  revision: 1,
  schema_version: 6,
  snapshot_id: fixtureSnapshotId,
})) as ProviderConfigSnapshot;

export function createUtilityFixtureDigitalHumanServices(
  dependencies: UtilityFixtureDigitalHumanServiceDependencies,
): DigitalHumanServices {
  const delayedTasks = new Set<string>();
  const delayRequestedTasks = new Set<string>();
  const lease = createFixtureRegistry(dependencies).retain();
  const standard = fixtureStandardServices(dependencies.standard, lease);
  const core = createUtilityDigitalHumanTaskServiceFactory({
    artifactManifest: dependencies.artifactManifest,
    artifactStore: dependencies.artifactStore,
    generationMedia: dependencies.generationMedia,
    ids: dependencies.ids,
    imageNormalizer: dependencies.imageNormalizer,
    media: dependencies.media,
    standardTaskServices: {
      create(candidate) {
        return {
          definition: Object.freeze({}),
          lease: candidate,
          services: standard,
          snapshot,
        } as never;
      },
    },
  }).create(lease).services;

  const assets: DigitalHumanServices["assets"] = {
    ...core.assets,
    async generateTalkingVideo(request, signal, runtime) {
      if (
        delayRequestedTasks.has(request.task_id) &&
        !delayedTasks.has(request.task_id)
      ) {
        delayedTasks.add(request.task_id);
        await delay(5_000, undefined, { signal });
      }
      throwIfAborted(signal);
      return core.assets.generateTalkingVideo(request, signal, runtime);
    },
    async synthesizeSpeech(request, signal, runtime) {
      if (request.script.includes("[onepix-fixture-delay-once]")) {
        delayRequestedTasks.add(request.task_id);
        if (!isFixtureSpeechSelection(request.speech.selection)) {
          await delay(5_000, undefined, { signal });
          throwIfAborted(signal);
        }
      }
      return core.assets.synthesizeSpeech(request, signal, runtime);
    },
  };
  return Object.freeze({ ...core, assets: Object.freeze(assets) });
}

function isFixtureSpeechSelection(selection: CapabilitySelection): boolean {
  return selection.workflow_id === undefined &&
    selection.model_id === fixtureSpeechSelection.model_id &&
    selection.profile_id === fixtureSpeechSelection.profile_id &&
    selection.provider_id === fixtureSpeechSelection.provider_id;
}

function fixtureProfile(
  profileId: string,
  providerId: string,
  modelId: string,
  capabilities: readonly ("image" | "speech" | "text" | "video")[],
): ProviderConfigSnapshot["profiles"][number] {
  return {
    adapter: { id: "deterministic", version: "1.0.0" },
    alias: `${providerId} ${modelId}`,
    config: {},
    credential_kind: "none",
    display_name: providerId,
    enabled: true,
    endpoint: { kind: "local-http", origin: "http://127.0.0.1:1", proxy: null },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 1_000,
      first_byte_timeout_ms: 1_000,
      idle_timeout_ms: 1_000,
      max_attempts: 1,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 1,
      total_timeout_ms: 1_000,
    },
    models: [{
      adapter: { id: "deterministic", version: "1.0.0" },
      capabilities,
      input_modalities: ["text"],
      model_id: modelId,
      output_modalities: ["text"],
      parameter_schema: {},
      provider_id: providerId,
      verified: true,
      version: "1.0.0",
    }],
    profile_id: profileId,
    provider_id: providerId,
    result_origins: [],
    template_id: "deterministic-fixture",
    template_version: 1,
  };
}

function createFixtureRegistry(
  dependencies: UtilityFixtureDigitalHumanServiceDependencies,
): Pick<ProviderRegistryLease, "retain"> {
  const catalog: ProviderRegistryLease["catalog"] = Object.freeze(
    snapshot.profiles.flatMap((profile) => profile.models.map((model) => Object.freeze({
      alias: profile.alias,
      model,
      profile_id: profile.profile_id,
    }))),
  );
  const retain = (): ProviderRegistryLease => {
    let released = false;
    const assertUsable = () => {
      if (released) throw new TypeError("Fixture provider registry lease is unavailable");
    };
    const assertExact = (
      selection: Parameters<ProviderRegistryLease["resolveText"]>[0],
      expected: Parameters<ProviderRegistryLease["resolveText"]>[0],
    ) => {
      assertUsable();
      if (
        selection.workflow_id !== undefined ||
        selection.model_id !== expected.model_id ||
        selection.profile_id !== expected.profile_id ||
        selection.provider_id !== expected.provider_id
      ) {
        throw new TypeError("Fixture provider capability selection is unavailable");
      }
    };
    const lease: ProviderRegistryLease = {
      catalog,
      defaults: snapshot.defaults,
      release() {
        released = true;
      },
      retain() {
        assertUsable();
        return retain();
      },
      resolveImage(selection) {
        assertExact(selection, fixtureImageSelection);
        return Object.freeze({
          async generate() {
            throw new TypeError("Fixture image port must execute through Standard services");
          },
        });
      },
      resolveSpeech(selection) {
        assertExact(selection, fixtureSpeechSelection);
        return Object.freeze({
          async synthesize() {
            throw new TypeError("Fixture speech port must execute through Standard services");
          },
        });
      },
      resolveTranscription() {
        throw new TypeError("Fixture transcription capability is unavailable");
      },
      resolveText(selection) {
        assertExact(selection, fixtureTextSelection);
        const text: TextGenerationPort = {
          async generate(request, signal) {
            throwIfAborted(signal);
            dependencies.fixtureCapabilityAudit?.("text.generate");
            return {
              adapter: { id: "deterministic", version: "1.0.0" },
              diagnostics: [],
              response: fixtureProductNarration(request.prompt),
              response_format: "text" as const,
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                total_tokens: 2,
              },
            };
          },
        };
        return Object.freeze(text);
      },
      resolveVideo(selection) {
        assertExact(selection, fixtureVideoSelection);
        return Object.freeze({
          async generate() {
            throw new TypeError("Fixture video port must execute through Standard services");
          },
        });
      },
      resolveVision() {
        assertUsable();
        throw new TypeError("Fixture vision capability is unavailable");
      },
      resolveWorkflow() {
        assertUsable();
        throw new TypeError("Fixture workflow capability is unavailable");
      },
      snapshot,
      snapshot_id: fixtureSnapshotId,
      videoInputRoles(selection) {
        assertExact(selection, fixtureVideoSelection);
        return Object.freeze(["first_frame", "driving_audio"] as const);
      },
      workflow_catalog: Object.freeze([]),
    };
    return Object.freeze(lease);
  };
  return Object.freeze({ retain });
}

function fixtureStandardServices(
  standard: StandardServices,
  lease: ProviderRegistryLease,
): StandardServices {
  const assets: StandardServices["assets"] = {
    ...standard.assets,
    generateImage: (request, signal) => {
      lease.resolveImage(request.selection);
      return standard.assets.generateImage({
        ...request,
        selection: fixtureTextSelection,
      }, signal);
    },
    generateVideo: (request, signal) => {
      lease.resolveVideo(request.selection);
      return standard.assets.generateVideo({
        ...request,
        selection: fixtureTextSelection,
      }, signal);
    },
    synthesizeSpeech: (request, signal) => {
      if (request.selection === undefined) {
        throw new TypeError("Fixture Speech selection is required");
      }
      lease.resolveSpeech(request.selection);
      return standard.assets.synthesizeSpeech(request, signal);
    },
  };
  return Object.freeze({ ...standard, assets: Object.freeze(assets) });
}

function fixtureProductNarration(prompt: string): string {
  const prefix = "Product name (JSON): ";
  const line = prompt.split("\n").find((candidate) => candidate.startsWith(prefix));
  if (line === undefined) return "Introducing this product.";
  try {
    const productName = JSON.parse(line.slice(prefix.length));
    return typeof productName === "string" && productName.trim().length > 0
      ? `Introducing ${productName.trim()}.`
      : "Introducing this product.";
  } catch {
    return "Introducing this product.";
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}

function deepFreeze<Value>(value: Value): Value {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}
