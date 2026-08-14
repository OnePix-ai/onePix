import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { ArtifactStore } from "@onepix/application";
import { imageToVideoInputSchema } from "@onepix/application";
import {
  imageToVideoCapabilityEntrySchema,
  type ImageToVideoCapabilityEntry,
} from "@onepix/contracts";
import {
  artifactRecordSchema,
  artifactRefSchema,
} from "@onepix/domain";
import type {
  ProviderConfigSnapshot,
  ProviderRegistryLease,
} from "@onepix/model-ports";
import { providerSnapshotIdSchema } from "@onepix/model-ports";
import {
  type ImageToVideoGenerationRequest,
  type ImageToVideoServices,
  type StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from
  "../asset-based/generation-media-store.js";
import type {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import { createUtilityImageToVideoTaskServiceFactory } from "./services.js";

export interface FixtureImageToVideoCapabilityAudit {
  readonly network: false;
  readonly operation: "video.generate";
  readonly paid: false;
  readonly provider: "fixture";
  readonly resource_ids: readonly string[];
}

export interface UtilityFixtureImageToVideoServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly fixtureCapabilityAudit?: (
    entry: FixtureImageToVideoCapabilityAudit,
  ) => void;
  readonly fixtureVideoBytes: Uint8Array;
  readonly generationMedia: Pick<UtilityGenerationMediaStore, "resolve">;
  readonly media: Pick<StandardMediaService, "probe">;
  readonly standard: StandardServices;
}

const fixtureSnapshotId = providerSnapshotIdSchema.parse(
  `provider_snapshot_${"0".repeat(64)}`,
);
const candidateId = `art_${"0".repeat(24)}ca`;
const candidatePath = "fixture/image-to-video-candidate.mp4";

export const fixtureImageToVideoCapability: ImageToVideoCapabilityEntry =
  deepFreeze(imageToVideoCapabilityEntrySchema.parse({
    display_name: "Offline Image-to-Video",
    selection: {
      model_id: "fixture-i2v",
      provider_id: "fixture",
    },
    source: "direct",
  }));

export function createUtilityFixtureImageToVideoServices(
  dependencies: UtilityFixtureImageToVideoServiceDependencies,
): ImageToVideoServices {
  const lease = fixtureLease();
  const snapshot = lease.snapshot;
  const core = createUtilityImageToVideoTaskServiceFactory({
    artifactManifest: dependencies.artifactManifest,
    artifactStore: dependencies.artifactStore,
    generationMedia: dependencies.generationMedia,
    media: dependencies.media,
    standardTaskServices: {
      create(candidate) {
        return {
          definition: Object.freeze({}),
          lease: candidate,
          services: dependencies.standard,
          snapshot,
        } as never;
      },
    },
  }).create(lease).services;
  const auditedTasks = new Set<string>();
  const delayedTasks = new Set<string>();
  const generation: ImageToVideoServices["generation"] = Object.freeze({
    async generate(requestValue, signal) {
      const request = parseGenerationRequest(requestValue);
      throwIfAborted(signal);
      const resolved = await core.capabilities.resolve({
        selection: request.selection,
        task_id: request.task_id,
      }, signal);
      if (resolved.source !== request.source) {
        throw new TypeError("Fixture Image-to-Video capability mismatch");
      }
      if (
        request.prompt.includes("[onepix-fixture-delay-once]") &&
        !delayedTasks.has(request.task_id)
      ) {
        delayedTasks.add(request.task_id);
        await delay(5_000, undefined, { signal });
      }
      throwIfAborted(signal);

      const bytes = new Uint8Array(dependencies.fixtureVideoBytes);
      if (bytes.byteLength === 0) {
        throw new TypeError("Fixture Image-to-Video bytes are empty");
      }
      const record = artifactRecordSchema.parse(
        await dependencies.artifactStore.put({
          bytes,
          kind: "video",
          path: candidatePath,
          task_id: request.task_id,
        }),
      );
      const expectedDigest = digest(bytes);
      if (
        record.kind !== "video" ||
        record.path !== candidatePath ||
        record.sha256 !== expectedDigest ||
        record.size !== bytes.byteLength ||
        record.task_id !== request.task_id
      ) {
        throw new TypeError("Fixture Image-to-Video publication is invalid");
      }
      const candidate = artifactRefSchema.parse({
        digest: expectedDigest,
        id: candidateId,
        kind: "video",
        schema_version: 1,
        task_id: request.task_id,
      });
      dependencies.artifactManifest.bind(candidate, record);
      if (!auditedTasks.has(request.task_id)) {
        auditedTasks.add(request.task_id);
        dependencies.fixtureCapabilityAudit?.(Object.freeze({
          network: false,
          operation: "video.generate",
          paid: false,
          provider: "fixture",
          resource_ids: Object.freeze([request.first_frame.id]),
        }));
      }
      return candidate;
    },
  });
  return Object.freeze({ ...core, generation });
}

function parseGenerationRequest(
  request: ImageToVideoGenerationRequest,
): ImageToVideoGenerationRequest {
  const input = imageToVideoInputSchema.parse({
    height: request.height,
    images: [request.first_frame],
    parameters: request.parameters,
    prompt: request.prompt,
    schema_version: 1,
    selection: request.selection,
    width: request.width,
  });
  if (
    input.images[0]?.task_id !== request.task_id ||
    request.source !== fixtureImageToVideoCapability.source ||
    !sameSelection(input.selection, fixtureImageToVideoCapability.selection)
  ) {
    throw new TypeError("Fixture Image-to-Video request is invalid");
  }
  return Object.freeze({
    ...request,
    first_frame: input.images[0],
    parameters: input.parameters,
    prompt: input.prompt,
    selection: input.selection,
  });
}

function fixtureLease(): ProviderRegistryLease {
  const snapshot = Object.freeze({
    profiles: Object.freeze([Object.freeze({
      display_name: "Offline Image-to-Video",
      provider_id: fixtureImageToVideoCapability.selection.provider_id,
    })]),
    snapshot_id: fixtureSnapshotId,
  }) as unknown as ProviderConfigSnapshot;
  return Object.freeze({
    catalog: Object.freeze([Object.freeze({
      capabilities: Object.freeze(["video"]),
      model_id: fixtureImageToVideoCapability.selection.model_id,
      provider_id: fixtureImageToVideoCapability.selection.provider_id,
    })]),
    defaults: Object.freeze({}),
    snapshot,
    snapshot_id: fixtureSnapshotId,
    videoInputRoles(selection: ImageToVideoCapabilityEntry["selection"]) {
      if (!sameSelection(selection, fixtureImageToVideoCapability.selection)) {
        throw new TypeError("Fixture Image-to-Video selection is unavailable");
      }
      return Object.freeze(["first_frame"]);
    },
    workflow_catalog: Object.freeze([]),
  }) as unknown as ProviderRegistryLease;
}

function sameSelection(
  left: {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string | undefined;
  },
  right: ImageToVideoCapabilityEntry["selection"],
): boolean {
  return left.model_id === right.model_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}
