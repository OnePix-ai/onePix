import {readSpecialistMethod} from "./resources/creation-resource-discovery.js";
import { bindHappyWanCreationMedia } from "./image-to-video/creation-media.js";
import { initializeHostInputs } from "./host-startup.js";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { captureTaskUploadMedia, createVerifiedMediaUploadResolver } from "./provider/happywan-resource.js";
import { readTemporaryVideoHostingEnabled } from "../main/temporary-media-hosting.js";
import {resolveCreationFileArtifact,createCreationFileReadCommand,resolveCreationPlanningFileContexts,verifyCreationFileSelection} from "./task-session/creation-file-references.js";
import {createUtilityDirectMediaSnapshotRetention} from "./provider/direct-media-recovery.js";
import {creationFileContextSchema} from "@onepix/agent-contracts";
import {resolveCreationAdoptedImage,resolveCreationAdoptedImages} from "./assets/adopted-image-sources.js";
import {NativeMaterialLifecycle} from "./assets/material-lifecycle.js";
import {NativeMaterialFileCleanup} from "./assets/material-file-cleanup.js";
import {NativeWorkspaceClient} from "../native-fs-guard/workspace-client.js";
import {NativeManualMaterialService} from "./assets/manual-materials.js";
import {FileMaterialManagementStore} from "@onepix/persistence";
import {createRetainedImageConfigurationReader} from "./composition/retained-image-configuration.js";
import type {CreationContextMetrics,AgentPlanningContextMetrics} from "@onepix/agent-runtime";
import {type CreationRuntimeFailureDiagnostic} from "./task-session/creation-runtime-diagnostic.js";
import { createBoundedDevelopmentDiagnosticWriter, createBoundedPlanningResearchDiagnosticWriter } from "./agent/planning-research-diagnostic.js";
import { createManagedAssetDirectory } from "./resources/managed-asset-directory.js";
import { createCreatorManagedDiscoveryCommands } from "./resources/managed-discovery-commands.js";
import { CreationFonts, createCreationFontCommands } from "./fonts/creation-fonts.js";
import {NativeSeriesImpactOwner,NativeSeriesImpactReader} from "./series/impact-owner.js";
import {createNativeWorkspaceAssetSources} from "./assets/native-workspace-sources.js";
import {NativeWorkspaceAssetAnalysisSources} from "./assets/workspace-analysis-sources.js";
import {createCreatorProductionCommands} from "./short-drama/production-commands.js";
import {NativeSeriesAssessments} from "./series/assessments.js";
import {NativeSeriesStageReviews} from "./series/stage-reviews.js";
import {NativeSeriesWorkView} from "./series/work-view.js";
import {NativeProductionAssessments} from "./short-drama/assessments.js";
import {NativeSeriesHost} from "./series/host.js";
import {NativeSeriesIterationBaseline} from "./series/iteration-baseline.js";
import {NativeSeriesEpisodeSupplementAuthority} from "./series/episode-supplement-authority.js";
import {NativeSeriesEpisodeSupplementResult} from "./series/episode-supplement-result.js";
import {NativeSeriesEpisodeAdoption} from "./series/episode-adoption.js";
import {NativeSeriesEpisodeSupplement} from "./series/episode-supplement.js";
import {NativeSeriesEpisodeCheckpointRecovery} from "./series/episode-checkpoint-recovery.js";
import {NativeSeriesPublicationRecovery} from "./series/publication-recovery.js";
import {NativeSeriesRecovery} from "./series/recovery-owner.js";
import {NativeSeriesRecoverySpeech} from "./short-drama/recovery-speech.js";
import {NativeRetainedExportSuccessor} from "./short-drama/retained-export-successor.js";
import { shortDramaPipelineInputSchema, type CapabilitySelection } from "@onepix/application";
import type { ProviderRegistryLease } from "@onepix/model-ports";
import {createNativeAssetImageInspector} from "./assets/hydration-owner.js";
import {NativeRetainedScreenplayReader} from "./short-drama/retained-screenplay.js";
import {NativePreparedAssetPublication} from "./assets/prepared-publication.js";
import {NativeAssetCommandFlows} from "./assets/command-flows.js";
import {createNativeAssetMediaInspector} from "./assets/media-inspector.js";
import {ManagedAssetStorage} from "../shared/managed-asset-storage.js";
import type {ResourceScope} from "@onepix/domain";
import type {TaskResourceTarget} from "@onepix/contracts";
import {FileAssetAdoptionStore,FileAssetCatalogStore} from "@onepix/persistence";
import {NativeProductionWorkView} from "./short-drama/work-view.js";
import {NativeDramaDeliveryOwner} from "./short-drama/delivery.js";
import {NativeProducerStageReviews} from "./short-drama/stage-reviews.js";
import {DialogueDrivingAudioProcessor} from "@onepix/media/node";
import {createUtilityShortDramaTaskServiceFactory} from "./short-drama/services.js";
import {NativeWordingRevisions} from "./short-drama/wording-revision.js";
import {NativeDialogueCaptionRestores} from "./short-drama/caption-restore.js";
import {NativeDramaGenerationAuthority} from "./short-drama/generation-authority.js";
import {readSealedProductionPlan} from "./composition/production-plan-owner.js";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {NativeVoiceRevisions} from "./short-drama/voice-revision.js";
import {NativeDramaEvidenceReaders} from "./short-drama/evidence-readers.js";
import {NativeProductionStyleOwner} from "./short-drama/style-owner.js";
import {NativeProductionRequestOwner} from "./short-drama/request-owner.js";
import {NativeAssetDeliveryOwner} from "./assets/delivery-owner.js";
import {NativeAdoptedAssetSources,resolveCreationConditioningImage} from "./assets/adopted-sources.js";
import {createUtilityAssetPreparationTaskServiceFactory} from "./assets/preparation-services.js";
import {AssetImageTransformer,ProductionCanvasNormalizer} from "@onepix/media/node";
import {createCreatorAssetCommands} from "./assets/commands.js";
import {createLocalProductionRecovery,createLocalProductionFence} from "./task-session/local-production-recovery.js";
import {currentCreationIntent} from "./task-session/creation-intent.js";
import {createDeferredFullPipelineCompositionPort} from "./composition/deferred-full-pipeline-port.js";
import {PipelineRecipeOwner} from "./composition/pipeline-recipe-owner.js";
import {createProductEntryAssemblyDiagnostic} from "./product-entry-assembly-diagnostic.js";
import {FileAssetReferenceStore, FileAssetPublicationStore} from "@onepix/persistence";
import {NativeSourceClient} from "../native-fs-guard/source-client.js";
import {readAssetSettingsDetail} from "./assets/settings-detail.js";
import {AssetRetentionOwner} from "./assets/retention-owner.js";
import {readNativeWorkspaceRegistration} from "@onepix/persistence";
import {NativeProviderBindingCommitLease} from "./provider/binding-commit-lease.js";
import {createProductEntryTransportFixture} from "./provider/product-entry-transport-fixture.js";
import {NativeExecutionOwnership} from "../../execution-ownership.js";
import {OwnedTaskCoordinator} from "../../owned-task-coordinator.js";
import {createQualityAnalysisReader} from "./composition/quality-analysis-reader.js";
import {createCreatorQualityCommands} from "./task-session/creation-quality-commands.js";
import {createCreationMediaInspectCommand} from "./task-session/creation-media-inspect.js";
import {DesktopPipelineProducedOutput} from "./composition/pipeline-produced-output.js";
import {createCreationArtifactVerifier} from "./task-session/creation-artifact-verifier.js";
import {UtilityDocumentExtraction} from "./document-runtime.js";
import {captureCreationAnalysisProviderSnapshot,originalCreationAnalysisScope} from "./task-session/creation-analysis-authority.js";
import {createUtilityAssetAnalysisTaskServiceFactory,verifyCreationAnalysis} from "./task-session/creation-asset-analysis.js";
import {createCreationProviderAccounting} from "./task-session/creation-provider-accounting.js";
import {createCreationProviderRecovery} from "./task-session/creation-provider-recovery.js";
import { createCreatorSourceCommands, resolveCreationWorkspaceArtifact } from "./task-session/creation-source-adoption.js";
import type { BrowserResearchBridgeClient } from "./agent/browser-research-client.js";
import { resolveCreationResearchArtifact } from "./task-session/creation-research-artifacts.js";
import { createCreatorResearchCommands } from "./task-session/creation-research-commands.js";
import { createSessionSearchCommand } from "./task-session/creation-session-search.js";
import { readConversationPreferences, readResearchSettings } from "../main/conversation-preferences.js";
import { configureAgentRecordLeasePort } from "@onepix/persistence";
import { NativeAgentRecordLeasePort } from "../native-fs-guard/record-client.js";
import { NativeFsGuardResolver } from "../native-fs-guard/resolver.js";
import { materializeCreationPreview } from "./task-session/creation-preview.js";
import { authenticateCreationPreparationOwner } from "./resources/creation-preparation-owner.js";
import {resolvePlanningSeriesAuthoringOwner} from "./series/authoring-owner.js";
import { DesktopSystemKnowledgePreparation } from "./resources/system-knowledge-preparation.js";
import { DesktopSystemStylePreparation } from "./resources/system-style-preparation.js";
import { DesktopPipelineTerminalOwner } from "./composition/pipeline-terminal-owner.js";
import { createCreationComposeCommand,createCreationAnalysisCommand } from "./task-session/creation-live-stage.js";
import { createDesktopCompositionHost } from "./composition/host.js";
import { z } from "zod";
import { createHostWorkspaceCommandDefinitions } from "@onepix/agent-execution";
import type { WorkspaceBridgeClient } from "./agent/workspace-client.js";
import { FileCreationJournalStore } from "@onepix/persistence";
import { DesktopPlanningGuidance } from "./resources/planning-guidance.js";
import { DesktopTaskResourceService } from "./resources/task-selection-service.js";
import { DesktopProducerCheckpointStore } from "./composition/producer-checkpoint-store.js";
import { DesktopCreationCompositionAuthority } from "./media/creation-composition-authority.js";
import { FileProducerCheckpointStore, FileSeriesRunStore, FileCreationAdmissionStore, FileCreationSessionStore } from "@onepix/persistence";
import { createLocalFrameCuts } from "./composition/frame-cuts.js";
import { frameCutInputSchema } from "@onepix/application";
import { createCreationCompositionLocalFactory } from "./composition/pipeline.js";
import { DesktopCreationTaskInitializer } from "./task-session/creation-task-initializer.js";
import { creationCompositionOutputSchema, type CreationCompositionPipelinePort } from "@onepix/pipelines/creation-composition";
import {DesktopCreationPlanEntry} from "./task-session/creation-plan-entry.js";
import {CreationTaskSessionService} from "./task-session/creation-service.js";
import { createCreatorResourceCommands } from "./resources/creator-commands.js";
import { createSettingsResourceOwners } from "./resources/settings-host.js";
import { FileSettingsEffectControl } from "./resources/settings-effect-control.js";
import { createDesktopCreationResourceAccess } from "./resources/creation-access.js";
import {creationModelChangeCheck, DesktopCreationRunnerFactory} from "./task-session/creation-runner-factory.js";
import {createCreationRecoveryChat} from "./task-session/creation-recovery-chat.js";
import { DesktopCreationEntry } from "./task-session/creation-entry.js";
import { createHash, randomBytes } from "node:crypto";
import { lookup as resolveHostname } from "node:dns/promises";
import { appendFileSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  agentPlanBundleSchema,
  agentToolMetadataSchema,
  workspacePathPermissionsSchema, workspaceOperationSchema,
  type AgentSessionV1,
  type AgentToolMetadataV1,
} from "@onepix/agent-contracts";
import {
  createPipelineCommandDefinition,
} from "@onepix/agent-execution";
import {
  AgentPlanningCoordinator,
  canonicalSha256,
  ContextAssembler,
  DeterministicAgentExecutionRequestNormalizer,
  PlanValidator,
} from "@onepix/agent-planning";
import {
  creationOperationOutcomeSchema,
  DefaultTaskCoordinator,
  type JsonValue,
} from "@onepix/application";
import {
  providerRemovalReservationLeaseTimeoutMs,
  utilityEventSchema,
  type ProviderUtilityControl,
} from "@onepix/contracts";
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
  FilePlanningAttachmentStore,
  FileAgentTraceStore,
  FileDocumentStore,
  FileTaskSessionStore,
  FsHistoryRepository,
  FsHistoryDeletion,
  FsProjectOutputIntentStore,
  FsProjectRepository,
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
  ImmutableTemplateCatalog,
  StyleFontLoader,
  createLocalServiceCapability,
} from "@onepix/resources/node";
import { DeterministicTokenRetriever } from "@onepix/retrieval";
import {createUtilityArkAgentPlanAsrTransport} from "./provider/ark-agent-plan-asr.js";
import {createUtilityArkAgentPlanAsrAudioSource} from "./provider/ark-agent-plan-asr-audio.js";
import {
  DynamicSkillCatalog,
  SkillRegistry,
} from "@onepix/skills";
import {
  createOnePixUserDataLayoutFromRoot,
  onePixPathFlavorForPlatform,
} from "../shared/onepix-user-data-layout.js";
import type { ExternalSearchBridgeClient } from "./agent/external-search-client.js";
import { DesktopPlanningResearchPort, planningResearchConnectors, type PlanningResearchScope } from "./agent/planning-research.js";
import { loadCompiledAgentSkills } from "./agent/compiled-skills.js";
import {
  createDesktopAgentPlanningDefaultTemplateResolver,
  createDesktopAgentPlanningTemplateCategoryResolver,
} from "./agent/planning-defaults.js";
import { resolveAgentSpeechVoiceId } from "./agent/speech-voice.js";
import {
  createMediaToolDefinitions,
  ToolRegistry,
  type AnyToolDefinition,
} from "@onepix/tools";
import {
  PreviewService,
  type UtilityRenderBridgeClient,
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
  createUtilityTaskEventPublisher,
  UtilityPipelineExecutionAdapter,
  type UtilityPort,
} from "./runtime.js";
import {
  createUtilityBatchFixturePolicy,
  createUtilityBatchService,
} from "./batch/service.js";
import {
  type ProviderCredentialBridgeClient,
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
import { createCloudTaskService } from "./provider/cloud-tasks.js";
import { createDesktopHistoryService } from "./history/services.js";
import { HistoryExportService } from "./history/export-service.js";
import { HistoryVideoSaveService } from "./history/video-save-service.js";
import { prewarmWindowsMediaLauncher } from "./windows-media-launcher.js";
import {
  readUtilityAgentFixtureSetting,
  readUtilityBatchFixtureSetting,
  readUtilityFixtureCapabilitySetting,
  readUtilityFailureFixtureSetting,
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
import { DesktopAgentExecutionStartPort } from
  "./agent/execution-start-port.js";
import { AgentBatchExecutionRuntime, classifyAgentBatchAdmissionRecovery } from
  "./agent/batch-execution-runtime.js";
import { createAgentRuntimeFactory, planningModelCallReservation } from "./agent/runtime-factory.js";
import { createE2eAgentRuntime } from "./agent/e2e-fixture-runtime.js";
import { WorkspacePublicationOwnerResolver } from "./task-session/workspace-publication-owner.js";
import { createTaskOutputCompletion, ProjectOutputPublisher } from "./project-output-publisher.js";
import {
  AgentTaskResourceUsageRecorder,
  TaskResourceUsageRecorder,
  createTaskResourceUsageProviderHost,
} from "./task-resource-usage.js";
import { NativeFsGuardClient } from "../native-fs-guard/client.js";
import { nativeFsGuardTarget } from "../native-fs-guard/startup.js";

export interface NodeCreationHostOptions {
  installation:{onePixRoot:string;resourcesRoot:string;nativeFsGuardResourcesRoot:string;repositoryRoot:string;documentRuntimeRoot:string;executionMode:import("../utility-execution-mode.js").UtilityExecutionMode};
  events:Pick<UtilityPort,"postMessage">;
  availableResearch?:boolean | "web";
  startupSignal?:AbortSignal;
  deferPackagedKnowledge?:boolean;
  adapters(context:{layout:ReturnType<typeof createOnePixUserDataLayoutFromRoot>;clock:{now():Date};artifactStore:FsArtifactStore;taskResourceStore:TaskResourceStore;bundleLoader:CompositeTemplateBundleLoader;providerRemovals:ProviderRemovalReservationBarrier}):Promise<{
    render:Pick<UtilityRenderBridgeClient,"render">;
    credentials:Pick<ProviderCredentialBridgeClient,"resolve"> & {assertSnapshot?(snapshot:import("@onepix/model-ports").ProviderConfigSnapshot):void};
    workspace:Pick<WorkspaceBridgeClient,"describe"|"skillGrant"|"execute"|"lookup"|"sourceRefresh"|"sourceAdmission"> & Partial<Pick<WorkspaceBridgeClient,"assetAdmission"|"assetDirectoryAdmission"|"fileReference">>;
    browser:Pick<BrowserResearchBridgeClient,"open"|"read"|"find"|"follow"|"close"|"creator">;
    search:Pick<ExternalSearchBridgeClient,"search"|"searchAdmitted"|"available">;
  }>;
}
/** The one Node assembly shared by Desktop Utility and the delivered CLI. */
export async function createNodeCreationHost(options:NodeCreationHostOptions){
 if(!options?.installation||![options.installation.onePixRoot,options.installation.resourcesRoot,options.installation.nativeFsGuardResourcesRoot,options.installation.repositoryRoot,options.installation.documentRuntimeRoot].every(isTrustedAbsoluteRoot)||typeof options.adapters!=="function"||typeof options.events?.postMessage!=="function")throw Error("node_host_installation_required");
 options.startupSignal?.throwIfAborted();
 const {onePixRoot}=options.installation;
 let taskSessionServiceRef: CreationTaskSessionService | undefined;
 const utilityPort: Pick<UtilityPort,"postMessage"> = {postMessage(event) {
  options.events.postMessage(event);
  if (event.type === "batch.event" || event.type === "batch.failed") {
   void taskSessionServiceRef?.observeBatchActivity(event.activity).catch(() => {
    // A view refresh cannot replace or suppress the original runtime event.
   });
  }
 }};
const layout = createOnePixUserDataLayoutFromRoot(
  onePixRoot,
  onePixPathFlavorForPlatform(process.platform),
);
const {resourcesRoot,nativeFsGuardResourcesRoot,executionMode,repositoryRoot}=options.installation;
const isPackaged=executionMode==="packaged";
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
configureAgentRecordLeasePort(new NativeAgentRecordLeasePort(new NativeFsGuardResolver({
  executionMode, platform: process.platform, resourcesRoot: nativeFsGuardResourcesRoot,
  target: nativeFsGuardTarget(process.platform, process.arch),
})));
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
const assetPublications = new FileAssetPublicationStore(agentRoot);
const assetReferences = new FileAssetReferenceStore(agentRoot);
const assetSource = new NativeSourceClient(new NativeFsGuardResolver({
  executionMode, platform: process.platform, resourcesRoot: nativeFsGuardResourcesRoot,
  target: nativeFsGuardTarget(process.platform, process.arch),
}));
const assetStorage = new ManagedAssetStorage({ root: agentRoot, tasksRoot, source: assetSource });
const assetPackages = assetStorage.packages;
const assetCatalog = new FileAssetCatalogStore(agentRoot);
const verifyStagedAsset = assetStorage.verifyStaged.bind(assetStorage);
const assetRetention = new AssetRetentionOwner({canRetireHistoryTask:async task=>{const sessions=new FileTaskSessionStore(agentRoot);let cursor:import("@onepix/domain").TaskSessionId|undefined;do{const page=await sessions.list({limit:100,...(cursor?{cursor}:{})});if(page.items.some(row=>row.run_task_ids.includes(task)))return false;cursor=page.next_cursor;}while(cursor);return true;}, references: assetReferences, publications: assetPublications, closure: assetPackages });
const historyService = createDesktopHistoryService(
  historyRepository,
  new HistoryExportService(tasksRoot, historyRepository),
  new FsHistoryDeletion(tasksRoot, {
    retention: {
      async withHistoryDeletion(taskId, signal, operation) {
        const admission = await creationEntry.originalAdmission(taskId);
        const remove = async (active: AbortSignal) => {
          await seriesEpisodeAdoption.protectOutputDeletion(taskId, active);
          return assetRetention.withHistoryDeletion(taskId, active, operation);
        };
        return admission
          ? executionOwnership.withSession(admission.task_session_id, signal, remove)
          : assetRetention.withHistoryDeletion(taskId, signal, operation);
      },
    },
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
    cloudTasks: {
      list: (taskId, signal) => cloudTasks.list(taskId, signal),
      recover: (input, signal) => cloudTasks.recover(input, signal),
    },
    seriesSupplement: async (taskId, signal) => {
      const root = await creationEntry.originalAdmission(taskId);
      return root ? seriesSupplement.available(root, signal) : false;
    },
  },
);
const projectOutputIntentStore = new FsProjectOutputIntentStore(tasksRoot, clock);
const nativeFsGuardClient = new NativeFsGuardClient({
  executionMode,
  leaseRoot: projectLeaseRoot,
  resourcesRoot: nativeFsGuardResourcesRoot,
  target: nativeFsGuardTarget(process.platform, process.arch),
});
const projectOutputPublisher:ProjectOutputPublisher = new ProjectOutputPublisher({
  globalRootIdentity:async()=>{const registration=await readNativeWorkspaceRegistration(agentRoot);if(!registration||registration.root_path!==layout.workspaceRoot)throw Error("workspace_registration_unavailable");return registration.root_identity;},
  globalWorkspaceRoot: layout.workspaceRoot,
  outputOwner: new WorkspacePublicationOwnerResolver({ root: agentRoot, tasksRoot,series:{resolve:(admission,workspace)=>seriesHost.publicationOwner(admission,workspace)} }),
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

const bundleLoader = new CompositeTemplateBundleLoader(resourcesRoot, renderStylesRoot);
const templateCatalog = new ImmutableTemplateCatalog(resourcesRoot);
const adapters=await options.adapters({layout,clock,artifactStore,taskResourceStore,bundleLoader,providerRemovals});
const {render:renderBridge,credentials:credentialBridge,workspace:creatorWorkspace,browser:browserResearch,search:externalSearch}=adapters;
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
  resolveSourceArtifact:artifact=>artifactManifest.resolve(artifact),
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
const executionOwnership = new NativeExecutionOwnership({ ...options.installation,
  onActivity: active => utilityPort.postMessage({ schema_version: 1, request_id: "execution_activity",
    timestamp: new Date().toISOString(), type: "execution.activity", active }),
});
const publishOwnedOutput = (taskId: import("@onepix/domain").TaskId, signal: AbortSignal, verify: () => Promise<void>) =>
  executionOwnership.withTask(taskId, signal, async active => {
    const revalidate = async () => {
      active.throwIfAborted();
      await verify();
      await executionOwnership.verifyTask(taskId);
      active.throwIfAborted();
    };
    await revalidate();
    await projectOutputPublisher.complete(taskId, revalidate);
  });
const bindingCommitLease = new NativeProviderBindingCommitLease({
  tasksRoot,
  ownership: executionOwnership,
  ...options.installation,
});
const workflowBindings = new WorkflowTaskBindingStore(
  new FsWorkflowTaskBindingPersistence(tasksRoot, bindingCommitLease),
);
const runningHubMaterializer = createRunningHubWorkflowResultMaterializer({
  artifactStore,
  artifactManifest,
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
const fixtureCapabilities = readUtilityFixtureCapabilitySetting(
  executionMode,
  process.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES,
);
const productEntryAssemblyDiagnostic=createProductEntryAssemblyDiagnostic({executionMode,e2eTest:process.env.ONEPIX_E2E_TEST_MODE,enabled:process.env.ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC,admitOnly:process.env.ONEPIX_PRODUCT_ENTRY_ADMIT_ONLY,repositoryRoot,write:value=>appendFileSync(join(layout.cacheRoot,"product-entry-assembly-diagnostic.jsonl"),JSON.stringify(value)+"\n")});
// Completion has its own fixed stream so earlier setup observation cannot consume
// its quota. Both streams remain off outside explicitly enabled development E2E.
const productEntryCompletionDiagnostic=createProductEntryAssemblyDiagnostic({executionMode,e2eTest:process.env.ONEPIX_E2E_TEST_MODE,enabled:process.env.ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC,repositoryRoot,write:value=>appendFileSync(join(layout.cacheRoot,"product-entry-completion-diagnostic.jsonl"),JSON.stringify(value)+"\n")});
const productEntryCheckpointDiagnostic=createProductEntryAssemblyDiagnostic({executionMode,e2eTest:process.env.ONEPIX_E2E_TEST_MODE,enabled:process.env.ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC,repositoryRoot,write:value=>appendFileSync(join(layout.cacheRoot,"product-entry-checkpoint-diagnostic.jsonl"),JSON.stringify(value)+"\n")});
const assemblyStage=<T>(stage:import("./product-entry-assembly-diagnostic.js").ProductEntryAssemblyStage,operation:()=>Promise<T>|T):Promise<T>=>productEntryAssemblyDiagnostic?productEntryAssemblyDiagnostic.run(stage,operation):Promise.resolve().then(operation);
const productEntryTransport = createProductEntryTransportFixture({
  executionMode, e2eTest:process.env.ONEPIX_E2E_TEST_MODE, externalCapabilities:fixtureCapabilities,
  origin:process.env.ONEPIX_PRODUCT_ENTRY_MEDIA_ORIGIN, log:join(layout.cacheRoot,"product-entry-media-transport.jsonl"),
});
const providerEndpointPolicy = new ProviderEndpointPolicy({
  lookup: async (hostname) => {
    if (productEntryTransport && hostname !== "127.0.0.1") return productEntryTransport.lookup(hostname);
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
const directMediaTransportOptions = {
  credentialResolver: credentialBridge,
  endpointPolicy: providerEndpointPolicy,
};
const configuredMediaTransportOptions = productEntryTransport?.transportOptions(directMediaTransportOptions) ?? directMediaTransportOptions;
const directMediaTransport = directMediaBoundary.createTransport(configuredMediaTransportOptions);
const legacyDirectMediaResources = createUtilityDirectMediaResourceResolver({
  grantIssuer: directMediaBoundary.grantIssuer,
  store: createUtilityDirectMediaTaskResourceStoreAdapter(generationMediaStore),
});
const captureUploadMedia: Parameters<typeof createVerifiedMediaUploadResolver>[0] = (reference, signal) =>
  captureTaskUploadMedia(reference, signal, taskResourceStore, artifactStore, artifactManifest);
const directMediaResources = Object.freeze({
  ...legacyDirectMediaResources,
  resolveHappyWan: createVerifiedMediaUploadResolver(captureUploadMedia, directMediaBoundary.grantIssuer),
  resolveVideoUpload: createVerifiedMediaUploadResolver(captureUploadMedia, directMediaBoundary.grantIssuer, "video-upload"),
});
const temporaryVideoHostingEnabled = () => readTemporaryVideoHostingEnabled(layout.configRoot);
const uploadBeaconVideos = directMediaBoundary.createBeaconVideoUpload(configuredMediaTransportOptions, temporaryVideoHostingEnabled);
const directMediaObservations = new UtilityDirectMediaTerminalObservationService({
  artifactStore,
  clock,
  eventJournal,
});
const directMediaBindings = new DefaultDirectMediaTaskBindingStore(
  new FsDirectMediaTaskBindingPersistence(tasksRoot, bindingCommitLease),
  directMediaObservations,
);
const directMediaRecovery = new UtilityDirectMediaRecoveryService({
  bindings: directMediaBindings,
});
const directMedia = createUtilityDirectMediaComposition({
  createTemporaryVideoUpload: profile => (resources, signal) =>
    uploadBeaconVideos(resources.map(resource => resource.grant), profile.limits, profile.endpoint.proxy, signal),
  transcription:{
    transport:createUtilityArkAgentPlanAsrTransport({credentialResolver:credentialBridge}),
    audio_source:createUtilityArkAgentPlanAsrAudioSource({resources:directMediaResources,clock:providerClock,resolveRuntime:resolveFfmpegRuntime,utilityRoot:mediaRoot}),
  },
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
  issueWaveSpeedUploadAuthority: (profile, snapshot) => directMediaBoundary.issueWaveSpeedUploadAuthority(profile, snapshot),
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
const providerHost = new UtilityProviderHost({
  temporaryVideoHostingEnabled,
  ...(credentialBridge.assertSnapshot?{verifyCredentialSnapshot:(snapshot:import("@onepix/model-ports").ProviderConfigSnapshot)=>credentialBridge.assertSnapshot!(snapshot)}:{}),
  clock: providerClock,
  createHttpTransport: createProviderHttpTransport,
  credentialResolver: credentialBridge,
  directMedia,
  textImageResources: directMediaResources,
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
          artifactManifest,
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
const localProductionFence=createLocalProductionFence();
const productionRequests=new NativeProductionRequestOwner({artifacts:artifactStore,originalAdmission:taskId=>creationEntry.originalAdmission(taskId)});
const providerRecovery = createCreationProviderRecovery({entry:()=>creationEntry,providers:providerHost,drama:productionRequests,series:{resolve:(...args)=>seriesHost.authority.resolve(...args)}});
const taskResourceUsageProviderHost = createTaskResourceUsageProviderHost({
  accounting:createCreationProviderAccounting({outputHandoff:{run:(owner,dispatch)=>directMediaBindings.withOutputHandoff(owner,dispatch)},revisions:{resolve:(...args)=>voiceRevisions.accounting(...args)},series:{resolve:(admission,signal)=>seriesHost.authority.resolve(admission,signal)},production:productionRequests,localProductionFence,entry:()=>creationEntry,resources:taskResourceStore,recovery:providerRecovery,originalArtifacts:{store:artifactStore,manifest:artifactManifest},
    async observeImageFailure({ task_id, ...attributes }) {
      await eventJournal.append(task_id, {
        kind: "trace",
        event: { schema_version: 1, name: "creation.image.failure", sequence: 0, timestamp: clock.now().toISOString(), attributes },
      });
    },
  }),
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
const providerTaskFixtures = readUtilityProviderTaskFixtureSetting(
  executionMode,
  process.env.ONEPIX_E2E_TEST_MODE,
  fixtureCapabilities,
  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,
);
const metadataFailureFixture = readUtilityFailureFixtureSetting(executionMode, process.env.ONEPIX_E2E_TEST_MODE, fixtureCapabilities, process.env.ONEPIX_METADATA_FAILURE_FIXTURE);
const localTaskFixtures = readUtilityProviderTaskFixtureSetting(executionMode, process.env.ONEPIX_E2E_TEST_MODE, fixtureCapabilities, process.env.ONEPIX_LOCAL_TASK_FIXTURES);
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
let productionPhasePort: import("@onepix/application").ProductionPhasePort | undefined;
let fullPipelineCompositionPort: import("@onepix/pipelines").FullPipelineCompositionPort | undefined;
const standard = createUtilityStandardServices({
  productionPhase:{resolveProduction(input,signal){if(!productionPhasePort?.resolveProduction)throw Error("Production phase host is not initialized");return productionPhasePort.resolveProduction(input,signal);},prepare(input,signal){if(!productionPhasePort)throw Error("Production phase host is not initialized");return productionPhasePort.prepare(input,signal);},reconcile(checkpoint,signal){if(!productionPhasePort)throw Error("Production phase host is not initialized");return productionPhasePort.reconcile(checkpoint,signal);}},
  composition:createDeferredFullPipelineCompositionPort(()=>fullPipelineCompositionPort),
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
  taskStore: metadataFailureFixture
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
  producedOutput:lease=>new DesktopPipelineProducedOutput(creationCompositionHost.fullPipeline.options,lease),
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
  bindCreationInput: bindHappyWanCreationMedia({
    admission: taskId => creationEntry.originalAdmission(taskId), owners: new FileWorkspaceOwnerStore(agentRoot), resources: taskResourceStore,
  }),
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
const inspectAssetImage=createNativeAssetImageInspector({artifacts:artifactStore,runtime:resolveFfmpegRuntime,utilityRoot:mediaRoot});
const inspectAssetMedia = createNativeAssetMediaInspector({artifacts:artifactStore,runtime:resolveFfmpegRuntime,utilityRoot:mediaRoot});
const assetCommandFlows = new NativeAssetCommandFlows({
  root: agentRoot, artifacts: artifactStore, resources: taskResourceStore, packages: assetPackages,
  workspaces: taskWorkspaceStore, clock, verifyStaged: verifyStagedAsset,
  admit: (request, signal) => {
    if (!creatorWorkspace.assetAdmission) throw Error("asset_admission_unavailable");
    return creatorWorkspace.assetAdmission(request, signal);
  },
  inspect: inspectAssetMedia,
});
const manualMaterials = new NativeManualMaterialService({
  recoverPending: (scope,signal,check) => manualMaterialLifecycle.recoverPending(scope,signal,check),
  deletion: (...args) => manualMaterialLifecycle.execute(...args),
  root: agentRoot, store: new FileMaterialManagementStore(agentRoot), artifacts: artifactStore,
  packages: assetPackages, workspaces: taskWorkspaceStore, clock, verifyStaged: verifyStagedAsset,
  inspect: inspectAssetMedia, rootBinding: scope => assetStorage.binding(scope),
});
const manualMaterialCleanup = new NativeMaterialFileCleanup({
  tasksRoot, artifacts: artifactStore, store: manualMaterials.options.store, source: assetSource,
  native: new NativeWorkspaceClient({
    leaseRoot: projectLeaseRoot,
    resolver: new NativeFsGuardResolver({executionMode,platform:process.platform,resourcesRoot:nativeFsGuardResourcesRoot,target:nativeFsGuardTarget(process.platform,process.arch)}),
  }),
});
const manualMaterialLifecycle=new NativeMaterialLifecycle({root:agentRoot,store:manualMaterials.options.store,packages:assetPackages,workspaces:taskWorkspaceStore,rootBinding:scope=>manualMaterials.options.rootBinding(scope),cleanup:manualMaterialCleanup});
const productionCanvas=new ProductionCanvasNormalizer({resolveRuntime:resolveFfmpegRuntime,utilityRoot:mediaRoot});
const productionAssessments=new NativeProductionAssessments({entry:()=>creationEntry});
const seriesHost: NativeSeriesHost=new NativeSeriesHost({audioComposition:()=>creationCompositionHost,episodeSupplementResult:()=>seriesSupplementResult,episodeAdoption:()=>seriesEpisodeAdoption,recovery:()=>seriesRecovery,checkpointRecovery:()=>seriesCheckpointRecovery,publicationRecovery:()=>seriesPublicationRecovery,afterCheckpoint:(checkpoint,signal)=>seriesStageReviews.reconcile(checkpoint,signal),root:agentRoot,entry:()=>creationEntry,artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,projects:projectRepository,packages:assetPackages,intents:projectOutputIntentStore,publisher:projectOutputPublisher,inspectImage:inspectAssetImage,retained:{adopt:(...args)=>retainedScreenplays.adopt(...args)},publish:publishOwnedOutput,acceptance:{assertCurrent:async(root,signal)=>{if(!creationEntry.dependencies.production?.singleAcceptance)throw Error("series_single_episode_acceptance_required");await creationEntry.dependencies.production.singleAcceptance(root,signal);}}});
const seriesRecoverySpeech: NativeSeriesRecoverySpeech = new NativeSeriesRecoverySpeech({
 artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,requests:productionRequests,
 originalAdmission:taskId=>creationEntry.originalAdmission(taskId),
 resolveSource:(source,signal)=>seriesRecovery.speechSource(source,signal),
 resolveTarget:(target,signal,mode)=>seriesRecovery.childSource(target,signal,mode),
});
const seriesRecovery: NativeSeriesRecovery = new NativeSeriesRecovery({
 host:seriesHost,checkpoints:checkpointStore,inspectSpeech:(source,signal)=>seriesRecoverySpeech.inspect(source,signal),
});
const workspaceAssetSources=createNativeWorkspaceAssetSources({root:agentRoot,entry:()=>creationEntry,resources:taskResourceStore,artifacts:artifactStore,inspectImage:inspectAssetImage,series:seriesHost.authority});
const adoptedAssetSources=new NativeAdoptedAssetSources({reuse:{authorizeTask:(...args)=>voiceRevisions.authorizeTask(...args),authorizeReceipt:(...args)=>voiceRevisions.authorizeReceipt(...args)},workspace:workspaceAssetSources,series:seriesHost.sources,root:agentRoot,entry:()=>creationEntry,resources:taskResourceStore,artifacts:artifactStore,inspectImage:inspectAssetImage,manifest:async(version,signal)=>{signal.throwIfAborted();const publication=await assetPublications.findPublication(version),state=await assetPublications.load(publication.operation_id);if(!state?.receipt)throw Error("asset_source_publication_missing");return state.intent.manifest;}});
const preparedAssetPublications = new NativePreparedAssetPublication({
  entry: () => creationEntry, artifacts: artifactStore, resources: taskResourceStore, manifest: artifactManifest,
  sources: adoptedAssetSources, publications: assetPublications, catalog: assetCatalog, workspaces: taskWorkspaceStore,
  clock, packages: assetPackages, verifyStaged: verifyStagedAsset,
  binding: (admission, signal) => assetStorage.binding(
    admission.scope === "project" ? {kind:"project",project_id:admission.project_id!} : {kind:"global"}, signal,
  ),
});
const assetPreparationTaskServices=createUtilityAssetPreparationTaskServiceFactory({sources:adoptedAssetSources,publication:preparedAssetPublications,afterCheckpoint:(checkpoint,signal)=>producerStageReviews.reconcile(checkpoint,signal),styles:{resolve:(admission,style,signal,shot,purpose)=>productionStyles.resolve(admission,style,signal,shot,purpose)},entry:()=>creationEntry,artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,requests:productionRequests,standardTaskServices:standard.taskServices,canvas:productionCanvas,transformer:new AssetImageTransformer({resolveRuntime:resolveFfmpegRuntime,utilityRoot:mediaRoot})});
const retainedScreenplays=new NativeRetainedScreenplayReader({reuse:{authorizeTask:(...args)=>voiceRevisions.authorizeTask(...args)},series:seriesHost.sources,root:agentRoot,entry:()=>creationEntry,resources:taskResourceStore,authority:()=>creationCompositionHost.sourceAuthority});
const dramaGenerationAuthority=new NativeDramaGenerationAuthority({requests:productionRequests,entry:()=>creationEntry,artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,authority:()=>creationCompositionHost.sourceAuthority,revisions:()=>voiceRevisions,series:()=>seriesHost});
const retainedExport = new NativeRetainedExportSuccessor({
 artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,checkpoints:checkpointStore,
 composition:()=>creationCompositionHost,originalAdmission:taskId=>creationEntry.originalAdmission(taskId),
 source:(target,signal,mode)=>seriesRecovery.childSource(target,signal,mode),
 projectPublications:projectOutputIntentStore,
});
const seriesSupplementResult = new NativeSeriesEpisodeSupplementResult({ host: seriesHost });
const seriesEpisodeAdoption = new NativeSeriesEpisodeAdoption({ host: seriesHost, supplement: seriesSupplementResult });
const seriesSupplement: NativeSeriesEpisodeSupplement = new NativeSeriesEpisodeSupplement({
  host: seriesHost, authority: new NativeSeriesEpisodeSupplementAuthority({ host: seriesHost, checkpoints: checkpointStore }),
  result: seriesSupplementResult, providers: providerHost, materials: manualMaterials, artifacts: artifactStore,
  resources: taskResourceStore, manifest: artifactManifest, refreshRoot: async taskId => {
    const terminal = (await eventJournal.read(taskId)).findLast(row => row.kind === "pipeline");
    if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed") throw Error("series_supplement_original_terminal");
    await taskEventPublisher.publish(terminal);
    await taskSessionServiceRef?.observeRunState(taskId);
  },
});
const shortDramaOptions={seriesAudio:seriesHost.sources,seriesVoiceReference:seriesHost.sources,generationMedia:generationMediaStore,supplement:seriesSupplement,retainedExport,dialogueRecovery:seriesRecoverySpeech,readPrimaryOutcome:(...args:Parameters<NativeDramaGenerationAuthority["readPrimaryOutcome"]>)=>dramaGenerationAuthority.readPrimaryOutcome(...args),authenticateGeneration:(...args:Parameters<NativeDramaGenerationAuthority["authenticateGeneration"]>)=>dramaGenerationAuthority.authenticateGeneration(...args),workflowCollections:{store:new FilePipelineSourceStore(agentRoot),context:async(admission:import("@onepix/agent-contracts").CreationAdmissionV2,signal:AbortSignal)=>{const sealed=await readSealedProductionPlan(creationCompositionHost.fullPipeline.options,admission.task_id,signal);return{run:sealed.owner.run,checkpoint:sealed.checkpoint};},submission:(...args:Parameters<NativeDramaGenerationAuthority["workflowSubmission"]>)=>dramaGenerationAuthority.workflowSubmission(...args)},reuse:{recover:(...args:Parameters<NativeVoiceRevisions["recover"]>)=>voiceRevisions.recover(...args),prepare:(...args:Parameters<NativeVoiceRevisions["prepare"]>)=>voiceRevisions.prepare(...args),resolve:(...args:Parameters<NativeVoiceRevisions["resolve"]>)=>voiceRevisions.resolve(...args),verify:(...args:Parameters<NativeVoiceRevisions["verify"]>)=>voiceRevisions.verify(...args)},sources:adoptedAssetSources,retained:retainedScreenplays,publication:preparedAssetPublications,stageReview:{reconcile:(checkpoint:import("@onepix/domain").PipelineCheckpointV1,signal:AbortSignal)=>producerStageReviews.reconcile(checkpoint,signal)},styles:{resolve:(...args:Parameters<NativeProductionStyleOwner["resolve"]>)=>productionStyles.resolve(...args)},entry:()=>creationEntry,artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,requests:productionRequests,standardTaskServices:standard.taskServices,canvas:productionCanvas,transformer:new AssetImageTransformer({resolveRuntime:resolveFfmpegRuntime,utilityRoot:mediaRoot}),composition:()=>creationCompositionHost,audio:new DialogueDrivingAudioProcessor({resolveRuntime:resolveFfmpegRuntime,utilityRoot:mediaRoot})};
const shortDramaTaskServices=createUtilityShortDramaTaskServiceFactory(shortDramaOptions);
const dramaEvidence=new NativeDramaEvidenceReaders(shortDramaOptions);
const seriesCheckpointRecovery = new NativeSeriesEpisodeCheckpointRecovery({
  host: seriesHost, checkpoints: checkpointStore, preparation: dramaEvidence.preparation, runs: new FileSeriesRunStore(agentRoot),
});
const seriesImpact=new NativeSeriesImpactOwner({reader:new NativeSeriesImpactReader({entry:()=>creationEntry,host:seriesHost,drama:dramaEvidence}),entry:()=>creationEntry,authorize:(root,signal)=>seriesHost.authorize(root,signal,"read")});
const wordingRevisions=new NativeWordingRevisions({original:(source,signal)=>voiceRevisions.original(source,signal),root:agentRoot,entry:()=>creationEntry,resources:taskResourceStore,artifacts:artifactStore,evidence:dramaEvidence,series:seriesHost});
const captionRestores=new NativeDialogueCaptionRestores({root:agentRoot,entry:()=>creationEntry,artifacts:artifactStore,evidence:dramaEvidence});
const voiceRevisions=new NativeVoiceRevisions({...shortDramaOptions,root:agentRoot,wording:wordingRevisions,evidence:dramaEvidence,series:seriesHost});
const dramaDelivery=new NativeDramaDeliveryOwner({...shortDramaOptions,originalAdmission:task=>creationEntry.originalAdmission(task)});
const productionWorkView=new NativeProductionWorkView({...shortDramaOptions,adoptions:new FileAssetAdoptionStore(agentRoot),originalAdmission:id=>creationEntry.originalAdmission(id),state:id=>creationEntry.sessions.get(id),readDocument:(id,revision)=>creationEntry.sessions.store.getDocument(id,revision),episodePresentation:(admission,signal)=>seriesHost.episodePresentation(admission,signal),admission:async id=>{const state=await creationEntry.sessions.get(id),operation=state?.operations.findLast(row=>["short-drama","asset-preparation"].includes(row.capability));return operation?creationEntry.admissions.get(operation.id):undefined;}});
const producerStageReviews=new NativeProducerStageReviews({...shortDramaOptions,drama:dramaEvidence});
const seriesStageReviews=new NativeSeriesStageReviews({host:seriesHost,checkpoints:checkpointStore,childPending:(checkpoint,signal)=>checkpoint.completed_stage==="prepare_production"?creationCompositionHost.productionPhase.reconcile(checkpoint,signal):producerStageReviews.reconcile(checkpoint,signal),childResume:(id,state,signal)=>state.pipeline_stage_review?producerStageReviews.verifyResume(id,state,signal):creationCompositionHost.phaseFeedback.verifyResume(id,state,signal)});
const assetDelivery=new NativeAssetDeliveryOwner({verifyPublication:(...args)=>preparedAssetPublications.verifyPublication(...args),artifacts:artifactStore,resources:taskResourceStore,manifest:artifactManifest,originalAdmission:taskId=>creationEntry.originalAdmission(taskId)});
const assetAnalysisTaskServices=createUtilityAssetAnalysisTaskServiceFactory({entry:()=>creationEntry,resources:taskResourceStore,media:standard.media,documents:new UtilityDocumentExtraction(options.installation.documentRuntimeRoot)});
const audioTranscriptionTaskServices =
  createUtilityAudioTranscriptionTaskServiceFactory({
    standardTaskServices: standard.taskServices,
    taskRuns: taskStore,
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
const creationTaskInitializer = new DesktopCreationTaskInitializer({ root: agentRoot, tasksRoot });
// Root's real creation authority assembly installs this port. Absence fails closed in
// the registered local definition; it never turns a composition into provider work.
let creationCompositionHostPort: CreationCompositionPipelinePort | undefined;
const creationCompositionLocal = createCreationCompositionLocalFactory({
  initializer: creationTaskInitializer,
  port: () => creationCompositionHostPort,
});
const frameCuts = createLocalFrameCuts({
  tasks:taskStore, workspaces:taskWorkspaceStore, resources:taskResourceStore, artifacts:artifactStore,
  initializer:creationTaskInitializer, entry:()=>creationEntry, runtime:resolveFfmpegRuntime, utilityRoot:mediaRoot,
});
const producerCheckpointCaptures = new FileProducerCheckpointStore(agentRoot);
const producerCheckpointStore = new DesktopProducerCheckpointStore({
  checkpoints: checkpointStore,
  captures: producerCheckpointCaptures,
  authority: new DesktopCreationCompositionAuthority({
    assetSource:(sessionId,ref,signal)=>resolveCreationAdoptedImage({root:agentRoot,resources:taskResourceStore,artifacts:artifactStore},sessionId,ref,signal),
    resources: taskResourceStore,
    fileSource:(sessionId,ref,signal)=>resolveCreationFileArtifact({root:agentRoot,tasksRoot,sessions:new FileCreationSessionStore(agentRoot),artifacts:artifactStore},sessionId,ref,signal),
    workspaceSource: (sessionId,ref) => resolveCreationWorkspaceArtifact({root:agentRoot,tasksRoot,sessions:new FileCreationSessionStore(agentRoot),artifacts:artifactStore},sessionId,ref),
    researchSource: (sessionId,ref) => resolveCreationResearchArtifact({root:agentRoot,sessions:new FileCreationSessionStore(agentRoot),artifacts:artifactStore},sessionId,ref),
    admissions: new FileCreationAdmissionStore(agentRoot), journal: new FileCreationJournalStore(agentRoot), sessions: new FileCreationSessionStore(agentRoot),
    tasks: taskStore, workspaces: taskWorkspaceStore,
    checkpoints: checkpointStore, producerCheckpoints: producerCheckpointCaptures, artifacts: artifactStore,
  }),
});
const pipelineTerminalOwner = new DesktopPipelineTerminalOwner({ root: agentRoot, tasksRoot, tasks: taskStore, workspaces: taskWorkspaceStore, checkpoints: checkpointStore, artifacts: artifactStore, creationAuthority: producerCheckpointStore.options.authority });
const execution = new UtilityPipelineExecutionAdapter({
  clock,
  createRunner: (observer) => {
    const runner = new PipelineRunner({
      terminalCapture: pipelineTerminalOwner,
      checkpointStore: productEntryCheckpointDiagnostic ? {
        load: taskId => producerCheckpointStore.load(taskId),
        remove: taskId => producerCheckpointStore.remove(taskId),
        save: checkpoint => productEntryCheckpointDiagnostic.run("checkpoint.save", () => producerCheckpointStore.save(checkpoint), { task_id: checkpoint.task_id }),
      } : producerCheckpointStore,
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
  localTasks: {
    create(id, version, input) {
      if (id==="creation.compose" && version==="1.0.0" && frameCutInputSchema.safeParse(input).success) return frameCuts.task;
      const composition = creationCompositionLocal.create(id, version);
      if (composition) {
        if (!productEntryAssemblyDiagnostic) return composition;
        const port=(composition.services as {readonly composition:import("@onepix/pipelines/creation-composition").CreationCompositionPipelinePort}).composition;
        return {...composition,services:{...composition.services,composition:{
          admit:(request,signal)=>productEntryAssemblyDiagnostic.run("composition.admit",()=>port.admit(request,signal),{task_id:request.task_id}),
          reconcile:(request,signal)=>productEntryAssemblyDiagnostic.run("composition.reconcile",()=>port.reconcile(request,signal),{task_id:request.task_id}),
          finalize:port.finalize.bind(port),
        } satisfies import("@onepix/pipelines/creation-composition").CreationCompositionPipelinePort}};
      }
      return undefined;
    },
  },
  providerTasks: {
        // Controlled external outputs still use the original retained lease,
        // definition, snapshot pinning and terminal publication authority.
        actionTransferTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureActionTransferTask
          ? {create(lease) {return {...actionTransferTaskServices.create(lease),services:fixtureActionTransferTask.services};}}
          : actionTransferTaskServices,
        audioTranscriptionTaskServices,
        assetAnalysisTaskServices,
        assetPreparationTaskServices,
        shortDramaTaskServices,
        seriesProductionTaskServices:seriesHost.factory,
        assetBasedTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureAssetBasedTask
          ? {create(lease) {return {...assetBasedTaskServices.create(lease),services:fixtureAssetBasedTask.services};}}
          : assetBasedTaskServices,
        digitalHumanTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureDigitalHumanTask
          ? {create(lease) {return {...digitalHumanTaskServices.create(lease),services:fixtureDigitalHumanTask.services};}}
          : digitalHumanTaskServices,
        imageToVideoTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureImageToVideoTask
          ? {create(lease) {return {...imageToVideoTaskServices.create(lease),services:fixtureImageToVideoTask.services};}}
          : imageToVideoTaskServices,
        bindings: {
          completeTask: (taskId) => workflowBindings.completeTask(taskId),
          hasRecoverableTask: createUtilityDirectMediaSnapshotRetention(directMediaBindings),
        },
        providers: taskResourceUsageProviderHost,
        snapshots: providerSnapshotStore,
        standardTaskServices: standard.taskServices,
      },
  registry,
  resourceUsage: taskResourceUsageRecorder,
  services: standard.services,
  taskRuns: taskStore,checkpoints:checkpointStore,
});
const taskEventPublisher = createUtilityTaskEventPublisher(utilityPort, clock);

const coreCoordinator = new DefaultTaskCoordinator({
  initialization: creationTaskInitializer,
  clock,
  completion: createTaskOutputCompletion({
    loadRun: taskId => taskStore.loadRun(taskId),
    currentSignal: () => executionOwnership.currentSignal(),
    verifyTask: taskId => executionOwnership.verifyTask(taskId),
    isStagePreview: (run, signal) => creationCompositionHost.completed.isStagePreviewBeforeCompletion(run, signal),
    publisher: projectOutputPublisher,
  }),
  eventJournal:{read:id=>eventJournal.read(id),async append(id,payload){await executionOwnership.verifyTask(id);return eventJournal.append(id,payload);}},
  execution,
  publisher: {
    async publish(record) {
      const terminal=record.kind==="pipeline"&&["pipeline.completed","pipeline.failed","pipeline.cancelled"].includes(record.event.type);
      await (terminal&&productEntryCompletionDiagnostic?productEntryCompletionDiagnostic.run("completion.owner",()=>executionOwnership.verifyTask(record.task_id),{task_id:record.task_id}):executionOwnership.verifyTask(record.task_id));
      await (terminal&&productEntryCompletionDiagnostic?productEntryCompletionDiagnostic.run("completion.delivery",()=>taskEventPublisher.publish(record),{task_id:record.task_id}):taskEventPublisher.publish(record));
      if(record.kind==="pipeline"&&["pipeline.started","pipeline.resumed","pipeline.awaiting_review"].includes(record.event.type))await taskSessionServiceRef?.observeRunState(record.task_id);
      const outcome = record.kind !== "pipeline"
        ? undefined
        : record.event.type === "pipeline.completed"
        ? "completed" as const
        : record.event.type === "pipeline.failed"
        ? "failed" as const
        : record.event.type === "pipeline.cancelled"
        ? "cancelled" as const
        : undefined;
      if (record.kind === "pipeline" && record.event.type === "pipeline.completed" && creationCompositionOutputSchema.safeParse(record.event.output).success) {
        // The original run and compact completion event are now durable.
        await producerCheckpointStore.remove(record.task_id).catch(() => {});
      }
      if (outcome !== undefined) {
        await (productEntryCompletionDiagnostic?productEntryCompletionDiagnostic.run("completion.observe",()=>taskSessionServiceRef?.observeRunOutcome(record.task_id,outcome),{task_id:record.task_id}):taskSessionServiceRef?.observeRunOutcome(record.task_id,outcome));
      }
    },
  },
  taskStore: {
    listInterrupted:()=>taskStore.listInterrupted(),loadMetadata:id=>taskStore.loadMetadata(id),loadRun:id=>taskStore.loadRun(id),loadStoryboard:id=>taskStore.loadStoryboard(id),
    async saveMetadata(id,value){await executionOwnership.verifyTask(id);await taskStore.saveMetadata(id,value);},
    async saveRun(value){await executionOwnership.verifyTask(value.task_id);await taskStore.saveRun(value);},
    async saveStoryboard(id,value){await executionOwnership.verifyTask(id);await taskStore.saveStoryboard(id,value);},
    async saveConfigSnapshot(id,value){await executionOwnership.verifyTask(id);await taskStore.saveConfigSnapshot(id,value);},
    async markUnfinishedInterrupted(){throw Error("global_interruption_unavailable");},
  },
});
const seriesPublicationRecovery: NativeSeriesPublicationRecovery = new NativeSeriesPublicationRecovery({
  entry: () => creationEntry,
  assertReserved: (child, signal) => seriesHost.episodeResume.assertPublicationReservation(child, signal),
  captures: producerCheckpointCaptures,
  artifacts: artifactStore,
  resources: taskResourceStore,
  manifest: artifactManifest,
  composition: () => creationCompositionHost.fullPipeline,
  intents: projectOutputIntentStore,
  publisher: projectOutputPublisher,
  complete: (run, output, verify) => coreCoordinator.completeRetainedPublication(run, output, verify),
});
const coordinator=new OwnedTaskCoordinator({ownership:executionOwnership,coordinator:coreCoordinator,tasks:taskStore,clock});
const taskSessions = new FileTaskSessionStore(agentRoot);
const workspaceAssetAnalysis=new NativeWorkspaceAssetAnalysisSources({root:agentRoot,entry:()=>creationEntry,resources:taskResourceStore,artifacts:artifactStore});
const seriesAssessments=new NativeSeriesAssessments({entry:()=>creationEntry,current:(id,signal)=>seriesHost.currentAssessment(id,signal)});
const creationEntry = new DesktopCreationEntry({
  recoverVideoPublication:(task,session,signal)=>pipelineTerminalOwner.recover(task,session,signal,taskStore,recoveryProbe,coreCoordinator),
  checkpoints: checkpointStore,
  seriesIterationBaselines: new NativeSeriesIterationBaseline({host:seriesHost}),
  withSeriesIteration: (id,signal,run) => taskSessionServiceRef
    ? taskSessionServiceRef.withSeriesIteration(id,signal,run)
    : executionOwnership.withSession(id,signal,run),
  withSeriesEpisodeIteration: (parentId,seriesId,nodeId,signal,run) => {
    if (!taskSessionServiceRef) throw Error("series_episode_iteration_owner_unavailable");
    return taskSessionServiceRef.withSeriesEpisodeIteration(parentId,seriesId,nodeId,signal,run);
  },
  ...(executionMode==="development"?{recordFailure:createBoundedDevelopmentDiagnosticWriter<CreationRuntimeFailureDiagnostic>(join(layout.cacheRoot,"creation-runtime-failures.jsonl"))}:{}),
  fileReferences:{materialize:async(session_id,reference,signal)=>{if(!creatorWorkspace.fileReference)throw Error("file_reference_native_owner_unavailable");return creationFileContextSchema.parse(await creatorWorkspace.fileReference({session_id,reference},signal));}},cancelledResearchLookup:(request,signal)=>browserResearch.creator(request,"lookup",signal),seriesAssessments,seriesRecovery,ownership:executionOwnership,series:{authorizeRead:(root,signal)=>seriesHost.authorize(root,signal,"read"),canReusePriorScripts:(...args)=>seriesHost.canReusePriorScripts(...args),resumeSupplement:(...args)=>seriesSupplement.resume(...args),resumeEpisodes:(...args)=>seriesHost.episodeResume.run(...args),resumeRoot:(...args)=>seriesHost.resumeRoot(...args),prepare:(...args)=>seriesHost.children.prepare(...args),verify:(...args)=>seriesHost.children.verify(...args)},assessments:productionAssessments,production:{singleAcceptance:(root,signal)=>productionAssessments.assertSingleAccepted(root,signal),verifySeries:(...args)=>seriesHost.verify(...args),verifyDrama:(admission,output,signal)=>!("kind" in admission.request)&&shortDramaPipelineInputSchema.parse(admission.request.input).retained_export
  ? retainedExport.verify(admission,output,signal)
  : dramaDelivery.verify(admission,output,signal),verifyAsset:(admission,output,signal)=>assetDelivery.verify(admission,output,signal)},analysis:{source:async(id,artifact,signal)=>await productionWorkView.analysisSource(id,artifact,signal)??workspaceAssetAnalysis.source(id,artifact,signal),verifySource:async(admission,source,signal,mode)=>await workspaceAssetAnalysis.source(admission.task_session_id,source.artifact,signal)?workspaceAssetAnalysis.verify(admission,source,signal,mode):productionWorkView.verifyAnalysisSource(admission,source,signal,mode),verify:(admission,output)=>verifyCreationAnalysis({entry:()=>creationEntry,resources:taskResourceStore},admission,output)},
  analysisSnapshot: async (options) => {
    const lease = providerHost.retainAgentCurrent();
    try {
      return captureCreationAnalysisProviderSnapshot(lease, options);
    } finally {
      lease.release();
    }
  },
  root:agentRoot,sourceTasksRoot:tasksRoot,clock,metadata:taskSessions,workspaces:taskWorkspaceStore,tasks:taskStore,artifacts:artifactStore,events:eventJournal,productionRequests,inputs:{async verify(ref){await taskResourceResolver.resolve(ref,new AbortController().signal);},resolve:(ref,signal)=>taskResourceResolver.resolve(ref,signal),retain:(taskId,value)=>taskResourceStore.putJson(taskId,value)},savedSnapshots:providerSnapshotStore,resources:{specialistMethod:async(access,signal,options)=>readSpecialistMethod(await creationResourceAccess.sources(),access,signal,options),managedDirectory:(task,signal,request)=>creationResourceAccess.managedDirectory(task,signal,request),directory:(scope,signal)=>creationResourceAccess.directory(scope,signal),validateBindings:async(task,from,proposed,signal)=>{await creationFonts.verifyChanged(task.task_session_id,from.style_selection,proposed.style_selection,signal);await creationResourceAccess.validateBindings(task,from,proposed,signal);},get signal(){return creatorResourcePublication.signal;},observe(taskSession,signal,style,document){return creationResourceAccess.observe(taskSession,signal,style,document);},resolve(taskSession,boundary){return creationResourceAccess.resolve(taskSession,boundary);},recheck(taskSession,boundary){return creationResourceAccess.recheck(taskSession,boundary);}},kernel:coordinator,snapshots:execution});
creationEntry.dependencies.finalizedComposition = {
  verify: (parent, output, signal) => creationCompositionHost.completed.verifyStoppedPublication(parent, output, signal),
  replay: checkpoint => creationCompositionLocal.replayFinalized(checkpoint, () => coordinator.resume(checkpoint.task_id)),
};
creationEntry.dependencies.providerRecovery = providerRecovery;
const cloudTasks = createCloudTaskService({
  resources: taskResourceStore,
  entry: creationEntry, providers: providerHost, ownership: executionOwnership,
  bindings: directMediaBindings, observations: directMediaObservations, series: seriesHost.authority,
});
if(fixtureCapabilities)appendFileSync(join(layout.cacheRoot,"product-entry-runtime-bindings.jsonl"),JSON.stringify({
  assembly_diagnostic_fixture:productEntryAssemblyDiagnostic!==undefined,
  composition_admit_only_fixture:productEntryAssemblyDiagnostic!==undefined&&process.env.ONEPIX_PRODUCT_ENTRY_ADMIT_ONLY==="1",
  event:"runtime-bindings",at:clock.now().toISOString(),external_capabilities:fixtureCapabilities,
  metadata_failure_fixture:metadataFailureFixture,local_task_fixtures:localTaskFixtures,provider_task_fixture_flag:providerTaskFixtures,
  provider_tasks_enabled:true,task_store_class:taskStore.constructor.name,
  direct_media_transport_fixture:productEntryTransport!==undefined,controlled_media_origin:process.env.ONEPIX_PRODUCT_ENTRY_MEDIA_ORIGIN??null,public_network_or_tls_proven:false,
  lookup_task_store_is_original:creationEntry.dependencies.tasks===taskStore,lookup_event_store_is_original:creationEntry.dependencies.events===eventJournal,
  pipeline_adapter_class:execution.constructor.name,coordinator_class:coordinator.constructor.name,
  lookup_owner_class:creationEntry.constructor.name,lookup_method:creationEntry.lookup.name,
})+"\n");
const managedAssetDirectory=creatorWorkspace.assetDirectoryAdmission?createManagedAssetDirectory({root:agentRoot,packages:assetPackages,admit:(request,signal)=>creatorWorkspace.assetDirectoryAdmission!(request,signal)}):undefined;
const creationResourceAccess = createDesktopCreationResourceAccess({...(managedAssetDirectory?{assets:managedAssetDirectory}:{}),root:agentRoot,resourcesRoot,metadata:taskSessions,sessions:creationEntry.sessions,now:()=>clock.now().toISOString(),preparation:{
  owner:(task,signal,operation)=>authenticateCreationPreparationOwner(creationEntry,taskSessions,task,signal,operation),
  verify:(trigger,access,signal,check)=>trigger.ref.kind==="style"?systemStylePreparation.verifyCreator(trigger,access,signal,check):systemKnowledgePreparation.verifyCreator(trigger,access,signal,check),
  prepare:(trigger,access,signal,check)=>trigger.ref.kind==="style"?systemStylePreparation.prepareCreator(trigger,access,signal,check):systemKnowledgePreparation.prepareCreator(trigger,access,signal,check),
}});
const creatorResourcePublication = new AbortController();
const resourceStartupSignal = options.startupSignal
  ? AbortSignal.any([options.startupSignal, creatorResourcePublication.signal])
  : creatorResourcePublication.signal;
const [compositionSources, bootstrapCompositionRuntime, defaultBatchTemplateCandidate] = await initializeHostInputs({
  signal: resourceStartupSignal,
  resources: signal => creationResourceAccess.initialize(signal,
    options.deferPackagedKnowledge ? creatorResourcePublication.signal : undefined),
  media: resolveFfmpegRuntime,
  templates: async signal => {
    const template = (await templateCatalog.list(signal)).find(candidate => !candidate.hidden);
    if (!template) throw new Error("Utility Batch template is unavailable");
    return template;
  },
}).catch(async error => {
  creatorResourcePublication.abort(error);
  try { await assetSource.dispose(); }
  finally { providerHost.dispose(); }
  throw error;
});
const creationFonts = new CreationFonts(taskResourceStore, new StyleFontLoader({ packagedRoot: resourcesRoot, files: compositionSources.files }));
const productionStyles=new NativeProductionStyleOwner({originalAdmission:taskId=>creationEntry.originalAdmission(taskId),styles:compositionSources.repositories.style,neutral:async signal=>{signal.throwIfAborted();const ref=(await compositionSources.inventory.headers("style")).find(header=>header.metadata.ref.id==="onepix-neutral.layout"&&header.metadata.ref.scope.kind==="global")?.metadata.ref;if(!ref)throw Error("production_style_neutral_missing");return ref;}});
const systemStylePreparation = new DesktopSystemStylePreparation({
  root: agentRoot, tasksRoot, sources: compositionSources, tasks: taskStore, workspaces: taskWorkspaceStore, checkpoints: checkpointStore,
  resourcesRoot, managedPlaneRoot: renderStylesRoot, artifacts: artifactStore, resources: taskResourceStore, projects: projectRepository,
  runtime: bootstrapCompositionRuntime, utilityRoot: mediaRoot, clock, bridge: renderBridge, ids: { ...standardIds, nextTaskId: () => `task_${randomBytes(13).toString("hex")}` }, creationAuthority: producerCheckpointStore.options.authority,
});
const systemKnowledgePreparation = new DesktopSystemKnowledgePreparation({root:agentRoot,sources:compositionSources,clock});
const creationCompositionHost = createDesktopCompositionHost({temporaryVideoHostingEnabled,revision:{prepare:(...args)=>voiceRevisions.prepare(...args)},
  retainedRateLimit:{events:eventJournal,savedSnapshots:providerSnapshotStore},
  retainedImageConfiguration: createRetainedImageConfigurationReader({snapshots:providerSnapshotStore,tasks:taskStore,providers:providerHost}),
  dramaPreparation:dramaEvidence.preparation,dramaFinal:dramaEvidence.final,
  manualMetadata:taskSessions,localProductionFence,nativeAdmission:()=>creationEntry.recoveryAdmission(),stylePreparation: systemStylePreparation, recipeBundles: bundleLoader,
  root: agentRoot, tasksRoot, utilityRoot: mediaRoot, tasks: taskStore, workspaces: taskWorkspaceStore,
  checkpoints: checkpointStore, admissions: creationEntry.admissions, sessions: creationEntry.sessions.store,
  artifacts: artifactStore, resources: taskResourceStore, runtime: bootstrapCompositionRuntime, runtimeResolver: resolveFfmpegRuntime,
  styles: compositionSources.repositories.style, catalog: compositionSources.catalog, files: compositionSources.files,
  packagedResourcesRoot: resourcesRoot, managedPlaneRoot: renderStylesRoot, bridge: renderBridge, ids: standardIds, clock,
});
creationCompositionHostPort = creationCompositionHost.pipeline;
fullPipelineCompositionPort = creationCompositionHost.fullPipeline;
creationEntry.dependencies.localProductionRecovery=createLocalProductionRecovery({entry:()=>creationEntry,production:creationCompositionHost.fullPipeline,fence:localProductionFence,artifacts:artifactStore});
productionPhasePort = creationCompositionHost.productionPhase;
const seriesWorkView=new NativeSeriesWorkView({host:seriesHost,children:productionWorkView,supplement:seriesSupplementResult,adoption:seriesEpisodeAdoption});
creationEntry.dependencies.productionView={read:async(id,signal)=>(await seriesWorkView.read(id,signal))??productionWorkView.read(id,signal),verifyPreview:async(id,revision,artifact,signal)=>(await seriesWorkView.verifyPreview(id,revision,artifact,signal))||productionWorkView.verifyPreview(id,revision,artifact,signal)};
creationEntry.dependencies.producerStageResume=(id,state,signal)=>state.document.work_kind==="series"?seriesStageReviews.verifyResume(id,state,signal):producerStageReviews.verifyResume(id,state,signal);
creationEntry.dependencies.composition = productEntryCompletionDiagnostic?{verify:(parent,output,signal)=>productEntryCompletionDiagnostic.run("composition.verify",()=>creationCompositionHost.completed.verify(parent,output,signal),{task_id:parent.task_id})}:creationCompositionHost.completed;
creationEntry.dependencies.quality = creationCompositionHost.quality;
 creationCompositionHost.quality.options.readAnalysis=createQualityAnalysisReader(creationEntry);
creationEntry.dependencies.productionPhase = {verifyVoice:(admission,state,input,signal)=>creationCompositionHost.phaseFeedback.verifyVoice(admission,state,input,signal),verify:(admission,state,mode,signal)=>creationCompositionHost.phaseFeedback.verifyProduction(admission,state,mode,signal)};
creationEntry.dependencies.phaseResume = (id,state,signal)=>creationCompositionHost.phaseFeedback.verifyResume(id,state,signal);
creationEntry.dependencies.phaseFeedbackReconcile = (id,signal)=>creationCompositionHost.phaseFeedback.reconcileRejected(id,signal);
creationEntry.dependencies.phasePreview = (id,revision,artifact,signal)=>creationCompositionHost.phaseFeedback.verifyPreview(id,revision,artifact,signal);
creationEntry.dependencies.completedWork = (taskId,signal)=>creationCompositionHost.fullPipeline.readCompletedWork(taskId,signal);
creationEntry.dependencies.compositionPreparation = creationCompositionHost.preparation;
const batchSummaryStore = new FsBatchSummaryStore(batchesRoot);
const batchService = createUtilityBatchService({
  creation: {hasAdmission:async(id)=>Boolean(await creationEntry.originalAdmission(id)),cancel:(id)=>creationEntry.cancel(id),prepare:(ids,snapshot,scope,batchId,budgetContext)=>creationEntry.prepareBatchChildren(ids,snapshot,scope,batchId,budgetContext),start:(id,input,grant)=>creationEntry.startBatchChild(id,input,grant)},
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

const compiledAgentSkills = await loadCompiledAgentSkills(resourcesRoot);
const builtinAgentSkills = compiledAgentSkills.manifests;
const agentToolDefinitions = Object.freeze(createMediaToolDefinitions());
const agentTools = new ToolRegistry(agentToolDefinitions);
const registeredExecutionCommands = Object.freeze([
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
  {id:"asset-preparation",version:"1.0.0"},{id:"short-drama",version:"1.0.0"},{id:"series-production",version:"1.0.0"},
  { id: "action-transfer", version: "1.0.0" },
  {id:"asset.analysis",version:"1.0.0"},
  { id: "audio-transcription", version: "1.0.0" },
  { id: "asset-based", version: "1.0.0" },
  { id: "digital-human", version: "1.0.0" },
  { id: "image-to-video", version: "1.0.0" },
  { id: "standard", version: "1.0.0" },
] as const);
const agentToolMetadata = await createAgentToolMetadata(agentToolDefinitions);
const agentContext = new ContextAssembler({
  activities: agentActivityJournal,
  documents: agentDocuments,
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
  ...(executionMode==="development"?{recordPlanningContextMetrics:createBoundedDevelopmentDiagnosticWriter<AgentPlanningContextMetrics>(join(layout.cacheRoot,"planning-context-metrics.jsonl"))}:{}),
  ...(executionMode==="development"?{recordCreationContextMetrics:createBoundedDevelopmentDiagnosticWriter<CreationContextMetrics>(join(layout.cacheRoot,"creation-context-metrics.jsonl"))}:{}),
  reservePlanningCall:async(agentSessionId,raw)=>{
    const session=await agentSessions.get(agentSessionId),admission=session?.planning_admission,task=admission?.host_selection.task_session_id;
    if(!task)return;
    if(admission?.original_request.kind==="task_session_generate"){
      const attempt=await creationEntry.planning.getAttempt(admission.original_request.generate.idempotency_key);
      if(!attempt||!await creationEntry.planningOriginCurrent(attempt))throw Error("creation_plan_intent_changed");
    }
    const original=(await currentCreationIntent(creationEntry,task))?.grant??await creationEntry.initializations.get(task);
    if(!original)throw Error("creation_planning_budget_owner_missing");
    await creationEntry.reserveModelCall({task_session_id:task,...planningModelCallReservation(agentSessionId,raw)},original);
  },
  executionMode,
  ...(agentFixtureEnabled
    ? {
        fixtureCatalogDrifted: () =>
          process.env.ONEPIX_E2E_AGENT_CATALOG_DRIFT === "1",
        fixtureRuntime: createE2eAgentRuntime(),
        useFixture: true,
      }
    : {}),
  providerHost,
  resourceUsage: agentTaskResourceUsageRecorder,
});
const settingsResourcePublication = new AbortController();
const planningGuidance=new DesktopPlanningGuidance({fileReferences:{resolve:(sessionId,references,signal)=>resolveCreationPlanningFileContexts(creationEntry,sessionId,references,signal),verify:(sessionId,references,signal)=>verifyCreationFileSelection(creationEntry,sessionId,references,signal)},analysisScope:id=>originalCreationAnalysisScope(creationEntry,id),attachments:new FilePlanningAttachmentStore(agentRoot),documents:agentDocuments,sessions:agentSessions,sources:()=>creationResourceAccess.sources(),tasks:taskSessions,projectExists:async id=>Boolean(await projectRepository.get(id)),signal:creatorResourcePublication.signal});
const planningResearchScope:PlanningResearchScope = async task => {
  const original=(await currentCreationIntent(creationEntry,task))?.grant??await creationEntry.initializations.get(task);
  if (!original?.research_authorization) return [];
  let text=original.initial_message??"";
  await creationEntry.journal.visit(task,event=>{if(event.payload.type==="user.message")text=event.payload.text;});
  return planningResearchConnectors(original.research_authorization,await readResearchSettings(layout.configRoot),text);
};
const agentPlanningResearch = new DesktopPlanningResearchPort({
  ...(executionMode === "development" ? { recordFailure: createBoundedPlanningResearchDiagnosticWriter(join(layout.cacheRoot, "planning-research-failures.jsonl")) } : {}),
  browser: browserResearch,
  search: externalSearch,
});
const agentPreparer = new DesktopAgentPlanningPreparer({
  planningResearchScope,
  builtinSkills: builtinAgentSkills,
  sourceGuidance:planningGuidance,
  research: agentPlanningResearch,
  activities: agentActivityJournal,
  context: agentContext,
  pipelines: agentPipelines,
  promptDigest: await canonicalSha256({
    adapter: "onepix-model-port",
    prompt_version: "1.0.0",
    schema_version: 1,
  }),
  resourceUsage: agentTaskResourceUsageRecorder,
  runtime: agentRuntime,
  searchConnectors: externalSearch,
  toolMetadata: agentToolMetadata,
});

const agentWorkspaceBindings = new AgentWorkspaceBindingStore({
  clock: { now: () => clock.now().toISOString() },
  sessions: agentSessions,
  workspaces: taskWorkspaceStore,
});
const agentStart = new DesktopAgentExecutionStartPort({
  batches: {
    start(request, signal) {
      const operation=agentBatchExecution.start(request, signal);
      void operation.completion.catch(()=>undefined).then(async()=>{
        const id=`plan_${createHash("sha256").update(JSON.stringify(request.batch_id)).digest("hex").slice(0,40)}`;
        const admission=await creationEntry.admissions.get(id);
        if(admission)await creationEntry.controller.recover(admission.task_session_id,id);
      }).catch(()=>undefined);
      return operation;
    },
  },
  resourceUsage: agentTaskResourceUsageRecorder,
  tasks: {
    async cancel(taskId) {
      await coordinator.cancel(taskId);
    },
    start(taskId, request, options) {
      return creationEntry.startApprovedKernel(taskId, request, options);
    },
  },
  workspace: agentWorkspaceBindings,
});
const agentValidator = new PlanValidator();
const readNativeTemplateReferences=async()=>{
    const recipes = await new PipelineRecipeOwner(bundleLoader).describe(templateCatalog, new AbortController().signal);
    return recipes.map(recipe => recipe.bundle);
};
const agentNormalizer = new DeterministicAgentExecutionRequestNormalizer({
  seriesAuthoringOwner:agentSessionId=>resolvePlanningSeriesAuthoringOwner({entry:creationEntry,tasks:taskSessions,agents:agentSessions,signal:executionOwnership.currentSignal()??new AbortController().signal},agentSessionId),
  listNativeTemplates:readNativeTemplateReferences,
  resolveDefaultTemplate:
    createDesktopAgentPlanningDefaultTemplateResolver(templateCatalog),
  resolveTemplateCategory:
    createDesktopAgentPlanningTemplateCategoryResolver(templateCatalog),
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
  ...(executionMode === "development" ? { recordValidationFailure: createBoundedPlanningResearchDiagnosticWriter(join(layout.cacheRoot, "planning-validation-failures.jsonl")) } : {}),
  onTransition: (session) => agentServiceRef?.publishTransition(session),
  preparer: agentPreparer,
  research: agentPlanningResearch,
  runtime: agentRuntime.runtime,
  sessions: agentSessions,
  start: {async start(){throw new Error("creation_operation_required");},async retryPending(){throw new Error("creation_operation_required");}},
  trace: agentTraces,
  validation: {
    current: (session) => agentPreparer.current(session),
  },
  validator: agentValidator,
});
const creationPlanEntry = new DesktopCreationPlanEntry({
  entry:creationEntry,sessions:agentSessions,workspace:agentWorkspaceBindings,delegate:agentStart,
  async restore(session,signal){
    await agentWorkspaceBindings.restorePlan(session,planningGuidance,signal);
    agentTaskResourceUsageRecorder.restoreAuthenticatedPlan(session.agent_session_id,session.bundle!.bundle_digest);
  },
  async revalidate(session){return agentPlanBundleSchema.parse(await agentValidator.revalidateBundle(session.bundle!,await agentPreparer.current(session)));},
  batch:{
    async lookup(admission){
      if(admission.source.kind!=="approved_plan"||!("kind"in admission.request))throw new Error("creation_batch_admission_required");
      const summary=await batchSummaryStore.load(admission.task_id);
      if(!summary)return {status:"unknown",provider_receipt:admission.task_id};
      const artifacts=[];
      for(const item of summary.items){
        if(item.task_id===null)continue;
        const expected=`task_${createHash("sha256").update(`${admission.source.bundle.bundle_digest}:child-${item.index}`).digest("hex").slice(0,26)}`;
        if(item.task_id!==expected)throw new Error("creation_batch_child_identity_mismatch");
        if(item.status!=="succeeded")continue;
        const child=await creationEntry.admissions.get(`direct_${createHash("sha256").update(JSON.stringify(item.task_id)).digest("hex").slice(0,40)}`);
        if(!child||child.batch_parent?.operation_id!==admission.operation_id||child.batch_parent.task_id!==admission.task_id||child.batch_parent.bundle_digest!==admission.source.bundle.bundle_digest||child.batch_parent.child_index!==item.index)return {status:"unknown",provider_receipt:admission.task_id};
        const outcome=creationOperationOutcomeSchema.parse(await creationEntry.lookup(child));
        if(outcome.status!=="succeeded")return {status:"unknown",provider_receipt:admission.task_id};
        artifacts.push(...(outcome.artifacts??[]));
      }
      return {status:summary.counts.cancelled||summary.counts.not_started?"cancelled":summary.counts.failed?"failed":"succeeded",provider_receipt:admission.task_id,artifacts};
    },
    async cancel(admission){agentBatchExecution.cancel(admission.task_id);return {status:"running",provider_receipt:admission.task_id};},
  },
});
const agentService = new AgentUtilityService({
  planningResearchScope,
  sourceGuidance:planningGuidance,
  creationApproval: creationPlanEntry,
  activities: agentActivityJournal,
  clock: { now: () => clock.now().toISOString() },
  coordinator: agentCoordinator,
  documents: agentDocuments,
  execution: agentStart,
  nextOwnerToken: () => `agt_owner_${randomBytes(32).toString("hex")}`,
  publish: (event) => utilityPort.postMessage(utilityEventSchema.parse(event)),
  resourceUsage: agentTaskResourceUsageRecorder,
  runtime: agentRuntime,
  sessions: agentSessions,
  workspace: agentWorkspaceBindings,
});
agentServiceRef = agentService;

// Original response evidence may settle after its caller cancels; storage lives with the utility.
creationEntry.controller.dependencies.runners = new DesktopCreationRunnerFactory({
  researchSettings: () => readResearchSettings(layout.configRoot),
  autoReviewEnabled: async () => (await readConversationPreferences(layout.configRoot)).autoReview,
  sessionSearchEnabled: async () => (await readConversationPreferences(layout.configRoot)).sessionSearch,
  materialCatalog: {
    list: scope => assetCatalog.list(scope),
    archived: async version => (await assetReferences.lifecycle(version)).archived,
  },
  ...(executionMode==="development"?{recordFailure:createBoundedDevelopmentDiagnosticWriter<CreationRuntimeFailureDiagnostic>(join(layout.cacheRoot,"creation-runtime-failures.jsonl"))}:{}),
  ...(productEntryAssemblyDiagnostic?{assemblyDiagnostic:productEntryAssemblyDiagnostic}:{}),
  templates: { catalog: templateCatalog, recipes: new PipelineRecipeOwner(bundleLoader) },
  entry: creationEntry, runtime: agentRuntime, skills: agentSkills,phaseFeedback:creationCompositionHost.phaseFeedback,
  async workspaceGrant(id) {
    const raw = await creatorWorkspace.skillGrant(id, new AbortController().signal);
    const parsed = z.object({schema_version:z.literal(1),root_id:z.string().min(1),grant_id:z.string().min(1),revision:z.number().int().nonnegative(),revoked:z.boolean(),output_prefix:z.string().min(1),readable_prefixes:z.array(z.string()),writable_prefixes:z.array(z.string()),protected_prefixes:z.array(z.string()),path_permissions:workspacePathPermissionsSchema.optional(),operations:z.array(workspaceOperationSchema)}).strict().parse(raw);
    const {schema_version:_schema,...grant}=parsed;return grant;
  },
  async catalogChanges(scope, afterRevision) {
    const sources = await creationResourceAccess.sources();
    const result = await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:afterRevision,limit:64});
    if(result.status !== "ok") throw new Error(result.error.code);
    return result.value;
  },
  async commands(state, binding) {
    const searchEnabled = async () => (await readConversationPreferences(layout.configRoot)).sessionSearch;
    const workspace = await assemblyStage("workspace.describe",()=>creatorWorkspace.describe(state.session.task_session_id, new AbortController().signal));
    const workspaceInfo = z.object({ schema_version: z.literal(1), root_id: z.string(), task_id: z.string(), output_prefix: z.string() }).strict().parse(workspace);
    const workspaceCommands = createHostWorkspaceCommandDefinitions({
      async execute(input, context) {
        const owned = await binding.resolve(context, "execute"); await owned.revalidate();
        return creatorWorkspace.execute({ session_id: owned.task_session_id, action_id: owned.action.event_id, command: input }, context.signal);
      },
      async reconcileImport(input, context) {
        const owned = await binding.resolve(context, "lookup");
        return creatorWorkspace.execute({session_id:owned.task_session_id,action_id:owned.action.event_id,command:input,reconcile_import:true},context.signal);
      },
      async lookup(input, context) {
        const owned = await binding.resolve(context, "lookup");
        return creatorWorkspace.lookup({ session_id: owned.task_session_id, action_id: owned.action.event_id, command: input }, context.signal);
      },
    }).map(command => ({ ...command, description: `${command.description} Root ID: ${workspaceInfo.root_id}. Default output directory: ${workspaceInfo.output_prefix}/. Published videos and assets under onepix-output/<task-id>/media/ are read-only to workspace commands.` }));
    const resourceCommands = await assemblyStage("resources.host",async()=>createCreatorResourceCommands({
      binding, sources: await creationResourceAccess.sources(), entry: creationEntry, agentRuntime,
      root: agentRoot, tasksRoot, resourcesRoot, managedPlaneRoot: renderStylesRoot,
      artifacts: artifactStore, resources: taskResourceStore, projects: projectRepository,
      runtime: await assemblyStage("runtime.ffmpeg",resolveFfmpegRuntime), utilityRoot: mediaRoot, clock, bridge: renderBridge,
      workspaceLookup: (request, signal) => creatorWorkspace.lookup(request, signal),
      researchLookup: (request, signal) => browserResearch.creator(request as Parameters<typeof browserResearch.creator>[0], "lookup", signal),
      ids: { ...standardIds, nextTaskId: () => `task_${randomBytes(13).toString("hex")}` },
      publicationSignal: creatorResourcePublication.signal,
    }));
    return [
      createSessionSearchCommand({sessions:taskSessions, journal:creationEntry.journal, enabled:searchEnabled},binding),
      createCreationMediaInspectCommand({binding,quality:creationCompositionHost.quality,media:standard.media}),
      ...createCreationFontCommands(creationFonts, binding),
      createCreationFileReadCommand({entry:creationEntry,binding}),...createCreatorManagedDiscoveryCommands({binding,discover:async(id,request,signal,stage)=>{const task=await taskSessions.get(id);if(!task)throw Error("creation_session_missing");return creationResourceAccess.managedDirectory(task,signal,{query:request.query,limit:request.limit,stage,...(request.kind?{kinds:[request.kind]}:{}),...(request.cursor?{cursor:request.cursor}:{})});}}),...createCreatorProductionCommands({binding,assessments:productionAssessments,impact:seriesImpact,wording:wordingRevisions,captionRestore:captionRestores}),...(creatorWorkspace.assetAdmission?createCreatorAssetCommands({root:agentRoot,flows:assetCommandFlows,binding,bridge:{assetAdmission:creatorWorkspace.assetAdmission.bind(creatorWorkspace)},packages:assetPackages,resources:taskResourceStore,artifacts:artifactStore,inspectImage:inspectAssetImage}):[]),...createCreatorQualityCommands({entry:creationEntry,taskSessionId:state.session.task_session_id,binding,quality:creationCompositionHost.quality,scope:creationCompositionHost.repairScope.resolve.bind(creationCompositionHost.repairScope)}),...createCreatorSourceCommands({entry:creationEntry,taskSessionId:state.session.task_session_id,binding,resources:taskResourceStore,artifacts:artifactStore,sourceRefresh:(request,signal)=>creatorWorkspace.sourceRefresh(request,signal),sourceAdmission:(request,signal)=>creatorWorkspace.sourceAdmission(request,signal)}),...resourceCommands, ...workspaceCommands,...(options.availableResearch===false?[]:createCreatorResearchCommands(binding,browserResearch,options.availableResearch)),createCreationComposeCommand(),createCreationAnalysisCommand(),createPipelineCommandDefinition({async start(){throw new Error("creation_operation_required");}})];
  },
  verifyArtifact: createCreationArtifactVerifier({entry:creationEntry,workspaces:taskWorkspaceStore,artifacts:artifactStore,manifest:artifactManifest,
    workspace:(id,ref)=>resolveCreationWorkspaceArtifact({root:agentRoot,tasksRoot,sessions:creationEntry.sessions.store,artifacts:artifactStore},id,ref),
    research:(id,ref)=>resolveCreationResearchArtifact({root:agentRoot,sessions:creationEntry.sessions.store,artifacts:artifactStore},id,ref),
    retainedAsset:async(id,ref,revision,signal)=>!!await resolveCreationAdoptedImage({root:agentRoot,resources:taskResourceStore,artifacts:artifactStore},id,ref,signal,revision),
    retainedStoryboard:(id,ref,signal)=>creationCompositionHost.fullPipeline.verifyRetainedStoryboardArtifact(id,ref,signal),
  }),
});
const verifyCreationPreviewArtifact=createCreationArtifactVerifier({entry:creationEntry,workspaces:taskWorkspaceStore,artifacts:artifactStore,manifest:artifactManifest,
  workspace:(id,ref)=>resolveCreationWorkspaceArtifact({root:agentRoot,tasksRoot,sessions:creationEntry.sessions.store,artifacts:artifactStore},id,ref),
  research:(id,ref)=>resolveCreationResearchArtifact({root:agentRoot,sessions:creationEntry.sessions.store,artifacts:artifactStore},id,ref),
  retainedAsset:async(id,ref,revision,signal)=>!!await resolveCreationAdoptedImage({root:agentRoot,resources:taskResourceStore,artifacts:artifactStore},id,ref,signal,revision),
  retainedStoryboard:(id,ref,signal)=>creationCompositionHost.fullPipeline.verifyRetainedStoryboardArtifact(id,ref,signal),
});
const taskSessionService = new CreationTaskSessionService({
  planningModelChanged: creationModelChangeCheck(agentRoot, agentRuntime.selection),
  projectExists: async id => Boolean(await projectRepository.get(id)),
  ownership:executionOwnership,
  recoveryChat:createCreationRecoveryChat(creationEntry,agentRuntime),
  readComparisonScreenplay: (session, document, signal) => wordingRevisions.readForComparison(session, document, signal),
  seriesAdoption: seriesEpisodeAdoption,
  entry: creationEntry, clock, metadata: taskSessions,
  nativeTemplates:readNativeTemplateReferences,
  batches: batchSummaryStore,
  async canConditionImage(input, signal) {
    return !!await resolveCreationConditioningImage({
      root: agentRoot, tasksRoot, resources: taskResourceStore, artifacts: artifactStore,
      sessions: creationEntry.sessions.store, journal: creationEntry.journal,
    }, input, signal);
  },
  async adoptedImages(id,revision,signal){return resolveCreationAdoptedImages({root:agentRoot,resources:taskResourceStore,artifacts:artifactStore},id,revision,signal);},
  async preview(id,ref,revision){return materializeCreationPreview({artifacts:artifactStore,clock,async verifyOwner(){
    if(!await creationEntry.dependencies.productionView?.verifyPreview(id,revision??(await creationEntry.sessions.get(id))!.document.revision,ref,new AbortController().signal))await verifyCreationPreviewArtifact(id,ref,revision);
  }},ref);},
  histories: {async delete(taskId,signal){await historyService.deleteTask(taskId,signal);}},
  outputIntents: projectOutputIntentStore,
  planner: {
    async approve(agentSessionId,signal){signal?.throwIfAborted();return assemblyStage("planner.approve",()=>agentService.approveForTask(agentSessionId));},
    async cancel(agentSessionId,signal){signal?.throwIfAborted();return agentService.cancelForTask(agentSessionId);},
    async get(agentSessionId,signal){signal?.throwIfAborted();return agentService.getForTask(agentSessionId);},
    async plan(request,signal,origin){signal?.throwIfAborted();return agentService.planForTask(request,signal,origin);},
    async recoverGenerate(request,signal,origin){signal?.throwIfAborted();return agentService.recoverForGenerate(request,signal,origin);},
    async reject(agentSessionId,_reason,signal){signal?.throwIfAborted();return agentService.rejectForTask(agentSessionId);},
  },
});
taskSessionServiceRef = taskSessionService;
const resolveTaskResourceScope = async (target: TaskResourceTarget): Promise<ResourceScope> => {
  const task = target.kind === "task" ? await taskSessions.get(target.task_session_id) : undefined;
  if (target.kind === "task" && !task) throw Error("task_resource_owner_missing");
  const projectId = target.kind === "workspace" ? target.project_id : task?.project_id;
  return projectId ? { kind: "project", project_id: projectId } : { kind: "global" };
};
const taskResources = new DesktopTaskResourceService({materials:manualMaterials.execute,readAsset:(version,signal,check)=>readAssetSettingsDetail({publications:assetPublications,packages:assetPackages,catalog:assetCatalog,references:assetReferences},version,signal,check),previewCases:systemStylePreparation.previewCases,
 prepareSystem:(trigger,signal,check)=>trigger.action.ref.kind==="style"?systemStylePreparation.prepareSettings(trigger,signal,check):systemKnowledgePreparation.prepareSettings(trigger,signal,check),

 previewResources:taskResourceStore,
 effectControl:new FileSettingsEffectControl(agentRoot),
 settingsOwners:async (sources,context,signal,check)=>createSettingsResourceOwners({
  sources,context,signal,check,control:new FileSettingsEffectControl(agentRoot),
  root:agentRoot,tasksRoot,resourcesRoot,managedPlaneRoot:renderStylesRoot,
  artifacts:artifactStore,resources:taskResourceStore,projects:projectRepository,
  runtime:resolveFfmpegRuntime,utilityRoot:mediaRoot,clock,bridge:renderBridge,
  ids:{...standardIds,nextTaskId:()=>`task_${randomBytes(13).toString("hex")}`},
  agentRuntime,publicationSignal:settingsResourcePublication.signal,
 }),
 sources:()=>creationResourceAccess.sources(),
 emit:event=>utilityPort.postMessage(utilityEventSchema.parse(event)),
 async resolve(target) {
  const scope = await resolveTaskResourceScope(target);
  if (scope.kind === "project" && !await projectRepository.get(scope.project_id)) throw Error("task_resource_project_missing");
  return scope;
 },
 async resolveMaterial(target) {
  const scope = await resolveTaskResourceScope(target);
  if (scope.kind === "project" && !await projectRepository.get(scope.project_id) && !await assetCatalog.hasRecordedScope(scope)) {
    throw Error("scope_denied");
  }
  return scope;
 },
});
return {
  frameCuts:{preflight:frameCuts.preflight,verifySource:frameCuts.verifySource}, cloudTasks, layout, clock, taskStore, artifactStore, taskWorkspaceStore, projectRepository, taskResourceStore,projectOutputIntentStore,
  resolveFfmpegRuntime, templateCatalog, bundleLoader,
  validateDigitalHumanVideo: (lease: ProviderRegistryLease, selection: CapabilitySelection, signal: AbortSignal) =>
    digitalHumanTaskServices.create(lease).services.capabilities.validateVideo(selection, signal),
  settleOwnedWork:async()=>{await executionOwnership.settle();await coordinator.settle();},
  publishOutput:publishOwnedOutput,
  taskSessions, creationEntry, taskSessionService, taskResources, creationCompositionHost, creationResourceAccess,
  agentRuntime, agentSkills, registeredExecutionCommands, providerHost, providerSnapshotStore,
  runtimeOptions:{beginShutdown:()=>taskSessionService.stopAutomaticRecovery(),settleOwnedWork:async()=>{await executionOwnership.settle();await coordinator.settle();},creation:creationEntry,agentBatches:agentBatchExecution,agentService,batchService,coordinator,
    historyService,mediaRecovery,previewService,providerHost:runtimeProviderHost,providerRemovals,providerReferences,taskResources},
  async close(originalDrain?:Promise<PromiseSettledResult<void>[]>) {
    taskSessionService.stopAutomaticRecovery();
    const originalResults=await originalDrain;
    await coordinator.close();
    const executionResult=await Promise.allSettled([executionOwnership.settle()]);
    creatorResourcePublication.abort(new Error("host_shutdown"));
    settingsResourcePublication.abort(new Error("host_shutdown"));
    await compositionSources.settleKnowledge();
    const results=await Promise.allSettled([systemStylePreparation.close(),systemKnowledgePreparation.close(),assetSource.dispose()]);
    const errors=[...originalResults??[],...executionResult,...results].flatMap(row=>row.status==="rejected"?[row.reason]:[]);
    if(errors.length)throw new AggregateError(errors,"node_host_drain_failed");
  },
};

}

async function createAgentToolMetadata(
  definitions: readonly AnyToolDefinition[],
): Promise<readonly AgentToolMetadataV1[]> {
  const descriptions: Readonly<Record<string, string>> = {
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


export function fixtureProviderControl(
  host: ProviderUtilityControl & { dispose?(): void },
): ProviderUtilityControl & { dispose?(): void } {
  const probe = host.probeModelCapabilities;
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
    ...(probe === undefined ? {} : { probeModelCapabilities: probe.bind(host) }),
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
