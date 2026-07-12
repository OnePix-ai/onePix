const { contextBridge, ipcRenderer } = require("electron");

const filePath = `/canonical/${"unbroken-path-segment-".repeat(24)}clip.mov`;
const providerUrl = `https://${"long-host-segment".repeat(20)}.onepix.invalid`;
const taskEventChannel = "onepix-test:layout-task-event";

contextBridge.exposeInMainWorld("onePix", {
  dialog: {
    selectFiles: async () => [filePath],
  },
  health: {
    get: async () => ({}),
  },
  settings: {
    get: async () => ({ provider_url: providerUrl }),
    update: async (settings) => settings,
  },
  task: {
    cancel: async (taskId) => ({ task_id: taskId }),
    resume: async (taskId) => ({ task_id: taskId }),
    start: async () => ({ task_id: "layout_task" }),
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
});
