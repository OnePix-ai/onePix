import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  imageGenerationResultSchema,
  videoGenerationResultSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type VideoGenerationPort,
  type VideoGenerationRequest,
  type WorkflowExecutionPort,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";
import {
  parseStandardCapabilityDescriptor,
  parseStandardCapabilityResolveRequest,
  type StandardCapabilityDescriptor,
  type StandardCapabilityPort,
  type StandardCapabilityResolveRequest,
  type StandardPublishedArtifact,
  type StandardWorkflowCancelRequest,
  type StandardWorkflowCollectRequest,
  type StandardWorkflowPublishedArtifact,
} from "@onepix/pipelines";

import type {
  StandardArtifactManifestRegistry,
} from "./media-service.js";

export interface UtilityStandardCapabilityRegistration {
  readonly descriptor: StandardCapabilityDescriptor;
  readonly image?: ImageGenerationPort | undefined;
  readonly video?: VideoGenerationPort | undefined;
  readonly workflow?: WorkflowExecutionPort | undefined;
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
    this.#registrations = Object.freeze(registrations.map((registration) =>
      Object.freeze({
        ...registration,
        descriptor: parseStandardCapabilityDescriptor(
          registration.descriptor,
        ),
      })
    ));
  }

  async resolve(
    requestValue: StandardCapabilityResolveRequest,
    signal: AbortSignal,
  ): Promise<unknown> {
    throwIfAborted(signal);
    return this.registration(requestValue).descriptor;
  }

  registration(
    requestValue: StandardCapabilityResolveRequest,
  ): UtilityStandardCapabilityRegistration {
    const request = parseStandardCapabilityResolveRequest(requestValue);
    const matches = this.#registrations.filter(({ descriptor }) =>
      descriptorMatches(descriptor, request)
    );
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

  constructor(dependencies: StandardVisualServiceDependencies) {
    this.#artifactManifest = dependencies.artifactManifest;
    this.#artifactStore = dependencies.artifactStore;
    this.#registry = dependencies.registry;
  }

  async generateImage(
    request: ImageGenerationRequest,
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
    throwIfAborted(signal);
    const result = imageGenerationResultSchema.parse(
      await registration.image.generate(request, signal),
    );
    if (
      result.adapter.id !== registration.descriptor.adapter.id ||
      result.adapter.version !== registration.descriptor.adapter.version ||
      result.task_id !== request.task_id ||
      result.width !== request.width ||
      result.height !== request.height ||
      result.diagnostics.length !== 0
    ) {
      throw generationFailure;
    }
    return this.#published(result.artifact, signal);
  }

  async generateVideo(
    request: VideoGenerationRequest,
    signal: AbortSignal,
  ): Promise<StandardPublishedArtifact> {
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
    throwIfAborted(signal);
    const result = videoGenerationResultSchema.parse(
      await registration.video.generate(request, signal),
    );
    if (
      result.adapter.id !== registration.descriptor.adapter.id ||
      result.adapter.version !== registration.descriptor.adapter.version ||
      result.task_id !== request.task_id ||
      result.width !== request.width ||
      result.height !== request.height ||
      result.diagnostics.length !== 0
    ) {
      throw generationFailure;
    }
    return this.#published(result.artifact, signal);
  }

  async submitWorkflow(
    request: WorkflowSubmitRequest,
    signal: AbortSignal,
  ) {
    const registration = this.#workflowRegistration(request);
    throwIfAborted(signal);
    const submission = workflowSubmissionSchema.parse(
      await registration.workflow!.submit(request, signal),
    );
    if (
      submission.adapter.id !== registration.descriptor.adapter.id ||
      submission.adapter.version !== registration.descriptor.adapter.version
    ) {
      throw generationFailure;
    }
    return submission;
  }

  async collectWorkflow(
    input: StandardWorkflowCollectRequest,
    signal: AbortSignal,
  ): Promise<StandardWorkflowPublishedArtifact> {
    const registration = this.#workflowRegistration(input.request);
    throwIfAborted(signal);
    const result = workflowExecutionResultSchema.parse(
      await registration.workflow!.collect({
        correlation_id: input.request.correlation_id,
        external_task_ref: input.external_task_ref,
        task_id: input.request.task_id,
      }, signal),
    );
    const descriptor = registration.descriptor;
    if (
      descriptor.execution !== "workflow" ||
      result.adapter.id !== descriptor.adapter.id ||
      result.adapter.version !== descriptor.adapter.version ||
      result.external_task_ref !== input.external_task_ref ||
      result.task_id !== input.request.task_id ||
      result.diagnostics.length !== 0 ||
      result.artifacts.length !== 1 ||
      result.artifacts[0]!.kind !== descriptor.media_kind
    ) {
      throw generationFailure;
    }
    const published = await this.#published(result.artifacts[0]!, signal);
    return { ...published, probe: null };
  }

  async cancelWorkflow(
    input: StandardWorkflowCancelRequest,
    signal: AbortSignal,
  ): Promise<void> {
    const registration = this.#workflowRegistration(input.request);
    const descriptor = registration.descriptor;
    if (descriptor.execution !== "workflow" || !descriptor.supports_cancel) {
      throw generationFailure;
    }
    throwIfAborted(signal);
    await registration.workflow!.cancel({
      correlation_id: input.request.correlation_id,
      external_task_ref: input.external_task_ref,
      task_id: input.request.task_id,
    }, signal);
  }

  #workflowRegistration(
    request: WorkflowSubmitRequest,
  ): UtilityStandardCapabilityRegistration & {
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
      registration.workflow === undefined
    ) {
      throw capabilityMissing;
    }
    return registration as UtilityStandardCapabilityRegistration & {
      readonly workflow: WorkflowExecutionPort;
    };
  }

  async #published(
    artifactValue: ArtifactRef,
    signal: AbortSignal,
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
    const boundMatches = bound === undefined
      ? []
      : matches.filter((record) =>
          record.path === bound.path &&
          record.size === bound.size &&
          record.created_at === bound.created_at &&
          record.schema_version === bound.schema_version
        );
    const record = boundMatches.length === 1
      ? boundMatches[0]
      : matches.length === 1
        ? matches[0]
        : undefined;
    if (record === undefined) throw generationFailure;
    this.#artifactManifest.bind(artifact, record);
    return Object.freeze({
      artifact,
      path: record.path,
      size: record.size,
    });
  }
}

function descriptorMatches(
  descriptor: StandardCapabilityDescriptor,
  request: StandardCapabilityResolveRequest,
): boolean {
  if (descriptor.media_kind !== request.media_kind) return false;
  if (request.registry_identity === null) {
    if (descriptor.execution !== "direct") return false;
  } else if (
    descriptor.execution !== "workflow" ||
    descriptor.registry_identity !== request.registry_identity
  ) {
    return false;
  }
  if (request.selection === null) {
    return request.registry_identity !== null ||
      descriptor.selection === null;
  }
  const selection = descriptor.selection;
  return selection !== null &&
    selection.provider_id === request.selection.provider_id &&
    selection.model_id === request.selection.model_id &&
    selection.workflow_id === request.selection.workflow_id;
}

function workflowMediaKind(
  request: WorkflowSubmitRequest,
): "audio" | "image" | "video" {
  const operation = request.parameters.operation;
  if (operation === "speech") return "audio";
  if (operation === "image") return "image";
  if (operation === "video") return "video";
  throw generationFailure;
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
