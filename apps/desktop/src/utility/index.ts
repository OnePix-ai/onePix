import { createHash, randomBytes } from "node:crypto";
import { lookup as resolveHostname } from "node:dns/promises";
import { appendFileSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  agentConversationContextItemSchema,
  agentConversationSkillSchema,
  agentToolMetadataSchema,
  type AgentConversationContextItemV1,
  type AgentConversationSkillV1,
  type AgentSessionV1,
  type AgentToolMetadataV1,
} from "@onepix/agent-contracts";
import {
  AgentSedimentationService,
  ManagedAgentExecutionStartPort,
  type AgentToolAdapterMonitorEvent,
} from "@onepix/agent-execution";
import {
  AgentPlanningCoordinator,
  canonicalSha256,
  ContextAssembler,
  DeterministicAgentExecutionRequestNormalizer,
  PlanValidator,
} from "@onepix/agent-planning";
import {
  DefaultTaskCoordinator,
  RenderStyleService,
  type JsonValue,
} from "@onepix/application";
import {
  providerRemovalReservationLeaseTimeoutMs,
  renderStyleCatalogSchema,
  utilityEventSchema,
  type ProviderUtilityControl,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  LibraryManagementService,
  managedSkillRecordSchema,
  type ManagedLibraryRecordV1,
  type PackagedLibraryCatalog,
} from "@onepix/library-management";
import {
  templateBundleRefSchema,
  type PipelineRequestV1,
} from "@onepix/domain";
import {
  createActionTransferDefinition,
  createAssetBasedDefinition,
  createDigitalHumanDefinition,
  createImageToVideoDefinition,
  PipelineRunner,
} from "@onepix/pipelines";
import {
  FsArtifactStore,
  FsAgentBatchAdmissionStore,
  FsBatchSummaryStore,
  FsCheckpointStore,
  FsDirectMediaTaskBindingPersistence,
  FsEventStore,
  FileAgentActivityStore,
  FileAgentSessionStore,
  FileAgentTraceStore,
  FileDocumentStore,
  FileLibraryApprovalStore,
  FileLibraryAuditStore,
  FileLibraryRecordRepository,
  FileMemoryStore,
  FileTaskConversationStore,
  FileTaskSessionStore,
  FsHistoryRepository,
  FsHistoryDeletion,
  FsProjectOutputIntentStore,
  FsProjectRepository,
  FsRenderStyleRepository,
  FsProviderSnapshotStore,
  FsTaskStore,
  FsTaskResourceUsageStore,
  FsTaskWorkspaceStore,
  FsWorkflowTaskBindingPersistence,
  TaskResourceStore,
} from "@onepix/persistence";
import {
  DefaultDirectMediaTaskBindingStore,
  WorkflowTaskBindingStore,
  verifyProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import {
  ComfyUiLocalTransport,
  ProviderEndpointPolicy,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";
import { createProviderSpeechHttpBoundary } from
  "@onepix/provider-adapters/node/utility-speech-http-boundary";
import {
  FfmpegRuntimeResolver,
  VerifiedSpeechAudioProcessor,
} from "@onepix/media/node";
import {
  CompositeTemplateBundleLoader,
  CompositeTemplateCatalog,
  ImmutableTemplateCatalog,
  ManagedRenderStyleBundleCompiler,
  createLocalServiceCapability,
} from "@onepix/resources/node";
import { DeterministicTokenRetriever } from "@onepix/retrieval";
import {
  DynamicSkillCatalog,
  SkillRegistry,
} from "@onepix/skills";
import {
  createOnePixUserDataLayoutFromRoot,
  onePixPathFlavorForPlatform,
} from "../shared/onepix-user-data-layout.js";
import { createRenderStyleAgentPlanner } from "./agent/render-style-planner.js";
import { BrowserResearchBridgeClient } from "./agent/browser-research-client.js";
import { ExternalSearchBridgeClient } from "./agent/external-search-client.js";
import { DesktopPlanningResearchPort } from "./agent/planning-research.js";
import { loadCompiledAgentSkills } from "./agent/compiled-skills.js";
import {
  createDesktopAgentPlanningDefaultTemplateResolver,
} from "./agent/planning-defaults.js";
import { resolveAgentSpeechVoiceId } from "./agent/speech-voice.js";
import {
  createMediaToolDefinitions,
  ToolRegistry,
  type AnyToolDefinition,
} from "@onepix/tools";
import {
  PreviewService,
  UtilityRenderBridgeClient,
  type UtilityBridgeMessagePort,
} from "./media/preview-service.js";
import {
  ProviderRemovalReservationBarrier,
  ProviderRetainedReferenceIndex,
} from
  "./provider/profile-references.js";
import { TemplateRenderService } from "./media/template-render-service.js";
import {
  DefaultMediaRecoveryArtifactVerifier,
  FfmpegMediaRecoveryProbe,
  MediaRecoveryService,
} from "./media/recovery.js";
import {
  createUtilityRuntime,
  createUtilityTaskEventPublisher,
  UtilityPipelineExecutionAdapter,
  type UtilityPort,
} from "./runtime.js";
import {
  createUtilityBatchFixturePolicy,
  createUtilityBatchService,
} from "./batch/service.js";
import {
  ProviderCredentialBridgeClient,
  UtilityProviderHost,
  UtilityDirectMediaRecoveryService,
  UtilityDirectMediaTerminalObservationService,
  createComfyUiWorkflowResultMaterializer,
  createRunningHubWorkflowResultMaterializer,
  createUtilityDirectMediaComposition,
  createUtilityProviderMediaHttpBoundary,
  createUtilityDirectMediaResourceResolver,
  createUtilityDirectMediaResultMaterializer,
  selectUtilityDirectMediaResultMaterializerIds,
  createUtilityDirectSpeechAudioRetriever,
  createUtilityDirectMediaTaskResourceStoreAdapter,
  createUtilityTokenPlanRealtimeSocketFactory,
  createUtilityWorkflowResourceResolver,
  createVerifiedDirectMediaOutputRetriever,
  createVerifiedProviderOutputDownloaderFactory,
  loadUtilityWorkflowCatalog,
  publishUtilityWorkflowMappings,
} from "./provider/index.js";
import {
  createUtilityEdgeSpeechProbe,
  createUtilitySpeechArtifactWriter,
  createUtilityWorkflowSpeechFinalizer,
} from "./speech/artifacts.js";
import { createUtilityEdgeSpeechRuntime } from "./speech/edge-runtime.js";
import { createUtilityDirectSpeechFinalizer } from "./speech/direct-finalizer.js";
import { createUtilityStandardServices } from "./standard/services.js";
import { createDesktopHistoryService } from "./history/services.js";
import { HistoryExportService } from "./history/export-service.js";
import { HistoryVideoSaveService } from "./history/video-save-service.js";
import { prewarmWindowsMediaLauncher } from "./windows-media-launcher.js";
import {
  parseUtilityExecutionMode,
  readUtilityAgentFixtureSetting,
  readUtilityBatchFixtureSetting,
  readUtilityFixtureCapabilitySetting,
  readUtilityProviderTaskFixtureSetting,
} from "../utility-execution-mode.js";
import { UtilityGenerationMediaStore } from "./asset-based/generation-media-store.js";
import {
  createUtilityAssetBasedTaskServiceFactory,
  createUtilityFixtureAssetBasedServices,
} from "./asset-based/services.js";
import { createUtilityDigitalHumanTaskServiceFactory } from
  "./digital-human/services.js";
import { createUtilityFixtureDigitalHumanServices } from
  "./digital-human/fixture-services.js";
import { UtilityDigitalHumanImageNormalizer } from
  "./digital-human/image-normalizer.js";
import { StandardArtifactManifestRegistry } from "./standard/media-service.js";
import { createUtilityImageToVideoTaskServiceFactory } from
  "./image-to-video/services.js";
import {
  createUtilityFixtureImageToVideoServices,
  fixtureImageToVideoCapability,
  type FixtureImageToVideoCapabilityAudit,
} from "./image-to-video/fixture-services.js";
import { createUtilityActionTransferTaskServiceFactory } from
  "./action-transfer/services.js";
import { createUtilityAudioTranscriptionTaskServiceFactory } from
  "./transcription/services.js";
import {
  createUtilityFixtureActionTransferServices,
  fixtureActionTransferCapability,
  type FixtureActionTransferCapabilityAudit,
} from "./action-transfer/fixture-services.js";
import {
  AgentWorkspaceBindingStore,
  AgentUtilityService,
  DesktopAgentPlanningPreparer,
  AgentActivityJournal,
} from "./agent/service.js";
import { NodeAgentWorkspace } from "./agent/workspace.js";
import { DesktopAgentExecutionStartPort } from
  "./agent/execution-start-port.js";
import { AgentBatchExecutionRuntime, classifyAgentBatchAdmissionRecovery } from
  "./agent/batch-execution-runtime.js";
import { createAgentRuntimeFactory } from "./agent/runtime-factory.js";
import { createE2eAgentRuntime } from "./agent/e2e-fixture-runtime.js";
import { createE2eConfigurationPlanningFixture } from "./agent/e2e-fixture-configuration-planning.js";
import {
  FileAgentTraceSink,
  createUtilityConfigurationCapabilities,
} from "./agent/configuration-capabilities.js";
import {
  createUtilityConfigurationAgent,
  createUtilityConfigurationCatalogPort,
} from "./agent/configuration-agent.js";
import { FileAgentRunStore } from "./agent/run-store.js";
import { FileAgentLearningEvidenceStore } from "./agent/sedimentation-store.js";
import { DesktopAgentSedimentationLibrary } from "./agent/sedimentation.js";
import { ProjectOutputPublisher } from "./project-output-publisher.js";
import {
  UtilityLibraryMaterializationService,
  UtilitySkillCatalogService,
  loadBundledPackagedKnowledgeCatalog,
} from "./libraries/service.js";
import {
  AgentTaskResourceUsageRecorder,
  TaskResourceUsageRecorder,
  createTaskResourceUsageProviderHost,
} from "./task-resource-usage.js";
import { NativeFsGuardClient } from "../native-fs-guard/client.js";
import { nativeFsGuardTarget } from "../native-fs-guard/startup.js";
import { UtilityTaskSessionService } from "./task-session/service.js";
import { UtilityTaskSessionHost } from "./task-session/host.js";
import { reconcileLegacyTaskSessions } from "./task-session/reconcile.js";

interface ElectronParentPort {
  off(event: "message", listener: (event: ParentPortMessage) => void): void;
  on(event: "message", listener: (event: ParentPortMessage) => void): void;
  postMessage(message: unknown): void;
}

interface ParentPortMessage {
  data: unknown;
  ports?: readonly UtilityBridgeMessagePort[];
}

const parentPort = (
  process as NodeJS.Process & { parentPort?: ElectronParentPort }
).parentPort;

if (parentPort === undefined) {
  throw new Error("Utility process started without a parent message port");
}

const utilityPort: UtilityPort = {
  onMessage(listener) {
    const handleMessage = (event: ParentPortMessage): void =>
      listener(event.data, event.ports ?? []);
    parentPort.on("message", handleMessage);
    return () => parentPort.off("message", handleMessage);
  },
  postMessage(message: UtilityEvent) {
    parentPort.postMessage(message);
  },
};

const onePixRoot = process.argv[2];
if (!isTrustedAbsoluteRoot(onePixRoot)) {
  throw new Error("Utility process started without a valid onePix root");
}
const layout = createOnePixUserDataLayoutFromRoot(
  onePixRoot,
  onePixPathFlavorForPlatform(process.platform),
);
const resourcesRoot = process.argv[3];
if (!isTrustedAbsoluteRoot(resourcesRoot)) {
  throw new Error("Utility process started without a valid resources root");
}
const nativeFsGuardResourcesRoot = process.argv[4];
if (!isTrustedAbsoluteRoot(nativeFsGuardResourcesRoot)) {
  throw new Error("Utility process started without a valid native filesystem guard resources root");
}
const executionMode = parseUtilityExecutionMode(process.argv[5]);
const isPackaged = executionMode === "packaged";
const repositoryRoot = normalize(join(resourcesRoot, ".."));
const ffmpegRuntimeResolver = new FfmpegRuntimeResolver();
const resolveFfmpegRuntime = () => ffmpegRuntimeResolver.resolve(
  isPackaged
    ? { isPackaged: true as const, resourcesPath: resourcesRoot }
    : { isPackaged: false as const, repositoryRoot },
);

void prewarmWindowsMediaLauncher();

const clock = { now: () => new Date() };
const {
  agentRoot,
  batchesRoot,
  mediaCacheRoot: mediaRoot,
  projectLeasesRoot: projectLeaseRoot,
  projectsRoot,
  renderStylesRoot,
  tasksRoot,
} = layout;
await mkdir(mediaRoot, { mode: 0o700, recursive: true });
const taskStore = new FsTaskStore(tasksRoot);
const historyRepository = new FsHistoryRepository(tasksRoot);
const checkpointStore = new FsCheckpointStore(tasksRoot);
const eventJournal = new FsEventStore(tasksRoot);
const providerSnapshotStore = new FsProviderSnapshotStore(tasksRoot, {
  verify: verifyProviderConfigSnapshot,
});
const providerReferences = new ProviderRetainedReferenceIndex({
  snapshots: providerSnapshotStore,
  taskRuns: taskStore,
});
const providerRemovals = new ProviderRemovalReservationBarrier({
  nextReservationId: () => nextOpaqueId("provider_removal"),
  references: providerReferences,
  reservationTimeoutMs: providerRemovalReservationLeaseTimeoutMs,
  timer: {
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  },
});
const artifactStore = new FsArtifactStore(tasksRoot, clock);
const taskWorkspaceStore = new FsTaskWorkspaceStore(tasksRoot);
const projectRepository = new FsProjectRepository(projectsRoot);
const taskResourceUsageStore = new FsTaskResourceUsageStore(tasksRoot);
const taskResourceUsageClock = { now: () => Math.floor(performance.now()) };
const taskResourceUsageEpochId = `task_usage_epoch_${randomBytes(13).toString("hex")}`;
const taskResourceUsageRecorder = new TaskResourceUsageRecorder({
  clock: taskResourceUsageClock,
  epoch_id: taskResourceUsageEpochId,
  store: taskResourceUsageStore,
});
const agentTaskResourceUsageRecorder = new AgentTaskResourceUsageRecorder({
  clock: taskResourceUsageClock,
  epoch_id: taskResourceUsageEpochId,
  store: taskResourceUsageStore,
});
const historyService = createDesktopHistoryService(
  historyRepository,
  new HistoryExportService(tasksRoot, historyRepository),
  new FsHistoryDeletion(tasksRoot, {
    cleanup: {
      deleteResourceUsage: (taskId) => taskResourceUsageStore.delete(taskId),
      deleteWorkspace: (taskId) => taskWorkspaceStore.delete(taskId),
    },
  }),
  new HistoryVideoSaveService(tasksRoot, historyRepository),
  {
    projects: projectRepository,
    resourceUsage: taskResourceUsageStore,
    workspaces: taskWorkspaceStore,
  },
);
const projectOutputIntentStore = new FsProjectOutputIntentStore(tasksRoot, clock);
const nativeFsGuardClient = new NativeFsGuardClient({
  executionMode,
  leaseRoot: projectLeaseRoot,
  resourcesRoot: nativeFsGuardResourcesRoot,
  target: nativeFsGuardTarget(process.platform, process.arch),
});
const projectOutputPublisher = new ProjectOutputPublisher({
  artifacts: artifactStore,
  intents: projectOutputIntentStore,
  nativeClient: nativeFsGuardClient,
  projects: projectRepository,
  warning: (warning) => process.stderr.write(`${JSON.stringify({
    event: "project.output_unavailable",
    level: "warn",
    task_id: warning.task_id,
  })}\n`),
  workspaces: taskWorkspaceStore,
});
const taskResourceStore = new TaskResourceStore(tasksRoot);
const artifactManifest = new StandardArtifactManifestRegistry();
const renderStyles = new FsRenderStyleRepository(renderStylesRoot);
const renderStyleService = new RenderStyleService({
  builtins: new ImmutableTemplateCatalog(resourcesRoot),
  clock,
  compiler: new ManagedRenderStyleBundleCompiler(resourcesRoot, renderStylesRoot),
  nextRenderStyleId: () => `render_style_${randomBytes(13).toString("hex")}`,
  styles: renderStyles,
});
const bundleLoader = new CompositeTemplateBundleLoader(resourcesRoot, renderStylesRoot);
const templateCatalog = new CompositeTemplateCatalog(
  resourcesRoot,
  renderStylesRoot,
  renderStyles,
);
const renderBridge = new UtilityRenderBridgeClient({
  clock,
  publish: (event) =>
    utilityPort.postMessage(utilityEventSchema.parse(event)),
  timer: {
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  },
});
const credentialBridge = new ProviderCredentialBridgeClient({
  nextRequestId: () => nextOpaqueId("credential_request"),
  removalReservations: providerRemovals,
  requestTimeoutMs: 5_000,
  timer: {
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  },
});
const browserResearch = new BrowserResearchBridgeClient({
  nextRequestId: () => `browser_${randomBytes(16).toString("hex")}`,
  timeoutMs: 30_000,
  timer: {
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  },
});
const externalSearch = new ExternalSearchBridgeClient({
  nextRequestId: () => `search_${randomBytes(16).toString("hex")}`,
  timeoutMs: 25_000,
  timer: {
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  },
});
const standardIds = {
  nextArtifactId: () => nextOpaqueId("art"),
  nextCorrelationId: () => nextOpaqueId("correlation"),
  nextExternalTaskRef: () =>
    `fixture.${randomBytes(16).toString("hex").slice(0, 26)}`,
  nextRenderRequestId: () => nextOpaqueId("render"),
};
const directMediaMaterializerIds = selectUtilityDirectMediaResultMaterializerIds(standardIds);
const speechAudioProcessor = new VerifiedSpeechAudioProcessor({
  resolveRuntime: resolveFfmpegRuntime,
  utilityRoot: mediaRoot,
});
const directSpeechFinalizer = createUtilityDirectSpeechFinalizer({
  artifactStore,
  ids: standardIds,
  processor: speechAudioProcessor,
});
const speechArtifactWriter = createUtilitySpeechArtifactWriter(
  artifactStore,
  standardIds,
);
const workflowSpeechFinalizer = createUtilityWorkflowSpeechFinalizer({
  artifactStore,
  ids: standardIds,
  processor: speechAudioProcessor,
});
const taskResourceResolver = {
  async resolve(reference: Parameters<TaskResourceStore["resolve"]>[0], signal: AbortSignal) {
    return taskResourceStore.resolve(reference, signal);
  },
};
const generationMediaStore = new UtilityGenerationMediaStore({
  artifactManifest,
  artifactStore,
  resourceStore: taskResourceResolver,
});
const workflowResourceResolver = createUtilityWorkflowResourceResolver(
  generationMediaStore,
);
const workflowCatalog = await loadUtilityWorkflowCatalog({
  onePixRoot: layout.root,
  resourcesRoot,
});
const workflowBindings = new WorkflowTaskBindingStore(
  new FsWorkflowTaskBindingPersistence(tasksRoot),
);
const runningHubMaterializer = createRunningHubWorkflowResultMaterializer({
  createDownloader: createVerifiedProviderOutputDownloaderFactory({
    artifactStore,
    resolveRuntime: resolveFfmpegRuntime,
    utilityRoot: mediaRoot,
  }),
  ids: standardIds,
});
const providerClock = {
  clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
  now: () => Date.now(),
  setTimeout: (callback: () => void, delayMs: number) =>
    setTimeout(callback, delayMs),
};
const providerEndpointPolicy = new ProviderEndpointPolicy({
  lookup: async (hostname) => {
    const answers = await resolveHostname(hostname, {
      all: true,
      verbatim: true,
    });
    return answers.map(({ address, family }) => {
      if (family !== 4 && family !== 6) {
        throw new TypeError("Provider lookup returned an invalid family");
      }
      return { address, family };
    });
  },
});
const createProviderHttpTransport = () => new ProviderHttpTransport({
  credentialResolver: credentialBridge,
  endpointPolicy: providerEndpointPolicy,
});
const directSpeechHttp = createProviderSpeechHttpBoundary().createTransport({
  credentialResolver: credentialBridge,
  endpointPolicy: providerEndpointPolicy,
});
const directMediaBoundary = createUtilityProviderMediaHttpBoundary();
const directMediaTransport = directMediaBoundary.createTransport({
  credentialResolver: credentialBridge,
  endpointPolicy: providerEndpointPolicy,
});
const directMediaResources = createUtilityDirectMediaResourceResolver({
  grantIssuer: directMediaBoundary.grantIssuer,
  store: createUtilityDirectMediaTaskResourceStoreAdapter(generationMediaStore),
});
const directMediaObservations = new UtilityDirectMediaTerminalObservationService({
  artifactStore,
  clock,
  eventJournal,
});
const directMediaBindings = new DefaultDirectMediaTaskBindingStore(
  new FsDirectMediaTaskBindingPersistence(tasksRoot),
  directMediaObservations,
);
const directMediaRecovery = new UtilityDirectMediaRecoveryService({
  bindings: directMediaBindings,
});
const directMedia = createUtilityDirectMediaComposition({
  bindings: directMediaBindings,
  clock: providerClock,
  createMaterializer(profile, policyId) {
    const urlRetriever = policyId === "base64-only" || policyId === "none"
      ? undefined
      : createVerifiedDirectMediaOutputRetriever({
          outputPolicy: {
            endpoint_origin: profile.endpoint.origin,
            policy_id: policyId,
            result_origins: profile.result_origins,
          },
          utilityRoot: mediaRoot,
        });
    return createUtilityDirectMediaResultMaterializer({
      artifactStore,
      ids: directMediaMaterializerIds,
      resolveRuntime: resolveFfmpegRuntime,
      utilityRoot: mediaRoot,
      ...(urlRetriever === undefined ? {} : { urlRetriever }),
    });
  },
  media: directMediaTransport,
  observations: directMediaObservations,
  poll_interval_ms: 1_000,
  recovery: directMediaRecovery,
  resources: directMediaResources,
  sleeper: {
    async sleep(delayMs, signal) {
      await delay(delayMs, undefined, { signal });
    },
  },
});
const directRealtime = createUtilityTokenPlanRealtimeSocketFactory({
  credentialResolver: credentialBridge,
});
const providerHost = new UtilityProviderHost({
  clock: providerClock,
  createHttpTransport: createProviderHttpTransport,
  credentialResolver: credentialBridge,
  directMedia,
  directRealtime: { socket_factory: directRealtime },
  directSpeech: {
    finalizer: directSpeechFinalizer,
    http: directSpeechHttp,
    createRetriever(profile) {
      return createUtilityDirectSpeechAudioRetriever(
        createVerifiedDirectMediaOutputRetriever({
          outputPolicy: {
            endpoint_origin: profile.endpoint.origin,
            policy_id: "dashscope-managed",
            result_origins: profile.result_origins,
          },
          utilityRoot: mediaRoot,
        }),
      );
    },
  },
  ids: {
    preparedProviderRegistryId: () => nextOpaqueId("provider_prepared"),
  },
  removalReservations: providerRemovals,
  speech: {
    artifactWriter: speechArtifactWriter,
    createEdgeRuntime(profile) {
      if (profile.endpoint.kind !== "edge-speech") {
        throw new TypeError("Edge Speech endpoint is invalid");
      }
      return createUtilityEdgeSpeechRuntime({
        authorizeOrigin: (origin, signal) =>
          providerEndpointPolicy.authorize(origin, signal),
        limits: profile.limits,
      });
    },
    probe: createUtilityEdgeSpeechProbe(speechAudioProcessor),
    workflowFinalizer: workflowSpeechFinalizer,
  },
  workflows: {
    bindings: workflowBindings,
    catalog: workflowCatalog,
    clientId: () => nextOpaqueId("client"),
    createComfyUiRuntime(profile) {
      if (profile.endpoint.kind !== "comfyui-local") {
        throw new TypeError("ComfyUI endpoint is invalid");
      }
      const endpoint = new URL(profile.endpoint.origin);
      const capability = createLocalServiceCapability({
        host: endpoint.hostname,
        port: Number(endpoint.port),
        protocol: "http:",
      });
      const transport = new ComfyUiLocalTransport({
        capability,
        limits: profile.limits,
        origin: profile.endpoint.origin,
      });
      return Object.freeze({
        materializer: createComfyUiWorkflowResultMaterializer({
          artifactStore,
          ids: standardIds,
          transport,
        }),
        transport,
      });
    },
    resources: workflowResourceResolver,
    runningHubMaterializer,
    publishRunningHubMappings: (mappings) =>
      publishUtilityWorkflowMappings(layout.root, mappings),
  },
});
const taskResourceUsageProviderHost = createTaskResourceUsageProviderHost({
  host: providerHost,
  recorder: taskResourceUsageRecorder,
});
const renderResourceResolver = {
  async resolve(reference: Parameters<TaskResourceStore["resolve"]>[0], signal: AbortSignal) {
    const resolution = await taskResourceResolver.resolve(reference, signal);
    return {
      digest: resolution.reference.digest,
      mediaType: resolution.mediaType,
      protocol: "resource" as const,
      size: resolution.size,
      target: resolution.reference.id,
    };
  },
};
const templateRenderer = new TemplateRenderService({
  artifactStore,
  bridge: renderBridge,
  bundleLoader,
  ids: standardIds,
  resourceResolver: renderResourceResolver,
});
const previewService = new PreviewService({
  artifactStore: {
    async put(input, signal) {
      throwIfAborted(signal);
      // FsArtifactStore.put is the non-cancellable atomic publication point.
      return artifactStore.put(input);
    },
  },
  bridge: renderBridge,
  bundleLoader,
  clock,
  ids: {
    nextCorrelationId: () => nextOpaqueId("correlation"),
    nextPreviewId: () => nextOpaqueId("preview"),
    nextRenderRequestId: () => nextOpaqueId("render"),
  },
  previewTtlMs: 5 * 60_000,
  resourceResolver: renderResourceResolver,
  templateRenderer,
});
const fixtureCapabilities = readUtilityFixtureCapabilitySetting(
  executionMode,
  process.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES,
);
const providerTaskFixtures = readUtilityProviderTaskFixtureSetting(
  executionMode,
  process.env.ONEPIX_E2E_TEST_MODE,
  fixtureCapabilities,
  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,
);
const batchFixtureSetting = readUtilityBatchFixtureSetting(
  executionMode,
  process.env.ONEPIX_E2E_TEST_MODE,
  fixtureCapabilities,
  process.env.ONEPIX_BATCH_CREATION_FIXTURE_FAILURE_INDEX,
  process.env.ONEPIX_BATCH_CREATION_FIXTURE_SLOW_SECOND,
);
const batchFixturePolicy = batchFixtureSetting === undefined
  ? undefined
  : createUtilityBatchFixturePolicy(batchFixtureSetting);
const fixtureCapabilityAuditPath = join(
  layout.cacheRoot,
  "standard-pipeline-fixture-capability-audit.jsonl",
);
const fixtureCapabilityAudit = fixtureCapabilities
  ? (operation: string) => appendFileSync(
      fixtureCapabilityAuditPath,
      `${JSON.stringify({
        network: false,
        operation,
        paid: false,
        provider: "deterministic",
      })}\n`,
      "utf8",
    )
  : undefined;
const fixtureImageToVideoCapabilityAudit = fixtureCapabilities
  ? (entry: FixtureImageToVideoCapabilityAudit) => appendFileSync(
      fixtureCapabilityAuditPath,
      `${JSON.stringify(entry)}\n`,
      "utf8",
    )
  : undefined;
const fixtureActionTransferCapabilityAudit = fixtureCapabilities
  ? (entry: FixtureActionTransferCapabilityAudit) => appendFileSync(
      fixtureCapabilityAuditPath,
      `${JSON.stringify(entry)}\n`,
      "utf8",
    )
  : undefined;
const fixtureVideoBytes = fixtureCapabilities
  ? new Uint8Array(readFileSync(
      join(repositoryRoot, "tests", "fixtures", "media", "input.mp4"),
    ))
  : undefined;
const standard = createUtilityStandardServices({
  artifactManifest,
  artifactStore,
  bundleLoader,
  clock,
  fixtureCapabilities,
  fixtureCapabilityAudit,
  fixtureVideoBytes,
  ids: standardIds,
  renderBridge,
  renderResources: renderResourceResolver,
  resourceBytes: {
    async resolve(reference, signal) {
      const resolution = await generationMediaStore.resolve(reference, signal);
      return {
        bytes: resolution.bytes,
        reference,
      };
    },
  },
  runtimeResolver: resolveFfmpegRuntime,
  taskStore: fixtureCapabilities
    ? {
        async saveMetadata() {
          throw new Error("Fixture metadata persistence warning");
        },
        saveStoryboard: (taskId, value) =>
          taskStore.saveStoryboard(taskId, value),
      }
    : taskStore,
  templateCatalog,
  templateRenderer,
  utilityRoot: mediaRoot,
});
const assetBasedTaskServices = createUtilityAssetBasedTaskServiceFactory({
  artifactManifest,
  artifactStore,
  generationMedia: generationMediaStore,
  ids: standardIds,
  media: standard.media,
  standardTaskServices: standard.taskServices,
});
const digitalHumanImageNormalizer = new UtilityDigitalHumanImageNormalizer({
  resolveRuntime: resolveFfmpegRuntime,
  utilityRoot: mediaRoot,
});
const digitalHumanTaskServices = createUtilityDigitalHumanTaskServiceFactory({
  artifactManifest,
  artifactStore,
  generationMedia: generationMediaStore,
  ids: standardIds,
  imageNormalizer: digitalHumanImageNormalizer,
  media: standard.media,
  standardTaskServices: standard.taskServices,
});
const imageToVideoTaskServices = createUtilityImageToVideoTaskServiceFactory({
  artifactManifest,
  artifactStore,
  generationMedia: generationMediaStore,
  media: standard.media,
  standardTaskServices: standard.taskServices,
  workflows: workflowCatalog,
});
const actionTransferTaskServices = createUtilityActionTransferTaskServiceFactory({
  artifactManifest,
  artifactStore,
  generationMedia: generationMediaStore,
  media: standard.media,
  standardTaskServices: standard.taskServices,
  workflows: workflowCatalog,
});
const audioTranscriptionTaskServices =
  createUtilityAudioTranscriptionTaskServiceFactory({
    standardTaskServices: standard.taskServices,
  });
const fixtureAssetBasedTask = fixtureCapabilities
  ? Object.freeze({
      definition: createAssetBasedDefinition(),
      services: createUtilityFixtureAssetBasedServices({
        artifactManifest,
        artifactStore,
        fixtureCapabilityAudit,
        generationMedia: generationMediaStore,
        ids: standardIds,
        media: standard.media,
        standard: standard.services,
        standardTaskServices: standard.taskServices,
      }),
    })
  : undefined;
const fixtureDigitalHumanTask = fixtureCapabilities
  ? Object.freeze({
      definition: createDigitalHumanDefinition(),
      services: createUtilityFixtureDigitalHumanServices({
        artifactManifest,
        artifactStore,
        fixtureCapabilityAudit,
        generationMedia: generationMediaStore,
        ids: standardIds,
        imageNormalizer: digitalHumanImageNormalizer,
        media: standard.media,
        standard: standard.services,
      }),
    })
  : undefined;
const fixtureImageToVideoTask = fixtureVideoBytes === undefined
  ? undefined
  : Object.freeze({
      definition: createImageToVideoDefinition(),
      services: createUtilityFixtureImageToVideoServices({
        artifactManifest,
        artifactStore,
        ...(fixtureImageToVideoCapabilityAudit === undefined
          ? {}
          : { fixtureCapabilityAudit: fixtureImageToVideoCapabilityAudit }),
        fixtureVideoBytes,
        generationMedia: generationMediaStore,
        media: standard.media,
        standard: standard.services,
      }),
    });
const fixtureActionTransferTask = fixtureVideoBytes === undefined
  ? undefined
  : Object.freeze({
      definition: createActionTransferDefinition(),
      services: createUtilityFixtureActionTransferServices({
        artifactManifest,
        artifactStore,
        ...(fixtureActionTransferCapabilityAudit === undefined
          ? {}
          : { fixtureCapabilityAudit: fixtureActionTransferCapabilityAudit }),
        fixtureVideoBytes,
        generationMedia: generationMediaStore,
        media: standard.media,
        standard: standard.services,
      }),
    });
const registry = standard.registry;
const execution = new UtilityPipelineExecutionAdapter({
  clock,
  createRunner: (observer) => {
    const runner = new PipelineRunner({
      checkpointStore,
      clock,
      pipelineEventSink: {
        emit: (event) => observer.onEvent({ event, kind: "pipeline" }),
      },
      requestHasher: {
        hash: async (request: PipelineRequestV1) =>
          createHash("sha256").update(canonicalJson(request)).digest("hex"),
      },
      sleeper: {
        sleep: async (delayMs, signal) => {
          await delay(delayMs, undefined, { signal });
        },
      },
      traceSink: {
        emit: (event) => observer.onEvent({ event, kind: "trace" }),
      },
    });
    return {
      run: async (request) => runner.run(
        request as Parameters<PipelineRunner["run"]>[0],
      ),
      resume: async (request) => runner.resume(
        request as Parameters<PipelineRunner["resume"]>[0],
      ),
    };
  },
  localTasks: fixtureAssetBasedTask === undefined ||
      fixtureDigitalHumanTask === undefined ||
      fixtureImageToVideoTask === undefined ||
      fixtureActionTransferTask === undefined
    ? undefined
    : {
        create(id, version) {
          if (version !== "1.0.0") return undefined;
          if (id === "asset-based") return fixtureAssetBasedTask;
          if (id === "action-transfer") return fixtureActionTransferTask;
          if (id === "digital-human") return fixtureDigitalHumanTask;
          if (id === "image-to-video") return fixtureImageToVideoTask;
          return undefined;
        },
      },
  providerTasks: fixtureCapabilities && !providerTaskFixtures
    ? undefined
    : {
        actionTransferTaskServices,
        audioTranscriptionTaskServices,
        assetBasedTaskServices,
        digitalHumanTaskServices,
        imageToVideoTaskServices,
        bindings: {
          completeTask: (taskId) => workflowBindings.completeTask(taskId),
          async hasRecoverableTask(taskId, snapshot) {
            return (await directMediaRecovery.discoverForTaskSnapshot({
              snapshot,
              task_id: taskId,
            })) !== undefined;
          },
        },
        providers: taskResourceUsageProviderHost,
        snapshots: providerSnapshotStore,
        standardTaskServices: standard.taskServices,
      },
  registry,
  resourceUsage: taskResourceUsageRecorder,
  services: standard.services,
  taskRuns: taskStore,
});
let taskSessionServiceRef: UtilityTaskSessionService | undefined;
const taskEventPublisher = createUtilityTaskEventPublisher(utilityPort, clock);
const coordinator = new DefaultTaskCoordinator({
  clock,
  completion: projectOutputPublisher,
  eventJournal,
  execution,
  publisher: {
    async publish(record) {
      await taskEventPublisher.publish(record);
      const outcome = record.kind !== "pipeline"
        ? undefined
        : record.event.type === "pipeline.completed"
        ? "completed" as const
        : record.event.type === "pipeline.failed"
        ? "failed" as const
        : record.event.type === "pipeline.cancelled"
        ? "cancelled" as const
        : undefined;
      if (outcome !== undefined) {
        await taskSessionServiceRef?.observeRunOutcome(record.task_id, outcome);
      }
    },
  },
  taskStore,
});
const defaultBatchTemplateCandidate = (await templateCatalog.list()).find(
  (template) => !template.hidden,
);
if (defaultBatchTemplateCandidate === undefined) {
  throw new Error("Utility Batch template is unavailable");
}
const batchSummaryStore = new FsBatchSummaryStore(batchesRoot);
const batchService = createUtilityBatchService({
  coordinator,
  defaultTemplate: templateBundleRefSchema.parse({
    digest: defaultBatchTemplateCandidate.digest,
    id: defaultBatchTemplateCandidate.id,
    version: defaultBatchTemplateCandidate.version,
  }),
  ...(batchFixturePolicy === undefined ? {} : { fixturePolicy: batchFixturePolicy }),
  providerSnapshots: execution,
  runIndex: {
    put: (run) => historyRepository.putDerivedRun(run),
  },
  summaries: batchSummaryStore,
  taskStore,
});
let agentSessionsForBatchRecovery: FileAgentSessionStore | undefined;
const agentBatchExecution = new AgentBatchExecutionRuntime({
  admissions: new FsAgentBatchAdmissionStore(batchesRoot),
  async authorizeRecovery(admission) {
    const source = admission.source;
    const sessions = agentSessionsForBatchRecovery;
    if (sessions === undefined) {
      throw new Error("Agent session recovery store is unavailable");
    }
    const session = await sessions.get(source.agent_session_id);
    return classifyAgentBatchAdmissionRecovery(session, admission);
  },
  clock,
  publish: (event) => utilityPort.postMessage(event),
  service: batchService,
  summaries: batchSummaryStore,
});
let recoveryRuntime: ReturnType<FfmpegRuntimeResolver["resolve"]> | undefined;
const recoveryProbe = new FfmpegMediaRecoveryProbe({
  resolveRuntime: () => {
    recoveryRuntime ??= ffmpegRuntimeResolver.resolve(
      isPackaged
        ? { isPackaged: true, resourcesPath: resourcesRoot }
        : {
            isPackaged: false,
            repositoryRoot,
          },
    );
    return recoveryRuntime;
  },
  utilityRoot: mediaRoot,
});
const mediaRecovery = new MediaRecoveryService({
  artifactStore,
  artifactVerifier: new DefaultMediaRecoveryArtifactVerifier({
    mediaProbe: recoveryProbe,
  }),
  checkpointStore,
  clock,
  taskStore,
  utilityRoot: mediaRoot,
});
const runtimeProviderHost = fixtureCapabilities
  ? fixtureProviderControl(providerHost)
  : providerHost;

const agentWorkspacesRoot = join(agentRoot, "workspaces");
await mkdir(agentWorkspacesRoot, { mode: 0o700, recursive: true });
const agentRuns = new FileAgentRunStore(agentRoot);
const agentActivityStore = new FileAgentActivityStore(agentRoot);
const agentActivityJournal = new AgentActivityJournal({
  clock: { now: () => clock.now().toISOString() },
  publish: (event) => utilityPort.postMessage(utilityEventSchema.parse(event)),
  store: agentActivityStore,
});
const agentSessions = new FileAgentSessionStore(agentRoot);
agentSessionsForBatchRecovery = agentSessions;
const agentTraces = new FileAgentTraceStore(agentRoot);
const agentDocuments = new FileDocumentStore(agentRoot);
const agentMemory = new FileMemoryStore(agentRoot);
const libraryRecords = new FileLibraryRecordRepository(agentRoot);
const packagedKnowledge = loadBundledPackagedKnowledgeCatalog();
const libraryMaterialization = new UtilityLibraryMaterializationService({
  documents: agentDocuments,
  memory: agentMemory,
  packaged: packagedKnowledge,
});
await libraryMaterialization.materializeManagedRecords(await libraryRecords.list());
const compiledAgentSkills = await loadCompiledAgentSkills(resourcesRoot);
const builtinAgentSkills = compiledAgentSkills.manifests;
const builtinManifestByIdentity = new Map(builtinAgentSkills.map((manifest) => [
  `${manifest.id}@${manifest.version}`,
  manifest,
]));
const packagedSkillDefinitions = Object.freeze(compiledAgentSkills.bundles.map((bundle) => {
  const manifest = builtinManifestByIdentity.get(`${bundle.manifest.id}@${bundle.manifest.version}`);
  return Object.freeze({
    bundle,
    ...(manifest === undefined ? {} : { manifest }),
    record_id: `skill.${bundle.manifest.id}`,
  });
}));
const packagedSkillRecords = Object.freeze(packagedSkillDefinitions.map((definition) => {
  const manifest = definition.manifest ?? definition.bundle.manifest;
  return managedSkillRecordSchema.parse({
    created_at: "2026-08-12T00:00:00.000Z",
    id: `skill.${manifest.id}`,
    kind: "skill",
    definition: definition.manifest === undefined
      ? { bundle: definition.bundle, kind: "bundle-v2" }
      : { kind: "manifest-v1", manifest: definition.manifest },
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    updated_at: "2026-08-12T00:00:00.000Z",
    validation_issues: [],
  });
}));
const packagedLibraryRecords = Object.freeze([
  ...packagedKnowledge.list(),
  ...packagedSkillRecords,
]);
const packagedLibraryRecordsById = new Map(
  packagedLibraryRecords.map((record) => [record.id, record]),
);
if (packagedLibraryRecordsById.size !== packagedLibraryRecords.length) {
  throw new Error("Duplicate packaged library record");
}
const packagedLibraries: PackagedLibraryCatalog = Object.freeze({
  get(recordId: string): ManagedLibraryRecordV1 | undefined {
    return packagedLibraryRecordsById.get(recordId);
  },
  list(): readonly ManagedLibraryRecordV1[] {
    return packagedLibraryRecords;
  },
});
let libraryManagementService: LibraryManagementService | undefined;
const configurationCapabilities = createUtilityConfigurationCapabilities({
  clock,
  library: Object.freeze({
    async get(recordId: string) {
      return requireLibraryManagementService(libraryManagementService).get(recordId);
    },
    async list() {
      return requireLibraryManagementService(libraryManagementService).list();
    },
    async mutate(command: Parameters<LibraryManagementService["mutate"]>[0]) {
      return requireLibraryManagementService(libraryManagementService).mutate(command);
    },
  }),
  monitor: Object.freeze({
    async report(event: AgentToolAdapterMonitorEvent) {
      process.stderr.write(`${JSON.stringify({
        code: event.code,
        command_id: event.command_id,
        event: "agent.tool_trace_delivery_failed",
        pipeline_task_id: event.pipeline_task_id,
        tool: event.tool,
      })}\n`);
    },
  }),
  renderStyles: renderStyleService,
  trace: new FileAgentTraceSink(agentRoot),
});
const agentToolDefinitions = Object.freeze([
  ...createMediaToolDefinitions(),
  ...configurationCapabilities.tools,
]) as readonly AnyToolDefinition[];
const agentTools = new ToolRegistry(agentToolDefinitions);
const registeredExecutionCommands = Object.freeze([
  ...configurationCapabilities.commandReferences,
  { id: "pipeline.execute", version: "1.0.0" as const },
  { id: "workspace.list", version: "1.0.0" as const },
  { id: "workspace.read-text", version: "1.0.0" as const },
  { id: "workspace.write-text", version: "1.0.0" as const },
  { id: "workspace.create-directory", version: "1.0.0" as const },
  { id: "workspace.move", version: "1.0.0" as const },
  { id: "workspace.remove", version: "1.0.0" as const },
  { id: "web.search", version: "1.0.0" as const },
  { id: "browser.open", version: "1.0.0" as const },
  { id: "browser.read", version: "1.0.0" as const },
  { id: "browser.find", version: "1.0.0" as const },
  { id: "browser.follow", version: "1.0.0" as const },
  { id: "browser.close", version: "1.0.0" as const },
]);
const agentSkills = new DynamicSkillCatalog(new SkillRegistry(
  agentTools,
  builtinAgentSkills,
  registeredExecutionCommands,
  compiledAgentSkills.bundles,
));
const agentPipelines = Object.freeze([
  { id: "action-transfer", version: "1.0.0" },
  { id: "audio-transcription", version: "1.0.0" },
  { id: "asset-based", version: "1.0.0" },
  { id: "digital-human", version: "1.0.0" },
  { id: "image-to-video", version: "1.0.0" },
  { id: "standard", version: "1.0.0" },
] as const);
const librarySkills = new UtilitySkillCatalogService({
  catalog: agentSkills,
  commands: registeredExecutionCommands,
  packaged: packagedSkillDefinitions,
  pipelines: agentPipelines,
  records: libraryRecords,
  tools: agentTools,
});
libraryManagementService = new LibraryManagementService({
  approvalLifetimeMs: 15 * 60_000,
  approvals: new FileLibraryApprovalStore(agentRoot),
  audit: new FileLibraryAuditStore(agentRoot),
  clock: { now: () => clock.now().toISOString() },
  digest: { digest: canonicalSha256 },
  ids: {
    nextApprovalId: () => `library_approval_${randomBytes(16).toString("hex")}`,
    nextAuditEventId: () => `library_audit_${randomBytes(16).toString("hex")}`,
  },
  materialization: libraryMaterialization,
  packaged: packagedLibraries,
  records: libraryRecords,
  skills: librarySkills,
});
const agentSettlement = new AgentSedimentationService({
  evidence: new FileAgentLearningEvidenceStore(agentRoot),
  library: new DesktopAgentSedimentationLibrary({
    clock: { now: () => clock.now().toISOString() },
    library: requireLibraryManagementService(libraryManagementService),
  }),
});
await librarySkills.activate([]);
const agentToolMetadata = await createAgentToolMetadata(agentToolDefinitions);
const agentContext = new ContextAssembler({
  activities: agentActivityJournal,
  documents: agentDocuments,
  memory: agentMemory,
  retriever: new DeterministicTokenRetriever(agentDocuments),
  skills: agentSkills,
  tools: agentTools,
});
const agentFixtureEnabled = readUtilityAgentFixtureSetting(
  executionMode,
  process.env.ONEPIX_E2E_TEST_MODE,
  process.env.ONEPIX_AGENT_CREATION_FIXTURE,
);
const agentRuntime = createAgentRuntimeFactory({
  executionMode,
  ...(agentFixtureEnabled
    ? {
        fixtureCatalogDrifted: () =>
          process.env.ONEPIX_E2E_AGENT_CATALOG_DRIFT === "1",
        configurationPlanningFixture: createE2eConfigurationPlanningFixture(),
        fixtureRuntime: createE2eAgentRuntime(),
        useFixture: true,
      }
    : {}),
  providerHost,
  resourceUsage: agentTaskResourceUsageRecorder,
});
const configurationSkill = agentSkills.resolve({
  id: "configuration-management",
  version: "1.0.0",
})?.execution;
if (configurationSkill === undefined) {
  throw new Error("Configuration management Skill execution policy is unavailable");
}
const configurationAgent = createUtilityConfigurationAgent({
  catalog: createUtilityConfigurationCatalogPort(configurationCapabilities.commandRegistry),
  clock: { now: () => clock.now().toISOString() },
  commands: configurationCapabilities.commands,
  planner: agentRuntime.configurationPlanning(configurationCapabilities.commands.map((command) => ({
    command: { id: command.id, version: command.version },
    input_schema: command.inputSchema,
  }))),
  registry: configurationCapabilities.commandRegistry,
  settlement: agentSettlement,
  skill: configurationSkill,
  store: agentRuns,
});
// The strict propose/executeApproved port is retained at the Utility composition
// root; exposing it later must reuse this instance rather than add an IPC writer.
void configurationAgent;
const agentPreparer = new DesktopAgentPlanningPreparer({
  activities: agentActivityJournal,
  context: agentContext,
  pipelines: agentPipelines,
  promptDigest: await canonicalSha256({
    adapter: "openai-agents",
    prompt_version: "1.0.0",
    schema_version: 1,
  }),
  resourceUsage: agentTaskResourceUsageRecorder,
  runtime: agentRuntime,
  searchConnectors: externalSearch,
  toolMetadata: agentToolMetadata,
});
const agentPlanningResearch = new DesktopPlanningResearchPort({
  browser: browserResearch,
  search: externalSearch,
});
const agentWorkspaceBindings = new AgentWorkspaceBindingStore({
  clock: { now: () => clock.now().toISOString() },
  sessions: agentSessions,
  workspaces: taskWorkspaceStore,
});
const agentStart = new DesktopAgentExecutionStartPort({
  batches: {
    start(request, signal) {
      return agentBatchExecution.start(request, signal);
    },
  },
  resourceUsage: agentTaskResourceUsageRecorder,
  tasks: {
    async cancel(taskId) {
      await coordinator.cancel(taskId);
    },
    start(taskId, request, options) {
      return coordinator.startWithAcceptance(taskId, request, options);
    },
  },
  workspace: agentWorkspaceBindings,
});
const managedAgentStart = new ManagedAgentExecutionStartPort({
  delegate: agentStart,
  settlement: agentSettlement,
  skills: {
    resolve(reference) {
      return agentSkills.resolve(reference)?.execution;
    },
  },
  store: agentRuns,
  async workspaceForRun(runId) {
    const root = join(agentWorkspacesRoot, runId);
    await mkdir(root, { mode: 0o700, recursive: true });
    return new NodeAgentWorkspace(root);
  },
});
const agentValidator = new PlanValidator();
const agentNormalizer = new DeterministicAgentExecutionRequestNormalizer({
  resolveDefaultTemplate:
    createDesktopAgentPlanningDefaultTemplateResolver(templateCatalog),
  resolveSpeechVoiceId: agentFixtureEnabled
    ? async (_selection, requestedVoiceId) => requestedVoiceId ?? "fixture-voice"
    : (selection, requestedVoiceId) =>
      resolveAgentSpeechVoiceId(providerHost, selection, requestedVoiceId),
});
let agentServiceRef: { publishTransition(session: AgentSessionV1): void } | undefined;
const agentCoordinator = new AgentPlanningCoordinator({
  activities: agentActivityJournal,
  clock: { now: () => clock.now().toISOString() },
  ids: {
    nextSessionId: () => `agt_${randomBytes(16).toString("hex")}`,
  },
  normalizer: agentNormalizer,
  onTransition: (session) => agentServiceRef?.publishTransition(session),
  preparer: agentPreparer,
  research: agentPlanningResearch,
  runtime: agentRuntime.runtime,
  sessions: agentSessions,
  start: managedAgentStart,
  trace: agentTraces,
  validation: {
    current: (session) => agentPreparer.current(session),
  },
  validator: agentValidator,
});
const agentService = new AgentUtilityService({
  activities: agentActivityJournal,
  clock: { now: () => clock.now().toISOString() },
  coordinator: agentCoordinator,
  documents: agentDocuments,
  execution: agentStart,
  nextOwnerToken: () => `agt_owner_${randomBytes(32).toString("hex")}`,
  publish: (event) => utilityPort.postMessage(utilityEventSchema.parse(event)),
  resourceUsage: agentTaskResourceUsageRecorder,
  renderStyles: createRenderStyleAgentPlanner({ providerHost }),
  runtime: agentRuntime,
  sessions: agentSessions,
  workspace: agentWorkspaceBindings,
});
agentServiceRef = agentService;

const taskSessions = new FileTaskSessionStore(agentRoot);
const taskConversations = new FileTaskConversationStore(agentRoot);
const taskSessionService = new UtilityTaskSessionService({
  clock,
  context: {
    async load(taskSession, signal) {
      signal?.throwIfAborted();
      const records = await requireLibraryManagementService(libraryManagementService).list();
      const selectedDocumentIds = new Set(
        taskSession.agent_composition?.context_documents.map(({ document_id }) => document_id) ?? [],
      );
      const documents = selectedDocumentIds.size === 0 ? [] : (
        await agentDocuments.list({
          limit: 100,
          scopes: [
            "user:global",
            ...(taskSession.project_id === undefined
              ? []
              : [`project:${taskSession.project_id}` as const]),
          ],
        })
      ).filter(({ document_id }) =>
        document_id !== undefined && selectedDocumentIds.has(document_id)
      );
      signal?.throwIfAborted();
      return taskSessionConversationContext(
        records,
        taskSession.project_id,
        taskSession.agent_composition?.selected_skills ?? [],
        documents,
      );
    },
  },
  conversation: agentRuntime.conversation(),
  conversations: taskConversations,
  histories: {
    async delete(taskId, signal) {
      await historyService.deleteTask(taskId, signal);
    },
  },
  planner: {
    async approve(agentSessionId, signal) {
      signal?.throwIfAborted();
      return agentService.approveForTask(agentSessionId);
    },
    async cancel(agentSessionId, signal) {
      signal?.throwIfAborted();
      return agentService.cancelForTask(agentSessionId);
    },
    async get(agentSessionId, signal) {
      signal?.throwIfAborted();
      return agentService.getForTask(agentSessionId);
    },
    async plan(request, signal) {
      signal?.throwIfAborted();
      return agentService.planForTask(request);
    },
    async reject(agentSessionId, _reason, signal) {
      signal?.throwIfAborted();
      return agentService.rejectForTask(agentSessionId);
    },
  },
  runs: {
    async cancel(taskId) {
      await coordinator.cancel(taskId);
    },
    async status(taskId) {
      const run = await taskStore.loadRun(taskId);
      return run?.status === "interrupted"
        ? "failed"
        : run?.status === "pending"
        ? "running"
        : run?.status;
    },
  },
  reconcile: async () => {
    await reconcileLegacyTaskSessions({
      histories: {
        async list() {
          const items = [];
          let page = 1;
          while (true) {
            const result = await historyService.list({
              page,
              page_size: 100,
              schema_version: 1,
              sort: "created_desc",
            }, new AbortController().signal);
            items.push(...result.items.map((item) => ({
              created_at: item.created_at,
              display_title: item.title,
              output_policy: item.project_id === undefined ? "global" as const : "project" as const,
              ...(item.project_id === undefined ? {} : { project_id: item.project_id }),
              status: item.status === "pending"
                ? "queued" as const
                : item.status === "interrupted"
                ? "failed" as const
                : item.status,
              task_id: item.task_id,
              updated_at: item.updated_at,
            })));
            if (page >= result.total_pages) break;
            page += 1;
          }
          return items;
        },
      },
      sessions: taskSessions,
    });
  },
  sessions: taskSessions,
});
taskSessionServiceRef = taskSessionService;
const taskSessionHost = new UtilityTaskSessionHost({
  clock,
  post: (event) => utilityPort.postMessage(utilityEventSchema.parse(event)),
  service: taskSessionService,
});

createUtilityRuntime(utilityPort, clock, {
  agentBatches: agentBatchExecution,
  agentService,
  batchService,
  browserResearch,
  configurationService: {
    renderStyles: {
      create: (input, signal) => renderStyleService.create(input, signal),
      async list(signal) {
        const catalog = await renderStyleService.list(signal);
        return renderStyleCatalogSchema.parse({
          builtins: catalog.builtins.slice(0, 500),
          managed: catalog.managed.slice(0, 500),
        });
      },
      remove: (input, signal) => renderStyleService.remove(input, signal),
      update: (input, signal) => renderStyleService.update(input, signal),
    },
  },
  coordinator,
  credentialBridge,
  externalSearch,
  historyService,
  libraryService: requireLibraryManagementService(libraryManagementService),
  mediaRecovery,
  onShutdown: () => process.exit(0),
  previewService,
  providerHost: runtimeProviderHost,
  providerRemovals,
  providerReferences,
  renderBridge,
  taskSessionService: taskSessionHost,
});

function taskSessionConversationContext(
  records: readonly ManagedLibraryRecordV1[],
  projectId: string | undefined,
  selectedSkills: readonly { readonly id: string; readonly version: string }[] = [],
  selectedDocuments: readonly {
    readonly content: string;
    readonly content_sha256: string;
    readonly display_label?: string;
    readonly document_id?: string;
    readonly id: string;
  }[] = [],
): {
  readonly context: readonly AgentConversationContextItemV1[];
  readonly skills: readonly AgentConversationSkillV1[];
} {
  const context: AgentConversationContextItemV1[] = [];
  const skills: AgentConversationSkillV1[] = [];
  const selectedSkillIdentities = new Set(
    selectedSkills.map(({ id, version }) => `${id}@${version}`),
  );
  for (const document of selectedDocuments) {
    const parsed = agentConversationContextItemSchema.safeParse({
      content: boundedConversationText(document.content, 8_000),
      content_digest: document.content_sha256,
      kind: "knowledge",
      label: document.display_label ?? document.document_id ?? document.id,
    });
    if (parsed.success && context.length < 32) context.push(parsed.data);
  }
  const eligible = records.filter((record) =>
    record.status === "active" &&
    (record.scope.kind === "global" || record.scope.project_id === projectId)
  ).sort((left, right) => left.id.localeCompare(right.id));
  for (const record of eligible) {
    if (record.kind === "skill") {
      const manifest = record.definition.kind === "manifest-v1"
        ? record.definition.manifest
        : record.definition.bundle.manifest;
      if (
        selectedSkillIdentities.size > 0 &&
        !selectedSkillIdentities.has(`${manifest.id}@${manifest.version}`)
      ) continue;
      const parsed = agentConversationSkillSchema.safeParse({
        id: manifest.id,
        summary: boundedConversationText(
          manifest.schema_version === 1 ? manifest.instructions : manifest.description,
          8_000,
        ),
        version: manifest.version,
      });
      if (parsed.success && skills.length < 32) skills.push(parsed.data);
      continue;
    }
    const value = record.kind === "memory"
      ? { content: record.content, kind: "memory" as const, label: record.name }
      : record.kind === "knowledge-document"
      ? { content: record.content, kind: "knowledge" as const, label: record.display_name }
      : {
          content: record.description || record.display_name,
          kind: "knowledge" as const,
          label: record.display_name,
        };
    const content = boundedConversationText(value.content, 8_000);
    const parsed = agentConversationContextItemSchema.safeParse({
      content,
      content_digest: createHash("sha256").update(value.content, "utf8").digest("hex"),
      kind: value.kind,
      label: value.label,
    });
    if (parsed.success && context.length < 32) context.push(parsed.data);
  }
  return { context, skills };
}

function boundedConversationText(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let output = "";
  for (const character of value) {
    if (encoder.encode(output + character).byteLength > maxBytes) break;
    output += character;
  }
  return output || "未提供摘要";
}

async function createAgentToolMetadata(
  definitions: readonly AnyToolDefinition[],
): Promise<readonly AgentToolMetadataV1[]> {
  const descriptions: Readonly<Record<string, string>> = {
    "library.change-request": "Propose a revision-aware library change for explicit human approval.",
    "library.draft-upsert": "Create or update bounded local Memory, Knowledge, or declarative Skill drafts.",
    "library.read": "Read bounded library record summaries without storage or filesystem authority.",
    "render-style.create": "Create a bounded managed render style from a trusted builtin bundle.",
    "render-style.list": "List bounded builtin and managed render styles.",
    "render-style.remove": "Remove a managed render style at an exact revision.",
    "render-style.update": "Update a managed render style at an exact revision.",
    "media.process": "Process bounded local media through the existing Pipeline Tool boundary.",
    "media.render": "Render a bounded preview through the existing Pipeline Tool boundary.",
    "speech.synthesize": "Synthesize approved speech through the existing Pipeline Tool boundary.",
  };
  const metadata = await Promise.all(definitions.map(async (definition) =>
    agentToolMetadataSchema.parse({
      approval: definition.approval,
      description: descriptions[definition.id],
      id: definition.id,
      idempotency: definition.idempotency,
      input_schema_digest: await canonicalSha256({
        direction: "input",
        tool: { id: definition.id, version: definition.version },
      }),
      output_schema_digest: await canonicalSha256({
        direction: "output",
        tool: { id: definition.id, version: definition.version },
      }),
      side_effect: definition.sideEffect,
      version: definition.version,
    })
  ));
  return Object.freeze(metadata.sort((left, right) =>
    left.id.localeCompare(right.id) || left.version.localeCompare(right.version)
  ));
}

function requireLibraryManagementService(
  service: LibraryManagementService | undefined,
): LibraryManagementService {
  if (service === undefined) throw new Error("Library management service is unavailable");
  return service;
}

function fixtureProviderControl(
  host: ProviderUtilityControl & { dispose?(): void },
): ProviderUtilityControl & { dispose?(): void } {
  const control: ProviderUtilityControl & { dispose?(): void } = {
    activatePrepared: (preparedId) => host.activatePrepared(preparedId),
    applyStartupSnapshot: (snapshot) => host.applyStartupSnapshot(snapshot),
    discardPrepared: (preparedId) => host.discardPrepared(preparedId),
    dispose: () => host.dispose?.(),
    listActionTransferCapabilities: async () =>
      Object.freeze([fixtureActionTransferCapability]),
    listConnectionCapabilities: () => host.listConnectionCapabilities(),
    listImageToVideoCapabilities: async () =>
      Object.freeze([fixtureImageToVideoCapability]),
    listWorkflowCatalog: () => host.listWorkflowCatalog(),
    listVoices: (profileId, modelId) => host.listVoices(profileId, modelId),
    prepareSnapshot: (snapshot) => host.prepareSnapshot(snapshot),
    refreshModels: (profileId, signal) => host.refreshModels(profileId, signal),
    refreshVoices: (profileId, modelId, signal) =>
      host.refreshVoices(profileId, modelId, signal),
    prepareWorkflowRefresh: (profileId, snapshot, signal) =>
      host.prepareWorkflowRefresh(profileId, snapshot, signal),
    testConnection: (profileId, signal) => host.testConnection(profileId, signal),
  };
  return Object.freeze(control);
}

function isTrustedAbsoluteRoot(value: string | undefined): value is string {
  return (
    value !== undefined &&
    isAbsolute(value) &&
    normalize(value) === value &&
    !value.includes("\u0000")
  );
}

function nextOpaqueId(
  prefix:
    | "art"
    | "client"
    | "correlation"
    | "credential_request"
    | "preview"
    | "provider_removal"
    | "provider_prepared"
    | "render",
): string {
  return `${prefix}_${randomBytes(16).toString("hex").slice(0, 26)}`;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Preview was cancelled", "AbortError");
  }
}

function canonicalJson(value: JsonValue | PipelineRequestV1): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((nested) => canonicalJson(nested)).join(",")}]`;
  }
  const object = value as Readonly<Record<string, JsonValue>>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key] as JsonValue)}`)
    .join(",")}}`;
}
