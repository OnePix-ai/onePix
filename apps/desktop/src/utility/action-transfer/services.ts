import { createHash } from "node:crypto";

import type {
  ArtifactStore,
  CapabilitySelection,
  PipelineStepRuntime,
} from "@onepix/application";
import { actionTransferInputSchema } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  resourceRefSchema,
  taskIdSchema,
  type ArtifactRecord,
  type ArtifactRef,
  type ResourceRef,
} from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";
import {
  providerSnapshotIdSchema,
  ProviderOperationError,
  videoGenerationRequestSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
} from "@onepix/model-ports";
import {
  actionTransferIntendedVideoSchema,
  actionTransferMeasuredPublishedVideoSchema,
  actionTransferResolvedCapabilitySchema,
  createActionTransferDefinition,
  createActionTransferIntendedVideo,
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  type ActionTransferDefinition,
  type ActionTransferGenerationRequest,
  type ActionTransferMeasuredPublishedVideo,
  type ActionTransferServices,
  type StandardCapabilityDescriptor,
  type StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from
  "../asset-based/generation-media-store.js";
import {
  createActionTransferCapabilityRecords,
  providerDurationSeconds,
  type ActionTransferCapabilityRecord,
} from "../provider/action-transfer-catalog.js";
import type { UtilityWorkflowCatalog } from
  "../provider/workflow-catalog.js";
import { mapProviderFailure } from "../standard/content-service.js";
import type {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import type { UtilityStandardTaskServiceFactory } from
  "../standard/services.js";

export interface UtilityActionTransferTaskContext {
  readonly definition: ActionTransferDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: ActionTransferServices;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface UtilityActionTransferTaskServiceFactory {
  create(lease: ProviderRegistryLease): UtilityActionTransferTaskContext;
}

export interface UtilityActionTransferTaskServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly generationMedia: Pick<UtilityGenerationMediaStore, "resolve">;
  readonly media: Pick<StandardMediaService, "probe">;
  readonly standardTaskServices: UtilityStandardTaskServiceFactory;
  readonly workflows?: UtilityWorkflowCatalog | undefined;
}

const capabilityMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Action Transfer capability is unavailable",
  retryable: false,
}));
const productionFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Action Transfer provider output is invalid",
  retryable: false,
}));
const finalPath = "video/final.mp4";
const imageMediaTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const videoMediaTypes = new Set([
  "video/mp4",
  "video/quicktime",
  "video/x-matroska",
  "video/x-msvideo",
  "video/webm",
]);

export function createUtilityActionTransferTaskServiceFactory(
  dependencies: UtilityActionTransferTaskServiceDependencies,
): UtilityActionTransferTaskServiceFactory {
  return Object.freeze({
    create(lease: ProviderRegistryLease): UtilityActionTransferTaskContext {
      const standard = dependencies.standardTaskServices.create(lease);
      if (
        standard.lease !== lease ||
        standard.snapshot.snapshot_id !== lease.snapshot_id
      ) {
        throw new TypeError("Action Transfer Provider task context is invalid");
      }
      const records = createActionTransferCapabilityRecords(
        lease,
        dependencies.workflows,
      );
      const capabilities = createCapabilities(records);
      const services: ActionTransferServices = Object.freeze({
        capabilities,
        clock: standard.services.clock,
        generation: createGeneration(records, standard.services),
        media: createMedia(dependencies),
        persistence: standard.services.persistence,
        workspace: standard.services.workspace,
      });
      return Object.freeze({
        definition: createActionTransferDefinition({
          provider_snapshot: providerSnapshotTrace(lease.snapshot_id),
        }),
        lease,
        services,
        snapshot: standard.snapshot,
      });
    },
  });
}

function createCapabilities(
  records: readonly ActionTransferCapabilityRecord[],
): ActionTransferServices["capabilities"] {
  return Object.freeze({
    async resolve(request, signal) {
      throwIfAborted(signal);
      taskIdSchema.parse(request.task_id);
      const referenceWindow = parseReferenceWindow(
        request.reference_window_seconds,
      );
      const matches = records.filter((candidate) =>
        sameSelection(candidate.selection, request.selection)
      );
      if (matches.length !== 1) throw capabilityMissing;
      const entry = matches[0]!;
      const providerDuration = entry.source === "workflow"
        ? referenceWindow
        : entry.duration_policy === null
          ? undefined
          : providerDurationSeconds(entry.duration_policy, referenceWindow);
      if (providerDuration === undefined) throw capabilityMissing;
      return actionTransferResolvedCapabilitySchema.parse({
        provider_duration_seconds: providerDuration,
        selection: legacySelection(entry.selection),
        source: entry.source,
      });
    },
  });
}

function legacySelection(selection: CapabilitySelection) {
  return {
    model_id: selection.model_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  };
}

function createGeneration(
  records: readonly ActionTransferCapabilityRecord[],
  standard: StandardServices,
): ActionTransferServices["generation"] {
  return Object.freeze({
    async generate(requestValue, signal, runtime) {
      const request = parseGenerationRequest(requestValue);
      throwIfAborted(signal);
      const capability = assertGenerationCapability(records, request);
      const boundRequest: BoundActionTransferGenerationRequest = Object.freeze({
        ...request,
        selection: capability.selection,
      });
      try {
        const artifact = request.source === "direct"
          ? await generateDirect(boundRequest, standard, signal)
          : await generateWorkflow(boundRequest, standard, signal, runtime);
        throwIfAborted(signal);
        return assertCandidate(artifact, request.task_id);
      } catch (error) {
        if (signal.aborted) throw abortReason(signal);
        if (error instanceof ProviderOperationError) {
          throw mapProviderFailure(error.failure, "Video");
        }
        const safe = onePixErrorRecordSchema.safeParse(error);
        if (safe.success) throw Object.freeze(safe.data);
        throw productionFailure;
      }
    },
  });
}

function assertGenerationCapability(
  records: readonly ActionTransferCapabilityRecord[],
  request: ActionTransferGenerationRequest,
): ActionTransferCapabilityRecord {
  const matches = records.filter((candidate) =>
    sameSelection(candidate.selection, request.selection) &&
    candidate.source === request.source
  );
  if (matches.length !== 1) throw capabilityMissing;
  const entry = matches[0]!;
  if (entry.source === "workflow") {
    if (request.provider_duration_seconds < 1 || request.provider_duration_seconds > 30) {
      throw productionFailure;
    }
    return entry;
  }
  if (entry.duration_policy === null) throw productionFailure;
  const policy = entry.duration_policy;
  const valid = policy.kind === "enum"
    ? policy.values.includes(request.provider_duration_seconds)
    : request.provider_duration_seconds >= policy.minimum &&
      request.provider_duration_seconds <= policy.maximum;
  if (!valid) throw productionFailure;
  return entry;
}

type BoundActionTransferGenerationRequest = Omit<
  ActionTransferGenerationRequest,
  "selection"
> & { readonly selection: CapabilitySelection };

async function generateDirect(
  request: BoundActionTransferGenerationRequest,
  standard: StandardServices,
  signal: AbortSignal,
): Promise<ArtifactRef> {
  const publication = await standard.assets.generateVideo(
    videoGenerationRequestSchema.parse({
      correlation_id: correlationId(request),
      height: request.height,
      inputs: [
        { kind: "first_clip", resource: request.reference_video },
        { kind: "reference_image", resource: request.character_image },
      ],
      parameters: {
        ...request.parameters,
        duration: request.provider_duration_seconds,
      },
      prompt: request.prompt,
      selection: request.selection,
      task_id: request.task_id,
      width: request.width,
    }),
    signal,
  );
  return artifactRefSchema.parse(publication.artifact);
}

async function generateWorkflow(
  request: BoundActionTransferGenerationRequest,
  standard: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<ArtifactRef> {
  const selection = request.selection;
  if (selection.workflow_id === undefined) throw productionFailure;
  const workflow = workflowSubmitRequestSchema.parse({
    artifacts: [],
    correlation_id: correlationId(request),
    parameters: {
      prompt: request.prompt,
      second: request.provider_duration_seconds,
    },
    resources: [request.reference_video, request.character_image],
    selection,
    task_id: request.task_id,
  });
  const descriptor = await workflowDescriptor(selection, standard, signal);
  const publication = await collectWorkflow(
    workflow,
    descriptor,
    standard,
    signal,
    runtime,
  );
  return artifactRefSchema.parse(publication.artifact);
}

async function workflowDescriptor(
  selection: CapabilitySelection,
  standard: StandardServices,
  signal: AbortSignal,
): Promise<Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>> {
  if (selection.workflow_id === undefined) throw productionFailure;
  const request = parseStandardCapabilityResolveRequest({
    media_kind: "video",
    registry_identity: selection.workflow_id,
    selection: legacySelection(selection),
  });
  const descriptor = parseStandardCapabilityResolution(
    request,
    await standard.capabilities.resolve(request, signal),
  );
  if (descriptor.execution !== "workflow") throw productionFailure;
  return descriptor;
}

async function collectWorkflow(
  request: ReturnType<typeof workflowSubmitRequestSchema.parse>,
  descriptor: Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>,
  standard: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
) {
  const key = "action-transfer.video";
  let externalRef = runtime.externalTaskRef(key);
  let register = false;
  if (externalRef === undefined) {
    throwIfAborted(signal);
    const submission = workflowSubmissionSchema.parse(
      await standard.assets.submitWorkflow(request, signal),
    );
    if (
      submission.adapter.id !== descriptor.adapter.id ||
      submission.adapter.version !== descriptor.adapter.version
    ) {
      throw productionFailure;
    }
    externalRef = submission.external_task_ref;
    register = true;
  }
  if (register) {
    try {
      await runtime.registerExternalTaskRef(key, externalRef);
    } catch (error) {
      if (descriptor.supports_cancel) {
        await standard.assets.cancelWorkflow({
          external_task_ref: externalRef,
          request,
        }, AbortSignal.timeout(5_000)).catch(() => undefined);
      }
      throw error;
    }
  }
  try {
    return await standard.assets.collectWorkflow({
      external_task_ref: externalRef,
      request,
    }, signal);
  } catch (error) {
    if (signal.aborted && descriptor.supports_cancel) {
      await standard.assets.cancelWorkflow({
        external_task_ref: externalRef,
        request,
      }, AbortSignal.timeout(5_000)).catch(() => undefined);
    }
    throw error;
  }
}

function createMedia(
  dependencies: UtilityActionTransferTaskServiceDependencies,
): ActionTransferServices["media"] {
  return Object.freeze({
    async inspectInputs(request, signal) {
      try {
        throwIfAborted(signal);
        const taskId = taskIdSchema.parse(request.task_id);
        const characterImage = resourceRefSchema.parse(request.character_image);
        const referenceVideo = resourceRefSchema.parse(request.reference_video);
        if (
          characterImage.task_id !== taskId ||
          referenceVideo.task_id !== taskId ||
          characterImage.id === referenceVideo.id
        ) {
          throw productionFailure;
        }
        const image = await dependencies.generationMedia.resolve(
          characterImage,
          signal,
        );
        assertResourceResolution(image, characterImage, imageMediaTypes);
        const video = await dependencies.generationMedia.resolve(
          referenceVideo,
          signal,
        );
        assertResourceResolution(video, referenceVideo, videoMediaTypes);
        const probe = normalizedProbeSchema.parse(
          await dependencies.media.probe(referenceVideo, signal),
        );
        if (
          !probe.streams.some((stream) => stream.codec_type === "video") ||
          !Number.isFinite(probe.format.duration) ||
          probe.format.duration <= 0
        ) {
          throw productionFailure;
        }
        const referenceWindowSeconds = Math.min(
          Math.floor(probe.format.duration),
          30,
        );
        if (!Number.isSafeInteger(referenceWindowSeconds) || referenceWindowSeconds <= 0) {
          throw productionFailure;
        }
        return Object.freeze({
          reference_window_seconds: referenceWindowSeconds,
        });
      } catch (error) {
        if (signal.aborted) throw abortReason(signal);
        if (error === productionFailure) throw error;
        throw productionFailure;
      }
    },

    async publishFinal(request, signal) {
      try {
        throwIfAborted(signal);
        const taskId = taskIdSchema.parse(request.task_id);
        const candidate = assertCandidate(request.candidate, taskId);
        const output = actionTransferIntendedVideoSchema.parse(request.output);
        const expected = createActionTransferIntendedVideo(taskId);
        if (JSON.stringify(output) !== JSON.stringify(expected)) {
          throw productionFailure;
        }

        const existing = await existingFinalPublication(
          candidate,
          output,
          dependencies,
          signal,
        );
        if (existing !== undefined) return existing;

        await rebindPersistedCandidate(candidate, dependencies, signal);
        const resolution = await dependencies.generationMedia.resolve(
          candidate,
          signal,
        );
        if (
          !sameArtifact(resolution.reference, candidate) ||
          resolution.mediaType !== "video/mp4" ||
          resolution.size <= 0 ||
          resolution.size !== resolution.bytes.byteLength ||
          digest(resolution.bytes) !== candidate.digest
        ) {
          throw productionFailure;
        }
        const record = artifactRecordSchema.parse(
          await dependencies.artifactStore.put({
            bytes: new Uint8Array(resolution.bytes),
            kind: "video",
            path: output.path,
            task_id: taskId,
          }),
        );
        if (!recordMatchesFinal(record, candidate, output.path)) {
          throw productionFailure;
        }
        await assertStoredBytes(record, candidate.digest, dependencies, signal);
        return measuredPublication(
          candidate,
          output,
          record,
          dependencies,
          signal,
        );
      } catch (error) {
        if (signal.aborted) throw abortReason(signal);
        if (error === productionFailure) throw error;
        throw productionFailure;
      }
    },
  });
}

function assertResourceResolution(
  resolution: Awaited<ReturnType<UtilityGenerationMediaStore["resolve"]>>,
  reference: ResourceRef,
  acceptedMediaTypes: ReadonlySet<string>,
): void {
  if (
    !sameResource(resolution.reference, reference) ||
    !acceptedMediaTypes.has(resolution.mediaType) ||
    resolution.size <= 0 ||
    resolution.size !== resolution.bytes.byteLength ||
    digest(resolution.bytes) !== reference.digest
  ) {
    throw productionFailure;
  }
}

async function existingFinalPublication(
  candidate: ArtifactRef,
  output: ReturnType<typeof actionTransferIntendedVideoSchema.parse>,
  dependencies: UtilityActionTransferTaskServiceDependencies,
  signal: AbortSignal,
): Promise<ActionTransferMeasuredPublishedVideo | undefined> {
  const records = await taskRecords(candidate.task_id, dependencies, signal);
  const atPath = records.filter((record) => record.path === output.path);
  if (atPath.length === 0) return undefined;
  if (atPath.length !== 1 || !recordMatchesFinal(atPath[0]!, candidate, output.path)) {
    throw productionFailure;
  }
  const record = atPath[0]!;
  await assertStoredBytes(record, candidate.digest, dependencies, signal);
  return measuredPublication(candidate, output, record, dependencies, signal);
}

async function measuredPublication(
  candidate: ArtifactRef,
  output: ReturnType<typeof actionTransferIntendedVideoSchema.parse>,
  record: ArtifactRecord,
  dependencies: UtilityActionTransferTaskServiceDependencies,
  signal: AbortSignal,
): Promise<ActionTransferMeasuredPublishedVideo> {
  const artifact = artifactRefSchema.parse({
    ...output.artifact,
    digest: candidate.digest,
  });
  dependencies.artifactManifest.bind(artifact, record);
  const probe = normalizedProbeSchema.parse(
    await dependencies.media.probe(artifact, signal),
  );
  if (
    probe.format.duration <= 0 ||
    !probe.streams.some((stream) => stream.codec_type === "video")
  ) {
    throw productionFailure;
  }
  return Object.freeze(actionTransferMeasuredPublishedVideoSchema.parse({
    artifact,
    path: record.path,
    probe,
    size: record.size,
  }));
}

async function rebindPersistedCandidate(
  candidate: ArtifactRef,
  dependencies: UtilityActionTransferTaskServiceDependencies,
  signal: AbortSignal,
): Promise<void> {
  if (dependencies.artifactManifest.resolve(candidate) !== undefined) return;
  const records = await taskRecords(candidate.task_id, dependencies, signal);
  const matches = records.filter((record) =>
    record.path !== finalPath &&
    record.task_id === candidate.task_id &&
    record.kind === candidate.kind &&
    record.sha256 === candidate.digest &&
    record.size > 0
  );
  if (matches.length !== 1) throw productionFailure;
  const record = matches[0]!;
  await assertStoredBytes(record, candidate.digest, dependencies, signal);
  dependencies.artifactManifest.bind(candidate, record);
}

async function taskRecords(
  taskId: ArtifactRef["task_id"],
  dependencies: UtilityActionTransferTaskServiceDependencies,
  signal: AbortSignal,
): Promise<readonly ArtifactRecord[]> {
  throwIfAborted(signal);
  const records = (await dependencies.artifactStore.list(taskId))
    .map((record) => artifactRecordSchema.parse(record));
  throwIfAborted(signal);
  return records;
}

async function assertStoredBytes(
  record: ArtifactRecord,
  expectedDigest: string,
  dependencies: UtilityActionTransferTaskServiceDependencies,
  signal: AbortSignal,
): Promise<void> {
  const bytes = await dependencies.artifactStore.get(record.task_id, record.path);
  throwIfAborted(signal);
  if (
    bytes === undefined ||
    bytes.byteLength !== record.size ||
    digest(bytes) !== expectedDigest
  ) {
    throw productionFailure;
  }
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
    schema_version: 1,
    selection: request.selection,
    width: request.width,
  });
  const sourceMatches = request.source === "workflow"
    ? input.selection.workflow_id !== undefined
    : input.selection.workflow_id === undefined;
  if (
    input.character_image.task_id !== request.task_id ||
    input.reference_video.task_id !== request.task_id ||
    !sourceMatches ||
    !Number.isSafeInteger(request.provider_duration_seconds) ||
    request.provider_duration_seconds <= 0 ||
    request.provider_duration_seconds > 30
  ) {
    throw productionFailure;
  }
  return Object.freeze({
    character_image: input.character_image,
    height: input.height,
    parameters: input.parameters,
    prompt: input.prompt,
    provider_duration_seconds: request.provider_duration_seconds,
    reference_video: input.reference_video,
    selection: input.selection,
    source: request.source,
    task_id: taskIdSchema.parse(request.task_id),
    width: input.width,
  });
}

function assertCandidate(value: unknown, taskId: string): ArtifactRef {
  const candidate = artifactRefSchema.parse(value);
  const finalId = createActionTransferIntendedVideo(taskId).artifact.id;
  if (
    candidate.task_id !== taskId ||
    candidate.kind !== "video" ||
    candidate.id === finalId
  ) {
    throw productionFailure;
  }
  return candidate;
}

function recordMatchesFinal(
  record: ArtifactRecord,
  candidate: ArtifactRef,
  path: string,
): boolean {
  return record.task_id === candidate.task_id &&
    record.kind === "video" &&
    record.path === path &&
    record.sha256 === candidate.digest &&
    record.size > 0;
}

function sameSelection(
  left: ActionTransferCapabilityRecord["selection"],
  right: {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string | undefined;
  },
): boolean {
  return left.model_id === right.model_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

function sameResource(left: ArtifactRef | ResourceRef, right: ResourceRef): boolean {
  return !("kind" in left) &&
    left.id === right.id &&
    left.digest === right.digest &&
    left.task_id === right.task_id &&
    left.schema_version === right.schema_version;
}

function sameArtifact(left: ArtifactRef | ResourceRef, right: ArtifactRef): boolean {
  return "kind" in left &&
    left.id === right.id &&
    left.digest === right.digest &&
    left.kind === right.kind &&
    left.task_id === right.task_id &&
    left.schema_version === right.schema_version;
}

function parseReferenceWindow(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 30) {
    throw productionFailure;
  }
  return value;
}

function correlationId(request: ActionTransferGenerationRequest): string {
  const hash = createHash("sha256").update(JSON.stringify({
    character_image: request.character_image,
    operation: "action-transfer.video",
    provider_duration_seconds: request.provider_duration_seconds,
    reference_video: request.reference_video,
    selection: request.selection,
    task_id: request.task_id,
  })).digest("hex");
  return `correlation_${hash.slice(0, 26)}`;
}

function providerSnapshotTrace(snapshotIdValue: string) {
  const snapshotId = providerSnapshotIdSchema.parse(snapshotIdValue);
  return Object.freeze({
    provider_snapshot_id: snapshotId,
    provider_snapshot_sha256: snapshotId.slice("provider_snapshot_".length),
  });
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortReason(signal);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}
