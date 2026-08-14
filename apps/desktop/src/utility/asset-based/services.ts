import { setTimeout as delay } from "node:timers/promises";

import {
  capabilitySelectionSchema,
  resolveLegacyCapabilitySelection,
  type ArtifactStore,
  type CapabilitySelection,
  type PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  relativeArtifactPathSchema,
  type ArtifactRef,
} from "@onepix/domain";
import { mediaLimits, planExtractFrame, planSegment, type IntendedArtifact } from "@onepix/media";
import {
  ProviderOperationError,
  providerSnapshotIdSchema,
  parseSpeechRequest,
  textGenerationRequestSchema,
  textGenerationResultSchema,
  videoGenerationRequestSchema,
  visionAnalysisRequestSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
  type ProviderRegistryLease,
  type TextGenerationPort,
} from "@onepix/model-ports";
import {
  assetBasedTemplateDescriptorSchema,
  createAssetBasedDefinition,
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  type AssetBasedDefinition,
  type AssetBasedMeasuredPublishedArtifact,
  type AssetBasedServices,
  type AssetBasedSpeechSynthesisRequest,
  type StandardCapabilityDescriptor,
  type StandardServices,
} from "@onepix/pipelines";

import type { UtilityGenerationMediaStore } from "./generation-media-store.js";
import { mapProviderFailure } from "../standard/content-service.js";
import {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../standard/media-service.js";
import type {
  ProviderTaskContext,
  UtilityStandardTaskServiceFactory,
} from "../standard/services.js";
import { deterministicProviderProfileId } from
  "../standard/deterministic-capabilities.js";

export interface UtilityAssetBasedTaskContext {
  readonly definition: AssetBasedDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: AssetBasedServices;
  readonly snapshot: ProviderTaskContext["snapshot"];
}

export interface UtilityAssetBasedTaskServiceFactory {
  create(lease: ProviderRegistryLease): UtilityAssetBasedTaskContext;
}

export interface UtilityAssetBasedTaskServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly generationMedia: Pick<UtilityGenerationMediaStore, "resolve">;
  readonly ids: { nextCorrelationId(): string };
  readonly media: StandardMediaService;
  readonly standardTaskServices: UtilityStandardTaskServiceFactory;
}

export interface UtilityFixtureAssetBasedServiceDependencies
  extends UtilityAssetBasedTaskServiceDependencies {
  readonly fixtureCapabilityAudit?: ((operation: string) => void) | undefined;
  readonly standard: StandardServices;
}

const planningFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "PROVIDER_REJECTED",
  message: "AssetBased planning provider returned an invalid result",
  retryable: false,
}));

export function createUtilityAssetBasedTaskServiceFactory(
  dependencies: UtilityAssetBasedTaskServiceDependencies,
): UtilityAssetBasedTaskServiceFactory {
  return Object.freeze({
    create(lease: ProviderRegistryLease): UtilityAssetBasedTaskContext {
      const standard = dependencies.standardTaskServices.create(lease);
      if (standard.lease !== lease || standard.snapshot.snapshot_id !== lease.snapshot_id) {
        throw new TypeError("AssetBased Provider task context is invalid");
      }
      const textSelection = lease.defaults.text;
      if (textSelection === undefined) {
        throw Object.freeze(onePixErrorRecordSchema.parse({
          code: "CONFIG_MISSING",
          message: "Text provider is not configured",
          retryable: false,
        }));
      }
      let text: TextGenerationPort;
      try {
        text = lease.resolveText(textSelection);
      } catch (error) {
        if (error instanceof ProviderOperationError) throw mapProviderFailure(error.failure);
        throw new Error("AssetBased text provider resolution failed");
      }
      const assets = createAssets(dependencies, standard.services, lease.snapshot);
      const media: AssetBasedServices["media"] = {
        concat: (job, signal) => dependencies.media.concat(job, signal),
        concatAudio: (job, signal) => dependencies.media.concatAudio(job, signal),
        mixBgm: (job, signal) => dependencies.media.mixBgm(job, signal),
        probe: (reference, signal) => dependencies.media.probe(reference, signal),
      };
      const templates: AssetBasedServices["templates"] = {
        async describe(bundle, signal) {
          const descriptor = await standard.services.templates.describe(bundle, signal);
          return assetBasedTemplateDescriptorSchema.parse({
            bundle: descriptor.bundle,
            canvas: descriptor.canvas,
            compatible_resource_fields: descriptor.compatible_resource_fields,
            default_parameters: descriptor.default_parameters,
            frame_template: descriptor.frame_template,
          });
        },
      };
      const services: AssetBasedServices = Object.freeze({
        analysis: {
          async analyze(
            request: Parameters<AssetBasedServices["analysis"]["analyze"]>[0],
            signal: AbortSignal,
          ) {
            try {
              const selection = resolveLegacyCapabilitySelection(
                request.selection,
                lease.snapshot,
                "vision",
              );
              const vision = lease.resolveVision(selection);
              return await vision.analyze(visionAnalysisRequestSchema.parse({
                ...request,
                selection,
              }), signal);
            } catch (error) {
              if (error instanceof ProviderOperationError) {
                throw mapProviderFailure(error.failure, "Vision");
              }
              throwIfAborted(signal);
              throw new Error("AssetBased vision provider operation failed");
            }
          },
        },
        assets,
        clock: standard.services.clock,
        content: createContent(text, textSelection, dependencies.ids),
        media: Object.freeze(media),
        persistence: standard.services.persistence,
        templates: Object.freeze(templates),
        workspace: standard.services.workspace,
      });
      return Object.freeze({
        definition: createAssetBasedDefinition({
          provider_snapshot: providerSnapshotTrace(lease.snapshot_id),
        }),
        lease,
        services,
        snapshot: standard.snapshot,
      });
    },
  });
}

export function createUtilityFixtureAssetBasedServices(
  dependencies: UtilityFixtureAssetBasedServiceDependencies,
): AssetBasedServices {
  const delayedRequests = new Set<string>();
  const assets = createAssets(dependencies, dependencies.standard);
  const fixtureAssets: AssetBasedServices["assets"] = {
    ...assets,
    synthesizeSpeech(request, signal, runtime) {
      return assets.synthesizeSpeech({
        ...request,
        format: request.selection === null ? "wav" : request.format,
      }, signal, runtime);
    },
  };
  const media: AssetBasedServices["media"] = {
    concat: (job, signal) => dependencies.media.concat(job, signal),
    concatAudio: (job, signal) => dependencies.media.concatAudio(job, signal),
    mixBgm: (job, signal) => dependencies.media.mixBgm(job, signal),
    probe: (reference, signal) => dependencies.media.probe(reference, signal),
  };
  const templates: AssetBasedServices["templates"] = {
    async describe(bundle, signal) {
      const descriptor = await dependencies.standard.templates.describe(bundle, signal);
      return assetBasedTemplateDescriptorSchema.parse({
        bundle: descriptor.bundle,
        canvas: descriptor.canvas,
        compatible_resource_fields: descriptor.compatible_resource_fields,
        default_parameters: descriptor.default_parameters,
        frame_template: descriptor.frame_template,
      });
    },
  };
  const analysis: AssetBasedServices["analysis"] = {
    async analyze(request, signal) {
      throwIfAborted(signal);
      dependencies.fixtureCapabilityAudit?.("vision.analyze");
      const kind = request.inputs[0]?.kind;
      if (kind !== "image" && kind !== "video") throw planningFailure;
      return Object.freeze({
        adapter: { id: "deterministic", version: "1.0.0" },
        diagnostics: [],
        response: `Deterministic ${kind} asset`,
        response_format: "text",
      });
    },
  };
  const content: AssetBasedServices["content"] = {
    async script(request, signal) {
      throwIfAborted(signal);
      dependencies.fixtureCapabilityAudit?.("text.generate");
      const delayKey = `${request.task_id}:${request.intent}`;
      if (
        request.intent.includes("[onepix-fixture-delay-once]") &&
        !delayedRequests.has(delayKey)
      ) {
        delayedRequests.add(delayKey);
        await delay(1_500, undefined, { signal });
      }
      throwIfAborted(signal);
      const narration = request.intent.trim() || request.title.trim();
      const duration = request.target_duration_seconds / request.assets.length;
      return Object.freeze({
        scenes: Object.freeze(request.assets.map((asset, index) => Object.freeze({
          asset_path: asset.asset_id,
          duration,
          narrations: Object.freeze([
            narration || `Show ${asset.display_name}`,
          ]),
          scene_number: index + 1,
        }))),
      });
    },
  };
  return Object.freeze({
    analysis: Object.freeze(analysis),
    assets: Object.freeze(fixtureAssets),
    clock: dependencies.standard.clock,
    content: Object.freeze(content),
    media: Object.freeze(media),
    persistence: dependencies.standard.persistence,
    templates: Object.freeze(templates),
    workspace: dependencies.standard.workspace,
  });
}

function createContent(
  text: TextGenerationPort,
  selection: ProviderRegistryLease["defaults"]["text"] & object,
  ids: UtilityAssetBasedTaskServiceDependencies["ids"],
): AssetBasedServices["content"] {
  const content: AssetBasedServices["content"] = {
    async script(request, signal) {
      const providerRequest = textGenerationRequestSchema.parse({
        correlation_id: ids.nextCorrelationId(),
        max_output_tokens: 32_768,
        prompt: `ASSET_BASED_SCRIPT_V1\n${JSON.stringify(request)}`,
        response_format: "json",
        selection,
        task_id: request.task_id,
        temperature: 0,
      });
      try {
        const result = textGenerationResultSchema.parse(
          await text.generate(providerRequest, signal),
        );
        if (result.response_format !== "json" || result.diagnostics.length !== 0) {
          throw planningFailure;
        }
        return result.response;
      } catch (error) {
        if (error === planningFailure) throw error;
        if (error instanceof ProviderOperationError) throw mapProviderFailure(error.failure);
        throwIfAborted(signal);
        throw new Error("AssetBased text provider operation failed");
      }
    },
  };
  return Object.freeze(content);
}

function createAssets(
  dependencies: UtilityAssetBasedTaskServiceDependencies,
  standard: StandardServices,
  snapshot?: ProviderRegistryLease["snapshot"],
): AssetBasedServices["assets"] {
  const assets: AssetBasedServices["assets"] = {
    async synthesizeSpeech(request, signal, runtime) {
      if (request.selection === null) {
        const { selection: _selection, workflow_key: _workflowKey, ...speech } = request;
        return standard.assets.synthesizeSpeech(
          parseSpeechRequest(speech),
          signal,
        );
      }
      const selection = bindLegacySelection(request.selection, snapshot, "speech");
      const workflow = workflowSubmitRequestSchema.parse({
        artifacts: [],
        correlation_id: request.correlation_id,
        parameters: {
          format: request.format,
          operation: "speech",
          speed: request.speed,
          text: request.text,
          voice_id: request.voice,
        },
        resources: request.reference_audio === undefined ? [] : [request.reference_audio],
        selection,
        task_id: request.task_id,
      });
      const published = await collectWorkflow(
        request.workflow_key,
        workflow,
        await workflowDescriptor("audio", selection, standard, signal),
        standard,
        signal,
        runtime,
      );
      if (published.probe === null) throw planningFailure;
      return { ...published, probe: published.probe };
    },

    async materializeVisual(request, signal) {
      assertOutput(request.output, request.task_id, request.kind);
      if (request.resource.task_id !== request.task_id) throw planningFailure;
      const resolution = await dependencies.generationMedia.resolve(request.resource, signal);
      const extension = mediaExtension(resolution.mediaType, request.kind);
      const path = relativeArtifactPathSchema.parse(
        `assets/${request.output.id}.${extension}`,
      );
      const record = artifactRecordSchema.parse(await dependencies.artifactStore.put({
        bytes: new Uint8Array(resolution.bytes),
        kind: request.kind,
        path,
        task_id: request.task_id,
      }));
      const artifact = bindPublished(
        dependencies.artifactManifest,
        request.output,
        record,
        path,
      );
      return Object.freeze({
        artifact,
        path: record.path,
        probe: request.kind === "video"
          ? await dependencies.media.probe(artifact, signal)
          : null,
        size: record.size,
      });
    },

    async animate(request, signal, runtime) {
      assertOutput(request.output, request.task_id, "video");
      const selection = bindLegacySelection(request.selection, snapshot, "video");
      let generated: AssetBasedMeasuredPublishedArtifact;
      if (selection.workflow_id === undefined) {
        generated = await standard.assets.generateVideo(videoGenerationRequestSchema.parse({
          correlation_id: dependencies.ids.nextCorrelationId(),
          height: request.height,
          inputs: [
            { kind: "first_frame", resource: request.reference },
            ...(request.driving_audio === null
              ? []
              : [{ kind: "driving_audio" as const, resource: request.driving_audio }]),
          ],
          parameters: {
            ...request.parameters,
            duration_seconds: request.duration_seconds,
          },
          prompt: request.prompt,
          selection,
          task_id: request.task_id,
          width: request.width,
        }), signal);
      } else {
        const workflow = workflowSubmitRequestSchema.parse({
          artifacts: [],
          correlation_id: dependencies.ids.nextCorrelationId(),
          parameters: {
            ...request.parameters,
            duration_seconds: request.duration_seconds,
            height: request.height,
            operation: "video",
            prompt: request.prompt,
            width: request.width,
          },
          resources: [
            request.reference,
            ...(request.driving_audio === null ? [] : [request.driving_audio]),
          ],
          selection,
          task_id: request.task_id,
        });
        const published = await collectWorkflow(
          `frame.${String(request.frame_index)}.animation`,
          workflow,
          await workflowDescriptor("video", selection, standard, signal),
          standard,
          signal,
          runtime,
        );
        if (published.probe === null) throw planningFailure;
        generated = { ...published, probe: published.probe };
      }
      return republishMeasured(
        generated.artifact,
        request.output,
        dependencies,
        signal,
      );
    },

    async composeScene(request, signal) {
      assertOutput(request.output, request.task_id, "video");
      if (request.video_fps !== 30) throw planningFailure;
      let visual = request.visual;
      if (request.template.compatible_resource_fields.includes("visual")) {
        const rendered = await standard.assets.render({
          budget: {
            max_bytes: mediaLimits.maxPngBytes,
            max_duration_ms: mediaLimits.renderTimeoutMs,
            timeout_ms: mediaLimits.renderTimeoutMs,
          },
          bundle: request.template.bundle,
          expected_canvas: request.template.canvas,
          parameters: {
            ...request.parameters,
            frame_index: request.frame_index,
            narration: request.narration,
          },
          purpose: "frame",
          resource_grants: { visual: request.visual },
          task_id: request.task_id,
        }, signal);
        if (request.visual.kind === "image") visual = rendered.artifact;
      }
      return dependencies.media.segment(planSegment({
        duration: request.duration_ms / 1_000,
        height: request.template.canvas.height,
        output: request.output,
        speech: request.speech,
        visual,
        width: request.template.canvas.width,
      }), signal);
    },

    extractTailFrame(request, signal) {
      assertOutput(request.output, request.task_id, "image");
      return dependencies.media.extractFrame(planExtractFrame({
        output: request.output,
        video: request.video,
      }), signal);
    },
  };
  return Object.freeze(assets);
}

async function workflowDescriptor(
  mediaKind: "audio" | "video",
  selection: NonNullable<AssetBasedSpeechSynthesisRequest["selection"]>,
  standard: StandardServices,
  signal: AbortSignal,
): Promise<Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>> {
  if (selection.workflow_id === undefined) throw planningFailure;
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
  if (descriptor.execution !== "workflow") throw planningFailure;
  return descriptor;
}

async function collectWorkflow(
  key: string,
  request: ReturnType<typeof workflowSubmitRequestSchema.parse>,
  descriptor: Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>,
  standard: StandardServices,
  signal: AbortSignal,
  runtime?: PipelineStepRuntime,
) {
  if (runtime === undefined) throw planningFailure;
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
      throw planningFailure;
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

async function republishMeasured(
  source: ArtifactRef,
  output: IntendedArtifact,
  dependencies: UtilityAssetBasedTaskServiceDependencies,
  signal: AbortSignal,
): Promise<AssetBasedMeasuredPublishedArtifact> {
  const resolution = await dependencies.generationMedia.resolve(source, signal);
  const extension = mediaExtension(resolution.mediaType, "video");
  const path = relativeArtifactPathSchema.parse(`media/${output.id}.${extension}`);
  const record = artifactRecordSchema.parse(await dependencies.artifactStore.put({
    bytes: new Uint8Array(resolution.bytes),
    kind: "video",
    path,
    task_id: output.task_id,
  }));
  const artifact = bindPublished(
    dependencies.artifactManifest,
    output,
    record,
    path,
  );
  return Object.freeze({
    artifact,
    path: record.path,
    probe: await dependencies.media.probe(artifact, signal),
    size: record.size,
  });
}

function bindPublished(
  manifest: StandardArtifactManifestRegistry,
  output: IntendedArtifact,
  record: ReturnType<typeof artifactRecordSchema.parse>,
  expectedPath: ReturnType<typeof relativeArtifactPathSchema.parse>,
): ArtifactRef {
  if (
    record.task_id !== output.task_id ||
    record.kind !== output.kind ||
    record.path !== expectedPath
  ) {
    throw planningFailure;
  }
  const artifact = artifactRefSchema.parse({ ...output, digest: record.sha256 });
  manifest.bind(artifact, record);
  return artifact;
}

function mediaExtension(mediaType: string, kind: ArtifactRef["kind"]): string {
  const resolved = new Map<string, readonly [ArtifactRef["kind"], string]>([
    ["audio/mpeg", ["audio", "mp3"]],
    ["audio/wav", ["audio", "wav"]],
    ["image/jpeg", ["image", "jpg"]],
    ["image/gif", ["image", "gif"]],
    ["image/png", ["image", "png"]],
    ["image/webp", ["image", "webp"]],
    ["video/mp4", ["video", "mp4"]],
    ["video/quicktime", ["video", "mov"]],
    ["video/webm", ["video", "webm"]],
    ["video/x-matroska", ["video", "mkv"]],
    ["video/x-msvideo", ["video", "avi"]],
  ]).get(mediaType);
  if (resolved === undefined || resolved[0] !== kind) throw planningFailure;
  return resolved[1];
}

function assertOutput(
  output: IntendedArtifact,
  taskId: string,
  kind: IntendedArtifact["kind"],
): void {
  if (output.task_id !== taskId || output.kind !== kind) throw planningFailure;
}

function providerSnapshotTrace(snapshotIdValue: string) {
  const snapshotId = providerSnapshotIdSchema.parse(snapshotIdValue);
  return Object.freeze({
    provider_snapshot_id: snapshotId,
    provider_snapshot_sha256: snapshotId.slice("provider_snapshot_".length),
  });
}

function bindLegacySelection(
  selection: {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string | undefined;
  },
  snapshot: ProviderRegistryLease["snapshot"] | undefined,
  capability: "speech" | "video",
): CapabilitySelection {
  if (snapshot !== undefined) {
    return resolveLegacyCapabilitySelection(selection, snapshot, capability);
  }
  return Object.freeze(capabilitySelectionSchema.parse({
    ...selection,
    profile_id: deterministicProviderProfileId,
  }));
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}
