import { contextBridge, ipcRenderer, webUtils } from "electron";

import { createOnePixApi } from "./api.js";
import { createElectronIpcRendererPort } from "./ipc-renderer-port.js";

const electronIpcPort = createElectronIpcRendererPort(ipcRenderer, window);

// Main uses hiddenInset only on macOS. Set DSH's desktop chrome hint as
// parsing completes, before deferred application modules mount AppFrame.
if (process.platform === "darwin") {
  const markDesktop = () => { document.documentElement.dataset.platform = "darwin"; };
  if (document.documentElement) markDesktop();
  else document.addEventListener("readystatechange", markDesktop, { once: true });
}

contextBridge.exposeInMainWorld("onePix", createOnePixApi(electronIpcPort, file => webUtils.getPathForFile(file)));
