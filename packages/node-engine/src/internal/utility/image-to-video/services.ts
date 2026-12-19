import { createHash } from "node:crypto";

import type {
  ArtifactStore,
  CapabilitySelection,
  PipelineStepRuntime,
} from "@onepix/application";
import { imageToVideoInputSchema, isHappyWanSelection } from "@onepix/application";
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
import { providerOutputProbeSchema } from "@onepix/media";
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
  createImageToVideoDefinition,
  createImageToVideoIntendedVideo,
  imageToVideoIntendedVideoSchema,
  imageToVideoMeasuredPublishedVideoSchema,
  imageToVideoResolvedCapabilitySchema,
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  type ImageToVideoDefinition,
  type ImageToVideoDefinitionOptions,
  type ImageToVideoGenerationRequest,
  type ImageToVideoMeasuredPublishedVideo,
  type ImageToVideoServices,
  type StandardCapabilityDescriptor,
  type StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from
  "../asset-based/generation-media-store.js";
import {
  createImageToVideoCapabilityCatalog,
} from "../provider/image-to-video-catalog.js";
import type { UtilityWorkflowCatalog } from
  "../provider/workflow-catalog.js";
import { mapProviderFailure } from "../standard/content-service.js";
import type {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import type {
  UtilityStandardTaskServiceFactory,
} from "../standard/services.js";

export interface UtilityImageToVideoTaskContext {
  readonly definition: ImageToVideoDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: ImageToVideoServices;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface UtilityImageToVideoTaskServiceFactory {
  create(lease: ProviderRegistryLease): UtilityImageToVideoTaskContext;
}

export interface UtilityImageToVideoTaskServiceDependencies {
  readonly bindCreationInput?: ImageToVideoDefinitionOptions["bindCreationInput"];
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly generationMedia: Pick<UtilityGenerationMediaStore, "resolve">;
  readonly media: Pick<StandardMediaService, "probe">;
  readonly standardTaskServices: UtilityStandardTaskServiceFactory;
  readonly workflows?: UtilityWorkflowCatalog | undefined;
}

const capabilityMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Image-to-Video capability is unavailable",
  retryable: false,
}));
const productionFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Image-to-Video provider output is invalid",
  retryable: false,
}));
const finalPaths = new Set(["video/final.mp4", "video/final.mov"]);
const imageMediaTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

export function createUtilityImageToVideoTaskServiceFactory(
  dependencies: UtilityImageToVideoTaskServiceDependencies,
): UtilityImageToVideoTaskServiceFactory {
  return Object.freeze({
    create(lease: ProviderRegistryLease): UtilityImageToVideoTaskContext {
      const standard = dependencies.standardTaskServices.create(lease);
      if (
        standard.lease !== lease ||
        standard.snapshot.snapshot_id !== lease.snapshot_id
      ) {
        throw new TypeError("Image-to-Video Provider task context is invalid");
      }
      const catalog = createImageToVideoCapabilityCatalog(
        lease,
        dependencies.workflows,
      );
      const capabilities = createCapabilities(catalog);
      const services: ImageToVideoServices = Object.freeze({
        capabilities,
        clock: standard.services.clock,
        generation: createGeneration(catalog, standard.services),
        media: createMedia(dependencies),
        persistence: standard.services.persistence,
        workspace: standard.services.workspace,
      });
      return Object.freeze({
        definition: createImageToVideoDefinition({
          provider_snapshot: providerSnapshotTrace(lease.snapshot_id),
          ...(dependencies.bindCreationInput ? { bindCreationInput: dependencies.bindCreationInput } : {}),
        }),
        lease,
        services,
        snapshot: standard.snapshot,
      });
    },
  });
}

function createCapabilities(
  catalog: ReturnType<typeof createImageToVideoCapabilityCatalog>,
): ImageToVideoServices["capabilities"] {
  return Object.freeze({
    async resolve(request, signal) {
      throwIfAborted(signal);
      taskIdSchema.parse(request.task_id);
      const matches = catalog.filter((candidate) =>
        sameSelection(candidate.selection, request.selection)
      );
      if (matches.length !== 1) throw capabilityMissing;
      const entry = matches[0]!;
      return imageToVideoResolvedCapabilitySchema.parse({
        selection: entry.selection,
        source: entry.source,
      });
    },
  });
}

function createGeneration(
  catalog: ReturnType<typeof createImageToVideoCapabilityCatalog>,
  standard: StandardServices,
): ImageToVideoServices["generation"] {
  return Object.freeze({
    async generate(requestValue, signal, runtime) {
      const request = parseGenerationRequest(requestValue);
      throwIfAborted(signal);
      const matches = catalog.filter((entry) =>
        sameSelection(entry.selection, request.selection) &&
        entry.source === request.source
      );
      if (matches.length !== 1) throw capabilityMissing;
      const capability = matches[0]!;
      if (request.media && (!capability.media_roles || request.media.some(item => !capability.media_roles?.includes(item.kind)))) throw capabilityMissing;
      const boundRequest: BoundImageToVideoGenerationRequest = Object.freeze({
        ...request,
        selection: capability.selection,
      });
      try {
        const artifact = request.source === "direct"
          ? await generateDirect(boundRequest, standard, signal)
          : await generateWorkflow(boundRequest, standard, signal, runtime);
        throwIfAborted(signal);
        if ("last_frame" in artifact) {
          return { artifact: assertCandidate(artifact.artifact, request.task_id), last_frame: artifact.last_frame };
        }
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

type BoundImageToVideoGenerationRequest = Omit<
  ImageToVideoGenerationRequest,
  "selection"
> & { readonly selection: CapabilitySelection };

async function generateDirect(
  request: BoundImageToVideoGenerationRequest,
  standard: StandardServices,
  signal: AbortSignal,
): Promise<ArtifactRef | { artifact: ArtifactRef; last_frame: ArtifactRef }> {
  const ordered = request.media;
  const local = ordered?.flatMap(item => "resource" in item ? [item] : []);
  const inputs = ordered === undefined
    ? [{ kind: "first_frame", resource: request.first_frame }]
    : local?.length === ordered.length ? local : [];
  const publication = await standard.assets.generateVideo(
    videoGenerationRequestSchema.parse({
      correlation_id: correlationId(request),
      height: request.height,
      inputs,
      ...(ordered && local?.length !== ordered.length ? { source_media: ordered } : {}),
      parameters: ordered === undefined || !isHappyWanSelection(request.selection) ? request.parameters : { resolution: "1080P", ratio: "adaptive", ...request.parameters },
      prompt: request.prompt,
      selection: request.selection,
      task_id: request.task_id,
      width: request.width,
    }),
    signal,
    { dimensions: "provider" },
  );
  const artifact = artifactRefSchema.parse(publication.artifact);
  return publication.last_frame ? { artifact, last_frame: publication.last_frame } : artifact;
}

async function generateWorkflow(
  request: BoundImageToVideoGenerationRequest,
  standard: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<ArtifactRef> {
  const selection = request.selection;
  if (selection.workflow_id === undefined || !request.first_frame || request.media !== undefined) throw productionFailure;
  const workflow = workflowSubmitRequestSchema.parse({
    artifacts: [],
    correlation_id: correlationId(request),
    parameters: {
      ...request.parameters,
      height: request.height,
      operation: "video",
      prompt: request.prompt,
      width: request.width,
    },
    resources: [request.first_frame],
    selection,
    task_id: request.task_id,
  });
  const descriptor = await workflowDescriptor(
    selection,
    standard,
    signal,
  );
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
    selection,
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
  const key = "image-to-video.video";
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
  dependencies: UtilityImageToVideoTaskServiceDependencies,
): ImageToVideoServices["media"] {
  return Object.freeze({
    async assertImage(request, signal) {
      try {
        throwIfAborted(signal);
        const resource = resourceRefSchema.parse(request.resource);
        if (resource.task_id !== request.task_id) throw productionFailure;
        const resolution = await dependencies.generationMedia.resolve(
          resource,
          signal,
        );
        if (
          !sameResource(resolution.reference, resource) ||
          !imageMediaTypes.has(resolution.mediaType) ||
          resolution.size <= 0 ||
          resolution.size !== resolution.bytes.byteLength ||
          digest(resolution.bytes) !== resource.digest
        ) {
          throw productionFailure;
        }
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
        const output = imageToVideoIntendedVideoSchema.parse(request.output);
        const format = output.path === "video/final.mov" ? "mov" : "mp4";
        const expected = createImageToVideoIntendedVideo(taskId, format);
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
          resolution.mediaType !== (format === "mov" ? "video/quicktime" : "video/mp4") ||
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
        await assertStoredBytes(
          record,
          candidate.digest,
          dependencies,
          signal,
        );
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

async function existingFinalPublication(
  candidate: ArtifactRef,
  output: ReturnType<typeof imageToVideoIntendedVideoSchema.parse>,
  dependencies: UtilityImageToVideoTaskServiceDependencies,
  signal: AbortSignal,
): Promise<ImageToVideoMeasuredPublishedVideo | undefined> {
  const records = await taskRecords(candidate.task_id, dependencies, signal);
  const atPath = records.filter((record) => record.path === output.path);
  if (atPath.length === 0) return undefined;
  if (
    atPath.length !== 1 ||
    !recordMatchesFinal(atPath[0]!, candidate, output.path)
  ) {
    throw productionFailure;
  }
  const record = atPath[0]!;
  await assertStoredBytes(record, candidate.digest, dependencies, signal);
  return measuredPublication(
    candidate,
    output,
    record,
    dependencies,
    signal,
  );
}

async function measuredPublication(
  candidate: ArtifactRef,
  output: ReturnType<typeof imageToVideoIntendedVideoSchema.parse>,
  record: ArtifactRecord,
  dependencies: UtilityImageToVideoTaskServiceDependencies,
  signal: AbortSignal,
): Promise<ImageToVideoMeasuredPublishedVideo> {
  const artifact = artifactRefSchema.parse({
    ...output.artifact,
    digest: candidate.digest,
  });
  dependencies.artifactManifest.bind(artifact, record);
  const probe = providerOutputProbeSchema.parse(
    await dependencies.media.probe(artifact, signal, "provider-output"),
  );
  if (
    probe.format.duration <= 0 ||
    !probe.streams.some((stream) => stream.codec_type === "video")
  ) {
    throw productionFailure;
  }
  return Object.freeze(imageToVideoMeasuredPublishedVideoSchema.parse({
    artifact,
    path: record.path,
    probe,
    size: record.size,
  }));
}

async function rebindPersistedCandidate(
  candidate: ArtifactRef,
  dependencies: UtilityImageToVideoTaskServiceDependencies,
  signal: AbortSignal,
): Promise<void> {
  if (dependencies.artifactManifest.resolve(candidate) !== undefined) return;
  const records = await taskRecords(candidate.task_id, dependencies, signal);
  const matches = records.filter((record) =>
    !finalPaths.has(record.path) &&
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
  dependencies: UtilityImageToVideoTaskServiceDependencies,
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
  dependencies: UtilityImageToVideoTaskServiceDependencies,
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
  request: ImageToVideoGenerationRequest,
): ImageToVideoGenerationRequest {
  const input = imageToVideoInputSchema.parse({
    height: request.height,
    images: request.first_frame ? [request.first_frame] : [],
    ...(request.media === undefined ? {} : { media: request.media }),
    parameters: request.parameters,
    prompt: request.prompt,
    schema_version: 2,
    selection: request.selection,
    width: request.width,
  });
  const sourceMatches = request.source === "workflow"
    ? input.selection.workflow_id !== undefined
    : input.selection.workflow_id === undefined;
  const resources = [...input.images, ...(input.media ?? []).flatMap(item => "resource" in item ? [item.resource] : [])];
  if (resources.some(resource => resource.task_id !== request.task_id) || !sourceMatches) {
    throw productionFailure;
  }
  return Object.freeze({
    ...(input.media === undefined ? { first_frame: input.images[0]! } : { media: input.media }),
    height: input.height,
    parameters: input.parameters,
    prompt: input.prompt,
    selection: input.selection,
    source: request.source,
    task_id: taskIdSchema.parse(request.task_id),
    width: input.width,
  });
}

function assertCandidate(value: unknown, taskId: string): ArtifactRef {
  const candidate = artifactRefSchema.parse(value);
  const finalId = createImageToVideoIntendedVideo(taskId).artifact.id;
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
  left: CapabilitySelection,
  right: CapabilitySelection,
): boolean {
  return left.model_id === right.model_id &&
    left.profile_id === right.profile_id &&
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

function correlationId(request: ImageToVideoGenerationRequest): string {
  const hash = createHash("sha256").update(JSON.stringify({
    operation: "image-to-video.video",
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
