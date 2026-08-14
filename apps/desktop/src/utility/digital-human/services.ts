import { createHash } from "node:crypto";

import {
  resolveLegacyCapabilitySelection,
  type ArtifactStore,
  type PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  type ArtifactRef,
} from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";
import {
  imageGenerationRequestSchema,
  parseSpeechRequest,
  providerSnapshotIdSchema,
  ProviderOperationError,
  textGenerationRequestSchema,
  textGenerationResultSchema,
  videoGenerationRequestSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
  type ProviderRegistryLease,
  type TextGenerationPort,
} from "@onepix/model-ports";
import {
  createDigitalHumanDefinition,
  createDigitalHumanIntendedArtifacts,
  digitalHumanIntendedPublicationSchema,
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  type DigitalHumanDefinition,
  type DigitalHumanIntendedArtifact,
  type DigitalHumanMeasuredPublishedAudio,
  type DigitalHumanMeasuredPublishedVideo,
  type DigitalHumanPublishedImage,
  type DigitalHumanServices,
  type StandardCapabilityDescriptor,
  type StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from "../asset-based/generation-media-store.js";
import { mapProviderFailure } from "../standard/content-service.js";
import type {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import type {
  ProviderTaskContext,
  UtilityStandardTaskServiceFactory,
} from "../standard/services.js";
import type { DigitalHumanImageNormalizer } from "./image-normalizer.js";

export interface UtilityDigitalHumanTaskContext {
  readonly definition: DigitalHumanDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: DigitalHumanServices;
  readonly snapshot: ProviderTaskContext["snapshot"];
}

export interface UtilityDigitalHumanTaskServiceFactory {
  create(lease: ProviderRegistryLease): UtilityDigitalHumanTaskContext;
}

export interface UtilityDigitalHumanTaskServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly generationMedia: Pick<UtilityGenerationMediaStore, "resolve">;
  readonly ids: { nextCorrelationId(): string };
  readonly imageNormalizer: DigitalHumanImageNormalizer;
  readonly media: Pick<StandardMediaService, "probe">;
  readonly standardTaskServices: UtilityStandardTaskServiceFactory;
}

const planningTaskId = "task_digital_human_planning";
const providerMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Digital Human text provider is not configured",
  retryable: false,
}));
const productionFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Digital Human provider output is invalid",
  retryable: false,
}));

export function createUtilityDigitalHumanTaskServiceFactory(
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
): UtilityDigitalHumanTaskServiceFactory {
  return Object.freeze({
    create(lease: ProviderRegistryLease): UtilityDigitalHumanTaskContext {
      const standard = dependencies.standardTaskServices.create(lease);
      if (
        standard.lease !== lease ||
        standard.snapshot.snapshot_id !== lease.snapshot_id
      ) {
        throw new TypeError("Digital Human Provider task context is invalid");
      }
      const media: DigitalHumanServices["media"] = Object.freeze({
        async probe(reference, signal) {
          if ("kind" in reference) {
            await rebindPersistedFinalVideo(reference, dependencies, signal);
          }
          return dependencies.media.probe(reference, signal);
        },
      });
      const services: DigitalHumanServices = Object.freeze({
        assets: createAssets(dependencies, lease, standard.services),
        clock: standard.services.clock,
        content: createContent(lease, dependencies.ids),
        media,
        persistence: standard.services.persistence,
        workspace: standard.services.workspace,
      });
      return Object.freeze({
        definition: createDigitalHumanDefinition({
          provider_snapshot: providerSnapshotTrace(lease.snapshot_id),
        }),
        lease,
        services,
        snapshot: standard.snapshot,
      });
    },
  });
}

function createContent(
  lease: ProviderRegistryLease,
  ids: UtilityDigitalHumanTaskServiceDependencies["ids"],
): DigitalHumanServices["content"] {
  let text: TextGenerationPort | undefined;
  return Object.freeze({
    async productScript(request, signal) {
      const selection = lease.defaults.text;
      if (selection === undefined) throw providerMissing;
      if (text === undefined) {
        try {
          text = lease.resolveText(selection);
        } catch (error) {
          if (error instanceof ProviderOperationError) {
            throw mapProviderFailure(error.failure);
          }
          throw new Error("Digital Human text provider resolution failed");
        }
      }
      const providerRequest = textGenerationRequestSchema.parse({
        correlation_id: ids.nextCorrelationId(),
        max_output_tokens: request.max_output_tokens,
        prompt: request.prompt,
        response_format: request.response_format,
        selection,
        task_id: planningTaskId,
        temperature: request.temperature,
      });
      try {
        const result = textGenerationResultSchema.parse(
          await text.generate(providerRequest, signal),
        );
        if (
          result.response_format !== "text" ||
          result.diagnostics.length !== 0 ||
          typeof result.response !== "string"
        ) {
          throw productionFailure;
        }
        return result.response;
      } catch (error) {
        if (error === productionFailure) throw error;
        if (error instanceof ProviderOperationError) {
          throw mapProviderFailure(error.failure);
        }
        throwIfAborted(signal);
        throw new Error("Digital Human text provider operation failed");
      }
    },
  });
}

function createAssets(
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
  lease: ProviderRegistryLease,
  standard: StandardServices,
): DigitalHumanServices["assets"] {
  return Object.freeze({
    async materializeCharacter(request, signal) {
      assertOutput(request.output, request.task_id, "image");
      if (request.character.task_id !== request.task_id) throw productionFailure;
      const resolution = await dependencies.generationMedia.resolve(
        request.character,
        signal,
      );
      const bytes = resolution.mediaType === "image/png"
        ? resolution.bytes
        : await dependencies.imageNormalizer.normalize({
            bytes: resolution.bytes,
            correlation_id: dependencies.ids.nextCorrelationId(),
            media_type: resolution.mediaType,
            task_id: request.task_id,
          }, signal);
      return publishBytes(
        bytes,
        "image/png",
        request.output,
        dependencies,
      );
    },

    async composePresenter(request, signal, runtime) {
      assertOutput(request.output, request.task_id, "image");
      const selection = resolveLegacyCapabilitySelection(
        request.selection,
        lease.snapshot,
        "image",
      );
      let publication;
      if (selection.workflow_id === undefined) {
        publication = await standard.assets.generateImage(
          imageGenerationRequestSchema.parse({
            correlation_id: dependencies.ids.nextCorrelationId(),
            height: 1_920,
            inputs: [
              { kind: "reference_image", resource: request.character },
              { kind: "reference_image", resource: request.product },
            ],
            parameters: request.parameters,
            prompt: presenterPrompt(request.script, request.user_direction),
            selection,
            task_id: request.task_id,
            width: 1_080,
          }),
          signal,
        );
      } else {
        const workflow = workflowSubmitRequestSchema.parse({
          artifacts: [],
          correlation_id: dependencies.ids.nextCorrelationId(),
          parameters: {
            ...request.parameters,
            height: 1_920,
            operation: "image",
            prompt: presenterPrompt(request.script, request.user_direction),
            width: 1_080,
          },
          resources: [request.character, request.product],
          selection,
          task_id: request.task_id,
        });
        publication = await collectWorkflow(
          "digital-human.presenter",
          workflow,
          await workflowDescriptor("image", selection, standard, signal),
          standard,
          signal,
          runtime,
        );
      }
      return republishImage(publication.artifact, request.output, dependencies, signal);
    },

    async synthesizeSpeech(request, signal, runtime) {
      assertOutput(request.output, request.task_id, "audio");
      let source: ArtifactRef;
      if (request.speech.mode === "local") {
        const publication = await standard.assets.synthesizeSpeech(
          parseSpeechRequest({
            budget: {
              max_duration_seconds: 3_600,
              max_text_characters: 20_000,
            },
            correlation_id: dependencies.ids.nextCorrelationId(),
            format: "wav",
            ...(request.speech.reference_audio === null
              ? {}
              : { reference_audio: request.speech.reference_audio }),
            speed: request.speech.speed,
            task_id: request.task_id,
            text: request.script,
            voice: request.speech.voice_id,
          }),
          signal,
        );
        source = publication.artifact;
      } else {
        const selection = resolveLegacyCapabilitySelection(
          request.speech.selection,
          lease.snapshot,
          "speech",
        );
        const workflow = workflowSubmitRequestSchema.parse({
          artifacts: [],
          correlation_id: dependencies.ids.nextCorrelationId(),
          parameters: {
            format: "wav",
            operation: "speech",
            speed: request.speech.speed,
            text: request.script,
            voice_id: request.speech.voice_id,
          },
          resources: request.speech.reference_audio === null
            ? []
            : [request.speech.reference_audio],
          selection,
          task_id: request.task_id,
        });
        source = (await collectWorkflow(
          "digital-human.narration",
          workflow,
          await workflowDescriptor(
            "audio",
            selection,
            standard,
            signal,
          ),
          standard,
          signal,
          runtime,
        )).artifact;
      }
      const publication = await republish(
        source,
        request.output,
        "audio/wav",
        dependencies,
        signal,
      );
      return Object.freeze({
        ...publication,
        probe: await exactProbe(publication.artifact, "audio", dependencies, signal),
      }) satisfies DigitalHumanMeasuredPublishedAudio;
    },

    async generateTalkingVideo(request, signal, runtime) {
      assertOutput(request.output, request.task_id, "video");
      const selection = resolveLegacyCapabilitySelection(
        request.selection,
        lease.snapshot,
        "video",
      );
      let source: ArtifactRef;
      if (selection.workflow_id === undefined) {
        const publication = await standard.assets.generateVideo(
          videoGenerationRequestSchema.parse({
            correlation_id: dependencies.ids.nextCorrelationId(),
            height: 1_920,
            inputs: [
              { kind: "first_frame", resource: request.presenter },
              { kind: "driving_audio", resource: request.narration },
            ],
            parameters: request.parameters,
            prompt: videoPrompt(request.user_direction),
            selection,
            task_id: request.task_id,
            width: 1_080,
          }),
          signal,
        );
        source = publication.artifact;
      } else {
        const workflow = workflowSubmitRequestSchema.parse({
          artifacts: [request.presenter, request.narration],
          correlation_id: dependencies.ids.nextCorrelationId(),
          parameters: {
            ...request.parameters,
            height: 1_920,
            operation: "video",
            prompt: videoPrompt(request.user_direction),
            width: 1_080,
          },
          resources: [],
          selection,
          task_id: request.task_id,
        });
        source = (await collectWorkflow(
          "digital-human.video",
          workflow,
          await workflowDescriptor("video", selection, standard, signal),
          standard,
          signal,
          runtime,
        )).artifact;
      }
      const publication = await republish(
        source,
        request.output,
        "video/mp4",
        dependencies,
        signal,
      );
      return Object.freeze({
        ...publication,
        probe: await exactProbe(publication.artifact, "video", dependencies, signal),
      }) satisfies DigitalHumanMeasuredPublishedVideo;
    },
  });
}

async function workflowDescriptor(
  mediaKind: "audio" | "image" | "video",
  selection: {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string | undefined;
  },
  standard: StandardServices,
  signal: AbortSignal,
): Promise<Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>> {
  if (selection.workflow_id === undefined) throw productionFailure;
  const request = parseStandardCapabilityResolveRequest({
    media_kind: mediaKind,
    registry_identity: selection.workflow_id,
    selection: {
      model_id: selection.model_id,
      provider_id: selection.provider_id,
      workflow_id: selection.workflow_id,
    },
  });
  const descriptor = parseStandardCapabilityResolution(
    request,
    await standard.capabilities.resolve(request, signal),
  );
  if (descriptor.execution !== "workflow") throw productionFailure;
  return descriptor;
}

async function collectWorkflow(
  key: string,
  request: ReturnType<typeof workflowSubmitRequestSchema.parse>,
  descriptor: Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>,
  standard: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
) {
  let externalRef = runtime.externalTaskRef(key);
  let register = false;
  if (externalRef === undefined) {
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
  try {
    if (register) await runtime.registerExternalTaskRef(key, externalRef);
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

async function republishImage(
  source: ArtifactRef,
  output: DigitalHumanIntendedArtifact,
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
  signal: AbortSignal,
): Promise<DigitalHumanPublishedImage> {
  return republish(source, output, "image/png", dependencies, signal);
}

async function republish(
  source: ArtifactRef,
  outputValue: DigitalHumanIntendedArtifact,
  expectedMediaType: "audio/wav" | "image/png" | "video/mp4",
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
  signal: AbortSignal,
): Promise<DigitalHumanPublishedImage> {
  const output = digitalHumanIntendedPublicationSchema.parse(outputValue);
  const resolution = await dependencies.generationMedia.resolve(source, signal);
  return publishBytes(
    resolution.bytes,
    resolution.mediaType,
    output,
    dependencies,
    expectedMediaType,
  );
}

async function publishBytes(
  bytesValue: Uint8Array,
  mediaType: string,
  outputValue: DigitalHumanIntendedArtifact,
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
  expectedMediaType = "image/png",
): Promise<DigitalHumanPublishedImage> {
  const output = digitalHumanIntendedPublicationSchema.parse(outputValue);
  if (mediaType !== expectedMediaType) throw productionFailure;
  const bytes = new Uint8Array(bytesValue);
  const record = artifactRecordSchema.parse(await dependencies.artifactStore.put({
    bytes,
    kind: output.artifact.kind,
    path: output.path,
    task_id: output.artifact.task_id,
  }));
  if (
    record.task_id !== output.artifact.task_id ||
    record.kind !== output.artifact.kind ||
    record.path !== output.path ||
    record.size !== bytes.byteLength
  ) {
    throw productionFailure;
  }
  const artifact = artifactRefSchema.parse({
    ...output.artifact,
    digest: record.sha256,
  });
  dependencies.artifactManifest.bind(artifact, record);
  return Object.freeze({ artifact, path: record.path, size: record.size });
}

async function exactProbe(
  artifact: ArtifactRef,
  kind: "audio" | "video",
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
  signal: AbortSignal,
) {
  const probe = normalizedProbeSchema.parse(
    await dependencies.media.probe(artifact, signal),
  );
  const hasVideo = probe.streams.some((stream) => stream.codec_type === "video");
  if (
    probe.format.duration <= 0 ||
    (kind === "video" ? !hasVideo : hasVideo)
  ) {
    throw productionFailure;
  }
  return probe;
}

function assertOutput(
  outputValue: DigitalHumanIntendedArtifact,
  taskId: string,
  kind: "audio" | "image" | "video",
): void {
  const output = digitalHumanIntendedPublicationSchema.parse(outputValue);
  if (output.artifact.task_id !== taskId || output.artifact.kind !== kind) {
    throw productionFailure;
  }
}

function presenterPrompt(script: string, direction: string): string {
  return [
    "DIGITAL_HUMAN_PRESENTER_V1",
    `Narration (JSON): ${JSON.stringify(script)}`,
    `Direction (JSON): ${JSON.stringify(direction)}`,
    "Compose the character and product as a portrait presenter frame.",
  ].join("\n");
}

function videoPrompt(direction: string): string {
  return [
    "DIGITAL_HUMAN_VIDEO_V1",
    `Direction (JSON): ${JSON.stringify(direction)}`,
    "Animate the presenter to speak the supplied narration audio.",
  ].join("\n");
}

function providerSnapshotTrace(snapshotIdValue: string) {
  const snapshotId = providerSnapshotIdSchema.parse(snapshotIdValue);
  return Object.freeze({
    provider_snapshot_id: snapshotId,
    provider_snapshot_sha256: snapshotId.slice("provider_snapshot_".length),
  });
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}

async function rebindPersistedFinalVideo(
  referenceValue: ArtifactRef,
  dependencies: UtilityDigitalHumanTaskServiceDependencies,
  signal: AbortSignal,
): Promise<void> {
  const reference = artifactRefSchema.parse(referenceValue);
  if (dependencies.artifactManifest.resolve(reference) !== undefined) return;
  const intended = createDigitalHumanIntendedArtifacts(reference.task_id).video;
  if (
    reference.id !== intended.artifact.id ||
    reference.kind !== intended.artifact.kind ||
    reference.schema_version !== intended.artifact.schema_version
  ) {
    throw productionFailure;
  }
  throwIfAborted(signal);
  const records = (await dependencies.artifactStore.list(reference.task_id))
    .map((record) => artifactRecordSchema.parse(record));
  throwIfAborted(signal);
  const matches = records.filter((record) =>
    record.task_id === reference.task_id &&
    record.kind === reference.kind &&
    record.path === intended.path &&
    record.sha256 === reference.digest
  );
  if (matches.length !== 1) throw productionFailure;
  const record = matches[0]!;
  const bytes = await dependencies.artifactStore.get(record.task_id, record.path);
  throwIfAborted(signal);
  if (
    bytes === undefined ||
    bytes.byteLength !== record.size ||
    createHash("sha256").update(bytes).digest("hex") !== reference.digest
  ) {
    throw productionFailure;
  }
  dependencies.artifactManifest.bind(reference, record);
}
