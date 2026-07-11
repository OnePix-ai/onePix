import { contextBridge, ipcRenderer } from "electron";

import { createOnePixApi, type IpcRendererPort } from "./api.js";

const electronIpcPort: IpcRendererPort = {
  invoke: (channel, request) => ipcRenderer.invoke(channel, request),
  subscribe: (channel, listener) => {
    const receive = (_event: unknown, value: unknown): void => listener(value);
    ipcRenderer.on(channel, receive);
    return () => {
      ipcRenderer.removeListener(channel, receive);
    };
  },
};

contextBridge.exposeInMainWorld("onePix", createOnePixApi(electronIpcPort));
