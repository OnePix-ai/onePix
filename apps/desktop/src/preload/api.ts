import { workspaceFilesChangedSchema, type WorkspaceGrantViewV1 } from "@onepix/contracts";
import {
  ipcChannels,
  ipcContract,
  taskWorkspaceSelectionSchema,
  type AgentDocumentViewV1,
  type IpcChannel,
  type IpcRequest,
  type IpcResponse,
  type BatchActivityV1,
  type ProviderModelCatalogRefresh,
  type ProviderModelCapabilityProbeResultV1,
  providerVoiceCatalogResultSchema,
  type ProviderVoiceCatalogResult,
  type ProjectFilePageV1,
  type ProjectFolderSelectionV1,
  type RendererProjectSummaryV1,
  type TaskWorkspaceSelectionV1,
  type TaskActivity,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import type {
  ProjectId,
  ResourceRef,
  TaskId,
  TaskWorkspaceRecordV1,
} from "@onepix/domain";
import type { WorkflowCatalogEntry } from "@onepix/model-ports";

import { sanitizeSettingsForRenderer } from "../shared/settings-sanitizer.js";
import {
  createUpdatesApi,
  type UpdatesApi,
} from "./update-api.js";
import {
  createAgentApi,
  type AgentApi,
} from "./agent-api.js";
import {
  createTaskSessionApi,
  type TaskSessionApi,
} from "./task-session-api.js";
import type { IpcRendererPort } from "./ipc-renderer-port.js";
import { cloneAndFreezeProviderModelCatalogRefresh } from "../shared/provider-model-refresh.js";

export type { IpcRendererPort } from "./ipc-renderer-port.js";

type IpcSuccessValue<Channel extends IpcChannel> = Extract<
  IpcResponse<Channel>,
  { ok: true }
>["value"];

type TaskEventEnvelope = ReturnType<
  NonNullable<(typeof ipcContract)[typeof ipcChannels.taskSubscribe]["event"]>["parse"]
>;
type BatchEventEnvelope = ReturnType<
  NonNullable<(typeof ipcContract)[typeof ipcChannels.batchSubscribe]["event"]>["parse"]
>;

export type { TaskActivity } from "@onepix/contracts";
export type BatchActivity = BatchActivityV1;
export type TaskEvent = TaskActivity;
export type BatchEvent = BatchActivity;

type EventListener<Event> = (event: Event) => void;

interface EventSubscription<Event> {
  active: boolean;
  disposePortListener: (() => void) | undefined;
  flushing: boolean;
  readonly listener: EventListener<Event>;
  owners: number;
  readonly queue: Event[];
  ready: boolean;
  readonly id: string;
}

export interface OnePixApi {
  agent: AgentApi;
  taskSession: TaskSessionApi;
  cliSkill?: {
    status(): Promise<IpcSuccessValue<typeof ipcChannels.cliSkillStatus>>;
    install(agentIds: IpcRequest<typeof ipcChannels.cliSkillInstall>["agent_ids"]): Promise<IpcSuccessValue<typeof ipcChannels.cliSkillInstall>>;
    download(): Promise<IpcSuccessValue<typeof ipcChannels.cliSkillDownload>>;
  };
  app: {
    openRepository(): Promise<void>;
    copyVideoScreenshot(pngBase64: string): Promise<void>;
  };
  batch: {
    start(
      input: IpcRequest<typeof ipcChannels.batchStart>["input"],
      workspace: TaskWorkspaceSelectionV1,
      taskSessionId?: IpcRequest<typeof ipcChannels.taskStart>["task_session_id"],
      creationAuthorization?: IpcRequest<typeof ipcChannels.taskStart>["creation_authorization"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.batchStart>>;
    cancel(
      batchId: IpcRequest<typeof ipcChannels.batchCancel>["batch_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.batchCancel>>;
    subscribe(
      batchId: IpcRequest<typeof ipcChannels.batchSubscribe>["batch_id"],
      listener: (event: BatchEvent) => void,
    ): () => void;
  };
  health: {
    get(): Promise<IpcSuccessValue<typeof ipcChannels.healthGet>>;
  };
  taskResources: {
    settings(request:IpcRequest<typeof ipcChannels.taskResourcesSettings>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesSettings>>;
    list(request:IpcRequest<typeof ipcChannels.taskResourcesList>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesList>>;
    resolve(request:IpcRequest<typeof ipcChannels.taskResourcesResolve>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesResolve>>;
    read(request:IpcRequest<typeof ipcChannels.taskResourcesRead>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesRead>>;
    importKnowledge(request:IpcRequest<typeof ipcChannels.taskResourcesImport>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesImport>>;
    importSkill(request:IpcRequest<typeof ipcChannels.taskResourcesImportSkill>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesImportSkill>>;
    exportSkill(request:IpcRequest<typeof ipcChannels.taskResourcesExportSkill>):Promise<IpcSuccessValue<typeof ipcChannels.taskResourcesExportSkill>>;
  };
  project: {
    materialFiles?(request:IpcRequest<typeof ipcChannels.materialFiles>):Promise<IpcSuccessValue<typeof ipcChannels.materialFiles>>;
    materialScopes?():Promise<readonly ProjectId[]>;
    getWorkspaceGrant?(taskSessionId: string): Promise<WorkspaceGrantViewV1>;
    updateWorkspaceGrant?(taskSessionId: string, expectedRevision: number, writablePrefixes: string[], revoked: boolean, sourceReadRevoked?: boolean, pathPermissions?: WorkspaceGrantViewV1["path_permissions"]): Promise<WorkspaceGrantViewV1>;
    onFilesChanged?(scope: WorkspaceFileScopeV1, listener: (paths?: readonly string[]) => void): () => void;
    pickFolder(): Promise<ProjectFolderSelectionV1 | undefined>;
    create(selectionId: string, displayName: string): Promise<RendererProjectSummaryV1>;
    list(): Promise<readonly RendererProjectSummaryV1[]>;
    relocate(
      projectId: ProjectId,
      expectedRevision: number,
    ): Promise<RendererProjectSummaryV1 | undefined>;
    remove(
      projectId: ProjectId,
      expectedRevision: number,
    ): Promise<{ readonly removed: boolean }>;
    rename(
      projectId: ProjectId,
      displayName: string,
      expectedRevision: number,
    ): Promise<RendererProjectSummaryV1>;
    listFiles(
      scope: WorkspaceFileScopeV1,
      parentNodeId: string | null,
      cursor: string | null,
    ): Promise<ProjectFilePageV1>;
    previewFile(
      scope: WorkspaceFileScopeV1,
      nodeId: string,
      view?: IpcRequest<typeof ipcChannels.projectFilePreview>["view"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.projectFilePreview>>;
    referenceFile(
      scope: WorkspaceFileScopeV1,
      nodeId: string,
      taskId: TaskId,
      purpose?: IpcRequest<typeof ipcChannels.projectFileReference>["purpose"] | IpcRequest<typeof ipcChannels.projectFileReference>["analysis_selection"],
    ): Promise<{ readonly display_name: string; readonly resource: ResourceRef }>;
    referenceFileForAgent(
      scope: WorkspaceFileScopeV1,
      nodeId: string,
      planning: Omit<IpcRequest<typeof ipcChannels.projectFileAgentReference>, "scope" | "node_id">,
    ): Promise<AgentDocumentViewV1>;
    importMessageImage?(taskSessionId:string,mediaType:import("@onepix/domain").TaskMessageImage["media_type"],base64:string,displayName?:string):Promise<import("@onepix/domain").TaskAgentFileReference>;
    previewMessageImage?(taskSessionId:string,reference:import("@onepix/domain").TaskAgentFileReference):Promise<{media_type:import("@onepix/domain").TaskMessageImage["media_type"];base64:string}>;
    captureFileForCreation?(
      scope:WorkspaceFileScopeV1,nodeId:string|null,taskSessionId?:string,
    ):Promise<import("@onepix/domain").TaskAgentFileReference>;
    captureAttachment?(
      scope:WorkspaceFileScopeV1,file:File,taskSessionId?:string,
    ):Promise<IpcSuccessValue<typeof ipcChannels.projectAttachmentCapture>>;
    openFolder(scope: WorkspaceFileScopeV1): Promise<void>;
    renameTask(
      taskId: TaskId,
      displayTitle: string,
    ): Promise<TaskWorkspaceRecordV1>;
  };
  history: {
    deleteTask(
      taskId: IpcRequest<typeof ipcChannels.historyDeleteTask>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyDeleteTask>>;
    exportTask(
      taskId: IpcRequest<typeof ipcChannels.historyExportTask>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyExportTask>>;
    get(
      taskId: IpcRequest<typeof ipcChannels.historyGet>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyGet>>;
    list(
      query: IpcRequest<typeof ipcChannels.historyList>["query"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyList>>;
    resourceUsage(
      taskId: IpcRequest<typeof ipcChannels.taskResourceUsage>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskResourceUsage>>;
    recoverDownload(
      input: IpcRequest<typeof ipcChannels.historyRecoverDownload>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyRecoverDownload>>;
    saveVideo(
      taskId: IpcRequest<typeof ipcChannels.historySaveVideo>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historySaveVideo>>;
  };
  providers: {
    actionTransferCatalog(): Promise<
      IpcSuccessValue<
        typeof ipcChannels.providerActionTransferCatalog
      >["capabilities"]
    >;
    catalog(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerCatalog>["providers"]
    >;
    capabilityCatalog(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerCapabilityCatalog>
    >;
    create(
      command: IpcRequest<typeof ipcChannels.providerCreate>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerCreate>>;
    i2vCatalog(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerI2vCatalog>["capabilities"]
    >;
    list(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerList>["profiles"]
    >;
    settings(): Promise<IpcSuccessValue<typeof ipcChannels.providerList>>;
    probeModelCapabilities(
      request: IpcRequest<typeof ipcChannels.providerModelCapabilityProbe>,
    ): Promise<ProviderModelCapabilityProbeResultV1>;
    refreshModels(
      profileId: IpcRequest<
        typeof ipcChannels.providerModelRefresh
      >["profile_id"],
    ): Promise<ProviderModelCatalogRefresh>;
    refreshVoices(
      profileId: IpcRequest<
        typeof ipcChannels.providerVoiceRefresh
      >["profile_id"],
      modelId: IpcRequest<
        typeof ipcChannels.providerVoiceRefresh
      >["model_id"],
    ): Promise<ProviderVoiceCatalogResult>;
    remove(
      command: IpcRequest<typeof ipcChannels.providerRemove>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerRemove>>;
    setCredential(
      profileId: IpcRequest<
        typeof ipcChannels.providerCredentialSet
      >["profile_id"],
      credential: IpcRequest<
        typeof ipcChannels.providerCredentialSet
      >["credential"],
      purpose?: "model-catalog",
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerCredentialSet>>;
    setDefault(
      command: IpcRequest<typeof ipcChannels.providerSetDefault>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerSetDefault>>;
    setAgentDefault(
      command: IpcRequest<typeof ipcChannels.providerAgentDefaultSet>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerAgentDefaultSet>>;
    setGlobalModelSettings(
      command: IpcRequest<typeof ipcChannels.providerGlobalModelSettingsSet>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerGlobalModelSettingsSet>>;
    templates(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerTemplateList>["templates"]
    >;
    test(
      profileId: IpcRequest<typeof ipcChannels.providerTest>["profile_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerTest>>;
    update(
      command: IpcRequest<typeof ipcChannels.providerUpdate>,
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerList>["profiles"][number]>;
    voices(
      profileId: IpcRequest<
        typeof ipcChannels.providerVoiceList
      >["profile_id"],
      modelId: IpcRequest<
        typeof ipcChannels.providerVoiceList
      >["model_id"],
    ): Promise<ProviderVoiceCatalogResult>;
    workflowCatalog(): Promise<readonly WorkflowCatalogEntry[]>;
    refreshWorkflows(
      profileId: IpcRequest<
        typeof ipcChannels.providerWorkflowRefresh
      >["profile_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerWorkflowRefresh>>;
  };
  task: {
    productionManifest?(request: IpcRequest<typeof ipcChannels.productionManifest>): Promise<IpcSuccessValue<typeof ipcChannels.productionManifest>>;
    prepare(): Promise<IpcSuccessValue<typeof ipcChannels.taskPrepare>>;
    start(
      taskId: IpcRequest<typeof ipcChannels.taskStart>["task_id"],
      input: IpcRequest<typeof ipcChannels.taskStart>["input"],
      workspace: TaskWorkspaceSelectionV1,
      taskSessionId?: IpcRequest<typeof ipcChannels.taskStart>["task_session_id"],
      creationAuthorization?: IpcRequest<typeof ipcChannels.taskStart>["creation_authorization"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskStart>>;
    cancel(
      taskId: IpcRequest<typeof ipcChannels.taskCancel>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskCancel>>;
    resume(
      taskId: IpcRequest<typeof ipcChannels.taskResume>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskResume>>;
    subscribe(
      taskId: IpcRequest<typeof ipcChannels.taskSubscribe>["task_id"],
      listener: (event: TaskEvent) => void,
    ): () => void;
  };
  resource: {
    select(
      taskId: IpcRequest<typeof ipcChannels.resourceSelect>["task_id"],
      kind: IpcRequest<typeof ipcChannels.resourceSelect>["kind"],
      purpose?: IpcRequest<typeof ipcChannels.resourceSelect>["purpose"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.resourceSelect>>;
    selectAssets(
      taskId: IpcRequest<typeof ipcChannels.resourceSelectAssets>["task_id"],
      analysisSelection?: IpcRequest<typeof ipcChannels.resourceSelectAssets>["analysis_selection"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.resourceSelectAssets>>;
    selectImages(
      taskId: IpcRequest<typeof ipcChannels.resourceSelectImages>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.resourceSelectImages>>;
  };
  searchConnectors?: {
    get(): Promise<IpcSuccessValue<typeof ipcChannels.searchConnectorGet>>;
    removeCredential(
      connectorId: IpcRequest<typeof ipcChannels.searchConnectorRemoveCredential>["connector_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.searchConnectorRemoveCredential>>;
    setCredential(
      connectorId: IpcRequest<typeof ipcChannels.searchConnectorSetCredential>["connector_id"],
      secret: string,
    ): Promise<IpcSuccessValue<typeof ipcChannels.searchConnectorSetCredential>>;
    setEnabled(
      connectorId: IpcRequest<typeof ipcChannels.searchConnectorSetEnabled>["connector_id"],
      enabled: boolean,
    ): Promise<IpcSuccessValue<typeof ipcChannels.searchConnectorSetEnabled>>;
    setPrimary(
      connectorId: IpcRequest<typeof ipcChannels.searchConnectorSetPrimary>["connector_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.searchConnectorSetPrimary>>;
    test(
      connectorId: IpcRequest<typeof ipcChannels.searchConnectorTest>["connector_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.searchConnectorTest>>;
  };
  settings: {
    voiceInput?(request:IpcRequest<typeof ipcChannels.voiceInput>):Promise<IpcSuccessValue<typeof ipcChannels.voiceInput>>;
    get(): Promise<IpcSuccessValue<typeof ipcChannels.settingsGet>["settings"]>;
    update(
      settings: IpcRequest<typeof ipcChannels.settingsUpdate>["settings"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.settingsUpdate>["settings"]>;
  };
  storage: {
    cacheStatus(): Promise<IpcSuccessValue<typeof ipcChannels.storageCacheStatus>>;
    clearCache(): Promise<IpcSuccessValue<typeof ipcChannels.storageCacheClear>>;
  };
  templates: {
    list(): Promise<
      IpcSuccessValue<typeof ipcChannels.templateList>["templates"]
    >;
    preview(
      request: IpcRequest<typeof ipcChannels.templatePreview>,
    ): Promise<
      IpcSuccessValue<typeof ipcChannels.templatePreview>["preview"]
    >;
  };
  updates: UpdatesApi;
}

export class OnePixApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "OnePixApiError";
  }
}

const desktopFoundationFailureMessages = new Map<string, string>([
  ["CONFIG_MISSING", "History task is unavailable"],
  ["INPUT_INVALID", "Invalid request"],
  ["DESKTOP_FOUNDATION_IPC_INVALID_COMMAND", "Request failed"],
  ["DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", "Invalid request"],
  ["DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", "Request failed"],
  ["DESKTOP_FOUNDATION_IPC_INTERNAL", "Request failed"],
  ["DESKTOP_FOUNDATION_IPC_UNAVAILABLE", "Service unavailable"],
  ["DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER", "Request failed"],
  ["DESKTOP_FOUNDATION_UTILITY_NOT_READY", "Service unavailable"],
  ["APPROVAL_FAILED", "Library approval unavailable"],
  ["MEDIA_RESOURCES_PREVIEW_CANCELLED", "Preview cancelled"],
  ["MEDIA_RESOURCES_PREVIEW_FAILED", "Template preview failed"],
  ["MEDIA_RESOURCES_PREVIEW_IN_PROGRESS", "Preview already requested"],
  ["MEDIA_RESOURCES_PREVIEW_UNAVAILABLE", "Preview unavailable"],
  ["PROVIDER_ALIAS_CONFLICT", "Provider mutation rejected"],
  ["PROVIDER_ALIAS_EXHAUSTED", "Provider mutation rejected"],
  ["PROVIDER_CONFIGURATION_FAILED", "Provider mutation rejected"],
  ["PROVIDER_CREDENTIAL_INVALID", "Provider mutation rejected"],
  ["PROVIDER_DEFAULT_INVALID", "Provider mutation rejected"],
  ["PROVIDER_PROFILE_CREATE_INVALID", "Provider mutation rejected"],
  ["PROVIDER_PROFILE_DEFAULT", "Provider mutation rejected"],
  ["PROVIDER_PROFILE_NOT_FOUND", "Provider mutation rejected"],
  ["PROVIDER_PROFILE_REFERENCED", "Provider mutation rejected"],
  ["PROVIDER_PROFILE_REMOVE_INVALID", "Provider mutation rejected"],
  ["PROVIDER_PROFILE_UPDATE_INVALID", "Provider mutation rejected"],
  ["PROJECT_CONFLICT", "Project operation failed"],
  ["PROJECT_FILE_INVALID_NODE", "Project operation failed"],
  ["PROJECT_FILE_SCAN_LIMIT", "Project operation failed"],
  ["PROJECT_FILE_UNAVAILABLE", "Project operation failed"],
  ["PROJECT_INVALID_SELECTION", "Project operation failed"],
  ["PROJECT_NAME_CONFLICT", "Project operation failed"],
  ["PROJECT_UNAVAILABLE", "Project operation failed"],
  ["NOT_FOUND", "Library record unavailable"],
  ["STORAGE_FAILED", "History task data is unavailable"],
  ["TASK_WORKSPACE_UNAVAILABLE", "Project operation failed"],
  ["TASK_CANCELLED", "History request cancelled"],
  ["TASK_INTERRUPTED", "History service unavailable"],
]);

function invalidRequest(): OnePixApiError {
  return new OnePixApiError("DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
}

function invalidResponse(): OnePixApiError {
  return new OnePixApiError("DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE", "Request failed");
}

function unavailable(): OnePixApiError {
  return new OnePixApiError("DESKTOP_FOUNDATION_PRELOAD_UNAVAILABLE", "Service unavailable");
}

function desktopFoundationFailure(
  _channel: IpcChannel,
  code: string,
): OnePixApiError {
  const message = desktopFoundationFailureMessages.get(code);
  return message === undefined
    ? new OnePixApiError("DESKTOP_FOUNDATION_PRELOAD_FAILURE", "Request failed")
    : new OnePixApiError(code, message);
}

function validateRequest<Channel extends IpcChannel>(
  channel: Channel,
  request: unknown,
): IpcRequest<Channel> {
  try {
    const parsed = ipcContract[channel].request.safeParse(request);
    if (parsed.success) {
      return parsed.data as IpcRequest<Channel>;
    }
  } catch {
    // Contract failures never surface candidate values or parser diagnostics.
  }
  throw invalidRequest();
}

function validateResponse<Channel extends IpcChannel>(
  channel: Channel,
  response: unknown,
): IpcResponse<Channel> {
  try {
    const parsed = ipcContract[channel].response.safeParse(response);
    if (parsed.success) {
      return parsed.data as IpcResponse<Channel>;
    }
  } catch {
    // Contract failures never surface candidate values or parser diagnostics.
  }
  throw invalidResponse();
}

function parseTaskEvent(value: unknown): TaskEventEnvelope | undefined {
  const eventSchema = ipcContract[ipcChannels.taskSubscribe].event;
  if (eventSchema === undefined) {
    return undefined;
  }
  try {
    const parsed = eventSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseBatchEvent(value: unknown): BatchEventEnvelope | undefined {
  const eventSchema = ipcContract[ipcChannels.batchSubscribe].event;
  try {
    const parsed = eventSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const ignoreThenSettlement = (): void => undefined;

function observeThenableOnce(value: unknown): unknown {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return undefined;
  }

  let then: unknown;
  try {
    then = Reflect.get(value, "then");
  } catch {
    return undefined;
  }
  if (typeof then !== "function") {
    return undefined;
  }
  try {
    return Reflect.apply(then, value, [ignoreThenSettlement, ignoreThenSettlement]);
  } catch {
    return undefined;
  }
}

function notifyListener<Event>(listener: EventListener<Event>, event: Event): void {
  let result: unknown;
  try {
    result = (listener as (event: Event) => unknown)(event);
  } catch {
    return;
  }
  const directThenReturn = observeThenableOnce(result);
  observeThenableOnce(directThenReturn);
}

export function createOnePixApi(port: IpcRendererPort, pathForFile?: (file: File) => string): OnePixApi {
  const requiredWorkspace = (
    workspace: TaskWorkspaceSelectionV1,
  ): TaskWorkspaceSelectionV1 => {
    try {
      return taskWorkspaceSelectionSchema.parse(workspace);
    } catch {
      throw invalidRequest();
    }
  };
  const invoke = async <Channel extends IpcChannel>(
    channel: Channel,
    request: unknown,
  ): Promise<IpcSuccessValue<Channel>> => {
    const parsedRequest = validateRequest(channel, request);
    return invokeValidated(channel, parsedRequest);
  };

  const invokeValidated = async <Channel extends IpcChannel>(
    channel: Channel,
    request: IpcRequest<Channel>,
  ): Promise<IpcSuccessValue<Channel>> => {
    let response: unknown;
    try {
      response = await port.invoke(channel, request);
    } catch {
      throw unavailable();
    }

    const parsedResponse = validateResponse(channel, response);
    if (!parsedResponse.ok) {
      throw desktopFoundationFailure(channel, parsedResponse.error.code);
    }
    return parsedResponse.value as IpcSuccessValue<Channel>;
  };

  const createSubscriptionRegistry = <Event>(options: {
    readonly channel:
      | typeof ipcChannels.batchSubscribe
      | typeof ipcChannels.taskSubscribe;
    readonly parseEnvelope: (
      value: unknown,
    ) => { readonly event: Event; readonly id: string } | undefined;
    readonly register: (id: string) => Promise<unknown>;
    readonly validateId: (value: string) => string;
  }): ((id: string, listener: EventListener<Event>) => () => void) => {
    const subscriptions = new Map<
      string,
      Map<EventListener<Event>, EventSubscription<Event>>
    >();

    const forget = (subscription: EventSubscription<Event>): void => {
      const listeners = subscriptions.get(subscription.id);
      if (listeners?.get(subscription.listener) !== subscription) return;
      listeners.delete(subscription.listener);
      if (listeners.size === 0) subscriptions.delete(subscription.id);
    };

    const deactivate = (subscription: EventSubscription<Event>): void => {
      if (!subscription.active) return;
      subscription.active = false;
      subscription.ready = false;
      subscription.owners = 0;
      subscription.queue.length = 0;
      forget(subscription);
      const disposePortListener = subscription.disposePortListener;
      subscription.disposePortListener = undefined;
      if (disposePortListener !== undefined) {
        try {
          disposePortListener();
        } catch {
          // The receiver is already inactive, so cleanup remains idempotent.
        }
      }
    };

    const flush = (subscription: EventSubscription<Event>): void => {
      if (!subscription.active || !subscription.ready || subscription.flushing) {
        return;
      }
      subscription.flushing = true;
      try {
        while (subscription.active && subscription.queue.length > 0) {
          const event = subscription.queue.shift();
          if (event !== undefined) notifyListener(subscription.listener, event);
        }
      } finally {
        subscription.flushing = false;
      }
    };

    const ownerDisposer = (
      subscription: EventSubscription<Event>,
    ): (() => void) => {
      let owned = true;
      return () => {
        if (!owned) return;
        owned = false;
        if (!subscription.active) return;
        subscription.owners -= 1;
        if (subscription.owners === 0) deactivate(subscription);
      };
    };

    return (candidateId, listener) => {
      const id = options.validateId(candidateId);
      if (typeof listener !== "function") throw invalidRequest();
      const existing = subscriptions.get(id)?.get(listener);
      if (existing !== undefined && existing.active) {
        existing.owners += 1;
        return ownerDisposer(existing);
      }

      const subscription: EventSubscription<Event> = {
        active: true,
        disposePortListener: undefined,
        flushing: false,
        id,
        listener,
        owners: 1,
        queue: [],
        ready: false,
      };
      const receive = (value: unknown): void => {
        if (!subscription.active) return;
        const envelope = options.parseEnvelope(value);
        if (envelope === undefined || envelope.id !== id) return;
        subscription.queue.push(envelope.event);
        flush(subscription);
      };
      try {
        const disposer = port.subscribe(options.channel, receive);
        if (typeof disposer !== "function") {
          deactivate(subscription);
          throw unavailable();
        }
        subscription.disposePortListener = disposer;
      } catch {
        deactivate(subscription);
        throw unavailable();
      }

      const listeners = subscriptions.get(id) ?? new Map();
      listeners.set(listener, subscription);
      subscriptions.set(id, listeners);
      void options.register(id).then(
        () => {
          if (!subscription.active) return;
          subscription.ready = true;
          flush(subscription);
        },
        () => deactivate(subscription),
      );
      return ownerDisposer(subscription);
    };
  };

  const subscribeTask = createSubscriptionRegistry<TaskEvent>({
    channel: ipcChannels.taskSubscribe,
    parseEnvelope: (value) => {
      const envelope = parseTaskEvent(value);
      return envelope === undefined
        ? undefined
        : { event: envelope.event, id: envelope.task_id };
    },
    register: (taskId) => {
      const request = validateRequest(ipcChannels.taskSubscribe, {
        task_id: taskId,
      });
      return invokeValidated(ipcChannels.taskSubscribe, request);
    },
    validateId: (taskId) => validateRequest(
      ipcChannels.taskSubscribe,
      { task_id: taskId },
    ).task_id,
  });
  const subscribeBatch = createSubscriptionRegistry<BatchEvent>({
    channel: ipcChannels.batchSubscribe,
    parseEnvelope: (value) => {
      const envelope = parseBatchEvent(value);
      return envelope === undefined
        ? undefined
        : { event: envelope.activity, id: envelope.batch_id };
    },
    register: (batchId) => {
      const request = validateRequest(ipcChannels.batchSubscribe, {
        batch_id: batchId,
      });
      return invokeValidated(ipcChannels.batchSubscribe, request);
    },
    validateId: (batchId) => validateRequest(
      ipcChannels.batchSubscribe,
      { batch_id: batchId },
    ).batch_id,
  });

  return Object.freeze({
    agent: createAgentApi(port),
    taskSession: createTaskSessionApi(port),
    cliSkill: Object.freeze({
      status: () => invoke(ipcChannels.cliSkillStatus, {}),
      install: (agentIds: IpcRequest<typeof ipcChannels.cliSkillInstall>["agent_ids"]) => invoke(ipcChannels.cliSkillInstall, { agent_ids: agentIds }),
      download: () => invoke(ipcChannels.cliSkillDownload, {}),
    }),
    app: Object.freeze({
      openRepository: async () => {
        await invoke(ipcChannels.appOpenRepository, {});
      },
      copyVideoScreenshot: async (pngBase64: string) => {
        await invoke(ipcChannels.appCopyVideoScreenshot, { png_base64: pngBase64 });
      },
    }),
    batch: Object.freeze({
      start: async (
        input: IpcRequest<typeof ipcChannels.batchStart>["input"],
        workspace: TaskWorkspaceSelectionV1,
        taskSessionId?: IpcRequest<typeof ipcChannels.taskStart>["task_session_id"],
        creationAuthorization?: IpcRequest<typeof ipcChannels.taskStart>["creation_authorization"],
      ) => invoke(ipcChannels.batchStart, {
        ...(taskSessionId===undefined?{}:{task_session_id:taskSessionId}),
        ...(creationAuthorization===undefined?{}:{creation_authorization:creationAuthorization}),
        input,
        workspace: requiredWorkspace(workspace),
      }),
      cancel: (
        batchId: IpcRequest<typeof ipcChannels.batchCancel>["batch_id"],
      ) => invoke(ipcChannels.batchCancel, { batch_id: batchId }),
      subscribe: subscribeBatch,
    }),
    health: Object.freeze({
      get: () => invoke(ipcChannels.healthGet, {}),
    }),
    history: Object.freeze({
      deleteTask: (
        taskId: IpcRequest<typeof ipcChannels.historyDeleteTask>["task_id"],
      ) => invoke(ipcChannels.historyDeleteTask, { task_id: taskId }),
      exportTask: (
        taskId: IpcRequest<typeof ipcChannels.historyExportTask>["task_id"],
      ) => invoke(ipcChannels.historyExportTask, { task_id: taskId }),
      get: (
        taskId: IpcRequest<typeof ipcChannels.historyGet>["task_id"],
      ) => invoke(ipcChannels.historyGet, { task_id: taskId }),
      list: (
        query: IpcRequest<typeof ipcChannels.historyList>["query"],
      ) => invoke(ipcChannels.historyList, { query }),
      resourceUsage: (
        taskId: IpcRequest<typeof ipcChannels.taskResourceUsage>["task_id"],
      ) => invoke(ipcChannels.taskResourceUsage, { task_id: taskId }),
      recoverDownload: (
        input: IpcRequest<typeof ipcChannels.historyRecoverDownload>,
      ) => invoke(ipcChannels.historyRecoverDownload, input),
      saveVideo: (
        taskId: IpcRequest<typeof ipcChannels.historySaveVideo>["task_id"],
      ) => invoke(ipcChannels.historySaveVideo, { task_id: taskId }),
    }),
    taskResources: Object.freeze({
      settings:(request:IpcRequest<typeof ipcChannels.taskResourcesSettings>)=>invoke(ipcChannels.taskResourcesSettings,request),
      list:(request:IpcRequest<typeof ipcChannels.taskResourcesList>)=>invoke(ipcChannels.taskResourcesList,request),
      resolve:(request:IpcRequest<typeof ipcChannels.taskResourcesResolve>)=>invoke(ipcChannels.taskResourcesResolve,request),
      read:(request:IpcRequest<typeof ipcChannels.taskResourcesRead>)=>invoke(ipcChannels.taskResourcesRead,request),
      importKnowledge:(request:IpcRequest<typeof ipcChannels.taskResourcesImport>)=>invoke(ipcChannels.taskResourcesImport,request),
      importSkill:(request:IpcRequest<typeof ipcChannels.taskResourcesImportSkill>)=>invoke(ipcChannels.taskResourcesImportSkill,request),
      exportSkill:(request:IpcRequest<typeof ipcChannels.taskResourcesExportSkill>)=>invoke(ipcChannels.taskResourcesExportSkill,request),
    }),
    project: Object.freeze({
      getWorkspaceGrant: (taskSessionId: string) => invoke(ipcChannels.workspaceGrantGet, { task_session_id: taskSessionId }),
      updateWorkspaceGrant: (taskSessionId: string, expectedRevision: number, writablePrefixes: string[], revoked: boolean, sourceReadRevoked?: boolean, pathPermissions?: WorkspaceGrantViewV1["path_permissions"]) => invoke(ipcChannels.workspaceGrantUpdate, { task_session_id: taskSessionId, expected_revision: expectedRevision, writable_prefixes: writablePrefixes, revoked, ...(sourceReadRevoked === undefined ? {} : {source_read_revoked: sourceReadRevoked}), ...(pathPermissions === undefined ? {} : { path_permissions: pathPermissions }) }),
      onFilesChanged: (scope: WorkspaceFileScopeV1, listener: (paths?: readonly string[]) => void) => port.subscribe(ipcChannels.workspaceFilesChanged, value => {
        const parsed = workspaceFilesChangedSchema.safeParse(value);
        if (parsed.success && parsed.data.scope.kind === scope.kind && (scope.kind === "global" || parsed.data.scope.kind === "project" && parsed.data.scope.project_id === scope.project_id)) listener(parsed.data.paths);
      }),
      pickFolder: async () => {
        const value = await invoke(ipcChannels.projectPickFolder, {});
        return Object.keys(value).length === 0
          ? undefined
          : value as ProjectFolderSelectionV1;
      },
      create: (
        selectionId: IpcRequest<
          typeof ipcChannels.projectCreate
        >["selection_id"],
        displayName: IpcRequest<
          typeof ipcChannels.projectCreate
        >["display_name"],
      ) => invoke(ipcChannels.projectCreate, {
        display_name: displayName,
        selection_id: selectionId,
      }),
      list: async () => (await invoke(ipcChannels.projectList, {})).projects,
      relocate: async (
        projectId: ProjectId,
        expectedRevision: number,
      ) => {
        const value = await invoke(ipcChannels.projectRelocate, {
          expected_revision: expectedRevision,
          project_id: projectId,
        });
        return Object.keys(value).length === 0
          ? undefined
          : value as RendererProjectSummaryV1;
      },
      remove: (projectId: ProjectId, expectedRevision: number) =>
        invoke(ipcChannels.projectRemove, {
          expected_revision: expectedRevision,
          project_id: projectId,
        }),
      rename: (
        projectId: ProjectId,
        displayName: string,
        expectedRevision: number,
      ) => invoke(ipcChannels.projectRename, {
        display_name: displayName,
        expected_revision: expectedRevision,
        project_id: projectId,
      }),
      listFiles: (
        scope: WorkspaceFileScopeV1,
        parentNodeId: string | null,
        cursor: string | null,
      ) => invoke(ipcChannels.projectFilesList, {
        cursor,
        node_id: parentNodeId,
        scope,
      }),
      materialFiles: (request:IpcRequest<typeof ipcChannels.materialFiles>)=>invoke(ipcChannels.materialFiles,request),
      materialScopes: async () => {
        const value = await invoke(ipcChannels.materialFiles, { kind: "list_scopes" });
        if (value.kind !== "scopes") throw Error("material_scopes_invalid");
        return value.project_ids;
      },
      previewFile: (
        scope: WorkspaceFileScopeV1,
        nodeId: string,
        view?: IpcRequest<typeof ipcChannels.projectFilePreview>["view"],
      ) => invoke(ipcChannels.projectFilePreview, {
        node_id: nodeId, scope, ...(view === undefined ? {} : { view }),
      }),
      referenceFile: (
        scope: WorkspaceFileScopeV1,
        nodeId: string,
        taskId: TaskId,
        purpose?: IpcRequest<typeof ipcChannels.projectFileReference>["purpose"] | IpcRequest<typeof ipcChannels.projectFileReference>["analysis_selection"],
      ) => invoke(ipcChannels.projectFileReference, {
        ...(typeof purpose === "string" ? { purpose } : purpose ? { analysis_selection: purpose } : {}),
        node_id: nodeId,
        scope,
        task_id: taskId,
      }),
      referenceFileForAgent: (
        scope: WorkspaceFileScopeV1,
        nodeId: string,
        planning: Omit<IpcRequest<typeof ipcChannels.projectFileAgentReference>, "scope" | "node_id">,
      ) => invoke(ipcChannels.projectFileAgentReference, {
        ...planning,
        node_id: nodeId,
        scope,
      }),
      importMessageImage:(taskSessionId:string,mediaType:import("@onepix/domain").TaskMessageImage["media_type"],base64:string,displayName?:string)=>invoke(ipcChannels.projectMessageImageImport,{task_session_id:taskSessionId,media_type:mediaType,base64,...(displayName?{display_name:displayName}:{})}),
      previewMessageImage:(taskSessionId:string,reference:import("@onepix/domain").TaskAgentFileReference)=>invoke(ipcChannels.projectMessageImagePreview,{task_session_id:taskSessionId,reference}),
      captureFileForCreation:(scope:WorkspaceFileScopeV1,nodeId:string|null,taskSessionId?:string)=>invoke(ipcChannels.projectFileCreationReference,{scope,node_id:nodeId,...(taskSessionId?{task_session_id:taskSessionId}:{})}),
      async captureAttachment(scope: WorkspaceFileScopeV1, file: File, taskSessionId?: string) {
        if (!pathForFile) throw unavailable();
        // Never accept a renderer-provided path or send the path back to the page.
        const absolute_path = pathForFile(file);
        const target = { scope, ...(taskSessionId ? { task_session_id: taskSessionId } : {}) };
        if (absolute_path) return invoke(ipcChannels.projectAttachmentCapture, {
          ...target, source: {kind:"local", absolute_path},
        });
        if (file.size > 16 * 1024 * 1024) return {status:"rejected", reason:"attachment_too_large"} as const;
        return invoke(ipcChannels.projectAttachmentCapture, {
          ...target, source: {kind:"clipboard", name:file.name, bytes:new Uint8Array(await file.arrayBuffer())},
        });
      },
      openFolder: async (scope: WorkspaceFileScopeV1) => {
        await invoke(ipcChannels.projectFolderOpen, { scope });
      },
      renameTask: (taskId: TaskId, displayTitle: string) =>
        invoke(ipcChannels.taskRename, {
          display_name: displayTitle,
          task_id: taskId,
        }),
    }),
    providers: Object.freeze({
      actionTransferCatalog: async () =>
        (await invoke(
          ipcChannels.providerActionTransferCatalog,
          {},
        )).capabilities,
      catalog: async () =>
        (await invoke(ipcChannels.providerCatalog, {})).providers,
      capabilityCatalog: () =>
        invoke(ipcChannels.providerCapabilityCatalog, {}),
      create: (command: IpcRequest<typeof ipcChannels.providerCreate>) =>
        invoke(ipcChannels.providerCreate, command),
      i2vCatalog: async () =>
        (await invoke(ipcChannels.providerI2vCatalog, {})).capabilities,
      list: async () => (await invoke(ipcChannels.providerList, {})).profiles,
      settings: () => invoke(ipcChannels.providerList, {}),
      probeModelCapabilities: async (
        request: IpcRequest<typeof ipcChannels.providerModelCapabilityProbe>,
      ) => {
        const parsed = validateRequest(ipcChannels.providerModelCapabilityProbe, request);
        const result = await invokeValidated(ipcChannels.providerModelCapabilityProbe, parsed);
        if (result.profile_id !== parsed.profile_id || result.model_id !== parsed.model_id ||
            parsed.probe_authorization.max_calls === 1 && result.vision_observation !== undefined) {
          throw invalidResponse();
        }
        return result;
      },
      refreshModels: async (
        profileId: IpcRequest<
          typeof ipcChannels.providerModelRefresh
        >["profile_id"],
      ) => {
        try {
          return cloneAndFreezeProviderModelCatalogRefresh(
            await invoke(ipcChannels.providerModelRefresh, {
              profile_id: profileId,
            }),
          );
        } catch (error) {
          if (error instanceof OnePixApiError) throw error;
          throw invalidResponse();
        }
      },
      refreshVoices: async (
        profileId: IpcRequest<
          typeof ipcChannels.providerVoiceRefresh
        >["profile_id"],
        modelId: IpcRequest<
          typeof ipcChannels.providerVoiceRefresh
        >["model_id"],
      ) => {
        try {
          return providerVoiceCatalogResultSchema.parse(
            await invoke(ipcChannels.providerVoiceRefresh, {
              model_id: modelId,
              profile_id: profileId,
            }),
          );
        } catch (error) {
          if (error instanceof OnePixApiError) throw error;
          throw invalidResponse();
        }
      },
      remove: (command: IpcRequest<typeof ipcChannels.providerRemove>) =>
        invoke(ipcChannels.providerRemove, command),
      setCredential: (
        profileId: IpcRequest<
          typeof ipcChannels.providerCredentialSet
        >["profile_id"],
        credential: IpcRequest<
          typeof ipcChannels.providerCredentialSet
        >["credential"],
        purpose?: "model-catalog",
      ) => invoke(ipcChannels.providerCredentialSet, {
        credential,
        profile_id: profileId,
        ...(purpose === undefined ? {} : { purpose }),
      }),
      setDefault: (
        command: IpcRequest<typeof ipcChannels.providerSetDefault>,
      ) => invoke(ipcChannels.providerSetDefault, command),
      setAgentDefault: (
        command: IpcRequest<typeof ipcChannels.providerAgentDefaultSet>,
      ) => invoke(ipcChannels.providerAgentDefaultSet, command),
      setGlobalModelSettings: (
        command: IpcRequest<typeof ipcChannels.providerGlobalModelSettingsSet>,
      ) => invoke(ipcChannels.providerGlobalModelSettingsSet, command),
      templates: async () =>
        (await invoke(ipcChannels.providerTemplateList, {})).templates,
      test: (
        profileId: IpcRequest<typeof ipcChannels.providerTest>["profile_id"],
      ) => invoke(ipcChannels.providerTest, { profile_id: profileId }),
      update: async (command: IpcRequest<typeof ipcChannels.providerUpdate>) => {
        const updated = await invoke(ipcChannels.providerUpdate, command);
        const profiles = (await invoke(ipcChannels.providerList, {})).profiles;
        const profile = profiles.find(({ profile_id }) =>
          profile_id === updated.profile_id
        );
        if (profile === undefined) throw invalidResponse();
        return profile;
      },
      voices: async (
        profileId: IpcRequest<
          typeof ipcChannels.providerVoiceList
        >["profile_id"],
        modelId: IpcRequest<
          typeof ipcChannels.providerVoiceList
        >["model_id"],
      ) => {
        try {
          return providerVoiceCatalogResultSchema.parse(
            await invoke(ipcChannels.providerVoiceList, {
              model_id: modelId,
              profile_id: profileId,
            }),
          );
        } catch (error) {
          if (error instanceof OnePixApiError) throw error;
          throw invalidResponse();
        }
      },
      workflowCatalog: async () =>
        (await invoke(ipcChannels.providerWorkflowCatalog, {})).workflows,
      refreshWorkflows: (
        profileId: IpcRequest<
          typeof ipcChannels.providerWorkflowRefresh
        >["profile_id"],
      ) => invoke(ipcChannels.providerWorkflowRefresh, {
        profile_id: profileId,
      }),
    }),
    resource: Object.freeze({
      select: (
        taskId: IpcRequest<typeof ipcChannels.resourceSelect>["task_id"],
        kind: IpcRequest<typeof ipcChannels.resourceSelect>["kind"],
        purpose?: IpcRequest<typeof ipcChannels.resourceSelect>["purpose"],
      ) => invoke(ipcChannels.resourceSelect, { kind, task_id: taskId, ...(purpose ? { purpose } : {}) }),
      selectAssets: (
        taskId: IpcRequest<typeof ipcChannels.resourceSelectAssets>["task_id"],
      analysisSelection?: IpcRequest<typeof ipcChannels.resourceSelectAssets>["analysis_selection"],
      ) => invoke(ipcChannels.resourceSelectAssets, { task_id: taskId, ...(analysisSelection && { analysis_selection: analysisSelection }) }),
      selectImages: (
        taskId: IpcRequest<typeof ipcChannels.resourceSelectImages>["task_id"],
      ) => invoke(ipcChannels.resourceSelectImages, { task_id: taskId }),
    }),
    searchConnectors: Object.freeze({
      get: () => invoke(ipcChannels.searchConnectorGet, {}),
      removeCredential: (
        connectorId: IpcRequest<
          typeof ipcChannels.searchConnectorRemoveCredential
        >["connector_id"],
      ) => invoke(ipcChannels.searchConnectorRemoveCredential, {
        connector_id: connectorId,
      }),
      setCredential: (
        connectorId: IpcRequest<
          typeof ipcChannels.searchConnectorSetCredential
        >["connector_id"],
        secret: string,
      ) => invoke(ipcChannels.searchConnectorSetCredential, {
        connector_id: connectorId,
        secret,
      }),
      setEnabled: (
        connectorId: IpcRequest<
          typeof ipcChannels.searchConnectorSetEnabled
        >["connector_id"],
        enabled: boolean,
      ) => invoke(ipcChannels.searchConnectorSetEnabled, {
        connector_id: connectorId,
        enabled,
      }),
      setPrimary: (
        connectorId: IpcRequest<
          typeof ipcChannels.searchConnectorSetPrimary
        >["connector_id"],
      ) => invoke(ipcChannels.searchConnectorSetPrimary, {
        connector_id: connectorId,
      }),
      test: (
        connectorId: IpcRequest<
          typeof ipcChannels.searchConnectorTest
        >["connector_id"],
      ) => invoke(ipcChannels.searchConnectorTest, {
        connector_id: connectorId,
      }),
    }),
    settings: Object.freeze({
      voiceInput:(request:IpcRequest<typeof ipcChannels.voiceInput>)=>invoke(ipcChannels.voiceInput, request),
      get: async () =>
        sanitizeSettingsForRenderer(
          (await invoke(ipcChannels.settingsGet, {})).settings,
        ) as IpcSuccessValue<typeof ipcChannels.settingsGet>["settings"],
      update: async (
        settings: IpcRequest<typeof ipcChannels.settingsUpdate>["settings"],
      ) =>
        sanitizeSettingsForRenderer(
          (await invoke(ipcChannels.settingsUpdate, { settings })).settings,
        ) as IpcSuccessValue<typeof ipcChannels.settingsUpdate>["settings"],
    }),
    storage: Object.freeze({
      cacheStatus: () => invoke(ipcChannels.storageCacheStatus, {}),
      clearCache: () => invoke(ipcChannels.storageCacheClear, {}),
    }),
    task: Object.freeze({
      productionManifest: (request: IpcRequest<typeof ipcChannels.productionManifest>) => invoke(ipcChannels.productionManifest, request),
      prepare: () => invoke(ipcChannels.taskPrepare, {}),
      start: async (
        taskId: IpcRequest<typeof ipcChannels.taskStart>["task_id"],
        input: IpcRequest<typeof ipcChannels.taskStart>["input"],
        workspace: TaskWorkspaceSelectionV1,
        taskSessionId?: IpcRequest<typeof ipcChannels.taskStart>["task_session_id"],
        creationAuthorization?: IpcRequest<typeof ipcChannels.taskStart>["creation_authorization"],
      ) => invoke(ipcChannels.taskStart, {
        ...(taskSessionId === undefined ? {} : { task_session_id: taskSessionId }),
        ...(creationAuthorization === undefined ? {} : { creation_authorization: creationAuthorization }),
        input,
        task_id: taskId,
        workspace: requiredWorkspace(workspace),
      }),
      cancel: (
        taskId: IpcRequest<typeof ipcChannels.taskCancel>["task_id"],
      ) => invoke(ipcChannels.taskCancel, { task_id: taskId }),
      resume: (
        taskId: IpcRequest<typeof ipcChannels.taskResume>["task_id"],
      ) => invoke(ipcChannels.taskResume, { task_id: taskId }),
      subscribe: subscribeTask,
    }),
    templates: Object.freeze({
      list: async () => (await invoke(ipcChannels.templateList, {})).templates,
      preview: async (
        request: IpcRequest<typeof ipcChannels.templatePreview>,
      ) =>
        (await invoke(ipcChannels.templatePreview, request)).preview,
    }),
    updates: createUpdatesApi(port, invoke),
  });
}
