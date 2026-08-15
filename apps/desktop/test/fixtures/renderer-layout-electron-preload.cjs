const { contextBridge, ipcRenderer } = require("electron");

const providerUrl = `https://${"long-host-segment".repeat(20)}.onepix.invalid`;
const historyFixtureChannel = "onepix-test:history-fixture";
const providerFixtureChannel = "onepix-test:provider-fixture";
const taskEventChannel = "onepix-test:layout-task-event";
const updateCheckChannel = "onepix-test:update-check";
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
  id: "onepix.1080x1920.image-editorial",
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
let uiLanguage = "en-US";
const updateListeners = new Set();
const receiveUpdateStatus = (_event, status) => {
  for (const listener of [...updateListeners]) listener(status);
};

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
  batch: {
    cancel: async (batchId) => {
      batchActivityListener?.(cancelledBatchActivity());
      return { batch_id: batchId };
    },
    start: async (input) => {
      batchTopics = [...input.topics];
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
    importLegacy: async () => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "importLegacy",
    }),
    list: async (query) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "list",
      query,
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
    refreshModels: async (profileId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        operation: "refreshModels",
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
    workflowCatalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "workflowCatalog",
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
    get: async () => ({ provider_url: providerUrl, ui_language: uiLanguage }),
    update: async (settings) => {
      uiLanguage = settings.ui_language ?? uiLanguage;
      return { ...settings, ui_language: uiLanguage };
    },
  },
  task: {
    cancel: async (taskId) => ({ task_id: taskId }),
    prepare: async () => ({ task_id: "layout_task" }),
    resume: async (taskId) => ({ task_id: taskId }),
    start: async (taskId) => ({ task_id: taskId }),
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
  templates: {
    list: async () => [template],
    preview: async () => preview,
  },
  updates: {
    check: async () => ipcRenderer.invoke(updateCheckChannel),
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
