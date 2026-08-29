import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { ArtifactStore } from "@onepix/application";
import { actionTransferInputSchema } from "@onepix/application";
import {
  actionTransferCapabilityEntrySchema,
  type ActionTransferCapabilityEntry,
} from "@onepix/contracts";
import { artifactRecordSchema, artifactRefSchema } from "@onepix/domain";
import {
  providerConfigSnapshotSchema,
  providerSnapshotIdSchema,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
} from "@onepix/model-ports";
import type {
  ActionTransferGenerationRequest,
  ActionTransferServices,
  StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from
  "../asset-based/generation-media-store.js";
import type {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import { createUtilityActionTransferTaskServiceFactory } from "./services.js";

export interface FixtureActionTransferCapabilityAudit {
  readonly network: false;
  readonly operation: "video.generate";
  readonly paid: false;
  readonly provider: "fixture";
  readonly resource_ids: readonly string[];
}

export interface UtilityFixtureActionTransferServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly fixtureCapabilityAudit?: (
    entry: FixtureActionTransferCapabilityAudit,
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
const candidatePath = "fixture/action-transfer-candidate.mp4";
const fixtureProfileId = "provider_profile_00000000000000000000000004";

export const fixtureActionTransferCapability: ActionTransferCapabilityEntry =
  deepFreeze(actionTransferCapabilityEntrySchema.parse({
    display_name: "Offline Action Transfer",
    selection: {
      model_id: "fixture-action-transfer",
      profile_id: fixtureProfileId,
      provider_id: "fixture",
    },
    source: "direct",
  }));

export function createUtilityFixtureActionTransferServices(
  dependencies: UtilityFixtureActionTransferServiceDependencies,
): ActionTransferServices {
  const lease = fixtureLease();
  const snapshot = lease.snapshot;
  const core = createUtilityActionTransferTaskServiceFactory({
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
  const generation: ActionTransferServices["generation"] = Object.freeze({
    async generate(requestValue, signal) {
      const request = parseGenerationRequest(requestValue);
      throwIfAborted(signal);
      const resolved = await core.capabilities.resolve({
        reference_window_seconds: 30,
        selection: request.selection,
        task_id: request.task_id,
      }, signal);
      if (
        resolved.source !== request.source ||
        resolved.provider_duration_seconds !== request.provider_duration_seconds
      ) {
        throw new TypeError("Fixture Action Transfer capability mismatch");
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
        throw new TypeError("Fixture Action Transfer bytes are empty");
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
        throw new TypeError("Fixture Action Transfer publication is invalid");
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
          resource_ids: Object.freeze([
            request.reference_video.id,
            request.character_image.id,
          ]),
        }));
      }
      return candidate;
    },
  });
  return Object.freeze({ ...core, generation });
}

function parseGenerationRequest(
  request: ActionTransferGenerationRequest,
): ActionTransferGenerationRequest {
  const input = actionTransferInputSchema.parse({
    character_image: request.character_image,
    height: request.height,
    parameters: request.parameters,
    prompt: request.prompt,
    reference_video: request.reference_video,
    schema_version: 2,
    selection: request.selection,
    width: request.width,
  });
  if (
    input.character_image.task_id !== request.task_id ||
    input.reference_video.task_id !== request.task_id ||
    request.provider_duration_seconds !== 10 ||
    request.source !== fixtureActionTransferCapability.source ||
    !sameSelection(input.selection, fixtureActionTransferCapability.selection)
  ) {
    throw new TypeError("Fixture Action Transfer request is invalid");
  }
  return Object.freeze({
    ...request,
    character_image: input.character_image,
    parameters: input.parameters,
    prompt: input.prompt,
    reference_video: input.reference_video,
    selection: input.selection,
  });
}

function fixtureLease(): ProviderRegistryLease {
  const snapshot: ProviderConfigSnapshot = deepFreeze(
    providerConfigSnapshotSchema.parse({
      agent_defaults: {},
      defaults: {},
      profiles: [fixtureProfile()],
      revision: 1,
      schema_version: 6,
      snapshot_id: fixtureSnapshotId,
    }),
  );
  const catalog: ProviderRegistryLease["catalog"] = Object.freeze(
    snapshot.profiles.flatMap((profile) => profile.models.map((model) =>
      Object.freeze({
        alias: profile.alias,
        model,
        profile_id: profile.profile_id,
      })
    )),
  );
  let released = false;
  const assertUsable = (): void => {
    if (released) throw new TypeError("Fixture provider lease is unavailable");
  };
  const assertExact = (
    selection: ActionTransferCapabilityEntry["selection"],
  ): void => {
    assertUsable();
    if (!sameSelection(selection, fixtureActionTransferCapability.selection)) {
      throw new TypeError("Fixture Action Transfer selection is unavailable");
    }
  };
  const capabilityUnavailable = (): never => {
    assertUsable();
    throw new TypeError("Fixture provider capability is unavailable");
  };
  return Object.freeze({
    catalog,
    defaults: snapshot.defaults,
    release() {
      released = true;
    },
    retain() {
      assertUsable();
      return fixtureLease();
    },
    resolveImage: capabilityUnavailable,
    resolveSpeech: capabilityUnavailable,
    resolveTranscription: capabilityUnavailable,
    resolveText: capabilityUnavailable,
    resolveVideo: capabilityUnavailable,
    resolveVision: capabilityUnavailable,
    resolveWorkflow: capabilityUnavailable,
    snapshot,
    snapshot_id: fixtureSnapshotId,
    videoInputRoles(selection: ActionTransferCapabilityEntry["selection"]) {
      assertExact(selection);
      return Object.freeze(["first_clip", "reference_image"] as const);
    },
    workflow_catalog: Object.freeze([]),
  });
}

function fixtureProfile(): ProviderConfigSnapshot["profiles"][number] {
  return {
    adapter: { id: "fixture", version: "1.0.0" },
    alias: "Offline Action Transfer",
    config: {},
    credential_kind: "none",
    display_name: "Offline Action Transfer",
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
      adapter: { id: "fixture", version: "1.0.0" },
      capabilities: ["video"],
      input_modalities: ["image", "video", "text"],
      model_id: fixtureActionTransferCapability.selection.model_id,
      output_modalities: ["video"],
      parameter_schema: {
        properties: { duration: { enum: [10] } },
      },
      provider_id: fixtureActionTransferCapability.selection.provider_id,
      verified: true,
      version: "1.0.0",
    }],
    profile_id: fixtureProfileId,
    provider_id: fixtureActionTransferCapability.selection.provider_id,
    result_origins: [],
    template_id: "fixture-action-transfer",
    template_version: 1,
  };
}

function sameSelection(
  left: {
    readonly model_id: string;
    readonly profile_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string | undefined;
  },
  right: ActionTransferCapabilityEntry["selection"],
): boolean {
  return left.model_id === right.model_id &&
    left.profile_id === right.profile_id &&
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
