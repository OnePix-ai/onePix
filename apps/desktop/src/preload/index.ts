import { contextBridge, ipcRenderer } from "electron";

import { createOnePixApi } from "./api.js";
import { createElectronIpcRendererPort } from "./ipc-renderer-port.js";

const electronIpcPort = createElectronIpcRendererPort(ipcRenderer, window);

contextBridge.exposeInMainWorld("onePix", createOnePixApi(electronIpcPort));
