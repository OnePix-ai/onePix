import {contextBridge,ipcRenderer} from "electron";
contextBridge.exposeInMainWorld("qualityUi",{load:()=>ipcRenderer.invoke("quality-ui.load"),preview:(request:unknown)=>ipcRenderer.invoke("quality-ui.preview",request)});
