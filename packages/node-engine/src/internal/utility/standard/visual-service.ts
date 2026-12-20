import { bailianPartnerVideo, supportsOrderedVideoSources } from "@onepix/domain";
import {
  capabilitySelectionSchema,
  type ArtifactStore,
  type CapabilitySelection,
} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  type ArtifactRecord,
  type ArtifactRef,
} from "@onepix/domain";
import {
  imageGenerationRequestSchema,
  imageGenerationResultSchema,
  ProviderOperationError,
  providerProfileIdSchema,
  videoGenerationRequestSchema,
  videoGenerationResultSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
  type ImageGenerationPort,
  type ProviderProfileId,
  type SpeechSynthesisPort,
  type VideoGenerationPort,
  type WorkflowExecutionPort,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";
import {
  parseStandardCapabilityDescriptor,
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  type StandardCapabilityDescriptor,
  type StandardCapabilityPort,
  type StandardCapabilityResolveRequest,
  type StandardAssetPort,
  type StandardPublishedArtifact,
  type StandardWorkflowCancelRequest,
  type StandardWorkflowCollectRequest,
  type StandardWorkflowPublishedArtifact,
} from "@onepix/pipelines";
import {
  workflowTaskIdentityKey,
  type WorkflowTaskIdentity,
} from "@onepix/provider-adapters";

import { mapProviderFailure } from "./content-service.js";

import type {
  StandardArtifactManifestRegistry,
} from "./media-service.js";

export interface UtilityStandardCapabilityRegistration {
  readonly descriptor: StandardCapabilityDescriptor;
  readonly image?: ImageGenerationPort | undefined;
  readonly profile_id: ProviderProfileId | null;
  readonly speech?: SpeechSynthesisPort | undefined;
  readonly video?: VideoGenerationPort | undefined;
  readonly workflow?: WorkflowExecutionPort | undefined;
  readonly workflow_identity?: Omit<WorkflowTaskIdentity, "external_task_ref"> | undefined;
}

const capabilityMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Standard capability is not configured",
  retryable: false,
}));
const generationFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Standard generation failed",
  retryable: false,
}));

export class UtilityStandardCapabilityRegistry
  implements StandardCapabilityPort {
  readonly #registrations: readonly UtilityStandardCapabilityRegistration[];

  constructor(
    registrations: readonly UtilityStandardCapabilityRegistration[],
  ) {
    this.#registrations = Object.freeze(registrations.map((registration) => {
      const descriptor = parseStandardCapabilityDescriptor(
        registration.descriptor,
      );
      const profileId = registration.profile_id === null
        ? null
        : providerProfileIdSchema.parse(registration.profile_id);
      if (
        (descriptor.selection === null) !== (profileId === null) ||
        (descriptor.selection !== null && descriptor.selection.profile_id !== profileId)
      ) {
        throw new TypeError("Standard capability registration is invalid");
      }
      return Object.freeze({
        ...registration,
        descriptor,
        profile_id: profileId,
      });
    }));
  }

  async resolve(
    requestValue: StandardCapabilityResolveRequest,
    signal: AbortSignal,
  ): Promise<unknown> {
    throwIfAborted(signal);
    return this.registration(requestValue).descriptor;
  }

  registration(
    requestValue: StandardCapabilityResolveRequest | (
      Omit<StandardCapabilityResolveRequest, "selection"> & {
        readonly selection: CapabilitySelection | null;
      }
    ),
  ): UtilityStandardCapabilityRegistration {
    const selection = requestValue.selection;
    const exact = selection !== null && Object.prototype.hasOwnProperty.call(
      selection,
      "profile_id",
    )
      ? capabilitySelectionSchema.safeParse(selection)
      : undefined;
    if (exact !== undefined && !exact.success) throw capabilityMissing;
    const request = parseStandardCapabilityResolveRequest(requestValue);
    const matches = this.#registrations.filter(({ descriptor, profile_id }) => {
      if (exact?.success && exact.data.profile_id !== profile_id) return false;
      try {
        parseStandardCapabilityResolution(request, descriptor);
        return true;
      } catch {
        return false;
      }
    });
    if (matches.length !== 1) throw capabilityMissing;
    return matches[0]!;
  }
}

export interface StandardVisualServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: Pick<ArtifactStore, "list">;
  readonly registry: UtilityStandardCapabilityRegistry;
}

export class StandardVisualService {
  readonly #artifactManifest: StandardArtifactManifestRegistry;
  readonly #artifactStore: Pick<ArtifactStore, "list">;
  readonly #registry: UtilityStandardCapabilityRegistry;
  readonly #workflowPublications = new Map<string, {
    readonly before: readonly ArtifactRecord[];
    readonly request: string;
  }>();

  constructor(dependencies: StandardVisualServiceDependencies) {
    this.#artifactManifest = dependencies.artifactManifest;
    this.#artifactStore = dependencies.artifactStore;
    this.#registry = dependencies.registry;
  }

  async generateImage(
    request: Parameters<StandardAssetPort["generateImage"]>[0],
    signal: AbortSignal,
  ): Promise<StandardPublishedArtifact> {
    const registration = this.#registry.registration({
      media_kind: "image",
      registry_identity: null,
      selection: request.selection,
    });
    if (
      registration.descriptor.execution !== "direct" ||
      registration.image === undefined
    ) {
      throw capabilityMissing;
    }
    const boundRequest = imageGenerationRequestSchema.parse({
      ...request,
      selection: exactRegistrationSelection(registration),
    });
    const before = await this.#snapshot(boundRequest.task_id, signal);
    throwIfAborted(signal);
    let providerResult: unknown;
    try {
      providerResult = await registration.image.generate(boundRequest, signal);
    } catch (error) {
      if (error instanceof ProviderOperationError) {
        const failure = mapProviderFailure(error.failure, "Vision");
        // A synchronous image request can time out after the provider accepted it.
        throw error.failure.code === "TIMEOUT" ? Object.freeze({ ...failure, retryable: false }) : failure;
      }
      throw error;
    }
    const result = imageGenerationResultSchema.parse(providerResult);
    if (
      result.adapter.id !== registration.descriptor.adapter.id ||
      result.adapter.version !== registration.descriptor.adapter.version ||
      result.task_id !== boundRequest.task_id ||
      result.width !== boundRequest.width ||
      result.height !== boundRequest.height ||
      result.diagnostics.length !== 0
    ) {
      throw generationFailure;
    }
    return this.#published(result.artifact, before, signal, providerResult);
  }

  async generateVideo(
    request: Parameters<StandardAssetPort["generateVideo"]>[0],
    signal: AbortSignal,
    options?: Parameters<StandardAssetPort["generateVideo"]>[2],
  ): Promise<StandardPublishedArtifact> {
    const retainProviderDimensions = options?.dimensions === "provider";
    if (retainProviderDimensions && !(request.selection && supportsOrderedVideoSources(request.selection)) && (request.inputs.length !== 1 || request.inputs[0]?.kind !== "first_frame")) throw capabilityMissing;
    const registration = this.#registry.registration({
      media_kind: "video",
      registry_identity: null,
      selection: request.selection,
    });
    if (
      registration.descriptor.execution !== "direct" ||
      registration.video === undefined
    ) {
      throw capabilityMissing;
    }
    const boundRequest = videoGenerationRequestSchema.parse({
      ...request,
      selection: exactRegistrationSelection(registration),
    });
    const before = await this.#snapshot(boundRequest.task_id, signal);
    throwIfAborted(signal);
    let providerResult: unknown;
    try {
      providerResult = await registration.video.generate(boundRequest, signal);
    } catch (error) {
      if (error instanceof ProviderOperationError) {
        throw mapProviderFailure(error.failure, "Video");
      }
      throw error;
    }
    const result = videoGenerationResultSchema.parse(providerResult);
    // These routes return native resolution tiers (e.g. MiniMax 768P) or the
    // input frame's aspect ratio. Standard fits the source to the final canvas.
    const nativeSize = registration.descriptor.adapter.id === "dashscope-media" &&
      bailianPartnerVideo(boundRequest.selection) !== undefined;
    if (
      result.adapter.id !== registration.descriptor.adapter.id ||
      result.adapter.version !== registration.descriptor.adapter.version ||
      result.task_id !== boundRequest.task_id ||
      (!retainProviderDimensions && !nativeSize && (result.width !== boundRequest.width || result.height !== boundRequest.height)) ||
      (boundRequest.minimum_duration_seconds !== undefined && result.duration_seconds < boundRequest.minimum_duration_seconds) ||
      result.diagnostics.length !== 0
    ) {
      throw generationFailure;
    }
    const published = await this.#published(result.artifact, before, signal, providerResult);
    if (!result.last_frame) return published;
    const frame = await this.#published(result.last_frame, before, signal, providerResult);
    return Object.freeze({ ...published, last_frame: frame.artifact });
  }

  async submitWorkflow(
    request: Parameters<StandardAssetPort["submitWorkflow"]>[0],
    signal: AbortSignal,
  ) {
    const registration = this.#workflowRegistration(request);
    const boundRequest = bindWorkflowRequest(request, registration);
    const before = await this.#snapshot(boundRequest.task_id, signal);
    throwIfAborted(signal);
    const submission = workflowSubmissionSchema.parse(
      await registration.workflow!.submit(boundRequest, signal),
    );
    if (
      submission.adapter.id !== registration.descriptor.adapter.id ||
      submission.adapter.version !== registration.descriptor.adapter.version
    ) {
      throw generationFailure;
    }
    const identityKey = workflowPublicationKey(
      registration,
      submission.external_task_ref,
    );
    if (this.#workflowPublications.has(identityKey)) {
      throw generationFailure;
    }
    this.#workflowPublications.set(identityKey, {
      before,
      request: workflowRequestIdentity(boundRequest),
    });
    return submission;
  }

  async collectWorkflow(
    input: StandardWorkflowCollectRequest,
    signal: AbortSignal,
  ): Promise<StandardWorkflowPublishedArtifact> {
    const registration = this.#workflowRegistration(input.request);
    const boundRequest = bindWorkflowRequest(input.request, registration);
    const identityKey = workflowPublicationKey(
      registration,
      input.external_task_ref,
    );
    const publication = this.#workflowPublications.get(
      identityKey,
    );
    if (
      publication !== undefined &&
      publication.request !== workflowRequestIdentity(boundRequest)
    ) {
      throw generationFailure;
    }
    const before = publication?.before ??
      await this.#snapshot(boundRequest.task_id, signal);
    throwIfAborted(signal);
    const result = workflowExecutionResultSchema.parse(
      await registration.workflow!.collect({
        correlation_id: boundRequest.correlation_id,
        external_task_ref: input.external_task_ref,
        profile_id: registration.profile_id,
        task_id: boundRequest.task_id,
      }, signal),
    );
    const descriptor = registration.descriptor;
    if (
      descriptor.execution !== "workflow" ||
      result.adapter.id !== descriptor.adapter.id ||
      result.adapter.version !== descriptor.adapter.version ||
      result.external_task_ref !== input.external_task_ref ||
      result.task_id !== boundRequest.task_id ||
      result.diagnostics.length !== 0 ||
      result.artifacts.length !== 1 ||
      result.artifacts[0]!.kind !== descriptor.media_kind
    ) {
      throw generationFailure;
    }
    const published = await this.#published(
      result.artifacts[0]!,
      before,
      signal,
    );
    this.#workflowPublications.delete(identityKey);
    return { ...published, probe: null };
  }

  async cancelWorkflow(
    input: StandardWorkflowCancelRequest,
    signal: AbortSignal,
  ): Promise<void> {
    const registration = this.#workflowRegistration(input.request);
    const boundRequest = bindWorkflowRequest(input.request, registration);
    const descriptor = registration.descriptor;
    if (descriptor.execution !== "workflow" || !descriptor.supports_cancel) {
      throw generationFailure;
    }
    const identityKey = workflowPublicationKey(
      registration,
      input.external_task_ref,
    );
    const publication = this.#workflowPublications.get(
      identityKey,
    );
    if (
      publication !== undefined &&
      publication.request !== workflowRequestIdentity(boundRequest)
    ) {
      throw generationFailure;
    }
    throwIfAborted(signal);
    await registration.workflow!.cancel({
      correlation_id: boundRequest.correlation_id,
      external_task_ref: input.external_task_ref,
      profile_id: registration.profile_id,
      task_id: boundRequest.task_id,
    }, signal);
    this.#workflowPublications.delete(identityKey);
  }

  #workflowRegistration(
    request: Parameters<StandardAssetPort["submitWorkflow"]>[0],
  ): UtilityStandardCapabilityRegistration & {
    readonly profile_id: string;
    readonly workflow: WorkflowExecutionPort;
  } {
    const workflowId = request.selection.workflow_id;
    if (workflowId === undefined) throw capabilityMissing;
    const registration = this.#registry.registration({
      media_kind: workflowMediaKind(request),
      registry_identity: workflowId,
      selection: request.selection,
    });
    if (
      registration.descriptor.execution !== "workflow" ||
      registration.profile_id === null ||
      registration.workflow === undefined
    ) {
      throw capabilityMissing;
    }
    return registration as UtilityStandardCapabilityRegistration & {
      readonly profile_id: string;
      readonly workflow: WorkflowExecutionPort;
    };
  }

  async #published(
    artifactValue: ArtifactRef,
    before: readonly ArtifactRecord[],
    signal: AbortSignal,
    providerResult?:unknown,
  ): Promise<StandardPublishedArtifact> {
    const artifact = artifactRefSchema.parse(artifactValue);
    const records = (await awaitAbortable(
      this.#artifactStore.list(artifact.task_id),
      signal,
    )).map((record) => artifactRecordSchema.parse(record));
    const matches = records.filter((record) =>
      record.task_id === artifact.task_id &&
      record.kind === artifact.kind &&
      record.sha256 === artifact.digest
    );
    const bound = this.#artifactManifest.resolve(artifact);
    const beforeIdentities = new Set(before.map(artifactRecordIdentity));
    const publishedMatches = matches.filter(
      (record) => !beforeIdentities.has(artifactRecordIdentity(record)),
    );
    const fresh = publishedMatches.length === 1
      ? publishedMatches[0]
      : undefined;
    const restored=this.#artifactManifest.consumeRestoredProviderResult(providerResult,artifact);
    const record =
      fresh !== undefined &&
        (bound === undefined || sameArtifactRecord(fresh, bound))
        ? fresh
        : publishedMatches.length===0&&restored!==undefined&&matches.length===1&&sameArtifactRecord(matches[0]!,restored)?restored:undefined;
    if (record === undefined) throw generationFailure;
    this.#artifactManifest.bind(artifact, record);
    return Object.freeze({
      artifact,
      path: record.path,
      size: record.size,
    });
  }

  async #snapshot(
    taskId: string,
    signal: AbortSignal,
  ): Promise<readonly ArtifactRecord[]> {
    return (await awaitAbortable(
      this.#artifactStore.list(taskId),
      signal,
    )).map((record) => artifactRecordSchema.parse(record));
  }
}

function workflowMediaKind(
  request: Parameters<StandardAssetPort["submitWorkflow"]>[0],
): "audio" | "image" | "video" {
  const operation = request.parameters.operation;
  if (operation === "speech") return "audio";
  if (operation === "image") return "image";
  if (operation === "video") return "video";
  throw generationFailure;
}

function exactRegistrationSelection(
  registration: UtilityStandardCapabilityRegistration,
): CapabilitySelection {
  const selection = registration.descriptor.selection;
  if (selection === null || registration.profile_id === null) {
    throw capabilityMissing;
  }
  return capabilitySelectionSchema.parse(selection);
}

function bindWorkflowRequest(
  request: Parameters<StandardAssetPort["submitWorkflow"]>[0],
  registration: UtilityStandardCapabilityRegistration,
): WorkflowSubmitRequest {
  return workflowSubmitRequestSchema.parse({
    ...request,
    selection: exactRegistrationSelection(registration),
  });
}

function workflowRequestIdentity(request: WorkflowSubmitRequest): string {
  return JSON.stringify(workflowSubmitRequestSchema.parse(request));
}

function workflowPublicationKey(
  registration: UtilityStandardCapabilityRegistration,
  externalTaskRef: string,
): string {
  try {
    const identity = registration.workflow_identity;
    if (
      identity === undefined ||
      identity.adapter.id !== registration.descriptor.adapter.id ||
      identity.adapter.version !== registration.descriptor.adapter.version
    ) {
      throw generationFailure;
    }
    return workflowTaskIdentityKey({
      ...identity,
      external_task_ref: externalTaskRef,
    });
  } catch {
    throw generationFailure;
  }
}

function artifactRecordIdentity(record: ArtifactRecord): string {
  return JSON.stringify(record);
}

function sameArtifactRecord(
  left: ArtifactRecord,
  right: ArtifactRecord,
): boolean {
  return left.created_at === right.created_at &&
    left.kind === right.kind &&
    left.path === right.path &&
    left.schema_version === right.schema_version &&
    left.sha256 === right.sha256 &&
    left.size === right.size &&
    left.task_id === right.task_id;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}

function awaitAbortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Operation cancelled", "AbortError"),
    );
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
