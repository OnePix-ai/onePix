import { setTimeout as delay } from "node:timers/promises";

import type { ArtifactStore } from "@onepix/application";
import {
  providerSnapshotIdSchema,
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
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
});
const fixtureVideoSelection = Object.freeze({
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
});

export function createUtilityFixtureDigitalHumanServices(
  dependencies: UtilityFixtureDigitalHumanServiceDependencies,
): DigitalHumanServices {
  const delayedTasks = new Set<string>();
  const delayRequestedTasks = new Set<string>();
  const standard = fixtureStandardServices(dependencies.standard);
  const snapshot = Object.freeze({ snapshot_id: fixtureSnapshotId });
  const lease = Object.freeze({
    defaults: Object.freeze({
      text: Object.freeze({ model_id: "fixture", provider_id: "deterministic" }),
    }),
    resolveText(): TextGenerationPort {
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
    snapshot,
    snapshot_id: fixtureSnapshotId,
  }) as unknown as ProviderRegistryLease;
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
      }
      const speech = request.speech.mode === "workflow"
        ? Object.freeze({
            mode: "local" as const,
            reference_audio: request.speech.reference_audio,
            speed: request.speech.speed,
            voice_id: request.speech.voice_id,
          })
        : request.speech;
      return core.assets.synthesizeSpeech(
        { ...request, speech },
        signal,
        runtime,
      );
    },
  };
  return Object.freeze({ ...core, assets: Object.freeze(assets) });
}

function fixtureStandardServices(standard: StandardServices): StandardServices {
  const assets: StandardServices["assets"] = {
    ...standard.assets,
    generateImage: (request, signal) => standard.assets.generateImage({
      ...request,
      selection: fixtureImageSelection,
    }, signal),
    generateVideo: (request, signal) => standard.assets.generateVideo({
      ...request,
      selection: fixtureVideoSelection,
    }, signal),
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
