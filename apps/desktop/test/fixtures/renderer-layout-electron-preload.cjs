const { contextBridge, ipcRenderer } = require("electron");

const providerUrl = `https://${"long-host-segment".repeat(20)}.onepix.invalid`;
const historyFixtureChannel = "onepix-test:history-fixture";
const workspaceFixtureChannel = "onepix-test:project-workspace-fixture";
const providerFixtureChannel = "onepix-test:provider-fixture";
const taskResourceFixtureChannel = "onepix-test:task-resource-fixture";
const taskEventChannel = "onepix-test:layout-task-event";
const updateCheckChannel = "onepix-test:update-check";
const updateDismissReminderChannel = "onepix-test:update-dismiss-reminder";
const updateDownloadChannel = "onepix-test:update-download";
const updateGetChannel = "onepix-test:update-get";
const updateInstallChannel = "onepix-test:update-install";
const updateStatusChannel = "onepix-test:update-status";


const template = Object.freeze({
  agentMetadata: {
    compatibleInputs: ["image"],
    summary: "A quiet editorial image layout",
    tags: ["editorial"],
    visualTraits: ["minimal"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.video-default",
  parameters: {
    accent: { default: "#087d77", type: "string" },
    count: { default: 2, maximum: 8, minimum: 1, type: "integer" },
    enabled: { default: true, type: "boolean" },
    style: { default: "quiet", enum: ["quiet", "bold"], type: "string" },
  },
  version: "1.0.0",
});
const preview = Object.freeze({
  digest: "b".repeat(64),
  expires_at: "2099-01-01T00:00:00.000Z",
  id: "preview_01j00000000000000000000000",
  schema_version: 1,
  task_id: "task_01j00000000000000000000000",
});
let batchActivityListener;
let batchTopics = [];
let fixtureTaskSequence = 0;
const updateListeners = new Set();
const receiveUpdateStatus = (_event, status) => {
  for (const listener of [...updateListeners]) listener(status);
};


const fixtureSettingsKey = "onepix.fixture.settings.v1";
const fixtureLongProjectsKey = "onepix.fixture.long-projects";


const fixtureCredentialPresenceKeys = new Set(["api_key_configured"]);
const fixtureSensitiveKeyAliases = new Set(["auth"]);
const fixtureSensitiveKeyParts = [
  "authorization",
  "bearer",
  "cookie",
  "setcookie",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
  "password",
  "secret",
  "signedurl",
  "token",
];
const fixtureSecretTextPattern = /(?:Authorization\s*:\s*Bearer|Bearer\s+[A-Za-z0-9._~+/-]{8,}|sk-[A-Za-z0-9_-]{8,}|(?:api.?key|password|secret|token)\s*[:=]\s*\S+)/iu;

function cloneFixture(value) {
  return JSON.parse(JSON.stringify(value));
}

function fixtureBytes(value) {
  return new TextEncoder().encode(value).byteLength;
}

function isPlainFixtureObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}


function isFixtureSensitiveKey(key, allowCredentialPresence) {
  if (allowCredentialPresence && fixtureCredentialPresenceKeys.has(key)) return false;
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  return fixtureSensitiveKeyAliases.has(normalized) ||
    fixtureSensitiveKeyParts.some((part) => normalized.includes(part));
}

function assertFixtureSafeJson(
  value,
  state = { nodes: 0 },
  depth = 0,
  allowCredentialPresence = false,
) {
  state.nodes += 1;
  if (state.nodes > 32_768 || depth > 192) throw new Error("Invalid fixture request");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid fixture request");
    return;
  }
  if (typeof value === "string") {
    if (fixtureBytes(value) > 262_144 || fixtureSecretTextPattern.test(value)) {
      throw new Error("Invalid fixture request");
    }
    return;
  }
  if (typeof value !== "object") throw new Error("Invalid fixture request");
  if (Array.isArray(value)) {
    if (value.length > 8_192 || Object.keys(value).length !== value.length) {
      throw new Error("Invalid fixture request");
    }
    for (const nested of value) {
      assertFixtureSafeJson(nested, state, depth + 1, allowCredentialPresence);
    }
    return;
  }
  if (!isPlainFixtureObject(value) || Object.keys(value).length > 1_024) {
    throw new Error("Invalid fixture request");
  }
  for (const [key, nested] of Object.entries(value)) {
    if (isFixtureSensitiveKey(key, allowCredentialPresence)) throw new Error("Invalid fixture request");
    assertFixtureSafeJson(nested, state, depth + 1, allowCredentialPresence);
  }
}

function fixtureSettings() {
  const fallback = {
    fixture_ordinary: true,
    provider_url: providerUrl,
    ui_language: "en-US",
    ui_theme: "system",
    workspace_context_width: 260,
    workspace_sidebar_width: 220,
  };
  try {
    const parsed = JSON.parse(localStorage.getItem(fixtureSettingsKey) ?? "null");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? { ...fallback, ...parsed }
      : fallback;
  } catch {
    return fallback;
  }
}

function persistFixtureSettings(value) {
  if (!isPlainFixtureObject(value)) throw new Error("Invalid fixture settings");
  assertFixtureSafeJson(value, { nodes: 0 }, 0, true);
  const snapshot = cloneFixture(value);
  const serialized = JSON.stringify(snapshot);
  if (new TextEncoder().encode(serialized).byteLength > 32_768) {
    throw new Error("Invalid fixture settings");
  }
  localStorage.setItem(fixtureSettingsKey, serialized);
  return snapshot;
}


function runningBatchActivity() {
  return {
    active_index: 0,
    batch_id: "layout_batch",
    completed: 0,
    items: batchTopics.map((_topic, index) => index === 0
      ? { index, status: "running", task_id: "layout_batch_child_0" }
      : { index, status: "pending" }),
    phase: "running",
    schema_version: 1,
    total: batchTopics.length,
  };
}

function cancelledBatchActivity() {
  return {
    active_index: null,
    batch_id: "layout_batch",
    completed: batchTopics.length,
    items: batchTopics.map((_topic, index) => index === 0
      ? {
          error: {
            code: "TASK_CANCELLED",
            message: "Batch item cancelled",
            retryable: false,
          },
          index,
          status: "cancelled",
          task_id: "layout_batch_child_0",
        }
      : { index, status: "not_started" }),
    phase: "cancelled",
    schema_version: 1,
    total: batchTopics.length,
  };
}


contextBridge.exposeInMainWorld("onePix", {
  taskSession: {
    // Render the current composer when requested by a layout test. Generation
    // stays unavailable; layout tests never execute these task mutations.
    ...(process.argv.includes("--onepix-layout-durable-tasks") ? {
      approve: async () => { throw new Error("Generation unavailable in layout fixture"); },
      cancel: async () => { throw new Error("Generation unavailable in layout fixture"); },
      createAgent: async () => { throw new Error("Generation unavailable in layout fixture"); },
      createManual: async () => { throw new Error("Generation unavailable in layout fixture"); },
      generate: async () => { throw new Error("Generation unavailable in layout fixture"); },
      get: async request => ipcRenderer.invoke(workspaceFixtureChannel, { operation: "getTaskSession", request }),
      reject: async () => { throw new Error("Generation unavailable in layout fixture"); },
      send: async () => { throw new Error("Generation unavailable in layout fixture"); },
      subscribe: () => () => undefined,
    } : {}),
    list: async request => ipcRenderer.invoke(workspaceFixtureChannel, { operation: "listTaskSessions", request }),
    update: async request => ipcRenderer.invoke(workspaceFixtureChannel, { operation: "updateTaskSession", request }),
    delete: async request => ipcRenderer.invoke(workspaceFixtureChannel, { operation: "deleteTaskSession", request }),
  },
  agent: {
    approveAndStart: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    cancel: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    current: async () => process.argv.includes("--onepix-layout-agent-models")
      ? ipcRenderer.invoke(providerFixtureChannel, { operation: "agentCurrent" })
      : ({
      availability: { available: false, reason: "provider_unavailable" },
      session: null,
    }),
    importDocument: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    plan: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    reject: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    removeDocument: async () => undefined,
    subscribe: () => () => undefined,
  },
  app: {
    openRepository: async () => undefined,
  },
  batch: {
    cancel: async (batchId) => {
      batchActivityListener?.(cancelledBatchActivity());
      return { batch_id: batchId };
    },
    start: async (input, workspace) => {
      batchTopics = [...input.topics];
      await ipcRenderer.invoke(workspaceFixtureChannel, {
        operation: "startTask",
        taskId: `task_fixture_batch_${String(++fixtureTaskSequence)}`,
        workspace,
      });
      return { batch_id: "layout_batch" };
    },
    subscribe: (_batchId, listener) => {
      let active = true;
      batchActivityListener = listener;
      queueMicrotask(() => {
        if (active) listener(runningBatchActivity());
      });
      return () => {
        if (!active) return;
        active = false;
        if (batchActivityListener === listener) batchActivityListener = undefined;
      };
    },
  },
  health: {
    get: async () => ({}),
  },
  history: {
    deleteTask: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "deleteTask",
      taskId,
    }),
    exportTask: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "exportTask",
      taskId,
    }),
    get: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "get",
      taskId,
    }),
    list: async (query) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "list",
      query,
    }),
    resourceUsage: async (taskId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      operation: "resourceUsage",
      taskId,
    }),
    saveVideo: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "saveVideo",
      taskId,
    }),
  },

  providers: {
    actionTransferCatalog: async () => [],
    capabilityCatalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "capabilityCatalog",
    }),
    i2vCatalog: async () => [],
    catalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "catalog",
    }),
    create: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "create",
    }),
    i2vCatalog: async () => [],
    list: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "list",
    }),
    settings: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "settings",
    }),
    probeModelCapabilities: async (request) => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "probeModelCapabilities",
      request,
    }),
    refreshModels: async (profileId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        operation: "refreshModels",
        profileId,
      }),
    refreshVoices: async (profileId, modelId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        modelId,
        operation: "refreshVoices",
        profileId,
      }),
    remove: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "remove",
    }),
    refreshWorkflows: async (profileId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        operation: "refresh",
        profileId,
      }),
    setCredential: async (profileId, credential) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        credential,
        operation: "setCredential",
        profileId,
      }),
    setDefault: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "setDefault",
    }),
    setGlobalModelSettings: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "setGlobalModelSettings",
    }),
    templates: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "templates",
    }),
    test: async (profileId) => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "test",
      profileId,
    }),
    update: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "update",
    }),
    voices: async (profileId, modelId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        modelId,
        operation: "voices",
        profileId,
      }),
    workflowCatalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "workflowCatalog",
    }),
  },
  project: {
    create: async (selectionId, displayName) => ipcRenderer.invoke(workspaceFixtureChannel, {
      displayName,
      operation: "create",
      selectionId,
    }),
    listFiles: async (scope, parentNodeId, cursor) => ipcRenderer.invoke(workspaceFixtureChannel, {
      cursor,
      operation: "listFiles",
      parentNodeId,
      scope,
    }),
    list: async () => {
      const projects = await ipcRenderer.invoke(workspaceFixtureChannel, { operation: "list" });
      if (localStorage.getItem(fixtureLongProjectsKey) !== "1") return projects;
      const synthetic = Array.from({ length: 40 }, (_, index) => ({
        availability: "available",
        display_name: `Fixture project ${String(index + 1).padStart(3, "0")}`,
        project_id: `project_${String(index + 1).padStart(26, "0")}`,
        revision: 0,
        schema_version: 1,
      }));
      return [...projects, ...synthetic].slice(0, 41);
    },
    openFolder: async (scope) => ipcRenderer.invoke(workspaceFixtureChannel, {
      operation: "openFolder",
      scope,
    }),
    pickFolder: async () => ipcRenderer.invoke(workspaceFixtureChannel, { operation: "pickFolder" }),
    previewFile: async (scope, nodeId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "previewFile",
      scope,
    }),
    referenceFile: async (scope, nodeId, taskId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "referenceFile",
      scope,
      taskId,
    }),
    referenceFileForAgent: async (scope, nodeId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "referenceFileForAgent",
      scope,
    }),
    captureFileForCreation: async (scope, nodeId, taskSessionId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "captureFileForCreation",
      scope,
      ...(taskSessionId === undefined ? {} : { taskSessionId }),
    }),
    getWorkspaceGrant: async taskSessionId => ipcRenderer.invoke(workspaceFixtureChannel, {operation:"getWorkspaceGrant",taskSessionId}),
    relocate: async (projectId, expectedRevision) => ipcRenderer.invoke(workspaceFixtureChannel, {
      expectedRevision,
      operation: "relocate",
      projectId,
    }),
    remove: async (projectId, expectedRevision) => ipcRenderer.invoke(workspaceFixtureChannel, {
      expectedRevision,
      operation: "remove",
      projectId,
    }),
    rename: async (projectId, displayName, expectedRevision) => ipcRenderer.invoke(workspaceFixtureChannel, {
      displayName,
      expectedRevision,
      operation: "rename",
      projectId,
    }),
    renameTask: async (taskId, displayName) => ipcRenderer.invoke(workspaceFixtureChannel, {
      displayName,
      operation: "renameTask",
      taskId,
    }),
  },
  resource: {
    select: async (taskId) => ({
      display_name: "layout-audio.wav",
      resource: {
        digest: "d".repeat(64),
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskId,
      },
    }),
  },
  settings: {
    get: async () => cloneFixture(fixtureSettings()),
    update: async (settings) => persistFixtureSettings(settings),
  },
  taskResources: {
    list: async (request) => ipcRenderer.invoke(taskResourceFixtureChannel, { operation: "list", request }),
    resolve: async (request) => ipcRenderer.invoke(taskResourceFixtureChannel, { operation: "resolve", request }),
    read: async (request) => ipcRenderer.invoke(taskResourceFixtureChannel, { operation: "read", request }),
    settings: async (request) => ipcRenderer.invoke(taskResourceFixtureChannel, { operation: "settings", request }),
    importKnowledge: async () => { throw new Error("Import is not used in the layout fixture"); },
  },
  task: {
    cancel: async (taskId) => ({ task_id: taskId }),
    prepare: async () => ({ task_id: "layout_task" }),
    resume: async (taskId) => ({ task_id: taskId }),
    start: async (taskId, _input, workspace) => ipcRenderer.invoke(workspaceFixtureChannel, {
      operation: "startTask",
      taskId,
      workspace,
    }),
    subscribe: (_taskId, listener) => {
      const receive = (_event, taskEvent) => listener(taskEvent);
      let active = true;
      ipcRenderer.on(taskEventChannel, receive);
      return () => {
        if (active) {
          active = false;
          ipcRenderer.removeListener(taskEventChannel, receive);
        }
      };
    },
  },
  renderStyles: {
    create: async () => { throw new Error("Fixture render-style writes are disabled"); },
    list: async () => ({ builtins: [cloneFixture(template)], managed: [] }),
    propose: async () => ({
      explanation: "No managed styles",
      kind: "query",
      render_style_ids: [],
    }),
    remove: async () => { throw new Error("Fixture render-style writes are disabled"); },
    update: async () => { throw new Error("Fixture render-style writes are disabled"); },
  },
  templates: {
    list: async () => [template],
    preview: async () => preview,
  },
  updates: {
    check: async () => ipcRenderer.invoke(updateCheckChannel),
    dismissReminder: async () => ipcRenderer.invoke(updateDismissReminderChannel),
    download: async () => ipcRenderer.invoke(updateDownloadChannel),
    get: async () => ipcRenderer.invoke(updateGetChannel),
    restartAndInstall: async () => ipcRenderer.invoke(updateInstallChannel),
    subscribe: (listener) => {
      if (updateListeners.size === 0) {
        ipcRenderer.on(updateStatusChannel, receiveUpdateStatus);
      }
      updateListeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        updateListeners.delete(listener);
        if (updateListeners.size === 0) {
          ipcRenderer.removeListener(updateStatusChannel, receiveUpdateStatus);
        }
      };
    },
  },
});
