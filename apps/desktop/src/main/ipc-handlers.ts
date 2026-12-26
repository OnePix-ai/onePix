import { supportsQwenVisionVideo } from "@onepix/domain";
import { captureAttachment } from "./capture-attachment.js";
import { PREPARED_TASK_TTL_MS } from "../shared/prepared-task.js";
import { validateImage } from "@onepix/media/node";
import type { TextExecutionConfigV1 } from "@onepix/model-ports";
import { sanitizeProviderProfileForRenderer } from "./provider-profile-projection.js";
import type { WorkspaceAuthority } from "./workspace-authority.js";
import type { TaskResourceUtilityClient } from "./task-resource-utility-client.js";
import type { SkillArchiveTransfer } from "./skill-archive-transfer.js";
import {
  actionTransferInputSchema,
  assetBasedInputSchema,
  digitalHumanInputSchema,
  imageToVideoInputSchema,
  standardInputSchema,
} from "@onepix/application";
import {
  agentDocumentViewSchema,
  batchActivitySchema,
  historyDetailSchema,
  historyDeleteResultSchema,
  historyExportGrantSchema,
  historyExportResultSchema,
  historyMediaRefSchema,
  taskResourceResultSchema,
  historyUtilityDetailSchema,
  historyVideoSaveGrantSchema,
  historyVideoSaveResultSchema,
  ipcChannels,
  ipcContract,
  projectTaskActivity,
  rendererCapabilityCatalogValueSchema,
  taskResourceUsageSchema,
  taskActivitySchema,
  utilityCommandSchema,
  utilityEventSchema,
  type IpcChannel,
  type IpcRequest,
  type AgentIpcChannel,
  type TaskSessionIpcChannel,
  type AgentDocumentViewV1,
  type AgentSessionViewV1,
  type HistoryDeleteResultV1,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
  type HistoryListQueryV1,
  type HistoryMediaDescriptorV1,
  type HistoryMediaRefV1,
  type HistoryPageV1,
  type HistoryTaskSummaryV1,
  type HistoryUtilityDetailV1,
  type HistoryVideoSaveGrantV1,
  type CloudDownloadRequestV1,
  type CloudDownloadResultV1,
  type HistoryVideoSaveResultV1,
  type SearchConnectorId,
  type SearchConnectorSettingsViewV1,
  type SearchConnectorTestResultV1,
  type ProviderConnectionTestResult,
  type ProviderModelCatalogRefresh,
  type ProviderModelCapabilityProbeResultV1,
  type ProviderUtilityClient,
  type BatchActivityV1,
  type TaskActivity,
  type TaskResourceUsageV1,
  type TemplateSummary,
  type UtilityCommand,
  type UtilityEvent,
  type UpdateStatusV1,
  type WorkflowAvailabilitySummary,
} from "@onepix/contracts";
import {
  onePixErrorCodeSchema,
  playbackRefSchema,
  previewMediaExtensions,
  videoTypeFromPath,
  resourceRefSchema,
  type ArtifactRef,
  type PipelineRequestV1,
  type PlaybackRef,
  type PreviewRef,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";
import {
  actionTransferOutputSchema,
  assetBasedOutputSchema,
  digitalHumanOutputSchema,
  imageToVideoOutputSchema,
  standardOutputSchema,
} from "@onepix/pipelines";
import {
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
  type ProviderTemplate,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  validateTemplateParameters,
  type TemplateParameterSchema,
} from "@onepix/resources";

import {
  resolveTrustedSender,
  type CurrentFrameResolver,
  type TrustedSenderSnapshot,
} from "./sender-policy.js";
import {
  AgentIpcHandlers,
  type AgentIpcHandlerDependencies,
} from "./agent-ipc-handlers.js";
import {
  TaskSessionIpcHandlers,
  type TaskSessionIpcHandlerDependencies,
} from "./task-session-ipc-handlers.js";
import type { ProviderCredentialInput } from "./provider-credential-service.js";
import type {
  ProviderAgentDefaultSetCommand,
  ProviderAgentDefaultSetResult,
  ProviderDefaultSetCommand,
  ProviderDefaultSetResult,
  ProviderGlobalModelSettings,
  ProviderProfileCreateCommand,
  ProviderProfileMutationResult,
  ProviderProfileRemoveCommand,
  ProviderProfileRemovedResult,
  ProviderProfileUpdateCommand,
} from "./provider-profile-mutations.js";
import {
  sanitizeSettingsForRenderer,
} from "../shared/settings-sanitizer.js";
import type { ActivePlaybackAccess } from "./protocols/playback-protocol.js";
import type { ActiveHistoryMediaAccess } from
  "./protocols/history-media-protocol.js";
import { projectRendererCapabilityCatalog } from
  "./provider-capability-catalog.js";
import type {
  ProjectService,
  TaskWorkspaceCreationReceipt,
} from "./project-service.js";

type Dispose = () => void;

export interface IpcSender {
  send(channel: string, value: unknown): void;
}

export interface IpcInvokeEvent {
  readonly sender?: IpcSender;
  readonly senderFrame?: unknown;
}

export type IpcHandler = (event: IpcInvokeEvent, request: unknown) => Promise<unknown>;

export interface IpcMainAdapter {
  /**
   * Atomically exchanges one logical route. Production implements this over one stable
   * ipcMain router and an adapter-owned logical-handler map. A true result is the exact
   * expected-to-replacement swap; false or throw guarantees no logical route mutation.
   */
  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean;
}

export interface SenderLifecycleAdapter {
  isDestroyed(sender: IpcSender): boolean;
  onDestroyed(sender: IpcSender, listener: () => void): Dispose;
  onNavigated(sender: IpcSender, listener: () => void): Dispose;
}

export interface IpcHandlerDependencies {
  openProjectBrowser?(
    sender: IpcSender,
    request: Omit<IpcRequest<typeof ipcChannels.projectFilePreview>, "view">,
    signal: AbortSignal,
  ): Promise<void>;
  copyVideoScreenshot?(png: Buffer): void;
  cliSkill?: Pick<import("./cli-skill-service.js").CliSkillService, "status" | "install" | "download">;
  creationFiles?:Pick<import("../../../../packages/node-engine/src/internal/main/creation-file-references.js").NativeCreationFileReferences,"capture"> & Partial<Pick<import("../../../../packages/node-engine/src/internal/main/creation-file-references.js").NativeCreationFileReferences,"importImage"|"previewImage"|"captureLocal">>;
  materialFiles?:Pick<import("../../../../packages/node-engine/src/internal/main/material-files.js").MaterialFileHost,"execute">;
  cacheService?: {
    clear(): Promise<{
      readonly cleared: boolean;
      readonly removed: { readonly bytes: number; readonly entries: number };
    }>;
    status(): Promise<{ readonly bytes: number; readonly entries: number }>;
  };
  agent: Omit<
    AgentIpcHandlerDependencies,
    "appOrigin" | "frameResolver" | "senderLifecycle"
  >;
  taskSession?: Omit<
    TaskSessionIpcHandlerDependencies,
    "appOrigin" | "frameResolver" | "senderLifecycle"
  >;
  appOrigin: string;
  clock: { now(): Date };
  frameResolver: CurrentFrameResolver;
  ipcMain: IpcMainAdapter;
  projectInformation: {
    openRepository(): Promise<void>;
  };
  historyMediaAccess: {
    authorize(descriptor: HistoryMediaDescriptorV1): Promise<{
      readonly access: ActiveHistoryMediaAccess;
      readonly reference: HistoryMediaRefV1;
    }>;
    revoke(access: ActiveHistoryMediaAccess): void;
    revokeTask(taskId: string): void;
  };
  historyUtility: {
    deleteTask(
      taskId: TaskId,
      signal?: AbortSignal,
    ): Promise<HistoryDeleteResultV1>;
    exportTask(
      grant: HistoryExportGrantV1,
      signal?: AbortSignal,
    ): Promise<HistoryExportResultV1>;
    get(
      taskId: TaskId,
      signal?: AbortSignal,
    ): Promise<HistoryUtilityDetailV1>;
    list(
      query: HistoryListQueryV1,
      signal?: AbortSignal,
    ): Promise<HistoryPageV1>;
    recoverDownload?(input: CloudDownloadRequestV1, signal?: AbortSignal): Promise<CloudDownloadResultV1>;
    saveVideo(
      grant: HistoryVideoSaveGrantV1,
      signal?: AbortSignal,
    ): Promise<HistoryVideoSaveResultV1>;
  };
  taskResources?: Pick<TaskResourceUtilityClient,"invoke">;
  skillArchiveTransfer?: Pick<SkillArchiveTransfer, "import" | "export">;

  resourceUsage: {
    load(
      taskId: TaskId,
      signal?: AbortSignal,
    ): Promise<TaskResourceUsageV1 | undefined>;
  };
  historyExport: {
    select(
      taskId: TaskId,
      signal: AbortSignal,
    ): Promise<{
      readonly destinationPath: string;
      readonly replace: boolean;
    } | undefined>;
  };
  historyDelete: {
    confirm(
      summary: HistoryTaskSummaryV1,
      signal: AbortSignal,
    ): Promise<boolean>;
  };
  historyVideoSave: {
    select(
      taskId: TaskId,
      signal: AbortSignal,
      extension: "mp4" | "mov",
    ): Promise<{
      readonly destinationPath: string;
      readonly replace: boolean;
    } | undefined>;
  };
  nextHistoryExportGrantId(): string;
  nextHistoryVideoSaveGrantId(): string;
  nextRequestId(): string;
  nextTaskId(): string;
  playbackAccess: {
    authorize(
      artifact: ArtifactRef,
      path: string,
      expectedSize: number,
      ownerTaskId: string,
    ): Promise<{
      readonly access: ActivePlaybackAccess;
      readonly playback: PlaybackRef;
    }>;
    revoke(access: ActivePlaybackAccess): void;
  };
  previewAccess: {
    authorize(preview: PreviewRef): Promise<void>;
    revoke(previewId: string): void;
  };
  workspace?: Pick<WorkspaceAuthority, "viewGrant" | "updateGrant">;
  productionManifest?: (request: import("@onepix/contracts").ProductionManifestRequest) => Promise<import("@onepix/contracts").ProductionManifestResult>;
  project: Pick<
    ProjectService,
    | "create"
    | "createTaskWorkspaces"
    | "deleteAgentReferenceIfOwned"
    | "deleteTaskWorkspaces"
    | "list"
    | "listFiles"
    | "openFolder"
    | "pickFolder"
    | "previewFile"
    | "planningFileSource"
    | "referenceFile"
    | "referenceFileForAgentOwned"
    | "relocate"
    | "remove"
    | "rename"
    | "renameTask"
  >;
  providerCatalog: { list(): Promise<unknown> | unknown };
  rendererCapabilityCatalog?: { current(): unknown } | undefined;
  providerTemplateCatalog: {
    list(): Promise<readonly ProviderTemplate[]> | readonly ProviderTemplate[];
  };
  providerConfiguration: {
    attachCredential(
      profileId: ProviderProfileId,
      credentialRef: CredentialRef,
      purpose?: "model-catalog",
    ): Promise<void>;
    create(command: ProviderProfileCreateCommand): Promise<ProviderProfileMutationResult>;
    refreshWorkflows(
      profileId: ProviderProfileId,
    ): Promise<{
      readonly profile_id: ProviderProfileId;
      readonly workflow_availability: WorkflowAvailabilitySummary;
    }>;
    probeModelCapabilities?(
      profileId: ProviderProfileId,
      modelId: string,
      signal: AbortSignal,
      reuseVerified?: boolean,
      executionConfig?: TextExecutionConfigV1,
      verifyVision?: boolean,
    ): Promise<ProviderModelCapabilityProbeResultV1>;
    refreshModels(
      profileId: ProviderProfileId,
    ): Promise<ProviderModelCatalogRefresh>;
    listVoices(
      profileId: ProviderProfileId,
      modelId: string,
    ): Promise<import("@onepix/contracts").ProviderVoiceCatalogResult>;
    refreshVoices(
      profileId: ProviderProfileId,
      modelId: string,
    ): Promise<import("@onepix/contracts").ProviderVoiceCatalogResult>;
    remove(command: ProviderProfileRemoveCommand): Promise<ProviderProfileRemovedResult>;
    setAgentDefault(
      command: ProviderAgentDefaultSetCommand,
    ): Promise<ProviderAgentDefaultSetResult>;
    setDefault(command: ProviderDefaultSetCommand): Promise<ProviderDefaultSetResult>;
    setGlobalModelSettings(
      command: ProviderGlobalModelSettings,
    ): Promise<ProviderGlobalModelSettings>;
    update(command: ProviderProfileUpdateCommand): Promise<ProviderProfileMutationResult>;
  };
  providerCredentials: {
    set(
      profileId: ProviderProfileId,
      providerId: string,
      credential: ProviderCredentialInput,
    ): Promise<CredentialRef>;
  };
  providerSettings: {
    current(): ProviderConfigSnapshot;
    list(): readonly SafeProviderProfileV4[];
  };
  providerUtility: Pick<
    ProviderUtilityClient,
    "listActionTransferCapabilities" | "listConnectionCapabilities" |
    "listImageToVideoCapabilities" |
    "listWorkflowCatalog" | "testConnection"
  >;
  resourceImport: {
    remove(taskId: string): Promise<void>;
    select(
      taskId: string,
      kind: "audio" | "image" | "video",
      signal: AbortSignal,
      purpose?: import("@onepix/domain").VideoSourceImportPurpose,
    ): Promise<{
      readonly displayName: string;
      readonly resource: ResourceRef;
    } | undefined>;
    selectAssets(
      taskId: string,
      signal: AbortSignal,
      purpose?: "qwen-vision",
    ): Promise<readonly {
      readonly displayName: string;
      readonly kind: "image" | "video";
      readonly resource: ResourceRef;
    }[] | undefined>;
    selectImages(
      taskId: string,
      signal: AbortSignal,
    ): Promise<readonly {
      readonly displayName: string;
      readonly resource: ResourceRef;
    }[] | undefined>;
  };
  searchConnectors: {
    get(): Promise<SearchConnectorSettingsViewV1>;
    removeCredential(id: SearchConnectorId): Promise<SearchConnectorSettingsViewV1>;
    setCredential(id: SearchConnectorId, secret: string): Promise<SearchConnectorSettingsViewV1>;
    setEnabled(id: SearchConnectorId, enabled: boolean): Promise<SearchConnectorSettingsViewV1>;
    setPrimary(id: SearchConnectorId): Promise<SearchConnectorSettingsViewV1>;
    test(id: SearchConnectorId): Promise<SearchConnectorTestResultV1>;
  };
  senderLifecycle: SenderLifecycleAdapter;
  voiceInput?: (request: IpcRequest<typeof ipcChannels.voiceInput>)=>Promise<import("@onepix/contracts/settings").VoiceResponse>;
  settingsService: {
    get(): Promise<unknown>;
    update(settings: unknown): Promise<unknown>;
  };
  templateCatalog: {
    list(): Promise<unknown>;
  };
  timer: {
    clearTimeout(handle: unknown): void;
    setTimeout(callback: () => void, delayMs: number): unknown;
  };
  utility: {
    request(command: UtilityCommand): void;
    subscribe(listener: (event: unknown) => void): Dispose;
  };
  utilityHealth: { isReady(): boolean };
  updates: {
    check(): Promise<UpdateStatusV1>;
    dismissReminder(): UpdateStatusV1;
    download(): Promise<UpdateStatusV1>;
    get(): UpdateStatusV1;
    restartAndInstall(): Promise<UpdateStatusV1>;
    subscribe(listener: (status: UpdateStatusV1) => void): Dispose;
  };
}

interface Registration {
  readonly routes: ReadonlyMap<IpcChannel, IpcHandler>;
  closeAndDrainProviderWrites(): Promise<void>;
  debugSnapshot(): {
    activeAgentSubscriptions: number;
    activeBatchSubscriptions: number;
    activeSenders: number;
    activeTaskSubscriptions: number;
  };
  drainProviderWrites(): Promise<void>;
  dispose(): void;
  revokeHistoryTask(taskId: string): void;
  retireAfterReplacement(): void;
}

interface SenderEntry {
  active: boolean;
  readonly batches: Set<string>;
  readonly frame: TrustedSenderSnapshot;
  readonly historyMediaAccesses: Map<string, Set<ActiveHistoryMediaAccess>>;
  readonly historyRequests: Map<AbortController, string | null>;
  readonly resourceRequests: Set<AbortController>;
  stylePreviewEpoch: number;
  readonly pendingBatchEvents: Map<string, unknown[]>;
  pendingPreview: PendingPreview | undefined;
  readonly playbackAccesses: Map<string, ActivePlaybackAccess>;
  readonly projectRequests: Set<AbortController>;
  readonly providerTests: Set<AbortController>;
  readonly preparedTasks: Map<string, PreparedTask>;
  readonly pendingTaskEvents: Map<string, unknown[]>;
  readonly readyBatches: Set<string>;
  readonly readyTasks: Set<string>;
  readonly send: (channel: string, value: unknown) => void;
  readonly sender: IpcSender;
  readonly tasks: Set<string>;
  disposers: Dispose[];
}

interface PreparedTask {
  readonly controller: AbortController;
  readonly expiresAt: number;
  selectionInFlight: boolean;
  readonly resources: Map<string, ResourceRef>;
  timer: unknown;
  readonly taskId: string;
}

interface PendingPreview {
  readonly entry: SenderEntry;
  readonly fingerprint: string;
  readonly reject: (error: IpcFailure) => void;
  readonly requestId: string;
  readonly resolve: (preview: PreviewRef) => void;
  settled: boolean;
  readonly taskId: string;
  terminalSeen: boolean;
}

class IpcFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const providerMutationChannels = new Set<IpcChannel>([
  ipcChannels.providerAgentDefaultSet,
  ipcChannels.providerCreate,
  ipcChannels.providerCredentialSet,
  ipcChannels.providerRemove,
  ipcChannels.providerSetDefault,
  ipcChannels.providerUpdate,
]);
const providerMutationErrorCodes = new Set([
  "PROVIDER_ALIAS_CONFLICT",
  "PROVIDER_ALIAS_EXHAUSTED",
  "PROVIDER_CONFIGURATION_FAILED",
  "PROVIDER_CREDENTIAL_INVALID",
  "PROVIDER_AGENT_DEFAULT_INVALID",
  "PROVIDER_DEFAULT_INVALID",
  "PROVIDER_PROFILE_CREATE_INVALID",
  "PROVIDER_PROFILE_DEFAULT",
  "PROVIDER_PROFILE_NOT_FOUND",
  "PROVIDER_PROFILE_REFERENCED",
  "PROVIDER_PROFILE_REMOVE_INVALID",
  "PROVIDER_PROFILE_UPDATE_INVALID",
]);

function providerMutationFailure(
  channel: IpcChannel,
  error: unknown,
): IpcFailure | undefined {
  if (!providerMutationChannels.has(channel) || error === null || typeof error !== "object") {
    return undefined;
  }
  const code = "code" in error ? error.code : undefined;
  return typeof code === "string" && providerMutationErrorCodes.has(code)
    ? new IpcFailure(code, "Provider mutation rejected")
    : undefined;
}

const registrations = new WeakMap<IpcMainAdapter, HandlerRegistration>();
const pendingCleanup = new WeakMap<IpcMainAdapter, Set<Dispose>>();
const invokeChannels = (Object.keys(ipcContract) as IpcChannel[]).filter(
  (channel) => channel !== ipcChannels.updatesStatus,
);
const MAX_PENDING_BATCH_EVENTS = 64;
const MAX_PENDING_TASK_EVENTS = 64;

function retainCleanup(ipcMain: IpcMainAdapter, action: Dispose): void {
  const actions = pendingCleanup.get(ipcMain) ?? new Set<Dispose>();
  actions.add(action);
  pendingCleanup.set(ipcMain, actions);
}

function retryPendingCleanup(ipcMain: IpcMainAdapter): void {
  const actions = pendingCleanup.get(ipcMain);
  if (actions === undefined) {
    return;
  }
  for (const action of [...actions]) {
    try {
      action();
      actions.delete(action);
    } catch {
      // Ownership remains in the adapter barrier for the next registration attempt.
    }
  }
  if (actions.size === 0) {
    pendingCleanup.delete(ipcMain);
    return;
  }
  throw new Error("IPC cleanup pending");
}

function failure(channel: IpcChannel, code: string, message: string): unknown {
  return ipcContract[channel].response.parse({ error: { code, message }, ok: false });
}

function parseRequest(channel: IpcChannel, request: unknown):
  | { success: true; value: unknown }
  | { success: false } {
  try {
    const parsed = ipcContract[channel].request.safeParse(request);
    return parsed.success ? { success: true, value: parsed.data } : { success: false };
  } catch {
    return { success: false };
  }
}

function successResponse(channel: IpcChannel, value: unknown): unknown {
  try {
    const parsed = ipcContract[channel].response.safeParse({ ok: true, value });
    return parsed.success
      ? parsed.data
      : failure(channel, "DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", "Request failed");
  } catch {
    return failure(channel, "DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", "Request failed");
  }
}

function parseCommand(value: unknown): UtilityCommand {
  try {
    const parsed = utilityCommandSchema.safeParse(value);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // The fixed failure below contains no candidate data or parser diagnostics.
  }
  throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_COMMAND", "Request failed");
}

function sameHistoryMedia(
  descriptor: HistoryMediaDescriptorV1,
  reference: HistoryMediaRefV1,
): boolean {
  return descriptor.digest === reference.digest &&
    descriptor.media_type === reference.media_type &&
    descriptor.purpose === reference.purpose &&
    descriptor.size === reference.size &&
    descriptor.task_id === reference.task_id;
}

function historyIpcFailure(error: unknown): IpcFailure {
  const candidate = error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
  const parsed = onePixErrorCodeSchema.safeParse(candidate);
  const code = parsed.success ? parsed.data : "STORAGE_FAILED";
  const message = code === "INPUT_INVALID"
    ? "Invalid request"
    : code === "CONFIG_MISSING"
    ? "History task is unavailable"
    : code === "TASK_CANCELLED"
    ? "History request cancelled"
    : code === "TASK_INTERRUPTED"
    ? "History service unavailable"
    : "History task data is unavailable";
  return new IpcFailure(code, message);
}

const projectFailureCodes = new Set([
  "PROJECT_CONFLICT",
  "PROJECT_FILE_INVALID_NODE",
  "PROJECT_FILE_SCAN_LIMIT",
  "PROJECT_FILE_UNAVAILABLE",
  "PROJECT_INVALID_SELECTION",
  "PROJECT_NAME_CONFLICT",
  "PROJECT_UNAVAILABLE",
  "TASK_WORKSPACE_UNAVAILABLE",
]);

const projectFailureChannels = new Set<IpcChannel>([
  ipcChannels.batchStart,
  ipcChannels.projectCreate,
  ipcChannels.projectFilesList,
  ipcChannels.materialFiles,
  ipcChannels.projectFolderOpen,
  ipcChannels.projectFilePreview,
  ipcChannels.projectFileReference,
  ipcChannels.projectFileCreationReference,
  ipcChannels.projectAttachmentCapture,
  ipcChannels.projectMessageImageImport,
  ipcChannels.projectMessageImagePreview,
  ipcChannels.projectFileAgentReference,
  ipcChannels.projectList,
  ipcChannels.projectPickFolder,
  ipcChannels.projectRelocate,
  ipcChannels.projectRemove,
  ipcChannels.projectRename,
  ipcChannels.taskRename,
  ipcChannels.taskStart,
]);

function projectIpcFailure(
  channel: IpcChannel,
  error: unknown,
): IpcFailure | undefined {
  if (!projectFailureChannels.has(channel)) return undefined;
  const code = error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
  return typeof code === "string" && projectFailureCodes.has(code)
    ? new IpcFailure(code, "Project operation failed")
    : undefined;
}

class HandlerRegistration implements Registration {
  readonly #agentHandlers: AgentIpcHandlers;
  readonly #taskSessionHandlers: TaskSessionIpcHandlers | undefined;
  readonly #batchActivities = new Map<string, BatchActivityV1>();
  readonly #batchOwners = new Map<string, SenderEntry>();
  readonly #batchQueues = new Map<string, Promise<void>>();
  readonly #deferredCleanup = new Set<Dispose>();
  readonly #dependencies: IpcHandlerDependencies;
  readonly #entries = new Map<IpcSender, SenderEntry>();
  readonly #pendingPreviews = new Map<string, PendingPreview>();
  #providerWriteLane: Promise<void> = Promise.resolve();
  readonly #taskQueues = new Map<string, Promise<void>>();
  readonly #workerInterruptions = new Map<TaskId, string>();
  readonly #terminalTasks = new Map<
    string,
    "cancelled" | "completed" | "failed"
  >();
  readonly #terminalBatches = new Set<string>();
  readonly #unownedBatchActivities = new Map<string, BatchActivityV1>();
  readonly #routes = new Map<IpcChannel, IpcHandler>();
  #templateCatalogPromise: Promise<readonly TemplateSummary[]> | undefined;
  #active = false;
  readonly #ownedRoutes = new Set<IpcChannel>();
  readonly #pendingCleanup = () => {
    this.#releaseOwnedRoutes();
    this.#retryDeferredCleanup();
    if (this.#ownedRoutes.size > 0 || this.#deferredCleanup.size > 0) {
      throw new Error("IPC cleanup pending");
    }
  };
  #updateUnsubscribe: Dispose | undefined;
  #utilityUnsubscribe: Dispose | undefined;
  #utilityReadySeen: boolean;

  constructor(dependencies: IpcHandlerDependencies) {
    this.#dependencies = dependencies;
    this.#agentHandlers = new AgentIpcHandlers({
      ...dependencies.agent,
      appOrigin: dependencies.appOrigin,
      frameResolver: dependencies.frameResolver,
      onExecutionStarted: (sender, frame, session) =>
        this.#claimAgentExecution(sender, frame, session),
      senderLifecycle: dependencies.senderLifecycle,
    });
    this.#taskSessionHandlers = dependencies.taskSession === undefined
      ? undefined
      : new TaskSessionIpcHandlers({
          ...dependencies.taskSession,
          previewAccess: dependencies.previewAccess,
          appOrigin: dependencies.appOrigin,
          frameResolver: dependencies.frameResolver,
          senderLifecycle: dependencies.senderLifecycle,
        });
    try {
      this.#utilityReadySeen = dependencies.utilityHealth.isReady();
    } catch {
      this.#utilityReadySeen = false;
    }
    for (const channel of invokeChannels) {
      const agentRoute = this.#agentHandlers.routes.get(channel as AgentIpcChannel);
      const taskSessionRoute = this.#taskSessionHandlers?.routes.get(
        channel as TaskSessionIpcChannel,
      );
      this.#routes.set(
        channel,
        agentRoute ?? taskSessionRoute ??
          ((event, request) => this.#handle(channel, event, request)),
      );
    }
  }

  get routes(): ReadonlyMap<IpcChannel, IpcHandler> {
    return this.#routes;
  }

  debugSnapshot(): {
    activeAgentSubscriptions: number;
    activeBatchSubscriptions: number;
    activeSenders: number;
    activeTaskSubscriptions: number;
  } {
    let activeBatchSubscriptions = 0;
    let activeTaskSubscriptions = 0;
    for (const entry of this.#entries.values()) {
      if (entry.active) {
        activeBatchSubscriptions += entry.batches.size;
        activeTaskSubscriptions += entry.tasks.size;
      }
    }
    return {
      activeAgentSubscriptions: this.#agentHandlers.activeSubscriptions(),
      activeBatchSubscriptions,
      activeSenders: [...this.#entries.values()].filter((entry) => entry.active).length,
      activeTaskSubscriptions,
    };
  }

  activate(): void {
    this.#active = true;
    this.#agentHandlers.activate();
    this.#taskSessionHandlers?.activate();
    for (const channel of invokeChannels) {
      this.#ownedRoutes.add(channel);
    }
  }

  attachUtilityIngress(): void {
    this.#utilityUnsubscribe = this.#dependencies.utility.subscribe((value) => {
      this.#onUtilityEvent(value);
    });
  }

  attachUpdateIngress(): void {
    this.#updateUnsubscribe = this.#dependencies.updates.subscribe((status) => {
      this.#onUpdateStatus(status);
    });
  }

  async closeAndDrainProviderWrites(): Promise<void> {
    try {
      this.dispose();
    } finally {
      await this.drainProviderWrites();
    }
  }

  dispose(): void {
    this.#deactivate();
    this.#releaseOwnedRoutes();
    if (registrations.get(this.#dependencies.ipcMain) === this) {
      registrations.delete(this.#dependencies.ipcMain);
    }
    this.#retryDeferredCleanup();
    this.#retainPendingCleanup();
  }

  drainProviderWrites(): Promise<void> {
    return this.#providerWriteLane;
  }

  revokeHistoryTask(taskId: string): void {
    for (const entry of this.#entries.values()) {
      for (const [controller, requestTaskId] of entry.historyRequests) {
        if (requestTaskId === taskId && !controller.signal.aborted) {
          controller.abort(new DOMException("History access revoked", "AbortError"));
        }
      }
      const accesses = entry.historyMediaAccesses.get(taskId);
      if (accesses !== undefined) {
        entry.historyMediaAccesses.delete(taskId);
        for (const access of accesses) this.#revokeHistoryMedia(access);
      }
    }
    try {
      this.#dependencies.historyMediaAccess.revokeTask(taskId);
    } catch {
      // Local handles were already revoked; registry cleanup remains best effort.
    }
  }

  retireAfterReplacement(): void {
    this.#ownedRoutes.clear();
    this.#deactivate();
    this.#retryDeferredCleanup();
    this.#retainPendingCleanup();
  }

  #addSubscription(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
    taskId: string,
    ready = true,
  ): void {
    const entry = this.#getOrCreateEntry(sender, frame, send);
    entry.tasks.add(taskId);
    if (ready) {
      this.#activateTaskSubscription(entry, taskId);
    }
  }

  #claimBatch(entry: SenderEntry, batchId: string): void {
    if (
      entry.batches.has(batchId) ||
      this.#batchOwners.has(batchId) ||
      this.#terminalBatches.has(batchId)
    ) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_COMMAND", "Request failed");
    }
    entry.batches.add(batchId);
    this.#batchOwners.set(batchId, entry);
    const pending = this.#unownedBatchActivities.get(batchId);
    if (pending !== undefined) {
      this.#unownedBatchActivities.delete(batchId);
      this.#enqueueBatchEvent(batchId, () =>
        this.#publishBatchActivity(batchId, pending));
    }
  }

  #claimAgentExecution(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    session: AgentSessionViewV1,
  ): void {
    const taskId = session.pipeline_task_id;
    if (session.status !== "started" || taskId === undefined) return;
    const entry = this.#getOrCreateEntry(
      sender,
      frame,
      (channel, value) => sender.send(channel, value),
    );
    const execution = session.plan?.execution;
    if (execution?.kind !== "batch") {
      if (!entry.tasks.has(taskId)) {
        this.#addSubscription(sender, frame, entry.send, taskId, false);
      }
      return;
    }
    if (this.#batchOwners.get(taskId) === entry && entry.batches.has(taskId)) return;
    this.#claimBatch(entry, taskId);
    if (!this.#batchActivities.has(taskId)) {
      this.#batchActivities.set(taskId, batchActivitySchema.parse({
        active_index: null,
        batch_id: taskId,
        completed: 0,
        items: execution.topics.map((_topic, index) => ({ index, status: "pending" })),
        phase: "running",
        schema_version: 1,
        total: execution.topics.length,
      }));
    }
  }

  #getOrCreateEntry(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): SenderEntry {
    if (
      !this.#active ||
      this.#isSenderDestroyed(sender) ||
      !this.#isCurrentFrame(frame)
    ) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
    }

    const current = this.#entries.get(sender);
    if (
      current !== undefined &&
      current.active &&
      current.frame.frameToken === frame.frameToken &&
      current.frame.processId === frame.processId &&
      current.frame.routingId === frame.routingId
    ) {
      return current;
    }
    if (current !== undefined) {
      this.#invalidateEntry(current);
    }

    const entry: SenderEntry = {
      active: true,
      batches: new Set(),
      disposers: [],
      frame,
      historyMediaAccesses: new Map(),
      historyRequests: new Map(),
      resourceRequests: new Set(),
      stylePreviewEpoch: 0,
      pendingBatchEvents: new Map(),
      pendingPreview: undefined,
      pendingTaskEvents: new Map(),
      playbackAccesses: new Map(),
      projectRequests: new Set(),
      providerTests: new Set(),
      preparedTasks: new Map(),
      readyBatches: new Set(),
      readyTasks: new Set(),
      send,
      sender,
      tasks: new Set(),
    };
    const invalidate = () => this.#invalidateEntry(entry);
    try {
      const disposeDestroyed = this.#dependencies.senderLifecycle.onDestroyed(sender, invalidate);
      if (!entry.active) {
        this.#runOrDefer(disposeDestroyed);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
      entry.disposers.push(disposeDestroyed);
      const disposeNavigated = this.#dependencies.senderLifecycle.onNavigated(sender, invalidate);
      if (!entry.active) {
        this.#runOrDefer(disposeNavigated);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
      entry.disposers.push(disposeNavigated);
    } catch (error) {
      const failure =
        error instanceof IpcFailure
          ? error
          : new IpcFailure("DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed");
      this.#invalidateEntry(entry);
      throw failure;
    }
    if (
      !entry.active ||
      !this.#active ||
      this.#isSenderDestroyed(sender) ||
      !this.#isCurrentFrame(frame)
    ) {
      this.#invalidateEntry(entry);
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
    }
    this.#entries.set(sender, entry);
    return entry;
  }

  #activateTaskSubscription(entry: SenderEntry, taskId: string): void {
    entry.readyTasks.add(taskId);
    const pending = entry.pendingTaskEvents.get(taskId) ?? [];
    entry.pendingTaskEvents.delete(taskId);
    for (const eventValue of pending) {
      try {
        entry.send(ipcChannels.taskSubscribe, eventValue);
      } catch {
        this.#invalidateEntry(entry);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
    }
  }

  #activateBatchSubscription(entry: SenderEntry, batchId: string): void {
    const wasReady = entry.readyBatches.has(batchId);
    entry.readyBatches.add(batchId);
    const pending = entry.pendingBatchEvents.get(batchId) ?? [];
    entry.pendingBatchEvents.delete(batchId);
    for (const eventValue of pending) {
      try {
        entry.send(ipcChannels.batchSubscribe, eventValue);
      } catch {
        this.#invalidateEntry(entry);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
    }
    if (wasReady && pending.length === 0) {
      const current = this.#batchActivities.get(batchId);
      if (current !== undefined) this.#deliverBatchActivity(entry, batchId, current);
    }
    if (this.#terminalBatches.has(batchId)) {
      this.#releaseBatchCapture(entry, batchId);
    }
  }

  #commandMetadata() {
    return {
      request_id: this.#dependencies.nextRequestId(),
      schema_version: 1 as const,
      timestamp: this.#dependencies.clock.now().toISOString(),
    };
  }

  #deactivate(): void {
    this.#agentHandlers.dispose();
    this.#taskSessionHandlers?.dispose();
    if (this.#active) {
      this.#active = false;
    }
    for (const entry of [...this.#entries.values()]) {
      this.#invalidateEntry(entry);
    }
    this.#batchActivities.clear();
    this.#batchOwners.clear();
    this.#batchQueues.clear();
    this.#terminalBatches.clear();
    this.#unownedBatchActivities.clear();
    this.#taskQueues.clear();
    this.#workerInterruptions.clear();
    this.#terminalTasks.clear();
    const unsubscribe = this.#utilityUnsubscribe;
    this.#utilityUnsubscribe = undefined;
    if (unsubscribe !== undefined) {
      this.#runOrDefer(unsubscribe);
    }
    const updateUnsubscribe = this.#updateUnsubscribe;
    this.#updateUnsubscribe = undefined;
    if (updateUnsubscribe !== undefined) {
      this.#runOrDefer(updateUnsubscribe);
    }
  }

  async #dispatch(
    channel: IpcChannel,
    request: unknown,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<unknown> {
    switch (channel) {
      case ipcChannels.batchStart: {
        this.#requireUtilityReady();
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const input = (request as IpcRequest<typeof ipcChannels.batchStart>).input;
        const taskSessionId=(request as IpcRequest<typeof ipcChannels.batchStart>).task_session_id;
        const creationAuthorization=(request as IpcRequest<typeof ipcChannels.batchStart>).creation_authorization;
        const workspace = (
          request as IpcRequest<typeof ipcChannels.batchStart>
        ).workspace;
        if(creationAuthorization&&!taskSessionId)throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST","Batch budget owner required");
        if(taskSessionId){const client=this.#dependencies.taskSession?.client;if(!client)throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST","Session ownership unavailable");const session=await client.get({schema_version:1,task_session_id:taskSessionId});this.#requireLiveEntry(entry);if(session.project_id!==workspace.project_id||session.output_policy!==workspace.output_policy)throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST","Session workspace mismatch");}
        const ids = Array.from(
          { length: input.topics.length + 1 },
          () => this.#dependencies.nextTaskId(),
        );
        const [batchId, ...childTaskIds] = ids;
        const command = parseCommand({
          ...this.#commandMetadata(),
          ...(taskSessionId?{task_session_id:taskSessionId}:{}),
          ...(creationAuthorization?{creation_authorization:creationAuthorization}:{}),
          batch_id: batchId,
          child_task_ids: childTaskIds,
          input,
          type: "batch.start",
        });
        if (command.type !== "batch.start") {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_COMMAND", "Request failed");
        }
        this.#requireLiveEntry(entry);
        this.#claimBatch(entry, command.batch_id);
        let workspaceReceipt: TaskWorkspaceCreationReceipt | undefined;
        try {
          this.#batchActivities.set(command.batch_id, batchActivitySchema.parse({
            active_index: null,
            batch_id: command.batch_id,
            completed: 0,
            items: command.input.topics.map((_topic, index) => ({
              index,
              status: "pending",
            })),
            phase: "running",
            schema_version: 1,
            total: command.input.topics.length,
          }));
          workspaceReceipt = await this.#dependencies.project.createTaskWorkspaces(
            [command.batch_id, ...command.child_task_ids],
            workspace,
          );
          this.#requireLiveEntry(entry);
          this.#dependencies.utility.request(command);
        } catch (error) {
          if (workspaceReceipt !== undefined) {
            try {
              await this.#dependencies.project.deleteTaskWorkspaces(workspaceReceipt);
            } catch {}
          }
          this.#releaseBatchCapture(entry, command.batch_id);
          throw error;
        }
        return { batch_id: command.batch_id };
      }
      case ipcChannels.batchCancel: {
        this.#requireUtilityReady();
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const batchId = (request as IpcRequest<typeof ipcChannels.batchCancel>).batch_id;
        if (
          this.#batchOwners.get(batchId) !== entry ||
          !entry.batches.has(batchId) ||
          this.#terminalBatches.has(batchId)
        ) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
        }
        const command = parseCommand({
          ...this.#commandMetadata(),
          batch_id: batchId,
          type: "batch.cancel",
        });
        this.#requireLiveEntry(entry);
        this.#dependencies.utility.request(command);
        return { batch_id: batchId };
      }
      case ipcChannels.batchSubscribe: {
        this.#requireUtilityReady();
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const batchId = (request as IpcRequest<typeof ipcChannels.batchSubscribe>).batch_id;
        if (
          this.#batchOwners.get(batchId) !== entry ||
          !entry.batches.has(batchId)
        ) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
        }
        this.#activateBatchSubscription(entry, batchId);
        return { batch_id: batchId };
      }
      case ipcChannels.appOpenRepository:
        await this.#dependencies.projectInformation.openRepository();
        return {};
      case ipcChannels.appCopyVideoScreenshot: {
        const copy = this.#dependencies.copyVideoScreenshot;
        if (!copy) throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
        const { png_base64 } = request as IpcRequest<typeof ipcChannels.appCopyVideoScreenshot>;
        const bytes = Buffer.from(png_base64, "base64");
        try {
          if (bytes.toString("base64") !== png_base64) throw Error("Invalid PNG encoding");
          validateImage(bytes, "image/png", "correlation_00000000000000000000000000", 4096 * 4096);
        } catch {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
        }
        copy(bytes);
        return {};
      }
      case ipcChannels.cliSkillStatus:
      case ipcChannels.cliSkillInstall:
      case ipcChannels.cliSkillDownload: {
        const cliSkill = this.#dependencies.cliSkill;
        if (cliSkill === undefined) throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
        if (channel === ipcChannels.cliSkillStatus) return cliSkill.status();
        if (channel === ipcChannels.cliSkillDownload) return cliSkill.download();
        return cliSkill.install((request as IpcRequest<typeof ipcChannels.cliSkillInstall>).agent_ids);
      }
      case ipcChannels.healthGet:
        this.#requireUtilityReady();
        return {};
      case ipcChannels.historyList:
        return this.#readHistoryList(
          (request as IpcRequest<typeof ipcChannels.historyList>).query,
          sender,
          frame,
          send,
        );
      case ipcChannels.historyGet:
        return this.#readHistoryDetail(
          (request as IpcRequest<typeof ipcChannels.historyGet>).task_id,
          sender,
          frame,
          send,
        );
      case ipcChannels.taskResourceUsage:
        return this.#readTaskResourceUsage(
          (request as IpcRequest<typeof ipcChannels.taskResourceUsage>).task_id,
          sender,
          frame,
          send,
        );
      case ipcChannels.historyExportTask:
        return this.#exportTask(
          (request as IpcRequest<typeof ipcChannels.historyExportTask>).task_id,
          sender,
          frame,
          send,
        );
      case ipcChannels.historyRecoverDownload: {
        const input = request as CloudDownloadRequestV1;
        return this.#runHistoryRequest(input.task_id, sender, frame, send, async (entry, signal) => {
          const result = await this.#dependencies.historyUtility.recoverDownload?.(input, signal);
          this.#requireLiveEntry(entry);
          if (!result || result.task_id !== input.task_id ||
              ("cloud_task_key" in input && result.cloud_task_key !== input.cloud_task_key)) {
            throw new IpcFailure("STORAGE_FAILED", "Cloud download is unavailable");
          }
          return result;
        });
      }
      case ipcChannels.historySaveVideo:
        return this.#saveVideo(
          (request as IpcRequest<typeof ipcChannels.historySaveVideo>).task_id,
          sender,
          frame,
          send,
        );
      case ipcChannels.historyDeleteTask:
        return this.#deleteTask(
          (request as IpcRequest<typeof ipcChannels.historyDeleteTask>).task_id,
          sender,
          frame,
          send,
        );
      case ipcChannels.taskResourcesSettings:
      case ipcChannels.taskResourcesList:
      case ipcChannels.taskResourcesResolve:
      case ipcChannels.taskResourcesRead:
      case ipcChannels.taskResourcesImport:
        return this.#runResourceRequest(sender,frame,send,async signal=>{
          const client=this.#dependencies.taskResources;if(!client)throw Error("recovery_required");
          if(channel===ipcChannels.taskResourcesSettings){
            const input=request as IpcRequest<typeof ipcChannels.taskResourcesSettings>;
            const previewEntry=input.action.kind==="style_preview_media"?this.#getOrCreateEntry(sender,frame,send):undefined;
            const previewEpoch=previewEntry?++previewEntry.stylePreviewEpoch:undefined;
            const result=await client.invoke({...input,kind:"settings"},signal);
            if(input.action.kind!=="style_preview_media")return result;
            if(result.kind==="settings"&&result.value.kind==="style_preview_unavailable")return result;
            if(result.kind!=="settings"||result.value.kind!=="style_preview_media_descriptor")throw new IpcFailure("STORAGE_FAILED","Style preview is unavailable");
            const entry=previewEntry!;
            if(entry.stylePreviewEpoch!==previewEpoch)throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE","Style preview request was superseded");
            const videoDescriptor=result.value.video,thumbnailDescriptor=result.value.thumbnail;
            if(videoDescriptor.task_id!==thumbnailDescriptor.task_id)throw new IpcFailure("STORAGE_FAILED","Style preview media belongs to another task");
            const accesses:ActiveHistoryMediaAccess[]=[];
            try{
              const video=await this.#dependencies.historyMediaAccess.authorize(videoDescriptor);accesses.push(video.access);this.#requireLiveEntry(entry);if(entry.stylePreviewEpoch!==previewEpoch)throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE","Style preview request was superseded");
              const thumbnail=await this.#dependencies.historyMediaAccess.authorize(thumbnailDescriptor);accesses.push(thumbnail.access);this.#requireLiveEntry(entry);if(entry.stylePreviewEpoch!==previewEpoch)throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE","Style preview request was superseded");
              const projected=taskResourceResultSchema.parse({kind:"settings",value:{kind:"style_preview_media",video:video.reference,thumbnail:thumbnail.reference}});
              const prior=entry.historyMediaAccesses.get(videoDescriptor.task_id);
              if(prior){for(const access of prior)this.#revokeHistoryMedia(access);}
              entry.historyMediaAccesses.set(videoDescriptor.task_id,new Set(accesses));
              return projected;
            }catch(error){for(const access of accesses)this.#revokeHistoryMedia(access);throw error;}
          }
          if(channel===ipcChannels.taskResourcesList){const input=request as IpcRequest<typeof ipcChannels.taskResourcesList>;return client.invoke({...input,kind:"list",resource_kind:input.kind},signal);}
          if(channel===ipcChannels.taskResourcesResolve)return client.invoke({...request as IpcRequest<typeof ipcChannels.taskResourcesResolve>,kind:"resolve"},signal);
          if(channel===ipcChannels.taskResourcesRead)return client.invoke({...request as IpcRequest<typeof ipcChannels.taskResourcesRead>,kind:"read"},signal);
          return client.invoke({...request as IpcRequest<typeof ipcChannels.taskResourcesImport>,kind:"import"},signal);
        });
      case ipcChannels.taskResourcesImportSkill:
        return this.#runResourceRequest(sender, frame, send, async (signal) =>
          this.#dependencies.skillArchiveTransfer?.import(request as IpcRequest<typeof ipcChannels.taskResourcesImportSkill>, signal) ??
            { kind: "error", code: "unavailable" });
      case ipcChannels.taskResourcesExportSkill:
        return this.#runResourceRequest(sender, frame, send, async (signal) =>
          this.#dependencies.skillArchiveTransfer?.export(request as IpcRequest<typeof ipcChannels.taskResourcesExportSkill>, signal) ??
            { kind: "error", code: "unavailable" });
      case ipcChannels.projectPickFolder:
        return await this.#runProjectRequest(sender, frame, send, async () =>
          await this.#dependencies.project.pickFolder() ?? {}
        );
      case ipcChannels.projectCreate: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectCreate
        >;
        return this.#runProjectRequest(sender, frame, send, () =>
          this.#dependencies.project.create(
            projectRequest.selection_id,
            projectRequest.display_name,
          )
        );
      }
      case ipcChannels.projectList:
        return this.#runProjectRequest(sender, frame, send, async () => ({
          projects: await this.#dependencies.project.list(),
        }));
      case ipcChannels.projectRelocate: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectRelocate
        >;
        return this.#runProjectRequest(sender, frame, send, async (signal) =>
          await this.#dependencies.project.relocate(
            projectRequest.project_id,
            projectRequest.expected_revision,
            signal,
          ) ?? {}
        );
      }
      case ipcChannels.projectRemove: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectRemove
        >;
        return this.#runProjectRequest(sender, frame, send, (signal) =>
          this.#dependencies.project.remove(
            projectRequest.project_id,
            projectRequest.expected_revision,
            signal,
          )
        );
      }
      case ipcChannels.projectRename: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectRename
        >;
        return this.#runProjectRequest(sender, frame, send, () =>
          this.#dependencies.project.rename(
            projectRequest.project_id,
            projectRequest.display_name,
            projectRequest.expected_revision,
          )
        );
      }
      case ipcChannels.workspaceGrantGet: {
        const value = request as IpcRequest<typeof ipcChannels.workspaceGrantGet>;
        return this.#runProjectRequest(sender, frame, send, () => {
          if (!this.#dependencies.workspace) throw new Error("workspace_unavailable");
          return this.#dependencies.workspace.viewGrant(value.task_session_id);
        });
      }
      case ipcChannels.workspaceGrantUpdate: {
        const value = request as IpcRequest<typeof ipcChannels.workspaceGrantUpdate>;
        return this.#runProjectRequest(sender, frame, send, () => {
          if (!this.#dependencies.workspace) throw new Error("workspace_unavailable");
          return this.#dependencies.workspace.updateGrant(value.task_session_id, value.expected_revision, value.writable_prefixes, value.revoked, value.source_read_revoked, value.path_permissions);
        });
      }
      case ipcChannels.projectFilesList: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectFilesList
        >;
        return this.#runProjectRequest(sender, frame, send, () =>
          this.#dependencies.project.listFiles(
            projectRequest.scope,
            projectRequest.node_id,
            projectRequest.cursor,
          )
        );
      }
      case ipcChannels.projectFilePreview: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectFilePreview
        >;
        if (projectRequest.view === "browser") {
          return this.#runProjectRequest(sender, frame, send, async signal => {
            const open = this.#dependencies.openProjectBrowser;
            if (!open) throw Error("browser_unavailable");
            const { scope, node_id } = projectRequest;
            await open(sender, { scope, node_id }, signal);
            return { kind: "browser" as const, schema_version: 1 as const };
          });
        }
        return this.#runProjectRequest(sender, frame, send, () =>
          this.#dependencies.project.previewFile(
            projectRequest.scope,
            projectRequest.node_id,
          )
        );
      }
      case ipcChannels.projectFileReference: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectFileReference
        >;
        return this.#referenceProjectFile(
          projectRequest,
          sender,
          frame,
          send,
        );
      }
      case ipcChannels.projectFileCreationReference: {
        return this.#runProjectRequest(sender,frame,send,async signal=>{
          if(!this.#dependencies.creationFiles)throw Error("creation_file_reference_unavailable");
          return this.#dependencies.creationFiles.capture(request as IpcRequest<typeof ipcChannels.projectFileCreationReference>,signal);
        });
      }
      case ipcChannels.projectAttachmentCapture:
        return this.#runProjectRequest(sender, frame, send, async signal => {
          const service = this.#dependencies.creationFiles;
          if (!service?.captureLocal) throw Error("creation_file_reference_unavailable");
          return captureAttachment(request as IpcRequest<typeof ipcChannels.projectAttachmentCapture>, service.captureLocal.bind(service), signal);
        });
      case ipcChannels.projectMessageImageImport:
        return this.#runProjectRequest(sender,frame,send,async signal=>{
          if(!this.#dependencies.creationFiles?.importImage)throw Error("message_image_unavailable");
          return this.#dependencies.creationFiles.importImage(request as IpcRequest<typeof ipcChannels.projectMessageImageImport>,signal);
        });
      case ipcChannels.projectMessageImagePreview:
        return this.#runProjectRequest(sender,frame,send,async signal=>{
          if(!this.#dependencies.creationFiles?.previewImage)throw Error("message_image_unavailable");
          return this.#dependencies.creationFiles.previewImage(request as IpcRequest<typeof ipcChannels.projectMessageImagePreview>,signal);
        });
      case ipcChannels.projectFileAgentReference: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectFileAgentReference
        >;
        return this.#referenceProjectFileForAgent(
          projectRequest,
          sender,
          frame,
          send,
        );
      }
      case ipcChannels.materialFiles: {
        return this.#runProjectRequest(sender,frame,send,async()=>{if(!this.#dependencies.materialFiles)throw Error("material_files_unavailable");return this.#dependencies.materialFiles.execute(request as IpcRequest<typeof ipcChannels.materialFiles>);});
      }
      case ipcChannels.projectFolderOpen: {
        const projectRequest = request as IpcRequest<
          typeof ipcChannels.projectFolderOpen
        >;
        return this.#runProjectRequest(sender, frame, send, async () => {
          await this.#dependencies.project.openFolder(projectRequest.scope);
          return {};
        });
      }
      case ipcChannels.providerCatalog:
        this.#requireActive();
        return { providers: await this.#dependencies.providerCatalog.list() };
      case ipcChannels.providerCapabilityCatalog:
        this.#requireUtilityReady();
        if (this.#dependencies.rendererCapabilityCatalog !== undefined) {
          return rendererCapabilityCatalogValueSchema.parse(
            this.#dependencies.rendererCapabilityCatalog.current(),
          );
        }
        return projectRendererCapabilityCatalog(
          this.#dependencies.providerSettings.current(),
          await this.#dependencies.providerUtility.listWorkflowCatalog(),
        );
      case ipcChannels.providerTemplateList:
        this.#requireActive();
        return {
          templates: await this.#dependencies.providerTemplateCatalog.list(),
        };
      case ipcChannels.providerActionTransferCatalog:
        this.#requireUtilityReady();
        return {
          capabilities: await this.#dependencies.providerUtility
            .listActionTransferCapabilities(),
        };
      case ipcChannels.providerI2vCatalog:
        this.#requireUtilityReady();
        return {
          capabilities: await this.#dependencies.providerUtility
            .listImageToVideoCapabilities(),
        };
      case ipcChannels.providerWorkflowCatalog:
        this.#requireUtilityReady();
        return {
          workflows: await this.#dependencies.providerUtility.listWorkflowCatalog(),
        };
      case ipcChannels.providerCredentialSet:
        return this.#serializeProviderWrite(async () => {
          const entry = this.#getOrCreateEntry(sender, frame, send);
          const providerRequest = request as IpcRequest<
            typeof ipcChannels.providerCredentialSet
          >;
          const current = this.#findProviderProfile(providerRequest.profile_id);
          const credential = credentialForProfile(
            current,
            providerRequest.credential,
            providerRequest.purpose,
          );
          const credentialRef = await this.#dependencies.providerCredentials.set(
            current.profile_id,
            current.provider_id,
            credential,
          );
          this.#requireLiveEntry(entry);
          await this.#dependencies.providerConfiguration.attachCredential(
            current.profile_id,
            credentialRef,
            ...(providerRequest.purpose === undefined ? [] : [providerRequest.purpose]),
          );
          this.#requireLiveEntry(entry);
          return { credential_configured: true };
        });
      case ipcChannels.providerList:
        this.#requireActive();
        const connectionModes = await this.#connectionModes();
        const templates = new Map((await this.#dependencies.providerTemplateCatalog.list())
          .map((template) => [template.template_id, template] as const));
        return {
          global_model_settings: {
            agent_defaults: this.#dependencies.providerSettings.current().agent_defaults,
            defaults: this.#dependencies.providerSettings.current().defaults,
          },
          profiles: this.#dependencies.providerSettings.list().map(
            (profile) => {
              const template = templates.get(profile.template_id);
              if (template === undefined) {
                throw new IpcFailure(
                  "DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE",
                  "Invalid response",
                );
              }
              return sanitizeProviderProfileForRenderer(
                profile,
                template,
                connectionModes.get(profile.profile_id),
              );
            },
          ),
        };
      case ipcChannels.providerGlobalModelSettingsSet:
        return this.#serializeProviderWrite(() =>
          this.#dependencies.providerConfiguration.setGlobalModelSettings(
            request as IpcRequest<typeof ipcChannels.providerGlobalModelSettingsSet>,
          )
        );
      case ipcChannels.providerCreate:
        return this.#serializeProviderWrite(() =>
          this.#dependencies.providerConfiguration.create(
            request as IpcRequest<typeof ipcChannels.providerCreate>,
          )
        );
      case ipcChannels.providerRemove:
        return this.#serializeProviderWrite(() =>
          this.#dependencies.providerConfiguration.remove(
            request as IpcRequest<typeof ipcChannels.providerRemove>,
          )
        );
      case ipcChannels.providerSetDefault:
        return this.#serializeProviderWrite(() =>
          this.#dependencies.providerConfiguration.setDefault(
            request as IpcRequest<typeof ipcChannels.providerSetDefault>,
          )
        );
      case ipcChannels.providerAgentDefaultSet:
        return this.#serializeProviderWrite(() =>
          this.#dependencies.providerConfiguration.setAgentDefault(
            request as IpcRequest<typeof ipcChannels.providerAgentDefaultSet>,
          )
        );
      case ipcChannels.providerTest:
        return this.#testProviderConnection(
          request as IpcRequest<typeof ipcChannels.providerTest>,
          sender,
          frame,
          send,
        );
      case ipcChannels.providerUpdate:
        return this.#serializeProviderWrite(() =>
          this.#dependencies.providerConfiguration.update(
            request as IpcRequest<typeof ipcChannels.providerUpdate>,
          )
        );
      case ipcChannels.providerModelCapabilityProbe:
        return this.#probeProviderModelCapabilities(
          request as IpcRequest<typeof ipcChannels.providerModelCapabilityProbe>,
          sender,
          frame,
          send,
        );
      case ipcChannels.providerModelRefresh:
        return this.#serializeProviderWrite(async () => {
          this.#requireUtilityReady();
          const entry = this.#getOrCreateEntry(sender, frame, send);
          const providerRequest = request as IpcRequest<
            typeof ipcChannels.providerModelRefresh
          >;
          const refreshed = await this.#dependencies.providerConfiguration
            .refreshModels(providerRequest.profile_id);
          this.#requireLiveEntry(entry);
          return refreshed;
        });
      case ipcChannels.providerVoiceList: {
        this.#requireUtilityReady();
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const providerRequest = request as IpcRequest<
          typeof ipcChannels.providerVoiceList
        >;
        const result = await this.#dependencies.providerConfiguration.listVoices(
          providerRequest.profile_id,
          providerRequest.model_id,
        );
        this.#requireLiveEntry(entry);
        return result;
      }
      case ipcChannels.providerVoiceRefresh:
        return this.#serializeProviderWrite(async () => {
          this.#requireUtilityReady();
          const entry = this.#getOrCreateEntry(sender, frame, send);
          const providerRequest = request as IpcRequest<
            typeof ipcChannels.providerVoiceRefresh
          >;
          const result = await this.#dependencies.providerConfiguration.refreshVoices(
            providerRequest.profile_id,
            providerRequest.model_id,
          );
          this.#requireLiveEntry(entry);
          return result;
        });
      case ipcChannels.providerWorkflowRefresh:
        return this.#serializeProviderWrite(async () => {
          this.#requireUtilityReady();
          const entry = this.#getOrCreateEntry(sender, frame, send);
          const providerRequest = request as IpcRequest<
            typeof ipcChannels.providerWorkflowRefresh
          >;
          const refreshed = await this.#dependencies.providerConfiguration
            .refreshWorkflows(providerRequest.profile_id);
          this.#requireLiveEntry(entry);
          return refreshed;
        });
      case ipcChannels.resourceSelect:
        return this.#selectResource(
          request as IpcRequest<typeof ipcChannels.resourceSelect>,
          sender,
          frame,
          send,
        );
      case ipcChannels.resourceSelectAssets:
        return this.#selectAssets(
          request as IpcRequest<typeof ipcChannels.resourceSelectAssets>,
          sender,
          frame,
          send,
        );
      case ipcChannels.resourceSelectImages:
        return this.#selectImages(
          request as IpcRequest<typeof ipcChannels.resourceSelectImages>,
          sender,
          frame,
          send,
        );
      case ipcChannels.searchConnectorGet:
        this.#requireSearchConnectors();
        return this.#dependencies.searchConnectors.get();
      case ipcChannels.searchConnectorRemoveCredential: {
        this.#requireSearchConnectors();
        const connectorRequest = request as IpcRequest<
          typeof ipcChannels.searchConnectorRemoveCredential
        >;
        return this.#dependencies.searchConnectors.removeCredential(
          connectorRequest.connector_id,
        );
      }
      case ipcChannels.searchConnectorSetCredential: {
        this.#requireSearchConnectors();
        const connectorRequest = request as IpcRequest<
          typeof ipcChannels.searchConnectorSetCredential
        >;
        return this.#dependencies.searchConnectors.setCredential(
          connectorRequest.connector_id,
          connectorRequest.secret,
        );
      }
      case ipcChannels.searchConnectorSetEnabled: {
        this.#requireSearchConnectors();
        const connectorRequest = request as IpcRequest<
          typeof ipcChannels.searchConnectorSetEnabled
        >;
        return this.#dependencies.searchConnectors.setEnabled(
          connectorRequest.connector_id,
          connectorRequest.enabled,
        );
      }
      case ipcChannels.searchConnectorSetPrimary: {
        this.#requireSearchConnectors();
        const connectorRequest = request as IpcRequest<
          typeof ipcChannels.searchConnectorSetPrimary
        >;
        return this.#dependencies.searchConnectors.setPrimary(
          connectorRequest.connector_id,
        );
      }
      case ipcChannels.searchConnectorTest: {
        this.#requireSearchConnectors();
        const connectorRequest = request as IpcRequest<
          typeof ipcChannels.searchConnectorTest
        >;
        return this.#dependencies.searchConnectors.test(connectorRequest.connector_id);
      }
      case ipcChannels.voiceInput: {
        this.#requireActive();
        if(!this.#dependencies.voiceInput)return {status:"disabled"};
        return this.#dependencies.voiceInput(request as IpcRequest<typeof ipcChannels.voiceInput>);
      }
      case ipcChannels.settingsGet:
        this.#requireActive();
        return {
          settings: sanitizeSettingsForRenderer(
            await this.#dependencies.settingsService.get(),
          ),
        };
      case ipcChannels.settingsUpdate:
        this.#requireActive();
        return {
          settings: sanitizeSettingsForRenderer(
            await this.#dependencies.settingsService.update(
              (request as { settings: unknown }).settings,
            ),
          ),
        };
      case ipcChannels.storageCacheStatus:
        this.#requireActive();
        if (this.#dependencies.cacheService === undefined) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
        }
        return this.#dependencies.cacheService.status();
      case ipcChannels.storageCacheClear:
        this.#requireActive();
        if (this.#dependencies.cacheService === undefined) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
        }
        return this.#dependencies.cacheService.clear();
      case ipcChannels.productionManifest: {
        this.#requireUtilityReady();
        const service = this.#dependencies.productionManifest;
        if (!service) throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
        const input = request as IpcRequest<typeof ipcChannels.productionManifest>;
        const entry = this.#getOrCreateEntry(sender, frame, send);
        if (input.action !== "episode-status") {
          const prepared = this.#requirePrepared(entry, input.task_id);
          if (prepared.selectionInFlight || prepared.resources.size) {
            throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
          }
          if (input.action === "start") this.#consumePrepared(entry, prepared);
        }
        const result = await service(input);
        this.#requireLiveEntry(entry);
        return result;
      }
      case ipcChannels.taskStart: {
        this.#requireUtilityReady();
        const taskId = (request as IpcRequest<typeof ipcChannels.taskStart>).task_id;
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const prepared = this.#requirePrepared(entry, taskId);
        if (prepared.selectionInFlight) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
        }
        const pipelineRequest = (request as IpcRequest<typeof ipcChannels.taskStart>).input;
        const workspace = (
          request as IpcRequest<typeof ipcChannels.taskStart>
        ).workspace;
        this.#validatePreparedPipelineRequest(prepared, pipelineRequest);
        const taskSessionId = (request as IpcRequest<typeof ipcChannels.taskStart>).task_session_id;
        if (taskSessionId !== undefined) {
          const client = this.#dependencies.taskSession?.client;
          if (client === undefined) throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Session ownership unavailable");
          const session = await client.get({schema_version:1,task_session_id:taskSessionId});
          this.#requireLiveEntry(entry);
          if (session.project_id !== workspace.project_id || session.output_policy !== workspace.output_policy) throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Session workspace mismatch");
        }
        const command = parseCommand({
          ...(taskSessionId === undefined ? {} : { task_session_id: taskSessionId }),
          ...((request as IpcRequest<typeof ipcChannels.taskStart>).creation_authorization === undefined ? {} : { creation_authorization: (request as IpcRequest<typeof ipcChannels.taskStart>).creation_authorization }),
          ...this.#commandMetadata(),
          input: pipelineRequest,
          task_id: taskId,
          type: "task.start",
        });
        this.#requireActive();
        let ownershipConsumed = false;
        let workspaceReceipt: TaskWorkspaceCreationReceipt | undefined;
        try {
          this.#consumePrepared(entry, prepared);
          ownershipConsumed = true;
          this.#addSubscription(sender, frame, send, taskId, false);
          workspaceReceipt = await this.#dependencies.project.createTaskWorkspaces(
            [taskId],
            workspace,
          );
          this.#requireLiveEntry(entry);
          this.#dependencies.utility.request(command);
        } catch (error) {
          if (workspaceReceipt !== undefined) {
            try {
              await this.#dependencies.project.deleteTaskWorkspaces(workspaceReceipt);
            } catch {}
          }
          if (ownershipConsumed) {
            this.#removeTaskCapture(sender, taskId);
            this.#scheduleResourceCleanup(taskId);
          }
          throw error;
        }
        return { task_id: taskId };
      }
      case ipcChannels.taskRename: {
        const taskRequest = request as IpcRequest<typeof ipcChannels.taskRename>;
        return this.#runProjectRequest(sender, frame, send, () =>
          this.#dependencies.project.renameTask(
            taskRequest.task_id,
            taskRequest.display_name,
          )
        );
      }
      case ipcChannels.taskPrepare:
        return this.#prepareTask(sender, frame, send);
      case ipcChannels.taskCancel:
      case ipcChannels.taskResume: {
        this.#requireUtilityReady();
        const taskId = (request as { task_id: string }).task_id;
        const command = parseCommand({
          ...this.#commandMetadata(),
          task_id: taskId,
          type: channel === ipcChannels.taskCancel ? "task.cancel" : "task.resume",
        });
        this.#requireActive();
        const priorTerminal = channel === ipcChannels.taskResume
          ? this.#terminalTasks.get(taskId)
          : undefined;
        if (channel === ipcChannels.taskResume) {
          this.#terminalTasks.delete(taskId);
        }
        try {
          this.#dependencies.utility.request(command);
        } catch (error) {
          if (priorTerminal !== undefined) {
            this.#terminalTasks.set(taskId, priorTerminal);
          }
          throw error;
        }
        return { task_id: taskId };
      }
      case ipcChannels.taskSubscribe: {
        this.#requireUtilityReady();
        this.#requireActive();
        const taskId = (request as { task_id: string }).task_id;
        this.#addSubscription(sender, frame, send, taskId);
        return { task_id: taskId };
      }
      case ipcChannels.templateList:
        this.#requireActive();
        return { templates: await this.#listTemplates() };
      case ipcChannels.templatePreview:
        return {
          preview: await this.#createPreview(
            request as IpcRequest<typeof ipcChannels.templatePreview>,
            sender,
            frame,
            send,
          ),
        };
      case ipcChannels.updatesGet: {
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const status = this.#dependencies.updates.get();
        this.#requireLiveEntry(entry);
        return status;
      }
      case ipcChannels.updatesCheck: {
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const status = await this.#dependencies.updates.check();
        this.#requireLiveEntry(entry);
        return status;
      }
      case ipcChannels.updatesDismissReminder: {
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const status = this.#dependencies.updates.dismissReminder();
        this.#requireLiveEntry(entry);
        return status;
      }
      case ipcChannels.updatesDownload: {
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const status = await this.#dependencies.updates.download();
        this.#requireLiveEntry(entry);
        return status;
      }
      case ipcChannels.updatesRestartAndInstall: {
        const entry = this.#getOrCreateEntry(sender, frame, send);
        const status = await this.#dependencies.updates.restartAndInstall();
        this.#requireLiveEntry(entry);
        return status;
      }
    }
  }

  async #handle(channel: IpcChannel, event: IpcInvokeEvent, request: unknown): Promise<unknown> {
    if (!this.#active) {
      return failure(channel, "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
    }

    let sender: IpcSender | undefined;
    let senderFrame: unknown;
    let send: ((channel: string, value: unknown) => void) | undefined;
    try {
      sender = event.sender;
      senderFrame = event.senderFrame;
      const senderSend = sender?.send;
      if (typeof senderSend === "function" && sender !== undefined) {
        send = (channel, value) => senderSend.call(sender, channel, value);
      }
    } catch {
      sender = undefined;
      senderFrame = undefined;
      send = undefined;
    }
    const frame = resolveTrustedSender(
      senderFrame,
      this.#dependencies.appOrigin,
      this.#dependencies.frameResolver,
    );
    if (sender === undefined || send === undefined || frame === undefined) {
      return failure(channel, "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER", "Untrusted sender");
    }

    const parsedRequest = parseRequest(channel, request);
    if (!parsedRequest.success) {
      return failure(channel, "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }

    try {
      const value = await this.#dispatch(channel, parsedRequest.value, sender, frame, send);
      if (!this.#active) {
        return failure(channel, "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
      return successResponse(channel, value);
    } catch (error) {
      if (!this.#active) {
        return failure(channel, "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
      if (error instanceof IpcFailure) {
        return failure(channel, error.code, error.message);
      }
      const providerFailure = providerMutationFailure(channel, error);
      if (providerFailure !== undefined) {
        return failure(channel, providerFailure.code, providerFailure.message);
      }
      const projectFailure = projectIpcFailure(channel, error);
      if (projectFailure !== undefined) {
        return failure(channel, projectFailure.code, projectFailure.message);
      }
      return failure(channel, "DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed");
    }
  }

  #invalidateEntry(entry: SenderEntry): void {
    if (!entry.active) {
      return;
    }
    entry.active = false;
    if (this.#entries.get(entry.sender) === entry) {
      this.#entries.delete(entry.sender);
    }
    for (const batchId of entry.batches) {
      if (this.#batchOwners.get(batchId) === entry) {
        this.#batchOwners.delete(batchId);
        this.#batchActivities.delete(batchId);
      }
    }
    entry.batches.clear();
    entry.readyBatches.clear();
    entry.pendingBatchEvents.clear();
    const pendingPreview = entry.pendingPreview;
    entry.pendingPreview = undefined;
    if (pendingPreview !== undefined) {
      this.#cancelPreview(pendingPreview, false);
    }
    entry.tasks.clear();
    for (const controller of entry.providerTests) {
      if (!controller.signal.aborted) {
        controller.abort(new DOMException("Provider test revoked", "AbortError"));
      }
    }
    entry.providerTests.clear();
    for (const controller of entry.projectRequests) {
      if (!controller.signal.aborted) {
        controller.abort(new DOMException("Project request revoked", "AbortError"));
      }
    }
    entry.projectRequests.clear();
    for (const controller of entry.historyRequests.keys()) {
      if (!controller.signal.aborted) {
        controller.abort(new DOMException("History request revoked", "AbortError"));
      }
    }
    entry.historyRequests.clear();
    for (const controller of entry.resourceRequests) {
      if (!controller.signal.aborted) controller.abort(new DOMException("Resource request revoked", "AbortError"));
    }
    entry.resourceRequests.clear();

    for (const accesses of entry.historyMediaAccesses.values()) {
      for (const access of accesses) this.#revokeHistoryMedia(access);
    }
    entry.historyMediaAccesses.clear();
    for (const prepared of [...entry.preparedTasks.values()]) {
      this.#releasePrepared(entry, prepared, true);
    }
    entry.preparedTasks.clear();
    entry.readyTasks.clear();
    entry.pendingTaskEvents.clear();
    for (const access of entry.playbackAccesses.values()) {
      this.#revokePlayback(access);
    }
    entry.playbackAccesses.clear();
    const disposers = entry.disposers;
    entry.disposers = [];
    for (const disposer of disposers.reverse()) {
      this.#runOrDefer(disposer);
    }
  }

  #removeTaskCapture(sender: IpcSender, taskId: string): void {
    const entry = this.#entries.get(sender);
    if (entry === undefined) {
      return;
    }
    entry.tasks.delete(taskId);
    entry.readyTasks.delete(taskId);
    entry.pendingTaskEvents.delete(taskId);
    const playback = entry.playbackAccesses.get(taskId);
    if (playback !== undefined) {
      entry.playbackAccesses.delete(taskId);
      this.#revokePlayback(playback);
    }
    if (entry.tasks.size === 0 && entry.batches.size === 0) {
      this.#invalidateEntry(entry);
    }
  }

  #releaseBatchCapture(entry: SenderEntry, batchId: string): void {
    entry.batches.delete(batchId);
    entry.readyBatches.delete(batchId);
    entry.pendingBatchEvents.delete(batchId);
    if (this.#batchOwners.get(batchId) === entry) {
      this.#batchOwners.delete(batchId);
    }
    this.#batchActivities.delete(batchId);
  }

  async #readHistoryList(
    query: HistoryListQueryV1,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<HistoryPageV1> {
    return this.#runHistoryRequest(
      null,
      sender,
      frame,
      send,
      async (_entry, signal) =>
        this.#dependencies.historyUtility.list(query, signal),
    );
  }

  async #readHistoryDetail(
    taskId: TaskId,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ) {
    return this.#runHistoryRequest(
      taskId,
      sender,
      frame,
      send,
      async (entry, signal) => {
        const detail = historyUtilityDetailSchema.parse(
          await this.#dependencies.historyUtility.get(taskId, signal),
        );
        this.#requireLiveEntry(entry);
        if (detail.summary.task_id !== taskId) throw new IpcFailure("STORAGE_FAILED", "History task is unavailable");
        const accesses: ActiveHistoryMediaAccess[] = [];
        const authorize = async (
          descriptor: HistoryMediaDescriptorV1,
        ): Promise<HistoryMediaRefV1> => {
          const authorized = await this.#dependencies.historyMediaAccess.authorize(
            descriptor,
          );
          accesses.push(authorized.access);
          this.#requireLiveEntry(entry);
          const reference = historyMediaRefSchema.parse(authorized.reference);
          if (!sameHistoryMedia(descriptor, reference)) {
            throw new IpcFailure("STORAGE_FAILED", "History task data is unavailable");
          }
          return reference;
        };

        try {
          const finalMedia = detail.final_media === undefined
            ? undefined
            : await authorize(detail.final_media);
          const lastFrame = detail.last_frame && await authorize(detail.last_frame);
          const cloudTasks = [];
          for (const { media, ...row } of detail.cloud_tasks ?? []) {
            const before = accesses.length;
            try {
              cloudTasks.push(media ? { ...row, media: await authorize(media) } : row);
            } catch {
              for (const access of accesses.splice(before)) this.#revokeHistoryMedia(access);
              this.#requireLiveEntry(entry);
              cloudTasks.push(row);
            }
          }
          const frames = [];
          for (const frameSummary of detail.frames) {
            frames.push({
              ...frameSummary,
              ...(frameSummary.media === undefined
                ? {}
                : { media: await authorize(frameSummary.media) }),
            });
          }
          const interruptedAt = this.#workerInterruptions.get(taskId);
          const interrupted = interruptedAt !== undefined && detail.summary.task_id === taskId &&
            (detail.summary.status === "running" || detail.summary.status === "pending") &&
            Date.parse(detail.summary.updated_at) <= Date.parse(interruptedAt);
          if (interruptedAt !== undefined && !interrupted) this.#workerInterruptions.delete(taskId);
          const projected = historyDetailSchema.parse({
            ...detail,
            ...(detail.cloud_tasks && { cloud_tasks: cloudTasks }),
            // This host observed its worker exit. The original JSON and media
            // stay untouched; explicit resume still acquires the exact task lease.
            ...(interrupted ? {
              summary: { ...detail.summary, diagnostic_code: "TASK_INTERRUPTED",
                resumable: true, status: "interrupted", updated_at: interruptedAt },
              terminal_diagnostic: { code: "TASK_INTERRUPTED", message: "Task interrupted", retryable: true },
            } : {}),
            ...(finalMedia === undefined ? {} : { final_media: finalMedia }),
            ...(lastFrame && { last_frame: lastFrame }),
            frames,
          });
          this.#requireLiveEntry(entry);
          const prior = entry.historyMediaAccesses.get(taskId);
          if (prior !== undefined) {
            entry.historyMediaAccesses.delete(taskId);
            for (const access of prior) this.#revokeHistoryMedia(access);
          }
          if (accesses.length > 0) {
            entry.historyMediaAccesses.set(taskId, new Set(accesses));
          }
          return projected;
        } catch (error) {
          for (const access of accesses) this.#revokeHistoryMedia(access);
          throw error;
        }
      },
    );
  }

  async #readTaskResourceUsage(
    taskId: TaskId,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<TaskResourceUsageV1> {
    return this.#runHistoryRequest(
      taskId,
      sender,
      frame,
      send,
      async (entry, signal) => {
        const usage = await this.#dependencies.resourceUsage.load(taskId, signal);
        this.#requireLiveEntry(entry);
        return taskResourceUsageSchema.parse(usage ?? {
          active_execution_ms: 0,
          cache_eligible_lookups: null,
          cache_hits: null,
          first_response_ms: null,
          generation_requests: 0,
          input_tokens: null,
          output_tokens: null,
          schema_version: 1,
          token_reporting: "not_applicable",
        });
      },
    );
  }

  async #exportTask(
    taskId: TaskId,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<HistoryExportResultV1> {
    return this.#runHistoryRequest(
      taskId,
      sender,
      frame,
      send,
      async (entry, signal) => {
        const selection = await this.#dependencies.historyExport.select(
          taskId,
          signal,
        );
        this.#requireLiveEntry(entry);
        if (selection === undefined) {
          return historyExportResultSchema.parse({
            schema_version: 1,
            status: "cancelled",
          });
        }
        const issuedAt = this.#dependencies.clock.now();
        const grant = historyExportGrantSchema.parse({
          destination_path: selection.destinationPath,
          expires_at: new Date(issuedAt.getTime() + 5 * 60 * 1_000).toISOString(),
          grant_id: this.#dependencies.nextHistoryExportGrantId(),
          replace: selection.replace,
          schema_version: 1,
          task_id: taskId,
        });
        const result = await this.#dependencies.historyUtility.exportTask(
          grant,
          signal,
        );
        this.#requireLiveEntry(entry);
        return historyExportResultSchema.parse(result);
      },
    );
  }

  async #saveVideo(
    taskId: TaskId,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<HistoryVideoSaveResultV1> {
    return this.#runHistoryRequest(
      taskId,
      sender,
      frame,
      send,
      async (entry, signal) => {
        const detail = historyUtilityDetailSchema.parse(await this.#dependencies.historyUtility.get(taskId, signal));
        this.#requireLiveEntry(entry);
        const final = detail.final_media;
        const mediaType = final && videoTypeFromPath(final.path);
        if (!final || !mediaType || mediaType !== final.media_type || final.task_id !== taskId) {
          throw new IpcFailure("STORAGE_FAILED", "Final video is unavailable");
        }
        const selection = await this.#dependencies.historyVideoSave.select(
          taskId,
          signal,
          previewMediaExtensions[mediaType],
        );
        this.#requireLiveEntry(entry);
        if (selection === undefined) {
          return historyVideoSaveResultSchema.parse({
            schema_version: 1,
            status: "cancelled",
          });
        }
        if (videoTypeFromPath(selection.destinationPath) !== mediaType) {
          throw new IpcFailure("STORAGE_FAILED", "Invalid final video destination");
        }
        const issuedAt = this.#dependencies.clock.now();
        const grant = historyVideoSaveGrantSchema.parse({
          destination_path: selection.destinationPath,
          expires_at: new Date(issuedAt.getTime() + 5 * 60 * 1_000).toISOString(),
          grant_id: this.#dependencies.nextHistoryVideoSaveGrantId(),
          replace: selection.replace,
          schema_version: 1,
          task_id: taskId,
        });
        const result = await this.#dependencies.historyUtility.saveVideo(
          grant,
          signal,
        );
        this.#requireLiveEntry(entry);
        return historyVideoSaveResultSchema.parse(result);
      },
    );
  }

  async #deleteTask(
    taskId: TaskId,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<HistoryDeleteResultV1> {
    const result = await this.#runHistoryRequest(
      taskId,
      sender,
      frame,
      send,
      async (entry, signal) => {
        const detail = historyUtilityDetailSchema.parse(
          await this.#dependencies.historyUtility.get(taskId, signal),
        );
        this.#requireLiveEntry(entry);
        if (!detail.delete_eligible) {
          throw new IpcFailure("STORAGE_FAILED", "History task cannot be deleted");
        }
        const approved = await this.#dependencies.historyDelete.confirm(
          detail.summary,
          signal,
        );
        this.#requireLiveEntry(entry);
        if (!approved) {
          return historyDeleteResultSchema.parse({
            schema_version: 1,
            status: "cancelled",
            task_id: taskId,
          });
        }
        return historyDeleteResultSchema.parse(
          await this.#dependencies.historyUtility.deleteTask(taskId, signal),
        );
      },
    );
    if (result.status === "deleted") this.revokeHistoryTask(taskId);
    return result;
  }

  async #runHistoryRequest<T>(
    taskId: string | null,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
    operation: (entry: SenderEntry, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.#requireUtilityReady();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const controller = new AbortController();
    entry.historyRequests.set(controller, taskId);
    try {
      const value = await operation(entry, controller.signal);
      this.#requireLiveEntry(entry);
      return value;
    } catch (error) {
      if (!entry.active) {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      }
      if (error instanceof IpcFailure) throw error;
      throw historyIpcFailure(error);
    } finally {
      entry.historyRequests.delete(controller);
    }
  }

  async #runResourceRequest<T>(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.#requireUtilityReady();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const controller = new AbortController();
    entry.resourceRequests.add(controller);
    try {
      const value = await operation(controller.signal);
      this.#requireLiveEntry(entry);
      return value;
    } catch (error) {
      if (!entry.active) throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
      if (error instanceof IpcFailure) throw error;
      if (controller.signal.aborted) throw new IpcFailure("TASK_CANCELLED", "Resource request cancelled");
      throw new IpcFailure("STORAGE_FAILED", "Resource operation failed");
    } finally {
      entry.resourceRequests.delete(controller);
    }
  }

  #revokeHistoryMedia(access: ActiveHistoryMediaAccess): void {
    try {
      this.#dependencies.historyMediaAccess.revoke(access);
    } catch {
      // Revocation remains idempotent across lifecycle races and replacements.
    }
  }

  #serializeProviderWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#providerWriteLane.then(operation);
    this.#providerWriteLane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  #findProviderProfile(profileId: ProviderProfileId): SafeProviderProfileV4 {
    const profile = this.#dependencies.providerSettings.current().profiles.find(
      (candidate) => candidate.profile_id === profileId,
    );
    if (profile === undefined) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    return profile;
  }

  async #connectionModes(): Promise<ReadonlyMap<ProviderProfileId, "local-validation" | "remote-safe">> {
    try {
      const capabilities = await this.#dependencies.providerUtility
        .listConnectionCapabilities();
      const counts = new Map<ProviderProfileId, number>();
      const modes = new Map<
        ProviderProfileId,
        "local-validation" | "remote-safe"
      >();
      for (const capability of capabilities) {
        counts.set(
          capability.profile_id,
          (counts.get(capability.profile_id) ?? 0) + 1,
        );
        modes.set(capability.profile_id, capability.mode);
      }
      for (const [profileId, count] of counts) {
        if (count !== 1) modes.delete(profileId);
      }
      return modes;
    } catch {
      return new Map();
    }
  }

  async #probeProviderModelCapabilities(
    request: IpcRequest<typeof ipcChannels.providerModelCapabilityProbe>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<ProviderModelCapabilityProbeResultV1> {
    this.#requireUtilityReady();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const controller = new AbortController();
    entry.providerTests.add(controller);
    try {
      return await this.#serializeProviderWrite(async () => {
        this.#requireLiveEntry(entry);
        this.#requireUtilityReady();
        const owner = this.#dependencies.providerConfiguration;
        if (owner.probeModelCapabilities === undefined) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
        }
        const result = await owner.probeModelCapabilities(
          request.profile_id,
          request.model_id,
          controller.signal,
          request.reuse_verified === true,
          request.execution_config,
          ...(request.probe_authorization.max_calls === 2 ? [true] as const : []),
        );
        this.#requireLiveEntry(entry);
        return result;
      });
    } finally {
      entry.providerTests.delete(controller);
    }
  }

  async #testProviderConnection(
    request: IpcRequest<typeof ipcChannels.providerTest>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<ProviderConnectionTestResult> {
    this.#requireUtilityReady();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const profile = this.#findProviderProfile(request.profile_id);
    if (
      (!profile.enabled && profile.provider_id !== "aliyun-token-plan") ||
      (profile.endpoint.kind === "https" && profile.credential_ref === undefined)
    ) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    const controller = new AbortController();
    entry.providerTests.add(controller);
    try {
      const result = await this.#dependencies.providerUtility.testConnection(
        profile.profile_id,
        controller.signal,
      );
      this.#requireLiveEntry(entry);
      return result;
    } finally {
      entry.providerTests.delete(controller);
    }
  }

  #requireLiveEntry(entry: SenderEntry): void {
    if (
      !this.#active ||
      !entry.active ||
      this.#isSenderDestroyed(entry.sender) ||
      !this.#isCurrentFrame(entry.frame)
    ) {
      this.#invalidateEntry(entry);
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
    }
  }

  #prepareTask(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): { readonly task_id: string } {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const taskId = this.#dependencies.nextTaskId();
    if (entry.preparedTasks.has(taskId)) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_COMMAND", "Request failed");
    }
    const now = this.#dependencies.clock.now().getTime();
    if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - PREPARED_TASK_TTL_MS) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed");
    }
    const prepared: PreparedTask = {
      controller: new AbortController(),
      expiresAt: now + PREPARED_TASK_TTL_MS,
      resources: new Map(),
      selectionInFlight: false,
      taskId,
      timer: undefined,
    };
    prepared.timer = this.#dependencies.timer.setTimeout(() => {
      if (entry.active && entry.preparedTasks.get(taskId) === prepared) {
        this.#releasePrepared(entry, prepared, true);
      }
    }, PREPARED_TASK_TTL_MS);
    entry.preparedTasks.set(taskId, prepared);
    return { task_id: taskId };
  }

  async #selectResource(
    request: IpcRequest<typeof ipcChannels.resourceSelect>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<
    | Record<string, never>
    | { readonly display_name: string; readonly resource: ResourceRef }
  > {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const prepared = this.#requirePrepared(entry, request.task_id);
    if (prepared.selectionInFlight) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    prepared.selectionInFlight = true;
    try {
      const selected = await this.#dependencies.resourceImport.select(
        prepared.taskId,
        request.kind,
        prepared.controller.signal,
        ...(request.purpose ? [request.purpose] as const : []),
      );
      if (
        !this.#active ||
        !entry.active ||
        entry.preparedTasks.get(prepared.taskId) !== prepared ||
        this.#isSenderDestroyed(entry.sender) ||
        !this.#isCurrentFrame(entry.frame) ||
        this.#isPreparedExpired(prepared)
      ) {
        this.#releasePrepared(entry, prepared, true);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      if (selected === undefined) {
        return {};
      }
      const resource = resourceRefSchema.parse(selected.resource);
      if (resource.task_id !== prepared.taskId) {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      prepared.resources.set(resourceIdentity(resource), resource);
      return { display_name: selected.displayName, resource };
    } catch (error) {
      if (error instanceof IpcFailure) {
        throw error;
      }
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed");
    } finally {
      prepared.selectionInFlight = false;
    }
  }

  async #runProjectRequest<T>(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const controller = new AbortController();
    entry.projectRequests.add(controller);
    try {
      const result = await operation(controller.signal);
      this.#requireLiveEntry(entry);
      return result;
    } catch (error) {
      this.#requireLiveEntry(entry);
      throw error;
    } finally {
      entry.projectRequests.delete(controller);
    }
  }

  async #referenceProjectFile(
    request: IpcRequest<typeof ipcChannels.projectFileReference>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<{ readonly display_name: string; readonly resource: ResourceRef }> {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const prepared = this.#requirePrepared(entry, request.task_id);
    if (prepared.selectionInFlight || (request.purpose === "compose" && prepared.resources.size > 0)) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    prepared.selectionInFlight = true;
    try {
      const purpose = request.purpose ?? await this.#qwenVisionImport(request.analysis_selection);
      const selected = await this.#dependencies.project.referenceFile(
        request.scope,
        request.node_id,
        request.task_id,
        ...(purpose ? [purpose] as const : []),
      );
      if (
        !this.#active ||
        !entry.active ||
        entry.preparedTasks.get(prepared.taskId) !== prepared ||
        this.#isSenderDestroyed(entry.sender) ||
        !this.#isCurrentFrame(entry.frame) ||
        this.#isPreparedExpired(prepared)
      ) {
        this.#releasePrepared(entry, prepared, true);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      const resource = resourceRefSchema.parse(selected.resource);
      if (resource.task_id !== prepared.taskId) {
        this.#releasePrepared(entry, prepared, true);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      if (purpose === "compose") {
        // A locked input has its own owner. It remains usable for a later
        // preview, full export or another episode after this dialog closes.
        const receipt = await this.#dependencies.project.createTaskWorkspaces([prepared.taskId], {
          display_title: selected.display_name, output_policy: request.scope.kind,
          ...(request.scope.kind === "project" && { project_id: request.scope.project_id }),
        });
        try {
          this.#requireLiveEntry(entry);
          this.#consumePrepared(entry, this.#requirePrepared(entry, prepared.taskId));
          return { display_name: selected.display_name, resource };
        } catch (error) {
          await this.#dependencies.project.deleteTaskWorkspaces(receipt);
          throw error;
        }
      }
      prepared.resources.set(resourceIdentity(resource), resource);
      return { display_name: selected.display_name, resource };
    } finally {
      prepared.selectionInFlight = false;
    }
  }

  async #referenceProjectFileForAgent(
    request: IpcRequest<typeof ipcChannels.projectFileAgentReference>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<AgentDocumentViewV1> {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    return this.#runProjectRequest(sender, frame, send, async signal => {
      const owner = await this.#dependencies.agent.documentImport.beginDraft({
        workspace: request.workspace,
        ...(request.task_session_id ? { task_session_id: request.task_session_id } : {}),
      }, signal);
      this.#requireLiveEntry(entry);
      const imported = await this.#dependencies.agent.documentImport.importProjectDocument(
        { owner, operation_id: request.operation_id },
        {
          node_id: request.node_id,
          scope: request.scope.kind === "global"
            ? { kind: "global" }
            : { kind: "project", project_id: request.scope.project_id },
          bind: async () => {
            this.#requireLiveEntry(entry);
            const source = await this.#dependencies.project.planningFileSource(
              request.scope, request.node_id,
            );
            this.#requireLiveEntry(entry);
            return source;
          },
        },
        signal,
      );
      this.#requireLiveEntry(entry);
      return agentDocumentViewSchema.parse({
        document_id: imported.document_id,
        display_label: imported.display_label,
        source_sha256: imported.source_sha256,
        scope: imported.scope === "user:global"
          ? { kind: "user", id: "global" }
          : { kind: "project", id: imported.scope.slice("project:".length) },
        attachment: {
          owner,
          operation_id: imported.receipt.operation_id,
          receipt_digest: imported.receipt.receipt_digest,
        },
      });
    });
  }

  async #qwenVisionImport(selection: IpcRequest<typeof ipcChannels.resourceSelectAssets>["analysis_selection"]) {
    if (!supportsQwenVisionVideo(selection)) return undefined;
    const settings = await this.#dependencies.settingsService.get();
    return settings !== null && typeof settings === "object" && Reflect.get(settings, "beacon_enabled") === true ? "qwen-vision" as const : undefined;
  }

  async #selectAssets(
    request: IpcRequest<typeof ipcChannels.resourceSelectAssets>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<
    | Record<string, never>
    | {
      readonly assets: readonly {
        readonly display_name: string;
        readonly kind: "image" | "video";
        readonly resource: ResourceRef;
      }[];
    }
  > {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const prepared = this.#requirePrepared(entry, request.task_id);
    if (prepared.selectionInFlight) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    prepared.selectionInFlight = true;
    try {
      const purpose = await this.#qwenVisionImport(request.analysis_selection);
      const selected = await this.#dependencies.resourceImport.selectAssets(
        prepared.taskId,
        prepared.controller.signal,
        ...(purpose ? [purpose] as const : []),
      );
      if (
        !this.#active ||
        !entry.active ||
        entry.preparedTasks.get(prepared.taskId) !== prepared ||
        this.#isSenderDestroyed(entry.sender) ||
        !this.#isCurrentFrame(entry.frame) ||
        this.#isPreparedExpired(prepared)
      ) {
        this.#releasePrepared(entry, prepared, true);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      if (selected === undefined) return {};
      const assets = selected.map((asset) => {
        const resource = resourceRefSchema.parse(asset.resource);
        if (
          resource.task_id !== prepared.taskId ||
          prepared.resources.has(resourceIdentity(resource))
        ) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
        }
        prepared.resources.set(resourceIdentity(resource), resource);
        return Object.freeze({
          display_name: asset.displayName,
          kind: asset.kind,
          resource,
        });
      });
      if (assets.length < 1 || assets.length > 16) {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      return { assets: Object.freeze(assets) };
    } catch (error) {
      if (error instanceof IpcFailure) {
        this.#releasePrepared(entry, prepared, true);
        throw error;
      }
      this.#releasePrepared(entry, prepared, true);
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed");
    } finally {
      prepared.selectionInFlight = false;
    }
  }

  async #selectImages(
    request: IpcRequest<typeof ipcChannels.resourceSelectImages>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<
    | Record<string, never>
    | {
      readonly images: readonly {
        readonly display_name: string;
        readonly resource: ResourceRef;
      }[];
    }
  > {
    this.#requireActive();
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const prepared = this.#requirePrepared(entry, request.task_id);
    if (prepared.selectionInFlight) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    prepared.selectionInFlight = true;
    try {
      const selected = await this.#dependencies.resourceImport.selectImages(
        prepared.taskId,
        prepared.controller.signal,
      );
      if (
        !this.#active ||
        !entry.active ||
        entry.preparedTasks.get(prepared.taskId) !== prepared ||
        this.#isSenderDestroyed(entry.sender) ||
        !this.#isCurrentFrame(entry.frame) ||
        this.#isPreparedExpired(prepared)
      ) {
        this.#releasePrepared(entry, prepared, true);
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      if (selected === undefined) return {};
      const images = selected.map((image) => {
        const resource = resourceRefSchema.parse(image.resource);
        if (
          resource.task_id !== prepared.taskId ||
          prepared.resources.has(resourceIdentity(resource))
        ) {
          throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
        }
        prepared.resources.set(resourceIdentity(resource), resource);
        return Object.freeze({
          display_name: image.displayName,
          resource,
        });
      });
      if (images.length < 1 || images.length > 16) {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
      return { images: Object.freeze(images) };
    } catch (error) {
      if (error instanceof IpcFailure) {
        this.#releasePrepared(entry, prepared, true);
        throw error;
      }
      this.#releasePrepared(entry, prepared, true);
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed");
    } finally {
      prepared.selectionInFlight = false;
    }
  }

  #requirePrepared(entry: SenderEntry, taskId: string): PreparedTask {
    const prepared = entry.preparedTasks.get(taskId);
    if (prepared === undefined || this.#isPreparedExpired(prepared)) {
      if (prepared !== undefined) {
        this.#releasePrepared(entry, prepared, true);
      }
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    return prepared;
  }

  #isPreparedExpired(prepared: PreparedTask): boolean {
    const now = this.#dependencies.clock.now().getTime();
    return !Number.isSafeInteger(now) || now >= prepared.expiresAt;
  }

  #validatePreparedPipelineRequest(
    prepared: PreparedTask,
    request: PipelineRequestV1,
  ): void {
    let references: readonly ResourceRef[];
    if (
      request.pipeline_id === "standard" &&
      request.pipeline_version === "1.0.0"
    ) {
      try {
        const input = standardInputSchema.parse(request.input);
        references = [input.speech?.reference_audio ?? null, input.bgm.music, ...(input.authoring?.shots?.flatMap(shot => shot.source ? [shot.source] : []) ?? [])].filter(
          (reference): reference is ResourceRef => reference !== null,
        );
      } catch {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
    } else if (
      request.pipeline_id === "asset-based" &&
      request.pipeline_version === "1.0.0"
    ) {
      try {
        const input = assetBasedInputSchema.parse(request.input);
        references = [
          ...input.assets.map((asset) => asset.resource),
          input.speech?.reference_audio ?? null,
          input.bgm.music,
        ].filter((reference): reference is ResourceRef => reference !== null);
      } catch {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
    } else if (
      request.pipeline_id === "digital-human" &&
      request.pipeline_version === "1.0.0"
    ) {
      try {
        const input = digitalHumanInputSchema.parse(request.input);
        references = [
          input.character,
          ...(input.mode === "product" ? [input.product] : []),
          input.speech?.reference_audio ?? null,
        ].filter((reference): reference is ResourceRef => reference !== null);
      } catch {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
    } else if (
      request.pipeline_id === "image-to-video" &&
      request.pipeline_version === "1.0.0"
    ) {
      try {
        const input = imageToVideoInputSchema.parse(request.input);
        references = [...input.images, ...(input.media ?? []).flatMap(item => "resource" in item ? [item.resource] : [])];
      } catch {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
    } else if (
      request.pipeline_id === "action-transfer" &&
      request.pipeline_version === "1.0.0"
    ) {
      try {
        const input = actionTransferInputSchema.parse(request.input);
        references = [input.character_image, input.reference_video];
      } catch {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
    } else {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    for (const reference of references) {
      if (
        reference.task_id !== prepared.taskId ||
        !prepared.resources.has(resourceIdentity(reference))
      ) {
        throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
      }
    }
  }

  #consumePrepared(entry: SenderEntry, prepared: PreparedTask): void {
    if (entry.preparedTasks.get(prepared.taskId) !== prepared) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    entry.preparedTasks.delete(prepared.taskId);
    this.#dependencies.timer.clearTimeout(prepared.timer);
  }

  #releasePrepared(
    entry: SenderEntry,
    prepared: PreparedTask,
    cleanup: boolean,
  ): void {
    if (entry.preparedTasks.get(prepared.taskId) === prepared) {
      entry.preparedTasks.delete(prepared.taskId);
    }
    this.#dependencies.timer.clearTimeout(prepared.timer);
    if (!prepared.controller.signal.aborted) {
      prepared.controller.abort(new DOMException("Prepared task revoked", "AbortError"));
    }
    if (cleanup) {
      this.#scheduleResourceCleanup(prepared.taskId);
    }
  }

  #scheduleResourceCleanup(taskId: string): void {
    void this.#dependencies.resourceImport.remove(taskId).catch(() => undefined);
  }

  #onUpdateStatus(value: unknown): void {
    if (!this.#active) return;
    let parsed: ReturnType<
      (typeof ipcContract)[typeof ipcChannels.updatesStatus]["event"]["safeParse"]
    >;
    try {
      parsed = ipcContract[ipcChannels.updatesStatus].event.safeParse(value);
    } catch {
      return;
    }
    if (!parsed.success) return;
    for (const entry of [...this.#entries.values()]) {
      try {
        this.#requireLiveEntry(entry);
        entry.send(ipcChannels.updatesStatus, parsed.data);
      } catch {
        this.#invalidateEntry(entry);
      }
    }
  }

  #onUtilityEvent(value: unknown): void {
    if (!this.#active) {
      return;
    }
    let parsed: ReturnType<typeof utilityEventSchema.safeParse>;
    try {
      parsed = utilityEventSchema.safeParse(value);
    } catch {
      return;
    }
    if (!parsed.success) {
      return;
    }
    if (
      parsed.data.type === "task.event" &&
      parsed.data.task_id !== parsed.data.event.task_id
    ) {
      return;
    }
    if (parsed.data.type === "health.ready") {
      if (this.#utilityReadySeen) {
        this.#interruptOwnedBatches(new Set(parsed.data.recovered_batch_ids ?? []));
      } else {
        this.#utilityReadySeen = true;
      }
      return;
    }
    if (
      parsed.data.type === "batch.event" ||
      parsed.data.type === "batch.failed"
    ) {
      const batchEvent = parsed.data;
      if (this.#terminalBatches.has(batchEvent.batch_id)) {
        return;
      }
      if (!this.#batchOwners.has(batchEvent.batch_id)) {
        this.#rememberUnownedBatchActivity(batchEvent.batch_id, batchEvent.activity);
        return;
      }
      this.#enqueueBatchEvent(batchEvent.batch_id, () =>
        this.#publishBatchActivity(batchEvent.batch_id, batchEvent.activity));
      return;
    }
    if (parsed.data.type === "preview.completed") {
      const pending = this.#pendingPreviews.get(parsed.data.request_id);
      if (
        pending === undefined ||
        pending.taskId !== parsed.data.task_id ||
        !this.#claimPreviewTerminal(pending)
      ) {
        return;
      }
      void this.#authorizePreview(pending, parsed.data.preview);
      return;
    }
    if (parsed.data.type === "preview.failed") {
      const pending = this.#pendingPreviews.get(parsed.data.request_id);
      if (
        pending !== undefined &&
        pending.taskId === parsed.data.task_id &&
        this.#claimPreviewTerminal(pending)
      ) {
        this.#rejectPreview(
          pending,
          new IpcFailure("MEDIA_RESOURCES_PREVIEW_FAILED", "Template preview failed"),
        );
      }
      return;
    }
    if (parsed.data.type === "utility.error") {
      const pending = this.#pendingPreviews.get(parsed.data.request_id);
      if (pending !== undefined && this.#claimPreviewTerminal(pending)) {
        this.#rejectPreview(
          pending,
          new IpcFailure("MEDIA_RESOURCES_PREVIEW_FAILED", "Template preview failed"),
        );
      }
      return;
    }
    if (
      parsed.data.type !== "task.event" &&
      parsed.data.type !== "task.failed" &&
      parsed.data.type !== "task.interrupted"
    ) {
      return;
    }
    if (
      parsed.data.type === "task.failed" ||
      parsed.data.type === "task.interrupted"
    ) {
      for (const pending of [...this.#pendingPreviews.values()]) {
        if (
          pending.taskId === parsed.data.task_id &&
          this.#claimPreviewTerminal(pending)
        ) {
          this.#rejectPreview(
            pending,
            new IpcFailure(
              parsed.data.type === "task.interrupted"
                ? "MEDIA_RESOURCES_PREVIEW_UNAVAILABLE"
                : "MEDIA_RESOURCES_PREVIEW_FAILED",
              parsed.data.type === "task.interrupted"
                ? "Preview unavailable"
                : "Template preview failed",
            ),
          );
        }
      }
    }
    const taskEvent = parsed.data;
    if (!this.#hasTaskOwner(taskEvent.task_id)) {
      return;
    }
    if (taskEvent.type === "task.interrupted" && !this.#terminalTasks.has(taskEvent.task_id)) {
      this.#workerInterruptions.set(taskEvent.task_id, taskEvent.timestamp);
    } else if (taskEvent.type === "task.event" &&
      taskEvent.event.kind === "pipeline" && ["pipeline.started", "pipeline.resumed",
        "pipeline.completed", "pipeline.failed", "pipeline.cancelled"].includes(taskEvent.event.event.type)) {
      this.#workerInterruptions.delete(taskEvent.task_id);
    }
    this.#enqueueTaskEvent(taskEvent.task_id, () =>
      this.#publishTaskEvent(taskEvent));
  }

  #interruptOwnedBatches(recoveredBatchIds: ReadonlySet<string>): void {
    for (const [batchId, entry] of [...this.#batchOwners]) {
      if (
        recoveredBatchIds.has(batchId) ||
        !entry.active ||
        this.#terminalBatches.has(batchId) ||
        !entry.batches.has(batchId)
      ) {
        continue;
      }
      const current = this.#batchActivities.get(batchId);
      if (current === undefined) continue;
      const interruption = {
        code: "TASK_INTERRUPTED" as const,
        message: "Batch execution interrupted",
        retryable: false,
      };
      const items = current.items.map((item) => item.status === "running"
        ? {
            error: interruption,
            index: item.index,
            status: "failed" as const,
            task_id: item.task_id,
          }
        : item);
      const activity = batchActivitySchema.parse({
        active_index: null,
        batch_id: batchId,
        completed: items.filter((item) =>
          item.status === "succeeded" ||
          item.status === "failed" ||
          item.status === "cancelled" ||
          item.status === "not_started"
        ).length,
        error: interruption,
        items,
        phase: "failed",
        schema_version: 1,
        total: current.total,
      });
      this.#enqueueBatchEvent(batchId, () =>
        this.#publishBatchActivity(batchId, activity));
    }
  }

  #rememberUnownedBatchActivity(batchId: string, activity: BatchActivityV1): void {
    if (
      !this.#unownedBatchActivities.has(batchId) &&
      this.#unownedBatchActivities.size >= MAX_PENDING_BATCH_EVENTS
    ) {
      const oldest = this.#unownedBatchActivities.keys().next().value;
      if (typeof oldest === "string") this.#unownedBatchActivities.delete(oldest);
    }
    this.#unownedBatchActivities.set(batchId, activity);
  }

  #enqueueBatchEvent(batchId: string, publish: () => Promise<void>): void {
    const previous = this.#batchQueues.get(batchId) ?? Promise.resolve();
    const next = previous.then(publish, publish).catch(() => undefined);
    this.#batchQueues.set(batchId, next);
    void next.then(() => {
      if (this.#batchQueues.get(batchId) === next) {
        this.#batchQueues.delete(batchId);
      }
    });
  }

  async #publishBatchActivity(
    batchId: string,
    activity: BatchActivityV1,
  ): Promise<void> {
    if (!this.#active || this.#terminalBatches.has(batchId)) return;
    const owner = this.#batchOwners.get(batchId);
    if (
      owner === undefined ||
      !this.#entryCanReceiveBatch(owner, batchId) ||
      activity.batch_id !== batchId
    ) {
      return;
    }
    const parsed = batchActivitySchema.safeParse(activity);
    if (!parsed.success) return;
    const terminal = parsed.data.phase === "completed" ||
      parsed.data.phase === "cancelled" ||
      parsed.data.phase === "failed";
    this.#batchActivities.set(batchId, parsed.data);
    if (terminal) this.#terminalBatches.add(batchId);
    const delivered = this.#deliverBatchActivity(owner, batchId, parsed.data);
    if (terminal && delivered) {
      this.#releaseBatchCapture(owner, batchId);
    }
  }

  #deliverBatchActivity(
    entry: SenderEntry,
    batchId: string,
    activity: BatchActivityV1,
  ): boolean {
    const eventValue = { activity, batch_id: batchId };
    const eventSchema = ipcContract[ipcChannels.batchSubscribe].event;
    if (!eventSchema.safeParse(eventValue).success) return false;
    if (!entry.readyBatches.has(batchId)) {
      const pending = entry.pendingBatchEvents.get(batchId) ?? [];
      pending.push(eventValue);
      if (pending.length > MAX_PENDING_BATCH_EVENTS) pending.shift();
      entry.pendingBatchEvents.set(batchId, pending);
      return false;
    }
    try {
      entry.send(ipcChannels.batchSubscribe, eventValue);
      return true;
    } catch {
      this.#invalidateEntry(entry);
      return false;
    }
  }

  #entryCanReceiveBatch(entry: SenderEntry, batchId: string): boolean {
    if (
      !this.#active ||
      !entry.active ||
      !entry.batches.has(batchId) ||
      this.#batchOwners.get(batchId) !== entry
    ) {
      return false;
    }
    if (this.#isSenderDestroyed(entry.sender) || !this.#isCurrentFrame(entry.frame)) {
      this.#invalidateEntry(entry);
      return false;
    }
    return true;
  }

  #enqueueTaskEvent(taskId: string, publish: () => Promise<void>): void {
    const previous = this.#taskQueues.get(taskId) ?? Promise.resolve();
    const next = previous.then(publish, publish).catch(() => undefined);
    this.#taskQueues.set(taskId, next);
    void next.then(() => {
      if (this.#taskQueues.get(taskId) === next) {
        this.#taskQueues.delete(taskId);
      }
    });
  }

  #hasTaskOwner(taskId: string): boolean {
    return [...this.#entries.values()].some((entry) =>
      entry.active && entry.tasks.has(taskId));
  }

  async #publishTaskEvent(
    utilityEvent: Extract<
      UtilityEvent,
      { type: "task.event" | "task.failed" | "task.interrupted" }
    >,
  ): Promise<void> {
    if (!this.#active) {
      return;
    }
    const projected = utilityEvent.type === "task.event"
      ? utilityEvent.event.kind === "pipeline"
        ? projectTaskActivity(utilityEvent.event.event)
        : undefined
      : utilityEvent.type === "task.failed"
        ? taskActivitySchema.parse({
          action: "Task failed",
          error: utilityEvent.error,
          event_type: "failed",
          progress: 0,
        })
        : taskActivitySchema.parse({
          action: "Utility restarting",
          event_type: "interrupted",
          progress: 0,
        });
    if (projected === undefined) {
      return;
    }

    const terminal = terminalKind(projected);
    const currentTerminal = this.#terminalTasks.get(utilityEvent.task_id);
    if (
      currentTerminal !== undefined &&
      !(currentTerminal === "completed" && terminal === "completed")
    ) {
      return;
    }
    if (terminal !== undefined) {
      this.#terminalTasks.set(utilityEvent.task_id, terminal);
    }

    for (const entry of [...this.#entries.values()]) {
      if (!this.#entryCanReceive(entry, utilityEvent.task_id)) {
        continue;
      }
      const activity = projected.event_type === "completed"
        ? await this.#completedActivityFor(entry, utilityEvent.task_id, projected)
        : projected;
      if (
        activity === undefined ||
        !this.#entryCanReceive(entry, utilityEvent.task_id)
      ) {
        continue;
      }
      this.#deliverTaskActivity(entry, utilityEvent.task_id, activity);
    }
  }

  async #completedActivityFor(
    entry: SenderEntry,
    taskId: string,
    activity: Extract<TaskActivity, { event_type: "completed" }>,
  ): Promise<TaskActivity | undefined> {
    const previous = entry.playbackAccesses.get(taskId);
    if (previous !== undefined) {
      entry.playbackAccesses.delete(taskId);
      this.#revokePlayback(previous);
    }

    let authorized:
      | { readonly access: ActivePlaybackAccess; readonly playback: PlaybackRef }
      | undefined;
    try {
      const publication = playableFinalPublication(activity.output);
      if (publication.taskId !== taskId) {
        throw new Error("Task mismatch");
      }
      authorized = await this.#dependencies.playbackAccess.authorize(
        publication.artifact,
        publication.path,
        publication.size,
        taskId,
      );
      const playback = playbackRefSchema.parse(authorized.playback);
      if (
        playback.task_id !== taskId ||
        playback.digest !== publication.artifact.digest
      ) {
        throw new Error("Playback mismatch");
      }
      if (!this.#entryCanReceive(entry, taskId)) {
        this.#revokePlayback(authorized.access);
        return undefined;
      }
      const parsed = taskActivitySchema.safeParse({ ...activity, playback });
      if (!parsed.success) {
        this.#revokePlayback(authorized.access);
        return activity;
      }
      entry.playbackAccesses.set(taskId, authorized.access);
      return parsed.data;
    } catch {
      if (authorized !== undefined) {
        this.#revokePlayback(authorized.access);
      }
      return activity;
    }
  }

  #deliverTaskActivity(
    entry: SenderEntry,
    taskId: string,
    activity: TaskActivity,
  ): void {
    const eventValue = { event: activity, task_id: taskId };
    const eventSchema = ipcContract[ipcChannels.taskSubscribe].event;
    if (eventSchema === undefined || !eventSchema.safeParse(eventValue).success) {
      return;
    }
    if (!entry.readyTasks.has(taskId)) {
      const pending = entry.pendingTaskEvents.get(taskId) ?? [];
      pending.push(eventValue);
      if (pending.length > MAX_PENDING_TASK_EVENTS) {
        pending.shift();
      }
      entry.pendingTaskEvents.set(taskId, pending);
      return;
    }
    try {
      entry.send(ipcChannels.taskSubscribe, eventValue);
    } catch {
      this.#invalidateEntry(entry);
    }
  }

  #entryCanReceive(entry: SenderEntry, taskId: string): boolean {
    if (!this.#active || !entry.active || !entry.tasks.has(taskId)) {
      return false;
    }
    if (this.#isSenderDestroyed(entry.sender) || !this.#isCurrentFrame(entry.frame)) {
      this.#invalidateEntry(entry);
      return false;
    }
    return true;
  }

  #revokePlayback(access: ActivePlaybackAccess): void {
    try {
      this.#dependencies.playbackAccess.revoke(access);
    } catch {
      // Playback remains bounded by its absolute registry expiry.
    }
  }

  #isSenderDestroyed(sender: IpcSender): boolean {
    try {
      return this.#dependencies.senderLifecycle.isDestroyed(sender);
    } catch {
      return true;
    }
  }

  #isCurrentFrame(frame: TrustedSenderSnapshot): boolean {
    const current = resolveTrustedSender(
      frame.frame,
      this.#dependencies.appOrigin,
      this.#dependencies.frameResolver,
    );
    return (
      current !== undefined &&
      current.frameToken === frame.frameToken &&
      current.processId === frame.processId &&
      current.routingId === frame.routingId
    );
  }

  #requireActive(): void {
    if (!this.#active) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable");
    }
  }

  #requireSearchConnectors(): void {
    this.#requireActive();
  }

  #requireUtilityReady(): void {
    this.#requireActive();
    if (!this.#dependencies.utilityHealth.isReady()) {
      throw new IpcFailure("DESKTOP_FOUNDATION_UTILITY_NOT_READY", "Service unavailable");
    }
    this.#requireActive();
  }

  async #authorizePreview(
    pending: PendingPreview,
    preview: PreviewRef,
  ): Promise<void> {
    if (
      !pending.entry.active ||
      !this.#isCurrentFrame(pending.entry.frame)
    ) {
      this.#invalidateEntry(pending.entry);
      return;
    }
    try {
      await this.#dependencies.previewAccess.authorize(preview);
    } catch {
      this.#rejectPreview(
        pending,
        new IpcFailure("MEDIA_RESOURCES_PREVIEW_UNAVAILABLE", "Preview unavailable"),
      );
      return;
    }
    if (
      !this.#active ||
      pending.settled ||
      this.#pendingPreviews.get(pending.requestId) !== pending ||
      !pending.entry.active ||
      !this.#isCurrentFrame(pending.entry.frame)
    ) {
      if (pending.entry.active) {
        this.#invalidateEntry(pending.entry);
      }
      try {
        this.#dependencies.previewAccess.revoke(preview.id);
      } catch {
        // The capability remains bounded by its own expiry if revocation fails.
      }
      return;
    }
    this.#settlePreview(pending);
    pending.resolve(preview);
  }

  #cancelPreview(pending: PendingPreview, invalidateEntry: boolean): void {
    if (pending.settled) {
      return;
    }
    this.#settlePreview(pending, invalidateEntry);
    this.#requestPreviewCancellation(pending.taskId);
    pending.reject(
      new IpcFailure("MEDIA_RESOURCES_PREVIEW_CANCELLED", "Preview cancelled"),
    );
  }

  async #createPreview(
    request: IpcRequest<typeof ipcChannels.templatePreview>,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<PreviewRef> {
    this.#requireUtilityReady();
    const templates = await this.#listTemplates();
    this.#requireUtilityReady();
    const template = templates.find(
      (candidate) =>
        candidate.id === request.bundle.id &&
        candidate.version === request.bundle.version &&
        candidate.digest === request.bundle.digest,
    );
    if (template === undefined) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }

    let parameters: Readonly<Record<string, boolean | number | string>>;
    try {
      parameters = validateTemplateParameters(
        parameterSchemas(template.parameters),
        request.parameters,
      );
    } catch {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
    }
    const normalizedRequest = {
      bundle: request.bundle,
      parameters,
      resources: request.resources,
    };
    const fingerprint = canonicalJson(normalizedRequest);
    const entry = this.#getOrCreateEntry(sender, frame, send);
    const current = entry.pendingPreview;
    if (current !== undefined) {
      if (current.fingerprint === fingerprint) {
        throw new IpcFailure(
          "MEDIA_RESOURCES_PREVIEW_IN_PROGRESS",
          "Preview already requested",
        );
      }
      this.#cancelPreview(current, false);
    }

    const taskId = this.#dependencies.nextTaskId();
    const command = parseCommand({
      ...this.#commandMetadata(),
      bundle: request.bundle,
      expected_canvas: {
        height: template.canvas.height,
        width: template.canvas.width,
      },
      parameters,
      resource_grants: request.resources,
      task_id: taskId,
      type: "preview.create",
    });
    let resolvePreview!: (preview: PreviewRef) => void;
    let rejectPreview!: (error: IpcFailure) => void;
    const result = new Promise<PreviewRef>((resolve, reject) => {
      resolvePreview = resolve;
      rejectPreview = reject;
    });
    const pending: PendingPreview = {
      entry,
      fingerprint,
      reject: rejectPreview,
      requestId: command.request_id,
      resolve: resolvePreview,
      settled: false,
      taskId,
      terminalSeen: false,
    };
    entry.pendingPreview = pending;
    this.#pendingPreviews.set(pending.requestId, pending);
    try {
      this.#dependencies.utility.request(command);
    } catch {
      this.#rejectPreview(
        pending,
        new IpcFailure("MEDIA_RESOURCES_PREVIEW_UNAVAILABLE", "Preview unavailable"),
      );
    }
    return result;
  }

  async #listTemplates(): Promise<readonly TemplateSummary[]> {
    if (this.#templateCatalogPromise !== undefined) {
      return this.#templateCatalogPromise;
    }
    const loading = this.#loadTemplates();
    this.#templateCatalogPromise = loading;
    try {
      return await loading;
    } catch (error) {
      if (this.#templateCatalogPromise === loading) {
        this.#templateCatalogPromise = undefined;
      }
      throw error;
    }
  }

  async #loadTemplates(): Promise<readonly TemplateSummary[]> {
    let candidates: unknown;
    try {
      candidates = await this.#dependencies.templateCatalog.list();
    } catch {
      throw new IpcFailure("MEDIA_RESOURCES_PREVIEW_UNAVAILABLE", "Preview unavailable");
    }
    let parsed: ReturnType<
      (typeof ipcContract)[typeof ipcChannels.templateList]["response"]["safeParse"]
    >;
    try {
      parsed = ipcContract[ipcChannels.templateList].response.safeParse({
        ok: true,
        value: { templates: candidates },
      });
    } catch {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", "Request failed");
    }
    if (!parsed.success || !parsed.data.ok) {
      throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", "Request failed");
    }
    return parsed.data.value.templates;
  }

  #claimPreviewTerminal(pending: PendingPreview): boolean {
    if (pending.settled || pending.terminalSeen) {
      return false;
    }
    pending.terminalSeen = true;
    return true;
  }

  #rejectPreview(pending: PendingPreview, error: IpcFailure): void {
    if (pending.settled) {
      return;
    }
    this.#settlePreview(pending);
    pending.reject(error);
  }

  #requestPreviewCancellation(taskId: string): void {
    try {
      this.#dependencies.utility.request(
        parseCommand({
          ...this.#commandMetadata(),
          task_id: taskId,
          type: "task.cancel",
        }),
      );
    } catch {
      // The local promise is already cancelled; Utility supervision owns recovery.
    }
  }

  #settlePreview(
    pending: PendingPreview,
    invalidateEntry = true,
  ): void {
    if (pending.settled) {
      return;
    }
    pending.settled = true;
    if (this.#pendingPreviews.get(pending.requestId) === pending) {
      this.#pendingPreviews.delete(pending.requestId);
    }
    if (pending.entry.pendingPreview === pending) {
      pending.entry.pendingPreview = undefined;
    }
    if (
      invalidateEntry &&
      pending.entry.active &&
      pending.entry.tasks.size === 0 &&
      pending.entry.batches.size === 0
    ) {
      this.#invalidateEntry(pending.entry);
    }
  }

  #releaseOwnedRoutes(): void {
    for (const channel of [...this.#ownedRoutes]) {
      const handler = this.#routes.get(channel);
      if (handler === undefined) {
        this.#ownedRoutes.delete(channel);
        continue;
      }
      try {
        this.#dependencies.ipcMain.exchangeHandler(channel, handler, undefined);
        this.#ownedRoutes.delete(channel);
      } catch {
        // The strong adapter CAS contract keeps the route unchanged and retryable.
      }
    }
  }

  #retainPendingCleanup(): void {
    if (this.#ownedRoutes.size > 0 || this.#deferredCleanup.size > 0) {
      retainCleanup(this.#dependencies.ipcMain, this.#pendingCleanup);
    }
  }

  #retryDeferredCleanup(): void {
    for (const disposer of [...this.#deferredCleanup]) {
      try {
        disposer();
        this.#deferredCleanup.delete(disposer);
      } catch {
        // A later idempotent dispose retries retained cleanup ownership.
      }
    }
  }

  #runOrDefer(disposer: Dispose): void {
    try {
      disposer();
    } catch {
      this.#deferredCleanup.add(disposer);
    }
  }
}

function credentialForProfile(
  profile: SafeProviderProfileV4,
  credential: IpcRequest<
    typeof ipcChannels.providerCredentialSet
  >["credential"],
  purpose?: "model-catalog",
): ProviderCredentialInput {
  if (purpose === "model-catalog") {
    if (profile.provider_id === "volcengine-agent-plan" && profile.template_id === "volcengine-agent-plan" && credential.kind === "volcengine-access-secret") return credential;
    throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
  }
  if (
    profile.credential_kind === "bearer" && credential.kind === "bearer"
  ) {
    return credential.secret;
  }
  if (
    profile.credential_kind === "api-key" && credential.kind === "api-key"
  ) {
    return { kind: "api-key", secret: credential.secret };
  }
  if (
    profile.credential_kind === "kling-access-secret" &&
    credential.kind === "kling-access-secret"
  ) {
    return credential;
  }
  throw new IpcFailure("DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request");
}

function terminalKind(
  activity: TaskActivity,
): "cancelled" | "completed" | "failed" | undefined {
  switch (activity.event_type) {
    case "cancelled":
    case "completed":
    case "failed":
      return activity.event_type;
    case "interrupted":
    case "progress":
    case "running":
      return undefined;
  }
}

function playableFinalPublication(
  value: unknown,
): {
  readonly artifact: ArtifactRef;
  readonly path: string;
  readonly size: number;
  readonly taskId: string;
} {
  const actionTransfer = actionTransferOutputSchema.safeParse(value);
  if (actionTransfer.success) {
    return {
      artifact: actionTransfer.data.final_video.artifact,
      path: actionTransfer.data.final_video.path,
      size: actionTransfer.data.final_video.size,
      taskId: actionTransfer.data.task_id,
    };
  }
  const imageToVideo = imageToVideoOutputSchema.safeParse(value);
  if (imageToVideo.success) {
    return {
      artifact: imageToVideo.data.final_video.artifact,
      path: imageToVideo.data.final_video.path,
      size: imageToVideo.data.final_video.size,
      taskId: imageToVideo.data.task_id,
    };
  }
  const digitalHuman = digitalHumanOutputSchema.safeParse(value);
  if (digitalHuman.success) {
    return {
      artifact: digitalHuman.data.final_video.artifact,
      path: digitalHuman.data.final_video.path,
      size: digitalHuman.data.final_video.size,
      taskId: digitalHuman.data.task_id,
    };
  }
  const output = standardOutputSchema.or(assetBasedOutputSchema).parse(value);
  const finalItems = output.inventory.filter((item) =>
    item.operation === "final" &&
    item.path === output.storyboard.final_video_path &&
    sameArtifact(item.artifact, output.final_video) &&
    item.size_bytes === output.size_bytes
  );
  if (finalItems.length !== 1) {
    throw new Error("Final artifact mismatch");
  }
  return {
    artifact: output.final_video,
    path: finalItems[0]!.path,
    size: output.size_bytes,
    taskId: output.task_id,
  };
}

function sameArtifact(left: ArtifactRef, right: ArtifactRef): boolean {
  return left.digest === right.digest &&
    left.id === right.id &&
    left.kind === right.kind &&
    left.schema_version === right.schema_version &&
    left.task_id === right.task_id;
}

function resourceIdentity(reference: ResourceRef): string {
  return `${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}`;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function parameterSchemas(
  schemas: TemplateSummary["parameters"],
): Readonly<Record<string, TemplateParameterSchema>> {
  return Object.fromEntries(
    Object.entries(schemas).map(([name, schema]) => [
      name,
      {
        ...(schema.default === undefined
          ? {}
          : { default: schema.default }),
        ...(schema.enum === undefined ? {} : { enum: schema.enum }),
        ...(!("maximum" in schema) || schema.maximum === undefined
          ? {}
          : { maximum: schema.maximum }),
        ...(!("minimum" in schema) || schema.minimum === undefined
          ? {}
          : { minimum: schema.minimum }),
        type: schema.type,
      } satisfies TemplateParameterSchema,
    ]),
  );
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalValue(item));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        )
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

export function registerIpcHandlers(dependencies: IpcHandlerDependencies): Registration {
  retryPendingCleanup(dependencies.ipcMain);
  const previous = registrations.get(dependencies.ipcMain);
  const registration = new HandlerRegistration(dependencies);
  const rollback = new Set<Dispose>();

  try {
    registration.attachUtilityIngress();
    registration.attachUpdateIngress();
    for (const channel of invokeChannels) {
      const expected = previous?.routes.get(channel);
      const replacement = registration.routes.get(channel);
      if (
        replacement === undefined ||
        !dependencies.ipcMain.exchangeHandler(channel, expected, replacement)
      ) {
        throw new Error("route exchange failed");
      }
      rollback.add(() => {
        dependencies.ipcMain.exchangeHandler(channel, replacement, expected);
      });
    }
  } catch {
    registration.dispose();
    for (const action of [...rollback].reverse()) {
      try {
        action();
      } catch {
        retainCleanup(dependencies.ipcMain, action);
      }
    }
    throw new Error("IPC handler registration failed");
  }

  registration.activate();
  registrations.set(dependencies.ipcMain, registration);
  previous?.retireAfterReplacement();
  return registration;
}
