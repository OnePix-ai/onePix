import { createHash } from "node:crypto";
import {speechArtifactRecordCandidates} from "../speech/artifact-record.js";
import { mkdir } from "node:fs/promises";

import type {
  ArtifactStore,
  Clock,
  TaskStore,
} from "@onepix/application";
import {
  createStandardInput,

  selectStandardDefaultTemplate,
  standardDraftInputSchema,
  type CapabilitySelection,
  type StandardInputV2,

} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  templateBundleRefSchema,
  type ArtifactRef,
  type ArtifactRecord,
  type TemplateBundleRef,
} from "@onepix/domain";
import {
  imageSummarySchema,
  normalizeProbe,
} from "@onepix/media";
import { createGraphicSource, inspectPng, type VerifiedFfmpegRuntime } from "@onepix/media/node";
import {
  ProviderOperationError,
  parseSpeechRequest,
  providerSnapshotIdSchema,
  speechSynthesisResultSchema,
  workflowDescriptorSchema,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type TextGenerationPort,
} from "@onepix/model-ports";
import {
  createStandardDefinition,
  parseStandardTemplateDescriptor,
  PipelineRegistry,
  type StandardDefinition,
  type StandardCapabilityDescriptor,
  type StandardProviderSnapshotTrace,
  type StandardAssetPort,
  type StandardServices,
  type StandardStaticPublicationRequest,
  type StandardTemplateDescriptor,
  type StandardWorkflowPublishedArtifact,
} from "@onepix/pipelines";
import {
  parseTemplateManifest,
  validateTemplateParameters,
} from "@onepix/resources";
import type {
  ImmutableTemplateCatalogEntry,
} from "@onepix/resources/node";

import { FrameRenderService } from "../media/frame-render-service.js";
import {
  TemplateRenderService,
  type ResolvedRenderGrant,
} from "../media/template-render-service.js";
import type {
  UtilityRenderBridgePort,
} from "../media/preview-service.js";
import { createUtilityDeterministicSpeechAdapter } from "../speech/adapters.js";
import {
  mapProviderFailure,
  StandardContentService,
} from "./content-service.js";
import {
  createDeterministicStandardCapabilities,
  deterministicProviderProfileId,
} from "./deterministic-capabilities.js";
import {
  StandardArtifactManifestRegistry,
  StandardMediaService,
  type StandardResourceBytesResolution,
} from "./media-service.js";
import {
  StandardVisualService,
  UtilityStandardCapabilityRegistry,
  type UtilityStandardCapabilityRegistration,
} from "./visual-service.js";

export interface UtilityStandardIds {
  nextArtifactId(): string;
  nextCorrelationId(): string;
  nextExternalTaskRef(): string;
  nextRenderRequestId(): string;
}

export interface UtilityStandardServiceDependencies {
  readonly composition?: import("@onepix/pipelines").FullPipelineCompositionPort;
  readonly productionPhase?: import("@onepix/application").ProductionPhasePort;
  readonly artifactManifest?: StandardArtifactManifestRegistry | undefined;
  readonly artifactStore: ArtifactStore;
  readonly bundleLoader: {
    load(
      id: string,
      version: string,
      digest: string,
      signal?: AbortSignal,
    ): Promise<{ readonly manifest: unknown }>;
  };
  readonly capabilities?: readonly UtilityStandardCapabilityRegistration[];
  readonly clock: Clock;
  readonly fixtureCapabilities: boolean;
  readonly fixtureCapabilityAudit?: ((operation: string) => void) | undefined;
  readonly fixtureVideoBytes?: Uint8Array | undefined;
  readonly fixtureVideoDurationSeconds?: number | undefined;
  readonly ids: UtilityStandardIds;
  readonly renderBridge: UtilityRenderBridgePort;
  readonly renderResources?: {
    resolve(
      resource: Parameters<
        NonNullable<
          ConstructorParameters<typeof TemplateRenderService>[0][
            "resourceResolver"
          ]
        >["resolve"]
      >[0],
      signal: AbortSignal,
    ): Promise<ResolvedRenderGrant>;
  } | undefined;
  readonly resourceBytes?: {
    resolve(
      reference: Parameters<
        NonNullable<
          ConstructorParameters<typeof StandardMediaService>[0][
            "resourceBytes"
          ]
        >["resolve"]
      >[0],
      signal: AbortSignal,
    ): Promise<StandardResourceBytesResolution | undefined>;
  } | undefined;
  readonly runtimeResolver: () => Promise<VerifiedFfmpegRuntime>;
  readonly taskStore: Pick<TaskStore, "saveMetadata" | "saveStoryboard">;
  readonly templateCatalog: {
    list(
      signal?: AbortSignal,
    ): Promise<readonly Pick<
      ImmutableTemplateCatalogEntry,
      "digest" | "id" | "version"
    >[]>;
  };
  readonly templateRenderer?: TemplateRenderService | undefined;
  readonly text?: TextGenerationPort | undefined;
  readonly textSelection?: CapabilitySelection | undefined;
  readonly utilityRoot: string;
}

export interface UtilityStandardRequestFactory {
  create(value: unknown): Promise<StandardInputV2>;
}

export interface UtilityStandardAssembly {
  readonly media: StandardMediaService;
  readonly registry: PipelineRegistry;
  readonly requests: UtilityStandardRequestFactory;
  readonly services: StandardServices & {
    readonly speech: SpeechSynthesisPort;
  };
  readonly taskServices: UtilityStandardTaskServiceFactory;
}

export interface ProviderTaskContext {
  readonly definition: StandardDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: StandardServices;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface UtilityStandardTaskServiceFactory {
  create(lease: ProviderRegistryLease): ProviderTaskContext;
}

export function createUtilityStandardServices(
  dependencies: UtilityStandardServiceDependencies,
): UtilityStandardAssembly {
  const artifactManifest = dependencies.artifactManifest ??
    new StandardArtifactManifestRegistry();
  const deterministic = dependencies.fixtureCapabilities
    ? createDeterministicStandardCapabilities({
        artifactManifest,
        artifactStore: dependencies.artifactStore,
        ids: dependencies.ids,
        onCall: dependencies.fixtureCapabilityAudit,
        videoBytes: new Uint8Array(dependencies.fixtureVideoBytes ?? []),
        videoDurationSeconds: dependencies.fixtureVideoDurationSeconds,
      })
    : undefined;
  const speech = dependencies.fixtureCapabilities
    ? createUtilityDeterministicSpeechAdapter({
        artifactStore: dependencies.artifactStore,
        onCall: dependencies.fixtureCapabilityAudit,
      })
    : unavailableSpeech();
  const registrations = [
    ...(deterministic?.registrations ?? []),
    ...(dependencies.fixtureCapabilities
      ? [deterministicSpeechRegistration(speech)]
      : []),
    ...(dependencies.capabilities ?? []),
  ];
  const capabilityRegistry = new UtilityStandardCapabilityRegistry(
    registrations,
  );
  const text = dependencies.text ?? deterministic?.text;
  const content = new StandardContentService({
    ids: dependencies.ids,
    selection: dependencies.textSelection ?? {
      model_id: dependencies.fixtureCapabilities ? "fixture" : "configured",
      profile_id: dependencies.fixtureCapabilities
        ? deterministicProviderProfileId
        : "provider_profile_00000000000000000000000001",
      provider_id: dependencies.fixtureCapabilities
        ? "deterministic"
        : "configured",
    },
    text,
  });
  const media = new StandardMediaService({
    artifactManifest,
    artifactStore: dependencies.artifactStore,
    resourceBytes: dependencies.resourceBytes,
    runtimeResolver: dependencies.runtimeResolver,
    utilityRoot: dependencies.utilityRoot,
  });
  const visual = new StandardVisualService({
    artifactManifest,
    artifactStore: dependencies.artifactStore,
    registry: capabilityRegistry,
  });
  const templateRenderer = dependencies.templateRenderer ??
    new TemplateRenderService({
      artifactStore: dependencies.artifactStore,
      bridge: dependencies.renderBridge,
      bundleLoader: dependencies.bundleLoader,
      ids: dependencies.ids,
      resourceResolver: dependencies.renderResources,
    });
  const frameRenderer = new FrameRenderService({
    artifactStore: {
      async put(input, signal) {
        throwIfAborted(signal);
        const record = await dependencies.artifactStore.put({
          ...input,
          bytes: new Uint8Array(input.bytes),
        });
        throwIfAborted(signal);
        return record;
      },
    },
    templateRenderer,
  });
  const assets = createAssets({
    artifactManifest,
    artifactStore: dependencies.artifactStore,
    frameRenderer,
    ids: dependencies.ids,
    media,
    registry: capabilityRegistry,
    speech,
    visual,
  });
  const standardServices: StandardServices = {
    ...(dependencies.composition ? { composition: dependencies.composition } : {}),
    ...(dependencies.productionPhase ? { productionPhase: dependencies.productionPhase } : {}),
    assets,
    capabilities: capabilityRegistry,
    clock: dependencies.clock,
    content,
    media,
    persistence: {
      async saveMetadata(taskId, value, signal) {
        throwIfAborted(signal);
        await awaitAbortable(
          dependencies.taskStore.saveMetadata(taskId, value),
          signal,
        );
      },
      async saveStoryboard(taskId, value, signal) {
        throwIfAborted(signal);
        await awaitAbortable(
          dependencies.taskStore.saveStoryboard(taskId, value),
          signal,
        );
      },
    },
    templates: {
      async describe(bundle, signal) {
        throwIfAborted(signal);
        const loaded = await awaitAbortable(
          dependencies.bundleLoader.load(
            bundle.id,
            bundle.version,
            bundle.digest,
            signal,
          ),
          signal,
        );
        return templateDescriptor(bundle, loaded.manifest);
      },
    },
    workspace: {
      async prepare(_taskId, signal) {
        throwIfAborted(signal);
        await awaitAbortable(
          mkdir(dependencies.utilityRoot, {
            mode: 0o700,
            recursive: true,
          }).then(() => undefined),
          signal,
        );
      },
    },
  };
  const taskServices: UtilityStandardTaskServiceFactory = Object.freeze({
    create(lease: ProviderRegistryLease) {
      const taskCapabilityRegistry = new UtilityStandardCapabilityRegistry([
        ...registrations,
        ...(dependencies.fixtureCapabilities ? [] : directSpeechRegistrations(lease)),
        ...directMediaRegistrations(lease),
        ...workflowRegistrations(lease),
      ]);
      const taskVisual = new StandardVisualService({
        artifactManifest,
        artifactStore: dependencies.artifactStore,
        registry: taskCapabilityRegistry,
      });
      const taskAssets = createAssets({
        artifactManifest,
        artifactStore: dependencies.artifactStore,
        frameRenderer,
        ids: dependencies.ids,
        media,
        registry: taskCapabilityRegistry,
        visual: taskVisual,
      });
      const providerSnapshot = providerSnapshotTrace(lease.snapshot_id);
      const taskContext: ProviderTaskContext = {
        definition: createStandardDefinition({
          provider_snapshot: providerSnapshot,

        }),
        lease,
        services: Object.freeze({
          ...standardServices,
          assets: taskAssets,
          capabilities: taskCapabilityRegistry,
          content: new StandardContentService({
            ids: dependencies.ids,
            reasoning_mode: lease.snapshot.agent_defaults.reasoning_mode ?? "auto",
            resolveText(selection) {
              // Explicit development fixtures keep the real task lease and snapshot.
              // Only the two synthetic Text entries exposed by the E2E catalog use
              // the controlled port; every configured provider still resolves exactly.
              if (deterministic && selection.provider_id === "deterministic" &&
                  selection.model_id === "fixture" && selection.workflow_id === undefined &&
                  (selection.profile_id === deterministicProviderProfileId ||
                   selection.profile_id === "provider_profile_00000000000000000000000005")) {
                return deterministic.text;
              }
              try {
                return lease.resolveText(selection);
              } catch (error) {
                if (error instanceof ProviderOperationError) {
                  throw mapProviderFailure(error.failure);
                }
                throw error;
              }
            },
          }),
        }),
        snapshot: lease.snapshot,
      };
      return Object.freeze(taskContext);
    },
  });
  const registry = new PipelineRegistry(
    dependencies.fixtureCapabilities
      ? [createStandardDefinition()]
      : [],
  );
  const services = Object.freeze({
    ...standardServices,
    speech,
  });
  return Object.freeze({
    media,
    registry,
    requests: createRequestFactory(dependencies.templateCatalog),
    services,
    taskServices,
  });
}


function directMediaRegistrations(
  lease: ProviderRegistryLease,
): readonly UtilityStandardCapabilityRegistration[] {
  const registrations: UtilityStandardCapabilityRegistration[] = [];
  for (const mediaKind of ["image", "video"] as const) {
    for (const { model, profile_id } of lease.catalog) {
      if (!model.capabilities.includes(mediaKind)) continue;
      const selection = {
        model_id: model.model_id,
        profile_id,
        provider_id: model.provider_id,
      };
      try {
        const directVideo = mediaKind === "video" ? lease.directVideo?.(selection) : undefined;
        const descriptor: StandardCapabilityDescriptor = {
          adapter: model.adapter,
          execution: "direct",
          media_kind: mediaKind,
          ...(mediaKind==="image"&&lease.imageConfiguration?.(selection)?{image_configuration:lease.imageConfiguration!(selection)!}:{}),
          ...(directVideo ? {direct_video:directVideo} : {}),
          input_roles:mediaKind==="image"?[...(lease.imageInputRoles?.(selection)??[])]:[...lease.videoInputRoles(selection)],
          registry_identity: null,
          runninghub_eligible: false,
          selection,
          supports_cancel: false,
        };
        if (mediaKind === "image") {
          registrations.push(Object.freeze({
            descriptor,
            image: lease.resolveImage(selection),
            profile_id,
          }));
        } else {
          registrations.push(Object.freeze({
            descriptor,
            profile_id,
            video: lease.resolveVideo(selection),
          }));
        }
      } catch (error) {
        if (
          error instanceof ProviderOperationError &&
          error.failure.code === "CAPABILITY_UNAVAILABLE"
        ) {
          continue;
        }
        if (error instanceof ProviderOperationError) {
          throw mapProviderFailure(error.failure);
        }
        throw error;
      }
    }
  }
  return Object.freeze(registrations);
}

function directSpeechRegistrations(
  lease: ProviderRegistryLease,
): readonly UtilityStandardCapabilityRegistration[] {
  const registrations: UtilityStandardCapabilityRegistration[] = [];
  for (const { model, profile_id } of lease.catalog) {
    if (!model.capabilities.includes("speech")) continue;
    const selection = Object.freeze({
      model_id: model.model_id,
      profile_id,
      provider_id: model.provider_id,
    });
    try {
      const registration: UtilityStandardCapabilityRegistration = {
        descriptor: {
          adapter: model.adapter,
          execution: "direct",
          media_kind: "audio",
          ...(lease.speechConfiguration?.(selection)?{speech_configuration:lease.speechConfiguration!(selection)!}:{}),
          registry_identity: null,
          runninghub_eligible: false,
          selection,
          supports_cancel: false,
        },
        profile_id,
        speech: lease.resolveSpeech(selection),
      };
      registrations.push(Object.freeze(registration));
    } catch (error) {
      if (
        error instanceof ProviderOperationError &&
        error.failure.code === "CAPABILITY_UNAVAILABLE"
      ) {
        continue;
      }
      if (error instanceof ProviderOperationError) {
        throw mapProviderFailure(error.failure, "Speech");
      }
      throw error;
    }
  }
  return Object.freeze(registrations);
}

function workflowRegistrations(
  lease: ProviderRegistryLease,
): readonly UtilityStandardCapabilityRegistration[] {
  const registrations: UtilityStandardCapabilityRegistration[] = [];
  for (const value of lease.workflow_catalog) {
    const workflow = workflowDescriptorSchema.parse(value.workflow);
    const selection = Object.freeze({
      model_id: workflow.model_id,
      profile_id: value.profile_id,
      provider_id: workflow.provider_id,
      workflow_id: workflow.workflow_id,
    });
    let port;
    try {
      port = lease.resolveWorkflow(selection, workflow.workflow_id);
    } catch (error) {
      if (error instanceof ProviderOperationError) {
        throw mapProviderFailure(error.failure);
      }
      throw error;
    }
    for (const capability of workflow.capabilities) {
      const descriptor: StandardCapabilityDescriptor = {
        adapter: workflow.adapter,
        execution: "workflow",
        ...(lease.workflowReferenceInputs?.(selection)?{reference_inputs:lease.workflowReferenceInputs!(selection)!}:{}),
        ...(capability==="speech"&&lease.speechConfiguration?.(selection)?{speech_configuration:lease.speechConfiguration!(selection)!}:{}),
        media_kind: capability === "speech" ? "audio" : capability,
        registry_identity: workflow.workflow_id,
        runninghub_eligible: workflow.adapter.id === "runninghub",
        selection: Object.freeze({
          model_id: selection.model_id,
          profile_id: selection.profile_id,
          provider_id: selection.provider_id,
          workflow_id: selection.workflow_id,
        }),
        supports_cancel: workflow.supports_cancel,
      };
      registrations.push(Object.freeze({
        descriptor,
        profile_id: value.profile_id,
        workflow: port,
        workflow_identity: Object.freeze({
          adapter: workflow.adapter,
          profile_id: value.profile_id,
          snapshot_id: lease.snapshot_id,
          workflow_digest: workflow.digest,
        }),
      }));
    }
  }
  return Object.freeze(registrations);
}

const speechProviderMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Speech provider is not configured",
  retryable: false,
}));

function providerSnapshotTrace(
  snapshotIdValue: string,
): StandardProviderSnapshotTrace {
  const providerSnapshotId = providerSnapshotIdSchema.parse(snapshotIdValue);
  return Object.freeze({
    provider_snapshot_id: providerSnapshotId,
    provider_snapshot_sha256: providerSnapshotId.slice(
      "provider_snapshot_".length,
    ),
  });
}

function createAssets(dependencies: {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly frameRenderer: FrameRenderService;
  readonly ids: UtilityStandardIds;
  readonly media: StandardMediaService;
  readonly registry: UtilityStandardCapabilityRegistry;
  readonly speech?: SpeechSynthesisPort | undefined;
  readonly visual: StandardVisualService;
}): StandardAssetPort {
  const frameIds = new Map<string, string>();
  const render = async (
    request: StandardStaticPublicationRequest,
    signal: AbortSignal,
  ) => {
    const frameIndex = request.parameters.frame_index;
    if (!Number.isSafeInteger(frameIndex) || Number(frameIndex) < 0) {
      throw new TypeError("Frame index is invalid");
    }
    const renderRequest = bundleRenderRequest(
      request,
      Number(frameIndex),
    );
    const frameKey = `${request.task_id}:${String(frameIndex)}`;
    let artifactId = frameIds.get(frameKey);
    if (artifactId === undefined) {
      artifactId = dependencies.ids.nextArtifactId();
      frameIds.set(frameKey, artifactId);
    }
    const artifact = await dependencies.frameRenderer.render(
      renderRequest,
      {
        id: artifactId,
        kind: "image",
        schema_version: 1,
        task_id: request.task_id,
      },
      Number(frameIndex),
      signal,
    );
    const record = await exactArtifactRecord(
      dependencies.artifactStore,
      artifact,
      signal,
      `frames/${String(frameIndex)}/composed-${artifact.digest}.png`,
    );
    dependencies.artifactManifest.bind(artifact, record);
    const bytes = await awaitAbortable(
      dependencies.artifactStore.get(record.task_id, record.path),
      signal,
    );
    if (bytes === undefined) {
      throw new TypeError("Frame artifact bytes are unavailable");
    }
    const copy = new Uint8Array(bytes);
    const inspection = inspectPng(copy, {
      height: request.expected_canvas.height,
      maxBytes: copy.byteLength,
      width: request.expected_canvas.width,
    });
    return Object.freeze({
      artifact,
      image_summary: imageSummarySchema.parse({
        has_alpha: inspection.hasAlpha,
        height: inspection.height,
        sha256: artifact.digest,
        width: inspection.width,
      }),
      path: record.path,
      size: record.size,
    });
  };
  const assets: StandardAssetPort = {
    async publishGraphic(request, signal) {
      signal.throwIfAborted();
      const bytes = createGraphicSource(request.width, request.height);
      const digest = createHash("sha256").update(bytes).digest("hex");
      const id = `art_${createHash("sha256").update(JSON.stringify([request.task_id, request.frame_index, "graphic-v1", digest])).digest("hex").slice(0, 26)}`;
      const artifact = artifactRefSchema.parse({ schema_version: 1, id, kind: "image", task_id: request.task_id, digest });
      const record = await dependencies.artifactStore.put({ task_id: request.task_id, kind: "image", path: `assets/${id}.png`, bytes });
      signal.throwIfAborted(); dependencies.artifactManifest.bind(artifact, record);
      return { artifact, path: record.path, size: record.size };
    },
    async synthesizeSpeech(request, signal) {
      throwIfAborted(signal);
      let providerResult: unknown;
      let before: readonly ArtifactRecord[] = [];
      try {
        let speechPort: SpeechSynthesisPort;
        let speechRequest: SpeechSynthesisRequest;
        if (request.selection === undefined) {
          if (dependencies.speech === undefined) throw speechProviderMissing;
          speechPort = dependencies.speech;
          speechRequest = request;
        } else {
          const registration = dependencies.registry.registration({
            media_kind: "audio",
            registry_identity: null,
            selection: request.selection,
          });
          if (
            registration.descriptor.execution !== "direct" ||
            registration.speech === undefined
          ) {
            throw speechProviderMissing;
          }
          speechPort = registration.speech;
          const { selection: _selection, ...baseRequest } = request;
          speechRequest = baseRequest;
        }
        const actualRequest=parseSpeechRequest(speechRequest);
        before=(await awaitAbortable(dependencies.artifactStore.list(actualRequest.task_id),signal)).map(record=>artifactRecordSchema.parse(record));
        providerResult = await speechPort.synthesize(actualRequest,signal);
      } catch (error) {
        if (error === speechProviderMissing) throw error;
        const missing = onePixErrorRecordSchema.safeParse(error);
        if (missing.success && missing.data.code === "CONFIG_MISSING") {
          throw speechProviderMissing;
        }
        if (error instanceof ProviderOperationError) {
          throw mapProviderFailure(error.failure, "Speech");
        }
        throwIfAborted(signal);
        throw new Error("Speech provider operation failed");
      }
      const result = speechSynthesisResultSchema.parse(
        providerResult,
      );
      if (
        result.artifact.task_id !== request.task_id ||
        result.artifact.kind !== "audio" ||
        result.diagnostics.length !== 0
      ) {
        throw new TypeError("Speech synthesis result is invalid");
      }
      const artifact = artifactRefSchema.parse(result.artifact);
      const records=(await awaitAbortable(dependencies.artifactStore.list(artifact.task_id),signal)).map(record=>artifactRecordSchema.parse(record));
      const identity=(record:ArtifactRecord)=>JSON.stringify(record),previous=new Set(before.map(identity));
      const matches=speechArtifactRecordCandidates(records,artifact,result.format),fresh=matches.filter(record=>!previous.has(identity(record))),bound=dependencies.artifactManifest.resolve(artifact);
      const restored=dependencies.artifactManifest.consumeRestoredProviderResult(providerResult,artifact);
      const observed=fresh.length===1&&(!bound||identity(fresh[0]!)===identity(bound))?fresh[0]:fresh.length===0&&restored&&matches.length===1&&identity(matches[0]!)===identity(restored)?restored:undefined;
      if(!observed)throw new TypeError("Artifact manifest correlation failed");
      const record = await exactArtifactRecord(dependencies.artifactStore,artifact,signal,observed.path);
      dependencies.artifactManifest.bind(artifact, record);
      return Object.freeze({
        artifact,
        path: record.path,
        probe: normalizeProbe({
          format: {
            duration: String(result.duration_seconds),
            format_name: result.format,
          },
          streams: [{
            channels: result.channels,
            codec_name: result.format === "wav" ? "pcm_s16le" : "mp3",
            codec_type: "audio",
            index: 0,
            sample_rate: String(result.sample_rate),
          }],
        }),
        size: record.size,
      });
    },
    generateImage: (request, signal) =>
      dependencies.visual.generateImage(request, signal),
    async generateVideo(request, signal, options) {
      const published = await dependencies.visual.generateVideo(
        request,
        signal,
        options,
      );
      return Object.freeze({
        ...published,
        probe: await dependencies.media.probe(published.artifact, signal),
      });
    },
    publishStatic: render,
    render,
    submitWorkflow: (request, signal) =>
      dependencies.visual.submitWorkflow(request, signal),
    async collectWorkflow(
      request,
      signal,
    ): Promise<StandardWorkflowPublishedArtifact> {
      const published = await dependencies.visual.collectWorkflow(
        request,
        signal,
      );
      if (published.artifact.kind === "image") return published;
      return Object.freeze({
        ...published,
        probe: await dependencies.media.probe(published.artifact, signal),
      });
    },
    cancelWorkflow: (request, signal) =>
      dependencies.visual.cancelWorkflow(request, signal),
  };
  return Object.freeze(assets);
}

function bundleRenderRequest(
  request: StandardStaticPublicationRequest,
  frameIndex: number,
): StandardStaticPublicationRequest {
  const {
    frame_index: _frameIndex,
    narration,
    visual_path: _visualPath,
    ...parameters
  } = request.parameters;
  return Object.freeze({
    ...request,
    parameters: Object.freeze({
      ...parameters,
      ...("index" in parameters
        ? { index: String(frameIndex + 1).padStart(2, "0") }
        : {}),
      ...("text" in parameters && typeof narration === "string"
        ? { text: narration }
        : {}),
    }),
  });
}

function templateDescriptor(
  bundle: TemplateBundleRef,
  manifestValue: unknown,
): StandardTemplateDescriptor {
  const manifest = parseTemplateManifest(manifestValue);
  if (
    manifest.id !== bundle.id ||
    manifest.version !== bundle.version ||
    manifest.digest !== bundle.digest
  ) {
    throw new TypeError("Template bundle identity mismatch");
  }
  return parseStandardTemplateDescriptor({
    bundle,
    canvas: {
      height: manifest.canvas.height,
      width: manifest.canvas.width,
    },
    category: manifest.category,
    compatible_resource_fields: manifest.capabilities.inputs.includes("image")
      ? ["visual"]
      : [],
    default_parameters: validateTemplateParameters(manifest.parameters, {}),
    frame_template: manifest.id,
    media_workflow: manifest.category === "static"
      ? null
      : `workflow.${manifest.category}.default`,
    visual_prompt_prefix: "",
  });
}

function createRequestFactory(
  catalog: UtilityStandardServiceDependencies["templateCatalog"],
): UtilityStandardRequestFactory {
  return Object.freeze({
    async create(value: unknown): Promise<StandardInputV2> {
      const draft = standardDraftInputSchema.parse(value);
      if (draft.template !== undefined) {
        return createStandardInput(draft, {
          defaultTemplate: templateBundleRefSchema.parse(draft.template),
        });
      }
      const current = selectStandardDefaultTemplate(await catalog.list());
      if (current === undefined) {
        throw Object.freeze({
          code: "CONFIG_MISSING",
          message: "Default Standard template is not configured",
          retryable: false,
        });
      }
      const defaultTemplate = templateBundleRefSchema.parse({
        digest: current.digest,
        id: current.id,
        version: current.version,
      });
      return createStandardInput(draft, { defaultTemplate });
    },
  });
}

async function exactArtifactRecord(
  store: ArtifactStore,
  artifactValue: ArtifactRef,
  signal: AbortSignal,
  expectedPath?: string,
) {
  const artifact = artifactRefSchema.parse(artifactValue);
  const records = (await awaitAbortable(
    store.list(artifact.task_id),
    signal,
  )).map((record) => artifactRecordSchema.parse(record));
  const matches = records.filter((record) =>
    record.task_id === artifact.task_id &&
    record.kind === artifact.kind &&
    record.sha256 === artifact.digest &&
    (expectedPath === undefined || record.path === expectedPath)
  );
  if (matches.length !== 1) {
    throw new TypeError("Artifact manifest correlation failed");
  }
  return matches[0]!;
}

function deterministicSpeechRegistration(
  speech: SpeechSynthesisPort,
): UtilityStandardCapabilityRegistration {
  return {
    descriptor: {
      adapter: { id: "deterministic", version: "1.0.0" },
      execution: "direct",
      media_kind: "audio",
      registry_identity: null,
      runninghub_eligible: false,
      selection: {
        model_id: "fixture",
        profile_id: deterministicProviderProfileId,
        provider_id: "deterministic",
      },
      supports_cancel: false,
    },
    profile_id: deterministicProviderProfileId,
    speech,
  };
}

function unavailableSpeech(): SpeechSynthesisPort {
  return Object.freeze({
    async synthesize() {
      throw speechProviderMissing;
    },
  });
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
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
