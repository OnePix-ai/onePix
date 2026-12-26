import { createLocalVoice } from "@onepix/node-engine/voice";
import { conversationPreferences } from "@onepix/contracts/settings";
import {ManagedAssetStorage} from "../../../../packages/node-engine/src/internal/shared/managed-asset-storage.js";
import {MaterialFileHost} from "../../../../packages/node-engine/src/internal/main/material-files.js";
import {NativeCreationFileReferences} from "../../../../packages/node-engine/src/internal/main/creation-file-references.js";
import {createProductEntryAssemblyDiagnostic} from "../../../../packages/node-engine/src/internal/utility/product-entry-assembly-diagnostic.js";
import {createProductEntryResearchFetch,createProductEntryBrowserForward} from "./product-entry-research-transport-fixture.js";
import { NativeSourceClient } from "../../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import { initializeNativeGlobalWorkspace } from "@onepix/persistence";
import { FileCreationResearchStore } from "@onepix/persistence";
import { CreatorResearchAuthority } from "./creator-research-authority.js";
import { CreatorResearchHost } from "./creator-research-host.js";
import { CreatorResearchBrowser } from "./creator-research-browser.js";
import { CreatorResearchImportHost } from "./creator-research-import.js";
import { configureAgentRecordLeasePort } from "@onepix/persistence";
import { NativeAgentRecordLeasePort } from "../native-fs-guard/record-client.js";
import { FileWorkspaceOperationStore } from "@onepix/persistence";
import { WorkspaceHost } from "./workspace-host.js";
import { WorkspaceAuthority } from "./workspace-authority.js";
import { WorkspaceBridgeHost } from "./workspace-bridge-host.js";
import { NativeWorkspaceClient } from "../native-fs-guard/workspace-client.js";
import { NativeFsGuardResolver } from "../native-fs-guard/resolver.js";
import { workspaceBridgeCommandSchema, type WorkspaceMessagePort } from "../shared/workspace-bridge.js";
import { TaskResourceUtilityClient } from "./task-resource-utility-client.js";
import { resolvePlanningWorkspace } from "./planning-workspace-resolution.js";
import { randomUUID } from "node:crypto";
import { lookup as resolveResearchHostname } from "node:dns/promises";
import { appendFileSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { CliSkillService } from "./cli-skill-service.js";
import { desktopAgentCliPaths } from "./agent-cli-paths.js";
import { openDesktopCredentials, openCliCredentialStorage } from "./local-credential-storage.js";
import { createDesktopManifestService } from "./production-manifest.js";

import {
  actionTransferInputSchema,
  assetBasedInputSchema,
  digitalHumanInputSchema,
  imageToVideoInputSchema,
  standardInputSchema,
  type CapabilitySelection,
} from "@onepix/application";
import {
  createProviderConfigSnapshot,
  listProviderTemplates,
} from "@onepix/provider-adapters";
import {
  ipcChannels,
  productIdentity,
  utilityCommandSchema,
  type HistoryMediaDescriptorV1,
  type HistoryMediaRefV1,
  type TaskResourceTarget,
  type UtilityCommand,
  type UtilityEvent,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import {
  type ResourceScope,
  type ArtifactRef,
  type PlaybackRef,
  type PreviewRef,
} from "@onepix/domain";
import {
  BrowserWindow,
  MessageChannelMain,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  protocol,
  powerSaveBlocker,
  safeStorage,
  session,
  shell,
  utilityProcess,
  webFrameMain,
  type WebPreferences,
} from "electron";
import {
  CompositeTemplateBundleLoader,
  ImmutableTemplateCatalog,
} from "@onepix/resources/node";
import {
  FileDocumentStore,
  FilePlanningAttachmentStore,
  FileTaskSessionStore,
  FileWorkspaceOwnerStore,
  FileAssetCatalogStore,
  FsArtifactStore,
  FsProjectRepository,
  FsTaskResourceUsageStore,
  FsTaskStore,
  FsTaskWorkspaceStore,
  TaskResourceStore,
  type DocumentCreationReceipt,
} from "@onepix/persistence";

import { createAtomicFileAdapter } from "./atomic-file-adapter.js";
import { prepareOnePixUserDataLayout } from "./onepix-user-data-bootstrap.js";
import { OnePixCacheService } from "./onepix-cache-service.js";
import { ingestProjectAgentDocument } from "./project-agent-ingestion.js";
import { applyDeterministicElectronColorProfile } from "./electron-color-profile.js";
import {
  createMainWindow,
  type BrowserWindowOptions,
  type MainWindowAdapter,
  type MainWindowController,
} from "./create-main-window.js";
import { ResourceImportService } from "./resource-import-service.js";
import { SkillArchiveTransfer } from "./skill-archive-transfer.js";
import {
  ElectronIpcMainAdapter,
  createElectronCurrentFrameResolver,
  createElectronSenderLifecycleAdapter,
} from "./electron-main-adapters.js";
import {
  forkElectronUtilityChild,
  type UtilityProcessForkAdapter,
} from "./electron-utility-child.js";
import {
  createElectronSessionPolicyAdapter,
  type ElectronSessionLike,
} from "./electron-session-policy.js";
import {
  registerIpcHandlers,
  type IpcHandlerDependencies,
} from "./ipc-handlers.js";
import { createE2eRendererCapabilityCatalog } from
  "./provider-capability-catalog.js";
import {
  canonicalizeProtocolRoot,
  registerProtocolHandlers,
  type ProtocolRegistration,
} from "./protocols.js";
import {
  createPreviewAccessRegistry,
  createPreviewProtocolHandler,
  createHistoryMediaAccessRegistry,
  createHistoryMediaProtocolHandler,
  createPlaybackAccessRegistry,
  createPlaybackProtocolHandler,
  privilegedProtocolSchemes,
  type ActivePreviewAccess,
  type ActiveHistoryMediaAccess,
  type ActivePlaybackAccess,
  type HistoryMediaAccessRegistry,
  type PlaybackAccessRegistry,
  type PreviewAccessRegistry,
} from "./protocols/index.js";
import { resolveRendererRoot } from "./renderer-root.js";
import {
  MainRenderBridge,
  type MainBridgeMessagePort,
} from "./render-window/bridge.js";
import {
  installSessionPolicy,
  isTrustedAppDocumentUrl,
  trustedAppOrigin,
  trustedAppUrl,
} from "./security-policy.js";
import { PersistentSettingsService } from "./settings-service.js";
import { SearchConnectorSettingsService } from "./search-connector-settings-service.js";
import { ExternalSearchService } from "./external-search-service.js";
import { ExternalSearchFetchTransport } from "./external-search-fetch-transport.js";
import { PersistentProviderCredentialService } from "./provider-credential-service.js";
import { ProviderConfigurationCoordinator } from
  "./provider-configuration-coordinator.js";
import { ProviderVoiceCatalogStore } from
  "./provider-voice-catalog-store.js";
import {
  ProviderCredentialBridgeHost,
  openProviderCredentialBridgeGeneration,
} from "./provider-credential-bridge-host.js";
import {
  BrowserResearchBridgeHost,
  openBrowserResearchBridgeGeneration,
} from "./browser-research-bridge-host.js";
import {
  ExternalSearchBridgeHost,
  openExternalSearchBridgeGeneration,
} from "./external-search-bridge-host.js";
import { BrowserResearchHost } from "./browser-research-host.js";
import {
  ElectronResearchBrowserPageFactory,
  type ElectronResearchSessionLike,
  type ElectronResearchWebContentsLike,
} from "./electron-browser-research-page.js";
import { PersistentProviderSettingsService } from "./provider-settings-service.js";
import { ProviderUtilityClient } from "./provider-utility-client.js";
import { HistoryUtilityClient } from "./history-utility-client.js";
import { AgentUtilityClient } from "./agent-utility-client.js";
import { TaskSessionUtilityClient } from "./task-session-utility-client.js";
import { broadcastTaskSessionActivity, createTaskSessionActivityProjection } from "./task-session-activity.js";
import {
  AgentDocumentGrantReader,
  AgentDocumentImportService,
} from "./agent-document-import-service.js";
import { ProjectFileService } from "./project-file-service.js";
import { ProjectPreviewProtocol } from "./project-preview-protocol.js";
import { projectBrowserScheme } from "./project-browser-policy.js";
import { createRenderContentReader } from "./render-content-reader.js";
import { ProjectService } from "./project-service.js";
import { ProjectInformationService } from
  "./project-information-service.js";
import { NativeProjectMutationLease } from "./project-mutation-lease.js";
import { resolveHistoryVideoSaveSelection } from
  "./history-video-save-selection.js";
import { UtilitySupervisor } from "./utility-supervisor.js";
import { utilityReadinessTimeoutMs } from "./utility-readiness.js";
import { createNavigationRestoreController } from "./navigation-restore.js";
import { createRecoverableMainWindowAdapter, type RecoverableWindow } from "./recoverable-main-window.js";
import { restoreTrustedDocument } from "./restore-trusted-document.js";
import {
  selectDesktopUpdateAdapter,
  type UpdateSignaturePolicy,
} from "./disabled-update-adapter.js";
import {
  ElectronUpdateAdapter,
  updateChannelForVersion,
} from "./electron-update-adapter.js";
import { UpdateCoordinator } from "./update-coordinator.js";
import { applicationMenuTemplate, projectDirectoryPickerOptions, resolveDesktopLocale } from "./application-menu.js";
import { DesktopUpdatePresentation } from "./desktop-update-presentation.js";
import { createUpdateReminderScheduler } from "./update-reminders.js";
import { WorkflowActivityGate } from "./workflow-activity-gate.js";
import { ExecutionPowerGuard } from "./execution-power-guard.js";
import { createLogger } from "../shared/logging.js";
import { electronPublicUpdateFetch } from "./electron-public-update-fetch.js";
import { PublicInstallerCache } from "./public-installer-cache.js";
import { PublicReleaseUpdateAdapter } from "./public-release-update-adapter.js";
import {
  createCredentialBridgeCommand,
  type CredentialBridgeMessagePort,
} from "../shared/provider-credential-bridge.js";
import {
  createBrowserResearchBridgeCommand,
  type BrowserResearchMessagePort,
} from "../shared/browser-research-bridge.js";
import {
  createExternalSearchBridgeCommand,
  type ExternalSearchMessagePort,
} from "../shared/external-search-bridge.js";
import { readUtilityFixtureCapabilitySetting } from "../utility-execution-mode.js";
import { NativeFsGuardClient } from "../native-fs-guard/client.js";
import {
  nativeFsGuardTarget,
  resolveNativeFsGuardResourcesRoot,
} from "../native-fs-guard/startup.js";

declare const __ONEPIX_UPDATE_SIGNATURE_POLICY__: UpdateSignaturePolicy;

const e2eMode = process.env.ONEPIX_E2E_TEST_MODE === "1";
const utilityCrashKey = Symbol.for("onepix.e2e.crash-utility.v1");
const desktopDiagnosticsKey = Symbol.for("onepix.e2e.desktop-diagnostics.v1");
const providerCatalog = Object.freeze({
  list: () => Object.freeze([Object.freeze({
    adapter: Object.freeze({ id: "openai-compatible", version: "1.0.0" }),
    capabilities: Object.freeze(["text"] as const),
    config_schema_version: 1 as const,
    display_name: "OpenAI-compatible Text",
    provider_id: "openai-compatible",
    transport_kinds: Object.freeze(["https"] as const),
  })]),
});
const providerTemplateCatalog = Object.freeze({
  list: () => listProviderTemplates(),
});

const e2eNavigationState = {
  blockedNavigationUrls: [] as string[],
  fixtureCapabilities: false,
  fixtureDialogSelections: 0,
  fixtureImageSelections: 0,
  historyDeleteConfirmations: 0,
  historyExportSelections: 0,
  historyFixtureCapabilities: false,
  historyVideoSaveFixtureCapabilities: false,
  historyVideoSaveSelections: 0,
  restoreFailures: 0,
  taskStarts: [] as Array<{
    mode: string;
    pipelineId: string;
    pipelineVersion: string;
    providerSnapshotId: string;
    selections: Array<{
      purpose: string;
      selection: CapabilitySelection;
    }>;
    speechMode: string;
    taskId: string;
    visualProvider: string | null;
    voiceId?: string;
  }>,
  trustedDocumentGeneration: 0,
};
const e2eAgentTaskIds = new Set<string>();

const logger = createLogger(
  (record) => process.stderr.write(`${record}\n`),
  { clock: { now: () => new Date() }, process: "main" },
);

interface DesktopOwnership {
  voice?: ReturnType<typeof createLocalVoice>;
  nativeSource: NativeSourceClient | undefined;
  agentUtility: AgentUtilityClient | undefined;
  taskSessionUtility: TaskSessionUtilityClient | undefined;
  taskSessionActivitySubscription: (() => void) | undefined;
  workspaceBridgeDisposedSubscription: (() => void) | undefined;
  workspaceBridgeReadySubscription: (() => void) | undefined;
  workspaceBridgeHost: WorkspaceBridgeHost | undefined;
  browserResearchBridgeDisposedSubscription: (() => void) | undefined;
  browserResearchBridgeHost: BrowserResearchBridgeHost | undefined;
  browserResearchBridgeReadySubscription: (() => void) | undefined;
  credentialBridgeDisposedSubscription: (() => void) | undefined;
  credentialBridgeHost: ProviderCredentialBridgeHost | undefined;
  credentialBridgeReadySubscription: (() => void) | undefined;
  externalSearchBridgeDisposedSubscription: (() => void) | undefined;
  externalSearchBridgeHost: ExternalSearchBridgeHost | undefined;
  externalSearchBridgeReadySubscription: (() => void) | undefined;
  ipc: ReturnType<typeof registerIpcHandlers> | undefined;
  historyMediaAccess: HistoryMediaAccessController | undefined;
  historyUtility: HistoryUtilityClient | undefined;
  taskResourceUtility?: TaskResourceUtilityClient | undefined;
  playbackAccess: PlaybackAccessController | undefined;
  previewAccess: PreviewAccessController | undefined;
  providerUtility: ProviderUtilityClient | undefined;
  protocols: ProtocolRegistration | undefined;
  renderBridge: MainRenderBridge | undefined;
  renderSubscription: (() => void) | undefined;
  sessionPolicy: (() => void) | undefined;
  supervisor: UtilitySupervisor | undefined;
  updateActivity: WorkflowActivityGate | undefined;
  executionPower: ExecutionPowerGuard | undefined;
  updateCoordinator: UpdateCoordinator | undefined;
  updatePresentation: DesktopUpdatePresentation | undefined;
  disposeUpdateReminders: (() => Promise<void>) | undefined;
  menuSubscription: (() => void) | undefined;
  window: MainWindowController | undefined;
}

const ownership: DesktopOwnership = {
  nativeSource: undefined,
  agentUtility: undefined,
  taskSessionUtility: undefined,
  taskSessionActivitySubscription: undefined,
  workspaceBridgeDisposedSubscription: undefined,
  workspaceBridgeReadySubscription: undefined,
  workspaceBridgeHost: undefined,
  browserResearchBridgeDisposedSubscription: undefined,
  browserResearchBridgeHost: undefined,
  browserResearchBridgeReadySubscription: undefined,
  credentialBridgeDisposedSubscription: undefined,
  credentialBridgeHost: undefined,
  credentialBridgeReadySubscription: undefined,
  externalSearchBridgeDisposedSubscription: undefined,
  externalSearchBridgeHost: undefined,
  externalSearchBridgeReadySubscription: undefined,
  ipc: undefined,
  historyMediaAccess: undefined,
  historyUtility: undefined,
  playbackAccess: undefined,
  previewAccess: undefined,
  providerUtility: undefined,
  protocols: undefined,
  renderBridge: undefined,
  renderSubscription: undefined,
  sessionPolicy: undefined,
  supervisor: undefined,
  updateActivity: undefined,
  executionPower: undefined,
  updateCoordinator: undefined,
  updatePresentation: undefined,
  disposeUpdateReminders: undefined,
  menuSubscription: undefined,
  window: undefined,
};
let quitFinalized = false;
let shutdownPromise: Promise<void> | undefined;

const launchArguments = process.argv.slice(process.defaultApp ? 2 : 1);
app.setName(productIdentity.name);
app.setAppUserModelId(productIdentity.appId);
protocol.registerSchemesAsPrivileged([...privilegedProtocolSchemes, projectBrowserScheme]);
if (launchArguments[0] === "--onepix-agent") {
  app.commandLine.appendSwitch("force-color-profile", "srgb");
  // Optional research windows can close before the CLI has completed.
  app.on("window-all-closed", () => undefined);
  void import("./agent-cli.js")
    .then(({ runDesktopAgentCli }) => runDesktopAgentCli(launchArguments.slice(1)))
    .catch(() => {
      const output = JSON.stringify({ schema_version: 1, status: "unavailable", error: "HOST_UNAVAILABLE" }) + "\n";
      process.stdout.write(output, () => app.exit(4));
    });
} else {
  startDesktop();
}

function startDesktop(): void {
  const deterministicElectronColorProfileReady = applyDeterministicElectronColorProfile(app, process.argv);
  app.on("before-quit", event => {
    if (quitFinalized) return;
    event.preventDefault();
    beginShutdownAndQuit();
  });
  app.on("window-all-closed", () => {
    app.quit();
  });

  if (deterministicElectronColorProfileReady) {
    void bootstrap().catch((error: unknown) => {
      logger.error("desktop.bootstrap_failed", error);
      beginShutdownAndQuit();
    });
  }
}

async function bootstrap(): Promise<void> {
  await app.whenReady();

  ownership.sessionPolicy = installSessionPolicy(
    createElectronSessionPolicyAdapter(
      session.defaultSession as unknown as ElectronSessionLike,
    ),
  );

  const appRoot = normalize(
    app.isPackaged
      ? app.getAppPath()
      : join(import.meta.dirname, "..", ".."),
  );
  const fixtureCapabilities = readUtilityFixtureCapabilitySetting(
    app.isPackaged ? "packaged" : "development",
    process.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES,
  );
  const standardPipelineE2eFixtures = e2eMode && fixtureCapabilities;
  e2eNavigationState.fixtureCapabilities = standardPipelineE2eFixtures;
  const historyFixtureCapabilities = e2eMode && readUtilityFixtureCapabilitySetting(
    app.isPackaged ? "packaged" : "development",
    process.env.ONEPIX_HISTORY_STORAGE_FIXTURES,
  );
  e2eNavigationState.historyFixtureCapabilities = historyFixtureCapabilities;
  const historyExportRoot = historyFixtureCapabilities
    ? await canonicalE2eFixtureDirectory(
        process.env.ONEPIX_HISTORY_STORAGE_EXPORT_ROOT,
      )
    : undefined;
  const historyVideoSaveFixtureCapabilities = e2eMode &&
    readUtilityFixtureCapabilitySetting(
      app.isPackaged ? "packaged" : "development",
      process.env.ONEPIX_HISTORY_WORKBENCH_FIXTURES,
    );
  e2eNavigationState.historyVideoSaveFixtureCapabilities =
    historyVideoSaveFixtureCapabilities;
  const historyVideoSaveRoot = historyVideoSaveFixtureCapabilities
    ? await canonicalE2eFixtureDirectory(
        process.env.ONEPIX_HISTORY_WORKBENCH_VIDEO_SAVE_ROOT,
      )
    : undefined;
  const rendererRoot = await canonicalizeProtocolRoot(
    resolveRendererRoot(appRoot, app.isPackaged),
  );
  const e2eResourcesRoot = e2eMode
    ? process.env.ONEPIX_E2E_RESOURCES_ROOT
    : undefined;
  const nativeFsGuardRuntimeTarget = nativeFsGuardTarget(
    process.platform,
    process.arch,
  );
  const nativeFsGuardResourcesRoot = await canonicalizeProtocolRoot(
    resolveNativeFsGuardResourcesRoot(
      appRoot,
      app.isPackaged,
      normalize(process.resourcesPath),
      nativeFsGuardRuntimeTarget,
    ),
  );
  configureAgentRecordLeasePort(new NativeAgentRecordLeasePort(new NativeFsGuardResolver({
    executionMode: app.isPackaged ? "packaged" : "development", platform: process.platform,
    resourcesRoot: nativeFsGuardResourcesRoot, target: nativeFsGuardRuntimeTarget,
  })));
  const resourcesRoot = await canonicalizeProtocolRoot(
    e2eResourcesRoot ??
      normalize(
        app.isPackaged
          ? process.resourcesPath
          : join(appRoot, "..", "..", "resources"),
      ),
  );
  const layout = await prepareOnePixUserDataLayout(app.getPath("home"));
  const cliPaths = desktopAgentCliPaths(appRoot, app.isPackaged, process.resourcesPath, nativeFsGuardRuntimeTarget);
  const cliSkill = new CliSkillService({
    assets: app.isPackaged ? join(process.resourcesPath, "cli-skill") : join(cliPaths.repositoryRoot, "skills", "onepix-cli-dev"),
    home: app.getPath("home"),
    runtime: {
      schema_version: 1,
      mode: app.isPackaged ? "packaged" : "development",
      executable: app.getPath("exe"),
      arguments: app.isPackaged ? ["--onepix-agent"] : [appRoot, "--onepix-agent"],
      onePixRoot: layout.root,
      ...cliPaths,
    },
    async pickSavePath(defaultPath) {
      const selection = await dialog.showSaveDialog({ defaultPath, filters: [{ name: "ZIP archive", extensions: ["zip"] }] });
      return selection.canceled ? undefined : selection.filePath;
    },
  });
  const cacheService = new OnePixCacheService({
    cacheRoot: layout.cacheRoot,
    async confirm(status) {
      const result = await dialog.showMessageBox({
        buttons: ["Clear cache", "Cancel"],
        cancelId: 1,
        defaultId: 1,
        detail: `${status.entries} entries, ${status.bytes} bytes`,
        message: "Clear onePix cache?",
        noLink: true,
        type: "warning",
      });
      return result.response === 0;
    },
  });
  const tasksRoot = layout.tasksRoot;
  const globalWorkspaceRoot = layout.workspaceRoot;
  const projectLeaseRoot = layout.projectLeasesRoot;
  const taskResourceStore = new TaskResourceStore(tasksRoot);
  const renderContentReader = createRenderContentReader({
    artifacts: new FsArtifactStore(tasksRoot, { now: () => new Date() }),
    resources: taskResourceStore,
  });
  const taskResourceUsage = new FsTaskResourceUsageStore(tasksRoot);
  const taskWorkspaces = new FsTaskWorkspaceStore(tasksRoot);
  const taskSessionRecords = new FileTaskSessionStore(layout.agentRoot);
  const projects = new FsProjectRepository(layout.projectsRoot);
  const agentDocuments = new FileDocumentStore(layout.agentRoot);
  const nativeSource = new NativeSourceClient(new NativeFsGuardResolver({
    executionMode: app.isPackaged ? "packaged" : "development", platform: process.platform,
    resourcesRoot: nativeFsGuardResourcesRoot, target: nativeFsGuardRuntimeTarget,
  }));
  ownership.nativeSource = nativeSource;
  const globalRootIdentity = await initializeNativeGlobalWorkspace(layout.agentRoot,globalWorkspaceRoot,
    expected => nativeSource.root(globalWorkspaceRoot,expected),
    process.platform==="darwin"?{fingerprint:expected=>nativeSource.rootContinuity(globalWorkspaceRoot,expected)}:undefined);
  const projectPreviewProtocol = new ProjectPreviewProtocol({nativeSource,globalRootIdentity,
    clock: { now: () => new Date() },
    globalWorkspaceRoot,
    nextPreviewId: () =>
      `project_preview_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    projects,
  });
  const projectFiles = new ProjectFileService({
    documentRuntimeRoot: cliPaths.documentRuntimeRoot,
    nativeSource,globalRootIdentity,
    agentDocuments: {
      deleteIfOwned: (ownership) =>
        agentDocuments.deleteIfOwned(ownership as DocumentCreationReceipt),
      ingest: (input) => ingestProjectAgentDocument(agentDocuments, input),
    },
    globalWorkspaceRoot,
    privateAppRoot: layout.root,
    previewProtocol: projectPreviewProtocol,
    projects,
    resources: taskResourceStore,
    shell: {
      openPath: (path) => shell.openPath(path),
    },
  });
  const assetCatalog = new FileAssetCatalogStore(layout.agentRoot);
  const authorizeMaterialScope = async (scope: ResourceScope) => {
    if (scope.kind === "project" && !await projects.get(scope.project_id) && !await assetCatalog.hasRecordedScope(scope)) {
      throw Error("scope_denied");
    }
  };
  const assetArtifacts = new FsArtifactStore(tasksRoot, { now: () => new Date() });
  const assetStorage = new ManagedAssetStorage({ root: layout.agentRoot, tasksRoot, source: nativeSource });
  const workspaceAuthority = new WorkspaceAuthority({ root: layout.agentRoot, tasksRoot, files: projectFiles, assetStorage, now: () => Date.now(), observeOriginalMutations:(requests,trash,signal)=>workspaceHost.observeOriginalMutations(requests,trash,signal),observeOriginalTrialSetup:(request,signal)=>workspaceHost.observeOriginalTrialSetup(request,signal),readOriginalTrialSetup:(request,signal)=>workspaceHost.readOriginalTrialSetup(request,signal),lookupOriginalMutation:(request,signal)=>workspaceHost.lookup(request,signal), readOriginalMutationBinding:(request,signal)=>workspaceHost.readOriginalMutationBinding(request,signal) });
  const creationFiles=new NativeCreationFileReferences({root:layout.agentRoot,tasksRoot,files:projectFiles,authority:workspaceAuthority,resources:taskResourceStore,artifacts:new FsArtifactStore(tasksRoot,{now:()=>new Date()})});
  const nativeWorkspace = new NativeWorkspaceClient({ leaseRoot: projectLeaseRoot, resolver: new NativeFsGuardResolver({
      executionMode: app.isPackaged ? "packaged" : "development", platform: process.platform,
      resourcesRoot: nativeFsGuardResourcesRoot, target: nativeFsGuardRuntimeTarget,
    }) });
  const notifyWorkspaceFiles = (scope: WorkspaceFileScopeV1, paths?: readonly string[]) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.webContents.getURL() === trustedAppUrl) {
        window.webContents.send(ipcChannels.workspaceFilesChanged, {
          schema_version: 1, scope, ...(paths ? { paths } : {}),
        });
      }
    }
  };
  const workspaceHost: WorkspaceHost = new WorkspaceHost({
    authenticate: (request, phase, signal) => workspaceAuthority.authenticate(request, phase, signal),
    evidence: new FileWorkspaceOperationStore(layout.agentRoot), files: projectFiles, now: () => Date.now(),
    resources: taskResourceStore,
    changed: notifyWorkspaceFiles,
    native: nativeWorkspace,
  });
  const projectMutationLease = new NativeProjectMutationLease(
    new NativeFsGuardClient({
      executionMode: app.isPackaged ? "packaged" : "development",
      leaseRoot: projectLeaseRoot,
      resourcesRoot: nativeFsGuardResourcesRoot,
      target: nativeFsGuardRuntimeTarget,
    }),
  );
  const projectService = new ProjectService({
    clock: { now: () => new Date() },
    files: projectFiles,
    nextProjectId: () =>
      `project_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    nextSelectionId: () =>
      `project_selection_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    mutationLease: projectMutationLease,
    picker: {
      async showOpenDialog() {
        const result = await dialog.showOpenDialog(projectDirectoryPickerOptions(menuLocale));
        return { canceled: result.canceled, filePaths: [...result.filePaths] };
      },
    },
    projects,
    workspaces: taskWorkspaces,
    sessionTitles: {
      owners: new FileWorkspaceOwnerStore(layout.agentRoot),
      sessions: taskSessionRecords,
      tasks: new FsTaskStore(tasksRoot),
    },
  });
  const projectInformation = new ProjectInformationService({
    openExternal: (url) => shell.openExternal(url),
  });
  const resourceImport = new ResourceImportService({
    dialog: {
      showOpenDialog: async (options) => {
        if (standardPipelineE2eFixtures) {
          e2eNavigationState.fixtureDialogSelections += 1;
          const assets = options.properties.includes("multiSelections");
          const images = options.filters.some(({ name }) => name === "Images");
          const videos = options.filters.some(({ name }) => name === "Videos");
          if (images) e2eNavigationState.fixtureImageSelections += 1;
          return {
            canceled: false,
            filePaths: images && assets
              ? [
                  join(
                    appRoot,
                    "..",
                    "..",
                    "resources",
                    "template-sources",
                    "images",
                    "daylight-portrait-4x5.webp",
                  ),
                  join(
                    appRoot,
                    "..",
                    "..",
                    "resources",
                    "template-sources",
                    "images",
                    "modern-technology-workspace-16x9.webp",
                  ),
                ]
              : assets
              ? [
                  join(
                    appRoot,
                    "..",
                    "..",
                    "resources",
                    "template-sources",
                    "images",
                    "daylight-portrait-4x5.webp",
                  ),
                  join(
                    appRoot,
                    "..",
                    "..",
                    "tests",
                    "fixtures",
                    "media",
                    "input.mp4",
                  ),
                ]
              : images
              ? [
                  join(
                    appRoot,
                    "..",
                    "..",
                    "resources",
                    "template-sources",
                    "images",
                    e2eNavigationState.fixtureImageSelections % 2 === 1
                      ? "daylight-portrait-4x5.webp"
                      : "modern-technology-workspace-16x9.webp",
                  ),
                ]
              : videos
              ? [
                  join(
                    appRoot,
                    "..",
                    "..",
                    "tests",
                    "fixtures",
                    "media",
                    "input.mp4",
                  ),
                ]
              : [
                  join(
                    appRoot,
                    "..",
                    "..",
                    "tests",
                    "fixtures",
                    "media",
                    "bgm.wav",
                  ),
                ],
          };
        }
        const result = await dialog.showOpenDialog({
          filters: options.filters.map((filter) => ({
            extensions: [...filter.extensions],
            name: filter.name,
          })),
          properties: [...options.properties],
        });
        return { canceled: result.canceled, filePaths: [...result.filePaths] };
      },
    },
    store: taskResourceStore,
  });
  const previewRegistry = await createPreviewAccessRegistry(tasksRoot, {
    clock: { now: () => new Date() },
  });
  const playbackRegistry = await createPlaybackAccessRegistry(tasksRoot, {
    clock: { now: () => new Date() },
  });
  const historyMediaRegistry = await createHistoryMediaAccessRegistry(tasksRoot, {
    clock: { now: () => new Date() },
  });
  const previewAccess = createPreviewAccessController(previewRegistry);
  const playbackAccess = createPlaybackAccessController(playbackRegistry);
  const historyMediaAccess = createHistoryMediaAccessController(
    historyMediaRegistry,
  );
  ownership.previewAccess = previewAccess;
  ownership.playbackAccess = playbackAccess;
  ownership.historyMediaAccess = historyMediaAccess;
  ownership.protocols = registerProtocolHandlers({
    historyMediaHandler: createHistoryMediaProtocolHandler({
      registry: historyMediaRegistry,
    }),
    playbackMediaHandler: createPlaybackProtocolHandler({
      registry: playbackRegistry,
    }),
    previewMediaHandler: createPreviewProtocolHandler({
      registry: previewRegistry,
    }),
    projectPreviewHandler: projectPreviewProtocol.handle,
    protocol: {
      handle: (scheme, handler) => {
        protocol.handle(scheme, (request) =>
          handler({
            headers: request.headers,
            method: request.method,
            url: request.url,
          }),
        );
      },
      unhandle: (scheme) => protocol.unhandle(scheme),
    },
    roots: {
      mediaRoots: new Map(),
      rendererRoot,
      resourceRoots: new Map(),
    },
  });

  const settingsFile = createAtomicFileAdapter(layout.configRoot, "settings.json", {
    previous: { fileName: "settings.json.previous", root: layout.backupsRoot },
  });
  await settingsFile.writeNewAtomic(new TextEncoder().encode("{}"));
  const ordinarySettings = new PersistentSettingsService(settingsFile);
  const voice = createLocalVoice(app.isPackaged ? join(process.resourcesPath,"voice-runtime") :
    join(appRoot,"out","voice-runtime"),layout.cacheRoot);
  ownership.voice = voice;
  const credentialStores = await openDesktopCredentials(layout.configRoot, bytes =>
    safeStorage.decryptString(Buffer.from(bytes)),
  );
  if (credentialStores.unavailable) logger.error("credential.local_store_unavailable");
  let providerRemovalControl: ProviderUtilityClient | undefined;
  const providerCredentials = new PersistentProviderCredentialService(
    credentialStores.provider,
    () => `credential_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    {
      protectRemovalReservation: (reservationId) => {
        if (providerRemovalControl === undefined) {
          return Promise.reject(new Error("Provider Utility is unavailable"));
        }
        return providerRemovalControl.protectRemovalReservation(reservationId);
      },
      releaseRemovalReservation: (reservationId) => {
        if (providerRemovalControl === undefined) return Promise.resolve();
        return providerRemovalControl.releaseRemovalReservation(reservationId);
      },
      renewRemovalReservation: (reservationId) => {
        if (providerRemovalControl === undefined) {
          return Promise.reject(new Error("Provider Utility is unavailable"));
        }
        return providerRemovalControl.renewRemovalReservation(reservationId);
      },
      reserveCredentialRemoval: (reference) => {
        if (providerRemovalControl === undefined) {
          return Promise.reject(new Error("Provider Utility is unavailable"));
        }
        return providerRemovalControl.reserveCredentialRemoval(reference);
      },
    },
  );
  const searchConnectors = new SearchConnectorSettingsService({
    credentials: credentialStores.search,
    settingsFile: createAtomicFileAdapter(layout.configRoot, "search-connectors.json", {
      previous: {
        fileName: "search-connectors.json.previous",
        root: layout.backupsRoot,
      },
    }),
  });
  const productEntryResearchFetch=createProductEntryResearchFetch({isPackaged:app.isPackaged,e2eTest:process.env.ONEPIX_E2E_TEST_MODE,origin:process.env.ONEPIX_PRODUCT_ENTRY_RESEARCH_ORIGIN,record:value=>appendFileSync(join(layout.cacheRoot,"product-entry-research-transport.jsonl"),JSON.stringify(value)+"\n")});
  const externalSearch = new ExternalSearchService({
    clock: { now: () => new Date() },
    settings: searchConnectors,
    transport: new ExternalSearchFetchTransport(productEntryResearchFetch),
  });
  const providerSettings = await PersistentProviderSettingsService.create({
    createSnapshot: createProviderConfigSnapshot,
    credentials: providerCredentials,
    file: createAtomicFileAdapter(layout.configRoot, "providers.json", {
      previous: { fileName: "providers.json.previous", root: layout.backupsRoot },
    }),
    nextPreparedSettingsId: () =>
      `prepared_provider_settings_${randomUUID()}`,
    nextProfileId: () =>
      `provider_profile_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
  });
  const providerVoiceCatalogs = new ProviderVoiceCatalogStore(
    createAtomicFileAdapter(layout.configRoot, "voice-catalogs.json", {
      previous: {
        fileName: "voice-catalogs.json.previous",
        root: layout.backupsRoot,
      },
    }),
  );
  const supervisor = new UtilitySupervisor({
    isWorkAdmissionBlocked: () => ownership.updateCoordinator?.isInstalling() ?? false,
    clock: { now: () => new Date() },
    createChild: () =>
      forkElectronUtilityChild(
        appRoot,
        layout.root,
        resourcesRoot,
        nativeFsGuardResourcesRoot,
        app.isPackaged,
        utilityProcess as unknown as UtilityProcessForkAdapter,
      ),
    onInvalidMessage: () => logger.warn("utility.invalid_event"),
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
  });
  ownership.supervisor = supervisor;
  ownership.executionPower = new ExecutionPowerGuard(supervisor,powerSaveBlocker,()=>logger.warn("execution.power_guard_failed"));
  ownership.credentialBridgeReadySubscription =
    supervisor.onGenerationReady(() => {
      const host = openProviderCredentialBridgeGeneration({
        command: createCredentialBridgeCommand(
          `credential_bridge_${
            randomUUID().replaceAll("-", "").slice(0, 26)
          }`,
          { now: () => new Date() },
        ),
        createChannel: () => {
          const channel = new MessageChannelMain();
          return {
            port1: channel.port1 as unknown as CredentialBridgeMessagePort,
            port2: channel.port2,
          };
        },
        credentials: providerCredentials,
        transfer: (command, port) => {
          supervisor.transferCredentialPort(command, port);
        },
      });
      const previousHost = ownership.credentialBridgeHost;
      ownership.credentialBridgeHost = host;
      previousHost?.dispose();
    });
  ownership.credentialBridgeDisposedSubscription =
    supervisor.onGenerationDisposed(() => {
      const host = ownership.credentialBridgeHost;
      ownership.credentialBridgeHost = undefined;
      host?.dispose();
    });
  ownership.externalSearchBridgeReadySubscription =
    supervisor.onGenerationReady(() => {
      const host = openExternalSearchBridgeGeneration({
        command: createExternalSearchBridgeCommand(
          `search_bridge_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
          { now: () => new Date() },
        ),
        createChannel: () => {
          const channel = new MessageChannelMain();
          return {
            port1: channel.port1 as unknown as ExternalSearchMessagePort,
            port2: channel.port2,
          };
        },
        search: externalSearch,
        transfer: (command, port) => {
          supervisor.transferExternalSearchPort(command, port);
        },
      });
      const previousHost = ownership.externalSearchBridgeHost;
      ownership.externalSearchBridgeHost = host;
      previousHost?.dispose();
    });
  ownership.externalSearchBridgeDisposedSubscription =
    supervisor.onGenerationDisposed(() => {
      const host = ownership.externalSearchBridgeHost;
      ownership.externalSearchBridgeHost = undefined;
      host?.dispose();
    });
  const productEntryBrowserForward=createProductEntryBrowserForward({isPackaged:app.isPackaged,e2eTest:process.env.ONEPIX_E2E_TEST_MODE,origin:process.env.ONEPIX_PRODUCT_ENTRY_RESEARCH_ORIGIN,record:value=>appendFileSync(join(layout.cacheRoot,"product-entry-research-transport.jsonl"),JSON.stringify(value)+"\n")});
  const browserResearchPages = new ElectronResearchBrowserPageFactory({
    ...(productEntryBrowserForward?{forwardRequest:productEntryBrowserForward}:{}),
    createView: (options) => new BrowserWindow({
      height: 760,
      show: false,
      title: "onePix · 网页调研",
      webPreferences: options.webPreferences as unknown as WebPreferences,
      width: 1_160,
    }) as unknown as {
      hide(): void;
      isDestroyed(): boolean;
      setTitle(title: string): void;
      show(): void;
      readonly webContents: ElectronResearchWebContentsLike;
    },
    sessionFromPartition: (partition, options) => session.fromPartition(
      partition,
      options,
    ) as unknown as ElectronResearchSessionLike,
  });
  ownership.workspaceBridgeReadySubscription = supervisor.onGenerationReady(() => {
    const command = workspaceBridgeCommandSchema.parse({ schema_version: 1, request_id: `workspace_bridge_${randomUUID().replaceAll("-", "")}`, timestamp: new Date().toISOString(), type: "workspace.bridge" });
    const channel = new MessageChannelMain();
    const host = new WorkspaceBridgeHost({fileReference:(request,signal)=>creationFiles.materialize(request.session_id,request.reference,signal),assetDirectoryAdmission:(request,signal)=>workspaceAuthority.assetDirectoryAdmission(request,signal),assetAdmission:(request,signal)=>workspaceAuthority.assetAdmission(request,signal), sourceRefresh:(request,signal)=>workspaceAuthority.sourceRefresh(request,signal), sourceAdmission: (request, signal) => workspaceAuthority.sourceAdmission(request, signal), execute: (request, signal) => workspaceHost.execute(request, signal), lookup: (request, signal) => workspaceHost.lookup(request, signal), describe: id => workspaceAuthority.describe(id), skillGrant: id => workspaceAuthority.skillGrant(id) }, command.request_id);
    try {
      host.attach(channel.port1 as unknown as WorkspaceMessagePort);
      supervisor.transferWorkspacePort(command, channel.port2);
      const previous = ownership.workspaceBridgeHost; ownership.workspaceBridgeHost = host; previous?.dispose();
    } catch { host.dispose(); channel.port2.close(); throw new Error("workspace_bridge_unavailable"); }
  });
  ownership.workspaceBridgeDisposedSubscription = supervisor.onGenerationDisposed(() => {
    const host = ownership.workspaceBridgeHost; ownership.workspaceBridgeHost = undefined; host?.dispose();
  });
  ownership.browserResearchBridgeReadySubscription =
    supervisor.onGenerationReady(() => {
      const browserDependencies = {
        clock: { now: () => new Date() },
        ids: {
          nextPageId: () => `page_${randomUUID().replaceAll("-", "")}`,
          nextPartitionId: () =>
            `onepix-research-${randomUUID().replaceAll("-", "")}`,
        },
        pages: browserResearchPages,
        resolver: {
          async resolve(hostname: string) {
            const answers = await resolveResearchHostname(hostname, {
              all: true,
              verbatim: true,
            });
            return answers.map(({ address, family }) => {
              if (family !== 4 && family !== 6) {
                throw new Error("Browser research address family is invalid");
              }
              return { address, family };
            });
          },
        },
      };

      const browser = new BrowserResearchHost(browserDependencies);
      const researchAuthority=new CreatorResearchAuthority(layout.agentRoot,layout.configRoot),researchStore=new FileCreationResearchStore(layout.agentRoot,{now:()=>new Date()});
      const researchImports=new CreatorResearchImportHost({root:layout.agentRoot,authority:researchAuthority,store:researchStore,workspaces:workspaceAuthority,files:projectFiles,native:nativeWorkspace,artifacts:new FsArtifactStore(tasksRoot,{now:()=>new Date()}),clock:{now:()=>new Date()},changed:(scope,paths)=>{for(const window of BrowserWindow.getAllWindows())if(window.webContents.getURL()===trustedAppUrl)window.webContents.send(ipcChannels.workspaceFilesChanged,{schema_version:1,scope,paths});}});
      const creatorBrowser=new CreatorResearchBrowser({...browserDependencies,prepareImport:context=>researchImports.prepare(context),commit:(context,bytes,source)=>researchImports.commit(context,bytes,source)});
      const creator=new CreatorResearchHost({authority:researchAuthority,store:researchStore,clock:{now:()=>new Date()},search:externalSearch,browser:creatorBrowser});
      const host = openBrowserResearchBridgeGeneration({
        browser,creator,
        command: createBrowserResearchBridgeCommand(
          `browser_bridge_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
          { now: () => new Date() },
        ),
        createChannel: () => {
          const channel = new MessageChannelMain();
          return {
            port1: channel.port1 as unknown as BrowserResearchMessagePort,
            port2: channel.port2,
          };
        },
        transfer: (command, port) => {
          supervisor.transferBrowserResearchPort(command, port);
        },
      });
      const previousHost = ownership.browserResearchBridgeHost;
      ownership.browserResearchBridgeHost = host;
      previousHost?.dispose();
    });
  ownership.browserResearchBridgeDisposedSubscription =
    supervisor.onGenerationDisposed(() => {
      const host = ownership.browserResearchBridgeHost;
      ownership.browserResearchBridgeHost = undefined;
      host?.dispose();
    });
  const providerUtility = new ProviderUtilityClient({
    clock: { now: () => new Date() },
    currentSnapshot: () => providerSettings.current(),
    nextRequestId: () =>
      `provider_request_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    requestTimeoutMs: 5_000,
    supervisor: {
      onGenerationDisposed: (listener) =>
        supervisor.onGenerationDisposed(listener),
      onGenerationReady: (listener) => supervisor.onGenerationReady(listener),
      protectProviderRemoval: (reservationId) =>
        supervisor.protectProviderRemoval(reservationId),
      releaseProviderRemoval: (reservationId) =>
        supervisor.releaseProviderRemoval(reservationId),
      request: (command) => supervisor.request(command),
      restart() {
        if (!supervisor.crashCurrentChild()) {
          throw new Error("Utility restart failed");
        }
      },
      subscribe: (listener) => supervisor.subscribe(listener),
    },
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
  });
  providerRemovalControl = providerUtility;
  ownership.providerUtility = providerUtility;
  const historyUtility = new HistoryUtilityClient({
    clock: { now: () => new Date() },
    nextRequestId: () =>
      `history_request_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    requestTimeoutMs: 5_000,
    supervisor: {
      onGenerationDisposed: (listener) =>
        supervisor.onGenerationDisposed(listener),
      onGenerationReady: (listener) => supervisor.onGenerationReady(listener),
      request: (command) => supervisor.request(command),
      subscribe: (listener) => supervisor.subscribe(listener),
    },
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
  });
  ownership.historyUtility = historyUtility;
  const agentUtility = new AgentUtilityClient({
    clock: { now: () => new Date() },
    nextRequestId: () =>
      `agent_request_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    requestTimeoutMs: 5_000,
    supervisor: {
      onGenerationDisposed: (listener) =>
        supervisor.onGenerationDisposed(listener),
      onGenerationReady: (listener) => supervisor.onGenerationReady(listener),
      request: (command) => supervisor.request(command),
      subscribe: (listener) => supervisor.subscribe(listener),
    },
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
  });
  ownership.agentUtility = agentUtility;
  const taskSessionUtility = new TaskSessionUtilityClient({
    clock: { now: () => new Date() },
    nextRequestId: () =>
      `task_session_request_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
    requestTimeoutMs: 300_000,
    supervisor: {
      onGenerationDisposed: (listener) =>
        supervisor.onGenerationDisposed(listener),
      onGenerationReady: (listener) => supervisor.onGenerationReady(listener),
      request: (command) => supervisor.request(command),
      subscribe: (listener) => supervisor.subscribe(listener),
    },
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
  });
  ownership.taskSessionUtility = taskSessionUtility;
  const projectActivity = createTaskSessionActivityProjection();
  ownership.taskSessionActivitySubscription = supervisor.subscribe(event => {
    const activity = projectActivity(event);
    if (activity) broadcastTaskSessionActivity(BrowserWindow.getAllWindows(), activity);
  });
  const planningTaskMetadata = taskSessionRecords;
  const agentDocumentImport = new AgentDocumentImportService({
    documents: agentDocuments,
    attachments: new FilePlanningAttachmentStore(layout.agentRoot),
    nextOwner: () => ({ owner_id: `planning_${randomUUID().replaceAll("-", "")}`,
      owner_token: `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}` }),
    now: () => new Date().toISOString(),
    resolveWorkspace: (request, signal) => resolvePlanningWorkspace({
      globalWorkspaceRoot, projects, tasks: planningTaskMetadata,
    }, request, signal),
    nextDocumentId: () =>
      `agent-document-${randomUUID().replaceAll("-", "")}`,
    reader: new AgentDocumentGrantReader({
      dialog: {
        async showOpenDialog() {
          const result = await dialog.showOpenDialog({
            filters: [{
              extensions: ["txt", "md", "srt", "vtt"],
              name: "Text and subtitles",
            }],
            properties: ["openFile"],
          });
          return { canceled: result.canceled, filePaths: [...result.filePaths] };
        },
      },
      nextGrantId: () =>
        `agent_grant_${randomUUID().replaceAll("-", "")}`,
      now: () => Date.now(),
    }),
  });
  const resolveTaskResourceScope = async (target: TaskResourceTarget, signal: AbortSignal): Promise<ResourceScope> => {
    signal.throwIfAborted();
    const task = target.kind === "task"
      ? await taskSessionUtility.get({ schema_version: 1, task_session_id: target.task_session_id }, signal)
      : undefined;
    const projectId = target.kind === "workspace" ? target.project_id : task?.project_id;
    return projectId ? { kind: "project", project_id: projectId } : { kind: "global" };
  };
  const taskResourceUtility = new TaskResourceUtilityClient({
    supervisor,
    nextId:()=>randomUUID().replaceAll("-", "").slice(0,26), now:()=>new Date().toISOString(),
    reader:new AgentDocumentGrantReader({dialog:{async showOpenDialog(){const result=await dialog.showOpenDialog({filters:[{extensions:["txt","md","srt","vtt"],name:"Text and subtitles"}],properties:["openFile"]});return {canceled:result.canceled,filePaths:[...result.filePaths]};}},nextGrantId:()=>`agent_grant_${randomUUID().replaceAll("-", "")}`,now:()=>Date.now()}),
    async resolve(target, signal) {
      const scope = await resolveTaskResourceScope(target, signal);
      if (scope.kind === "project" && !(await projectService.list()).some(project => project.project_id === scope.project_id)) {
        throw Error("scope_denied");
      }
      signal.throwIfAborted();
      return scope;
    },
    async resolveMaterial(target, signal) {
      const scope = await resolveTaskResourceScope(target, signal);
      await authorizeMaterialScope(scope);
      signal.throwIfAborted();
      return scope;
    },
  });
  ownership.taskResourceUtility=taskResourceUtility;
  supervisor.start();
  if (supervisor.state === "failed") {
    throw new Error("Utility startup failed");
  }
  await waitForUtilityReady(
    supervisor,
    utilityReadinessTimeoutMs(app.isPackaged),
  );
  await providerUtility.waitUntilReady(providerSettings.current().snapshot_id);
  const providerConfiguration = new ProviderConfigurationCoordinator({
    credentials: providerCredentials,
    initialSnapshotId: providerSettings.current().snapshot_id,
    settings: providerSettings,
    utility: providerUtility,
    voiceCatalogs: providerVoiceCatalogs,
  });
  const updateActivity = new WorkflowActivityGate({
    isReady: () => supervisor.isReady(),
    onGenerationDisposed: (listener) => supervisor.onGenerationDisposed(listener),
    onGenerationReady: (listener) => supervisor.onGenerationReady(listener),
    subscribe: (listener) => supervisor.subscribe(listener),
  });
  ownership.updateActivity = updateActivity;
  const currentVersion = app.getVersion();
  const updateChannel = updateChannelForVersion(currentVersion);
  const isUpdateBusy = (): boolean => updateActivity.isActive() ||
    taskSessionUtility.hasPendingRequests() || agentUtility.hasPendingRequests() || supervisor.hasPendingWork();
  const updateAdapter = selectDesktopUpdateAdapter({
    createEnabled: () => new ElectronUpdateAdapter({ channel: updateChannel, currentVersion }),
    createPublicRelease: () => new PublicReleaseUpdateAdapter({
      currentVersion,
      channel: updateChannel,
      platform: process.platform,
      arch: process.arch,
      fetch: electronPublicUpdateFetch,
      installerCache: new PublicInstallerCache({ cacheRoot: layout.cacheRoot, fetch: electronPublicUpdateFetch }),
      async openInstaller(path) {
        if (await shell.openPath(path) !== "") {
          throw new Error("Unable to open the downloaded onePix installer");
        }
      },
    }),
    fixtureMode: e2eMode &&
        process.env.ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_MODE === "disabled"
      ? "disabled"
      : "none",
    isPackaged: app.isPackaged,
    signaturePolicy: __ONEPIX_UPDATE_SIGNATURE_POLICY__,
  });
  const updateCoordinator = new UpdateCoordinator({
    activity: { isActive: isUpdateBusy },
    adapter: updateAdapter,
    channel: updateChannel,
    currentVersion,
    logger: { error: (event, details) => logger.error(event, details) },
  });
  ownership.updateCoordinator = updateCoordinator;

  const templateLoader = new CompositeTemplateBundleLoader(
    resourcesRoot,
    layout.renderStylesRoot,
  );
  const templateCatalog = new ImmutableTemplateCatalog(resourcesRoot);
  const productEntryRenderDiagnostic=createProductEntryAssemblyDiagnostic({executionMode:app.isPackaged?"packaged":"development",e2eTest:process.env.ONEPIX_E2E_TEST_MODE,enabled:process.env.ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC,role:"main",repositoryRoot:normalize(join(appRoot,"..","..")),write:value=>appendFileSync(join(layout.cacheRoot,"product-entry-main-render-diagnostic.jsonl"),JSON.stringify(value)+"\n")});
  if(standardPipelineE2eFixtures)appendFileSync(join(layout.cacheRoot,"product-entry-main-runtime-bindings.jsonl"),JSON.stringify({role:"main",main_render_diagnostic_fixture:productEntryRenderDiagnostic!==undefined,research_transport_fixture:productEntryResearchFetch!==undefined,research_browser_forward_fixture:productEntryBrowserForward!==undefined,unpackaged:!app.isPackaged})+"\n");
  const { StandaloneRenderHost } = await import("@onepix/node-engine/standalone");
  const renderHost = new StandaloneRenderHost({
    content: renderContentReader,
    templateLoader,
    documentRuntimeRoot: cliPaths.documentRuntimeRoot,
  });
  const renderBridge = new MainRenderBridge({
    clock: { now: () => new Date() },
    createChannel: createElectronRenderBridgeChannel,
    host: productEntryRenderDiagnostic ? {
      render: (payload, signal) => productEntryRenderDiagnostic.run(
        "render.pool",
        () => renderHost.render(payload, signal),
        {
          request_id: payload.request.request_id,
          correlation_id: payload.request.correlation_id,
          task_id: payload.request.task_id,
        },
      ),
      close: () => renderHost.close(),
    } : renderHost,
    supervisor,
  });
  ownership.renderBridge = renderBridge;
  ownership.renderSubscription = supervisor.subscribe((event) => {
    if (standardPipelineE2eFixtures) {
      appendFileSync(
        join(layout.cacheRoot, "standard-pipeline-fixture-utility-events.jsonl"),
        `${JSON.stringify(event)}\n`,
        "utf8",
      );
    }
    if (event.type === "render.requested") {
      void renderBridge
        .handle(event)
        .catch(() => logger.error("render.bridge_failed"));
    }
  });

  if (e2eMode) {
    Object.defineProperty(app, utilityCrashKey, {
      configurable: true,
      value: () => supervisor.crashCurrentChild(),
    });
  }

  const ipcAdapter = new ElectronIpcMainAdapter(ipcMain);
  const ipcDependencies: IpcHandlerDependencies = {
    agent: {
      client: agentUtility,
      documentImport: agentDocumentImport,
    },
    taskSession: {
      client: taskSessionUtility,
      documentImport: agentDocumentImport,
      onTitleSaved: detail => {
        if (detail.project_id) notifyWorkspaceFiles({ kind: "project", project_id: detail.project_id });
        if (detail.output_policy === "global") notifyWorkspaceFiles({ kind: "global" });
      },
    },
    appOrigin: trustedAppOrigin,
    cacheService,
    clock: { now: () => new Date() },
    frameResolver: createElectronCurrentFrameResolver(webFrameMain),
    ipcMain: ipcAdapter,
    historyMediaAccess,
    historyDelete: {
      async confirm(summary, signal) {
        signal.throwIfAborted();
        if (historyFixtureCapabilities) {
          e2eNavigationState.historyDeleteConfirmations += 1;
          return true;
        }
        const result = await dialog.showMessageBox({
          buttons: ["Delete", "Cancel"],
          cancelId: 1,
          defaultId: 1,
          detail: `${summary.title} (${summary.task_id})`,
          message: "Delete this history task permanently?",
          noLink: true,
          type: "warning",
        });
        signal.throwIfAborted();
        return result.response === 0;
      },
    },
    historyExport: {
      async select(taskId, signal) {
        signal.throwIfAborted();
        if (historyFixtureCapabilities) {
          e2eNavigationState.historyExportSelections += 1;
          const selection = e2eNavigationState.historyExportSelections;
          if (selection > 2) return undefined;
          return {
            destinationPath: join(
              historyExportRoot!,
              `${taskId}-${String(selection)}.zip`,
            ),
            replace: false,
          };
        }
        const result = await dialog.showSaveDialog({
          defaultPath: `${taskId}.zip`,
          filters: [{ extensions: ["zip"], name: "ZIP archive" }],
        });
        signal.throwIfAborted();
        if (result.canceled || result.filePath === undefined) return undefined;
        const selected = normalize(
          result.filePath.toLowerCase().endsWith(".zip")
            ? result.filePath
            : `${result.filePath}.zip`,
        );
        let replace = false;
        try {
          const metadata = await lstat(selected);
          if (!metadata.isFile() || metadata.isSymbolicLink()) {
            throw new Error("Invalid history export destination");
          }
          replace = true;
        } catch (error) {
          const code = error !== null && typeof error === "object"
            ? Reflect.get(error, "code")
            : undefined;
          if (code !== "ENOENT") throw error;
        }
        return { destinationPath: selected, replace };
      },
    },
    historyVideoSave: {
      async select(taskId, signal, extension) {
        signal.throwIfAborted();
        let filePath: string | undefined;
        if (historyVideoSaveFixtureCapabilities) {
          e2eNavigationState.historyVideoSaveSelections += 1;
          filePath = e2eNavigationState.historyVideoSaveSelections > 2
            ? undefined
            : join(historyVideoSaveRoot!, taskId);
        } else {
          const result = await dialog.showSaveDialog({
            defaultPath: `${taskId}.${extension}`,
            filters: [{ extensions: [extension], name: extension === "mov" ? "QuickTime video" : "MP4 video" }],
          });
          filePath = result.canceled ? undefined : result.filePath;
        }
        signal.throwIfAborted();
        return filePath === undefined
          ? undefined
          : resolveHistoryVideoSaveSelection(filePath, { lstat }, extension);
      },
    },
    historyUtility,
    taskResources:taskResourceUtility,
    skillArchiveTransfer: new SkillArchiveTransfer({
      invoke: (input, signal) => taskResourceUtility.invoke(input, signal),
      async selectImport() {
        const result = await dialog.showOpenDialog({
          filters: [{ name: "Agent Skills", extensions: ["zip", "skill"] }],
          properties: ["openFile"],
        });
        if (result.canceled) return undefined;
        if (result.filePaths.length !== 1) throw Error("Expected one skill archive");
        return result.filePaths[0];
      },
      async selectExport(defaultPath) {
        const result = await dialog.showSaveDialog({ defaultPath, filters: [{ name: "ZIP archive", extensions: ["zip"] }] });
        return result.canceled ? undefined : result.filePath;
      },
    }),
    resourceUsage: {
      async load(taskId, signal) {
        signal?.throwIfAborted();
        const usage = await taskResourceUsage.load(taskId);
        signal?.throwIfAborted();
        return usage;
      },
    },
    nextHistoryExportGrantId: () =>
      `history_grant_${randomUUID().replaceAll("-", "")}`,
    nextHistoryVideoSaveGrantId: () =>
      `history_grant_${randomUUID().replaceAll("-", "")}`,
    nextRequestId,
    nextTaskId,
    playbackAccess,
    previewAccess,
    materialFiles:new MaterialFileHost({root:layout.agentRoot,artifacts:assetArtifacts,native:nativeSource,storage:assetStorage,authorizeScope:authorizeMaterialScope,picker:dialog,clock:{now:()=>new Date()},preview:projectPreviewProtocol,shell}),
    project: projectService,
    async openProjectBrowser(sender, request, signal) {
      const parent = BrowserWindow.fromWebContents(sender as Electron.WebContents);
      if (!parent || parent.isDestroyed()) throw Error("browser_parent_unavailable");
      const { openProjectBrowser } = await import("./project-browser.js");
      const source = await projectFiles.openBrowser(request);
      await openProjectBrowser(source, { parent, signal, locale: menuLocale });
    },
    productionManifest: createDesktopManifestService(async () => {
      const { createStandaloneCreationHost } = await import("@onepix/node-engine/standalone");
      return createStandaloneCreationHost({
        schema_version: 1, executionMode: app.isPackaged ? "packaged" : "development", onePixRoot: layout.root,
        resourcesRoot, nativeFsGuardResourcesRoot, repositoryRoot: normalize(cliPaths.repositoryRoot),
        documentRuntimeRoot: normalize(cliPaths.documentRuntimeRoot),
      }, {
        async desktopCredentialStorage(root, config) {
          if (root !== layout.root || config !== layout.configRoot) return undefined;
          return openCliCredentialStorage(config);
        },
      });
    }),
    creationFiles,
    workspace: workspaceAuthority,
    projectInformation,
    copyVideoScreenshot(png) {
      const image = nativeImage.createFromBuffer(png);
      if (image.isEmpty()) throw Error("Screenshot could not be decoded");
      clipboard.writeImage(image);
    },
    cliSkill,
    providerCatalog,
    ...(standardPipelineE2eFixtures
      ? {
          rendererCapabilityCatalog: {
            current: () => createE2eRendererCapabilityCatalog(
              providerSettings.current(),
            ),
          },
        }
      : {}),
    providerTemplateCatalog,
    providerConfiguration,
    providerCredentials,
    providerSettings,
    providerUtility,
    resourceImport,
    searchConnectors: {
      get: () => searchConnectors.get(),
      removeCredential: (id) => searchConnectors.removeCredential(id),
      setCredential: (id, secret) => searchConnectors.setCredential(id, secret),
      setEnabled: (id, enabled) => searchConnectors.setEnabled(id, enabled),
      setPrimary: (id) => searchConnectors.setPrimary(id),
      test: (id) => externalSearch.test(id),
    },
    senderLifecycle: createElectronSenderLifecycleAdapter(),
    settingsService: ordinarySettings,
    async voiceInput(request) {
      if (!conversationPreferences(await ordinarySettings.get()).voiceInput && request.action!=="cancel") return {status:"disabled"};
      return voice.request(request);
    },
    templateCatalog,
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
    utility: standardPipelineE2eFixtures
      ? {
          request(command) {
            if (command.type === "task.start") {
              if (command.input.pipeline_id === "action-transfer") {
                const input = actionTransferInputSchema.parse(command.input.input);
                e2eNavigationState.taskStarts.push({
                  mode: "action-transfer",
                  pipelineId: command.input.pipeline_id,
                  pipelineVersion: command.input.pipeline_version,
                  providerSnapshotId: providerSettings.current().snapshot_id,
                  selections: [diagnosticSelection("video", input.selection)],
                  speechMode: "none",
                  taskId: command.task_id,
                  visualProvider: input.selection.provider_id,
                });
                supervisor.request(command);
                return;
              }
              if (command.input.pipeline_id === "image-to-video") {
                const input = imageToVideoInputSchema.parse(command.input.input);
                e2eNavigationState.taskStarts.push({
                  mode: "image-to-video",
                  pipelineId: command.input.pipeline_id,
                  pipelineVersion: command.input.pipeline_version,
                  providerSnapshotId: providerSettings.current().snapshot_id,
                  selections: [diagnosticSelection("video", input.selection)],
                  speechMode: "none",
                  taskId: command.task_id,
                  visualProvider: input.selection.provider_id,
                });
                supervisor.request(command);
                return;
              }
              const input = command.input.pipeline_id === "asset-based"
                ? assetBasedInputSchema.parse(command.input.input)
                : command.input.pipeline_id === "digital-human"
                  ? digitalHumanInputSchema.parse(command.input.input)
                  : standardInputSchema.parse(command.input.input);
              const selections = "analysis_selection" in input
                ? [
                    diagnosticSelection("analysis", input.analysis_selection),
                    diagnosticSelection("text", input.text_selection),
                    ...(input.speech ? [diagnosticSelection("speech", input.speech.selection)] : []),
                  ]
                : "video" in input
                ? [
                    diagnosticSelection("text", input.text_selection),
                    ...(input.speech ? [diagnosticSelection("speech", input.speech.selection)] : []),
                    ...(input.mode === "product"
                      ? [diagnosticSelection("presenter", input.presenter.selection)]
                      : []),
                    diagnosticSelection("video", input.video.selection),
                  ]
                : [
                    diagnosticSelection("text", input.text_selection),
                    ...(input.speech ? [diagnosticSelection("speech", input.speech.selection)] : []),
                    ...("mode" in input.visual
                      ? []
                      : [diagnosticSelection("visual", input.visual)]),
                  ];
              e2eNavigationState.taskStarts.push({
                mode: "mode" in input ? input.mode : "asset-based",
                pipelineId: command.input.pipeline_id,
                pipelineVersion: command.input.pipeline_version,
                providerSnapshotId: providerSettings.current().snapshot_id,
                selections,
                speechMode: input.speech?.mode ?? "none",
                taskId: command.task_id,
                visualProvider: "video" in input
                  ? input.video.selection.provider_id
                  : "visual" in input
                  ? "provider_id" in input.visual
                    ? input.visual.provider_id
                    : null
                  : input.animation.mode === "provider"
                    ? input.animation.selection.provider_id
                    : null,
                ...(input.speech?.voice_id === undefined
                  ? {}
                  : { voiceId: input.speech.voice_id }),
              });
            }
            supervisor.request(command);
          },
          subscribe: (listener) => supervisor.subscribe((event) => {
            recordE2eAgentTaskStart(
              event,
              providerSettings.current().snapshot_id,
            );
            listener(event);
          }),
        }
      : supervisor,
    utilityHealth: {
      isReady: () =>
        supervisor.isReady() &&
        providerConfiguration.isReady(providerSettings.current().snapshot_id) &&
        providerUtility.isReady(providerSettings.current().snapshot_id),
    },
    updates: updateCoordinator,
  };
  ownership.ipc = registerIpcHandlers(ipcDependencies);
  if (e2eMode) {
    Object.defineProperty(app, desktopDiagnosticsKey, {
      configurable: true,
      value: Object.freeze({ snapshot: snapshotDesktopDiagnostics }),
    });
  }

  let menuLocale = resolveDesktopLocale(undefined, app.getPreferredSystemLanguages());
  const applyUpdatePreference = (settings: Readonly<Record<string, unknown>>): void => {
    updateCoordinator.setAutomaticDownload(app.isPackaged && settings.update_auto_download !== false);
  };
  try {
    const settings = await ordinarySettings.get();
    menuLocale = resolveDesktopLocale(settings.ui_language, app.getPreferredSystemLanguages());
    applyUpdatePreference(settings);
  } catch {
    logger.error("desktop.menu_language_load_failed");
    applyUpdatePreference({});
  }
  const reminders = app.isPackaged ? createUpdateReminderScheduler({
    getStatus: () => updateCoordinator.get(),
    isForeground: () => {
      const window = BrowserWindow.getFocusedWindow();
      return window !== null && !window.isDestroyed() && window.isVisible() && !window.isMinimized() &&
        !window.webContents.isCrashed() && isTrustedAppDocumentUrl(window.webContents.getURL());
    },
    isBusy: isUpdateBusy,
    getReminderCount: version => ordinarySettings.getUpdateReminderCount(version),
    incrementReminderCount: version => ordinarySettings.incrementUpdateReminderCount(version),
    releaseReminderCount: version => ordinarySettings.decrementUpdateReminderCount(version),
    offerReminder: version => updateCoordinator.offerReminder(version),
  }) : undefined;
  const updatePresentation = new DesktopUpdatePresentation({
    updates: updateCoordinator,
    inAppReminders: true,
    onDismissReminder: () => {
      reminders?.suppressForLaunch();
      updateCoordinator.dismissReminder();
    },
    locale: () => menuLocale,
    showDialog: options => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      return parent === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(parent, options);
    },
    onError: () => logger.error("updates.presentation_failed"),
  });
  ownership.updatePresentation = updatePresentation;
  const rebuildMenu = (): void => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(menuLocale, process.platform, {
      about: () => { void updatePresentation.about(); },
      checkForUpdates: () => { void updatePresentation.checkForUpdates(); },
    })));
  };
  rebuildMenu();
  ownership.menuSubscription = ordinarySettings.subscribe(settings => {
    applyUpdatePreference(settings);
    const next = resolveDesktopLocale(settings.ui_language, app.getPreferredSystemLanguages());
    if (next === menuLocale) return;
    menuLocale = next;
    rebuildMenu();
  });
  ownership.window = await createMainWindow({
    appRoot,
    appUrl: trustedAppUrl,
    createBrowserWindow: createElectronBrowserWindow,
    preloadPath: join(appRoot, "out", "preload", "index.mjs"),
  });
  if (reminders !== undefined) {
    const unsubscribe = updateCoordinator.subscribe(() => reminders.refresh());
    app.on("browser-window-focus", reminders.refresh);
    ownership.disposeUpdateReminders = () => {
      app.removeListener("browser-window-focus", reminders.refresh);
      unsubscribe();
      return reminders.dispose();
    };
    reminders.refresh();
    void updateCoordinator.check().catch(() => {
      logger.error("updates.initial_check_failed");
    });
  }
}

function beginShutdownAndQuit(): void {
  if (shutdownPromise !== undefined) {
    return;
  }
  shutdownPromise = shutdownDesktop();
  void shutdownPromise
    .catch(() => logger.error("desktop.shutdown_failed"))
    .finally(() => {
      if (quitFinalized) {
        return;
      }
      quitFinalized = true;
      app.quit();
    });
}

async function shutdownDesktop(): Promise<void> {
  ownership.menuSubscription?.();
  ownership.menuSubscription = undefined;
  ownership.updatePresentation?.dispose();
  ownership.updatePresentation = undefined;
  const disposeUpdateReminders = ownership.disposeUpdateReminders;
  ownership.disposeUpdateReminders = undefined;
  try {
    await disposeUpdateReminders?.();
  } catch {
    logger.error("updates.reminder_cleanup_failed");
  }
  Reflect.deleteProperty(app, utilityCrashKey);
  Reflect.deleteProperty(app, desktopDiagnosticsKey);

  const ipc = ownership.ipc;
  ownership.ipc = undefined;
  try {
    await ipc?.closeAndDrainProviderWrites();
  } catch {
    logger.error("desktop.ipc_cleanup_failed");
  }

  const supervisor = ownership.supervisor;
  ownership.supervisor = undefined;
  if (supervisor !== undefined) {
    try {
      await supervisor.shutdownGracefully(shutdownCommand());
    } catch {
      logger.error("desktop.utility_graceful_shutdown_failed");
    }
    supervisor.shutdown();
  }

  ownership.executionPower?.dispose();
  ownership.executionPower = undefined;


  const nativeSource = ownership.nativeSource;
  ownership.nativeSource = undefined;
  try {
    await nativeSource?.dispose();
  } catch {
    logger.error("desktop.native_source_cleanup_failed");
  }

  const updateCoordinator = ownership.updateCoordinator;
  ownership.updateCoordinator = undefined;
  try {
    await updateCoordinator?.dispose();
  } catch {
    logger.error("updates.coordinator_cleanup_failed");
  }

  const updateActivity = ownership.updateActivity;
  ownership.updateActivity = undefined;
  try {
    updateActivity?.dispose();
  } catch {
    logger.error("updates.activity_cleanup_failed");
  }

  const providerUtility = ownership.providerUtility;
  ownership.providerUtility = undefined;
  try {
    providerUtility?.dispose();
  } catch {
    logger.error("provider.utility_cleanup_failed");
  }

  const agentUtility = ownership.agentUtility;
  ownership.agentUtility = undefined;
  try {
    agentUtility?.dispose();
  } catch {
    logger.error("agent.utility_cleanup_failed");
  }

  const taskSessionUtility = ownership.taskSessionUtility;
  ownership.taskSessionUtility = undefined;
  const taskSessionActivitySubscription = ownership.taskSessionActivitySubscription;
  ownership.taskSessionActivitySubscription = undefined;
  try {
    taskSessionActivitySubscription?.();
  } catch {
    logger.error("task_session.activity_cleanup_failed");
  }
  try {
    taskSessionUtility?.dispose();
  } catch {
    logger.error("task_session.utility_cleanup_failed");
  }

  const historyUtility = ownership.historyUtility;
  ownership.historyUtility = undefined;
  try {
    historyUtility?.dispose();
  } catch {
    logger.error("history.utility_cleanup_failed");
  }

  const taskResourceUtility = ownership.taskResourceUtility;
  ownership.taskResourceUtility = undefined;
  try {
    taskResourceUtility?.dispose();
  } catch {
    logger.error("task_resources.utility_cleanup_failed");
  }

  const historyMediaAccess = ownership.historyMediaAccess;
  ownership.historyMediaAccess = undefined;
  try {
    historyMediaAccess?.dispose();
  } catch {
    logger.error("history.media_access_cleanup_failed");
  }

  try { await ownership.voice?.close(); } catch { logger.error("voice.cleanup_failed"); }
  delete ownership.voice;
  const previewAccess = ownership.previewAccess;
  ownership.previewAccess = undefined;
  try {
    previewAccess?.dispose();
  } catch {
    logger.error("desktop.preview_access_cleanup_failed");
  }

  const playbackAccess = ownership.playbackAccess;
  ownership.playbackAccess = undefined;
  try {
    playbackAccess?.dispose();
  } catch {
    logger.error("desktop.playback_access_cleanup_failed");
  }

  const renderSubscription = ownership.renderSubscription;
  ownership.renderSubscription = undefined;
  try {
    renderSubscription?.();
  } catch {
    logger.error("render.subscription_cleanup_failed");
  }

  const renderBridge = ownership.renderBridge;
  ownership.renderBridge = undefined;
  try {
    await renderBridge?.dispose();
  } catch {
    logger.error("render.bridge_cleanup_failed");
  }

  const credentialBridgeReadySubscription =
    ownership.credentialBridgeReadySubscription;
  ownership.credentialBridgeReadySubscription = undefined;
  const credentialBridgeDisposedSubscription =
    ownership.credentialBridgeDisposedSubscription;
  ownership.credentialBridgeDisposedSubscription = undefined;
  try {
    credentialBridgeReadySubscription?.();
    credentialBridgeDisposedSubscription?.();
  } catch {
    logger.error("credential.bridge_subscription_cleanup_failed");
  }
  const credentialBridgeHost = ownership.credentialBridgeHost;
  ownership.credentialBridgeHost = undefined;
  try {
    credentialBridgeHost?.dispose();
  } catch {
    logger.error("credential.bridge_cleanup_failed");
  }

  ownership.workspaceBridgeReadySubscription?.(); ownership.workspaceBridgeReadySubscription = undefined;
  ownership.workspaceBridgeDisposedSubscription?.(); ownership.workspaceBridgeDisposedSubscription = undefined;
  ownership.workspaceBridgeHost?.dispose(); ownership.workspaceBridgeHost = undefined;

  const browserResearchBridgeReadySubscription =
    ownership.browserResearchBridgeReadySubscription;
  ownership.browserResearchBridgeReadySubscription = undefined;
  const browserResearchBridgeDisposedSubscription =
    ownership.browserResearchBridgeDisposedSubscription;
  ownership.browserResearchBridgeDisposedSubscription = undefined;
  try {
    browserResearchBridgeReadySubscription?.();
    browserResearchBridgeDisposedSubscription?.();
  } catch {
    logger.error("browser.research_bridge_subscription_cleanup_failed");
  }
  const browserResearchBridgeHost = ownership.browserResearchBridgeHost;
  ownership.browserResearchBridgeHost = undefined;
  try {
    browserResearchBridgeHost?.dispose();
  } catch {
    logger.error("browser.research_bridge_cleanup_failed");
  }

  const externalSearchBridgeReadySubscription =
    ownership.externalSearchBridgeReadySubscription;
  ownership.externalSearchBridgeReadySubscription = undefined;
  const externalSearchBridgeDisposedSubscription =
    ownership.externalSearchBridgeDisposedSubscription;
  ownership.externalSearchBridgeDisposedSubscription = undefined;
  try {
    externalSearchBridgeReadySubscription?.();
    externalSearchBridgeDisposedSubscription?.();
  } catch {
    logger.error("external.search_bridge_subscription_cleanup_failed");
  }
  const externalSearchBridgeHost = ownership.externalSearchBridgeHost;
  ownership.externalSearchBridgeHost = undefined;
  try {
    externalSearchBridgeHost?.dispose();
  } catch {
    logger.error("external.search_bridge_cleanup_failed");
  }


  const protocols = ownership.protocols;
  ownership.protocols = undefined;
  try {
    protocols?.dispose();
  } catch {
    logger.error("desktop.protocol_cleanup_failed");
  }

  const window = ownership.window;
  ownership.window = undefined;
  try {
    window?.dispose();
  } catch (error) {
    logger.error("desktop.window_cleanup_failed", error);
  }

  const sessionPolicy = ownership.sessionPolicy;
  ownership.sessionPolicy = undefined;
  try {
    sessionPolicy?.();
  } catch {
    logger.error("desktop.session_policy_cleanup_failed");
  }
}

function waitForUtilityReady(
  supervisor: UtilitySupervisor,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = (): void => undefined;
    const finish = (complete: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      complete();
    };
    const timeout = setTimeout(() => {
      finish(() => reject(new Error("Utility readiness timed out")));
    }, timeoutMs);
    unsubscribe = supervisor.subscribe((event) => {
      if (
        (event.type === "health.ready" || event.type === "health.pong") &&
        supervisor.isReady()
      ) {
        finish(resolve);
      }
    });
    if (supervisor.isReady()) {
      finish(resolve);
    }
  });
}

interface NativeMainWindow extends RecoverableWindow { readonly nativeWindow: BrowserWindow }
function createElectronBrowserWindow(options: BrowserWindowOptions): MainWindowAdapter {
  return createRecoverableMainWindowAdapter<NativeMainWindow>({
    createWindow: previous => createElectronBrowserWindowInstance(options, previous?.nativeWindow.getBounds()),
    isShuttingDown: () => shutdownPromise !== undefined,
    onRendererGone: (reason, exitCode) => logger.error("desktop.renderer_process_gone", { reason, exit_code: exitCode }),
    onFailure: () => logger.error("desktop.renderer_recovery_failed"),
    chooseRecovery: async current => {
      const chinese = app.getLocale().toLowerCase().startsWith("zh");
      const result = await dialog.showMessageBox(current.nativeWindow, {
        type: "error", title: "onePix / 一素",
        message: chinese ? "onePix 界面意外停止" : "The onePix screen stopped unexpectedly",
        detail: chinese
          ? "任务数据和生成文件仍已保存。重新加载只恢复界面，不会重复执行生成任务。"
          : "Task data and generated files remain saved. Reloading restores the screen without repeating generation tasks.",
        buttons: chinese ? ["重新加载", "关闭窗口"] : ["Reload", "Close window"],
        defaultId: 0, cancelId: 1, noLink: true,
      });
      return result.response === 0 ? "reload" : "close";
    },
  });
}
function createElectronBrowserWindowInstance(options: BrowserWindowOptions, bounds?: Electron.Rectangle): NativeMainWindow {
  const window = new BrowserWindow({
    autoHideMenuBar: true,
    backgroundColor: "#f5f7f8",
    height: 800,
    minHeight: 600,
    minWidth: 390,
    title: "onePix / 一素",
    ...(process.platform === "darwin" ? {
      titleBarStyle: "hiddenInset" as const,
      trafficLightPosition: { x: 16, y: 18 },
    } : {}),
    webPreferences: options.webPreferences,
    width: 1280,
    ...bounds,
  });
  // Keep the native product title when a workspace plugin publishes a panel title.
  window.on("page-title-updated", event => event.preventDefault());
  const webContents = window.webContents;
  const navigationRestore = createNavigationRestoreController({
    destroyWindow: () => window.destroy(),
    isWindowDestroyed: () => window.isDestroyed(),
    loadTrustedUrl: () => restoreTrustedDocument(window),
    onRestoreFailed: () => {
      if (e2eMode) {
        e2eNavigationState.restoreFailures += 1;
      }
      logger.error("desktop.navigation_restore_failed");
    },
    onRestored: () => {
      if (e2eMode) {
        e2eNavigationState.trustedDocumentGeneration += 1;
      }
    },
    schedule: (callback) => {
      const handle = setImmediate(callback);
      return createEventDisposer(() => clearImmediate(handle));
    },
  });

  return {
    nativeWindow: window,
    onRendererGone: listener => {
      const handler = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => listener(details.reason, details.exitCode);
      webContents.on("render-process-gone", handler);
      return createEventDisposer(() => { if (!webContents.isDestroyed()) webContents.removeListener("render-process-gone", handler); });
    },
    destroy: () => window.destroy(),
    isDestroyed: () => window.isDestroyed(),
    loadURL: async (url) => {
      await window.loadURL(url);
    },
    on: (_event, listener) => {
      window.on("closed", listener);
      return createEventDisposer(() => window.removeListener("closed", listener));
    },
    webContents: {
      onWillNavigate: (handler) => {
        const listener = (
          event: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>,
        ): void => {
          if (event.isMainFrame && !handler(event.url)) {
            if (e2eMode) {
              e2eNavigationState.blockedNavigationUrls.push(event.url);
              if (e2eNavigationState.blockedNavigationUrls.length > 32) {
                e2eNavigationState.blockedNavigationUrls.shift();
              }
            }
            event.preventDefault();
            webContents.stop();
            navigationRestore.requestRestore();
          }
        };
        webContents.on("will-frame-navigate", listener);
        return createEventDisposer(() => {
          navigationRestore.dispose();
          if (!webContents.isDestroyed()) {
            webContents.removeListener("will-frame-navigate", listener);
          }
        });
      },
      setWindowOpenHandler: (handler) => {
        webContents.setWindowOpenHandler(handler);
      },
    },
  };
}

function createElectronRenderBridgeChannel(): {
  readonly port1: MainBridgeMessagePort;
  readonly port2: MainBridgeMessagePort;
} {
  const channel = new MessageChannelMain();
  return {
    port1: channel.port1 as unknown as MainBridgeMessagePort,
    port2: channel.port2 as unknown as MainBridgeMessagePort,
  };
}

function snapshotDesktopDiagnostics(): {
  activeAgentSubscriptions: number;
  activeBatchSubscriptions: number;
  activeSenders: number;
  activeTaskSubscriptions: number;
  blockedNavigationUrls: string[];
  fixtureCapabilities: boolean;
  fixtureDialogSelections: number;
  historyDeleteConfirmations: number;
  historyExportSelections: number;
  historyFixtureCapabilities: boolean;
  historyVideoSaveFixtureCapabilities: boolean;
  historyVideoSaveSelections: number;
  restoreFailures: number;
  taskStarts: readonly {
    mode: string;
    pipelineId: string;
    pipelineVersion: string;
    providerSnapshotId: string;
    selections: readonly {
      purpose: string;
      selection: CapabilitySelection;
    }[];
    speechMode: string;
    taskId: string;
    visualProvider: string | null;
    voiceId?: string;
  }[];
  trustedDocumentGeneration: number;
  utilityReady: boolean;
  webContentsId: number | undefined;
  windowId: number | undefined;
} {
  const [window] = BrowserWindow.getAllWindows();
  const ipc = ownership.ipc?.debugSnapshot() ?? {
    activeAgentSubscriptions: 0,
    activeBatchSubscriptions: 0,
    activeSenders: 0,
    activeTaskSubscriptions: 0,
  };
  return {
    ...ipc,
    blockedNavigationUrls: [...e2eNavigationState.blockedNavigationUrls],
    fixtureCapabilities: e2eNavigationState.fixtureCapabilities,
    fixtureDialogSelections: e2eNavigationState.fixtureDialogSelections,
    historyDeleteConfirmations: e2eNavigationState.historyDeleteConfirmations,
    historyExportSelections: e2eNavigationState.historyExportSelections,
    historyFixtureCapabilities: e2eNavigationState.historyFixtureCapabilities,
    historyVideoSaveFixtureCapabilities:
      e2eNavigationState.historyVideoSaveFixtureCapabilities,
    historyVideoSaveSelections: e2eNavigationState.historyVideoSaveSelections,
    restoreFailures: e2eNavigationState.restoreFailures,
    taskStarts: e2eNavigationState.taskStarts.map((start) => ({
      ...start,
      selections: start.selections.map(({ purpose, selection }) => ({
        purpose,
        selection: { ...selection },
      })),
    })),
    trustedDocumentGeneration: e2eNavigationState.trustedDocumentGeneration,
    utilityReady: ownership.supervisor?.isReady() ?? false,
    webContentsId: window?.webContents.id,
    windowId: window?.id,
  };
}

function diagnosticSelection(
  purpose: string,
  selection: CapabilitySelection,
): { purpose: string; selection: CapabilitySelection } {
  return {
    purpose,
    selection: {
      model_id: selection.model_id,
      profile_id: selection.profile_id,
      provider_id: selection.provider_id,
      ...(selection.workflow_id === undefined
        ? {}
        : { workflow_id: selection.workflow_id }),
    },
  };
}

function recordE2eAgentTaskStart(
  event: UtilityEvent,
  providerSnapshotId: string,
): void {
  if (event.type !== "agent.status") return;
  const session = event.event.session;
  if (
    session.status !== "started" ||
    session.pipeline_task_id === undefined ||
    session.plan === undefined ||
    e2eAgentTaskIds.has(session.pipeline_task_id)
  ) {
    return;
  }
  e2eAgentTaskIds.add(session.pipeline_task_id);
  const selections = session.plan.capability_selections.map((planned) => {
    const { purpose, ...selection } = planned;
    return diagnosticSelection(purpose, selection);
  });
  const speech = session.plan.capability_selections.find(
    ({ purpose }) => purpose === "speech",
  );
  const visual = session.plan.capability_selections.find(({ purpose }) =>
    purpose === "visual" || purpose === "video" || purpose === "animation"
  );
  e2eNavigationState.taskStarts.push({
    mode: "agent",
    pipelineId: session.plan.pipeline.id,
    pipelineVersion: session.plan.pipeline.version,
    providerSnapshotId,
    selections,
    speechMode: speech === undefined
      ? "none"
      : speech.workflow_id === undefined ? "direct" : "workflow",
    taskId: session.pipeline_task_id,
    visualProvider: visual?.provider_id ?? null,
  });
}

async function canonicalE2eFixtureDirectory(value: unknown): Promise<string> {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    !isAbsolute(value) ||
    normalize(value) !== value
  ) {
    throw new TypeError("Invalid E2E history fixture directory");
  }
  const metadata = await lstat(value);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isDirectory() ||
    await realpath(value) !== value
  ) {
    throw new TypeError("Invalid E2E history fixture directory");
  }
  return value;
}

function createEventDisposer(dispose: () => void): () => void {
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    dispose();
    active = false;
  };
}

interface PreviewAccessController {
  authorize(preview: PreviewRef): Promise<void>;
  dispose(): void;
  revoke(previewId: string): void;
}

interface PlaybackAccessController {
  authorize(
    artifact: ArtifactRef,
    path: string,
    expectedSize: number,
    ownerTaskId: string,
  ): Promise<{
    readonly access: ActivePlaybackAccess;
    readonly playback: PlaybackRef;
  }>;
  dispose(): void;
  revoke(access: ActivePlaybackAccess): void;
}

interface HistoryMediaAccessController {
  authorize(descriptor: HistoryMediaDescriptorV1): Promise<{
    readonly access: ActiveHistoryMediaAccess;
    readonly reference: HistoryMediaRefV1;
  }>;
  dispose(): void;
  revoke(access: ActiveHistoryMediaAccess): void;
  revokeTask(taskId: string): void;
}

function createHistoryMediaAccessController(
  registry: HistoryMediaAccessRegistry,
): HistoryMediaAccessController {
  const accesses = new Map<
    ActiveHistoryMediaAccess,
    { readonly taskId: string; readonly timer: NodeJS.Timeout }
  >();
  let disposed = false;

  const revoke = (access: ActiveHistoryMediaAccess): void => {
    const current = accesses.get(access);
    if (current !== undefined) {
      accesses.delete(access);
      clearTimeout(current.timer);
    }
    registry.revoke(access);
  };

  const revokeTask = (taskId: string): void => {
    for (const [access, current] of [...accesses]) {
      if (current.taskId === taskId) revoke(access);
    }
    registry.revokeTask(taskId);
  };

  return {
    async authorize(descriptor) {
      if (disposed) throw new Error("History media access unavailable");
      const authorized = await registry.authorize(descriptor);
      if (disposed) {
        registry.revoke(authorized.access);
        throw new Error("History media access unavailable");
      }
      const delayMs = Math.max(
        0,
        Date.parse(authorized.reference.expires_at) - Date.now(),
      );
      const timer = setTimeout(() => revoke(authorized.access), delayMs);
      timer.unref();
      accesses.set(authorized.access, {
        taskId: descriptor.task_id,
        timer,
      });
      return authorized;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const access of [...accesses.keys()]) revoke(access);
    },
    revoke,
    revokeTask,
  };
}

function createPlaybackAccessController(
  registry: PlaybackAccessRegistry,
): PlaybackAccessController {
  const accesses = new Map<
    ActivePlaybackAccess,
    { readonly timer: NodeJS.Timeout }
  >();
  let disposed = false;

  const revoke = (access: ActivePlaybackAccess): void => {
    const current = accesses.get(access);
    if (current === undefined) {
      registry.revoke(access);
      return;
    }
    accesses.delete(access);
    clearTimeout(current.timer);
    registry.revoke(access);
  };

  return {
    async authorize(artifact, path, expectedSize, ownerTaskId) {
      if (disposed) {
        throw new Error("Playback access unavailable");
      }
      const authorized = await registry.authorize(
        artifact,
        path,
        expectedSize,
        ownerTaskId,
      );
      if (disposed) {
        registry.revoke(authorized.access);
        throw new Error("Playback access unavailable");
      }
      const delayMs = Math.max(
        0,
        Date.parse(authorized.playback.expires_at) - Date.now(),
      );
      const timer = setTimeout(() => revoke(authorized.access), delayMs);
      timer.unref();
      accesses.set(authorized.access, { timer });
      return authorized;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const access of [...accesses.keys()]) {
        revoke(access);
      }
    },
    revoke,
  };
}

function createPreviewAccessController(
  registry: PreviewAccessRegistry,
): PreviewAccessController {
  const accesses = new Map<
    string,
    { readonly access: ActivePreviewAccess; readonly timer: NodeJS.Timeout }
  >();
  let disposed = false;

  const revoke = (previewId: string): void => {
    const current = accesses.get(previewId);
    if (current === undefined) {
      return;
    }
    accesses.delete(previewId);
    clearTimeout(current.timer);
    registry.revoke(current.access);
  };

  return {
    async authorize(preview) {
      if (disposed) {
        throw new Error("Preview access unavailable");
      }
      const access = await registry.authorize(preview, preview.task_id);
      if (disposed) {
        registry.revoke(access);
        throw new Error("Preview access unavailable");
      }
      const delayMs = Math.max(0, Date.parse(preview.expires_at) - Date.now());
      const timer = setTimeout(() => revoke(preview.id), delayMs);
      timer.unref();
      accesses.set(preview.id, { access, timer });
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const previewId of [...accesses.keys()]) {
        revoke(previewId);
      }
    },
    revoke,
  };
}

function nextRequestId(): string {
  return `request_${randomUUID().replaceAll("-", "_")}`;
}

function nextTaskId(): string {
  return `task_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
}

function shutdownCommand(): UtilityCommand {
  return utilityCommandSchema.parse({
    request_id: nextRequestId(),
    schema_version: 1,
    timestamp: new Date().toISOString(),
    type: "utility.shutdown",
  });
}
