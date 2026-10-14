import React from "react";
import {createRoot} from "react-dom/client";
import {AgentTaskConversation} from "../../../apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.js";
import {LocaleProvider} from "../../../apps/desktop/src/renderer/src/localization/LocaleProvider.js";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {OnePixApi} from "../../../apps/desktop/src/preload/api.js";
import "../../../apps/desktop/src/renderer/src/app.css";
declare global {interface Window {qualityUi:{load():Promise<{detail:TaskSessionDetailViewV1}>;preview(request:unknown):Promise<TaskSessionDetailViewV1>};}}
const unavailable=async()=>{throw Error("Unrelated action is not part of this readonly current-work capture");};
const api={taskSession:{get:(request:unknown)=>window.qualityUi.preview(request)},agent:{current:unavailable,subscribe:()=>()=>{}},taskResources:{list:unavailable,read:unavailable},project:{onFilesChanged:()=>()=>{}}} as unknown as OnePixApi;
const {detail}=await window.qualityUi.load();
createRoot(document.getElementById("root")!).render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:unavailable}} systemLanguages={["zh-CN"]}><main style={{width:1160,margin:"20px auto",height:900}}><AgentTaskConversation api={api} detail={detail} utilityReady={false} run={unavailable}/></main></LocaleProvider>);
requestAnimationFrame(()=>requestAnimationFrame(()=>{document.body.dataset.qualityReady="true";}));
