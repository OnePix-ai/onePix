import {BrowserWindow,ipcMain,session} from "electron";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import assert from "node:assert/strict";
import {canonicalCreationValue} from "@onepix/application";
import {createPreviewAccessRegistry,createPreviewProtocolHandler} from "../../../apps/desktop/src/main/protocols/index.js";
import {qualityObserver} from "../../support/creation-quality-observer.js";
import type {TaskSessionDetailViewV1,TaskSessionGetRequestV1} from "@onepix/contracts";
export async function captureQualityUi(root:string,input:{label:string;detail:TaskSessionDetailViewV1;preview_request:TaskSessionGetRequestV1;preview_detail:TaskSessionDetailViewV1;request_repair?:boolean;findings_view?:boolean},taskRoot=join(root,"tasks")){
 const observer=qualityObserver();observer.reserve("render");const preview=input.preview_detail.creation_preview;assert.ok(preview);assert.match(input.label,/^[a-z0-9-]+$/);
 const registry=await createPreviewAccessRegistry(taskRoot),access=await registry.authorize(preview,preview.task_id),partition=`quality-ui-${input.label}`,actual=session.fromPartition(partition),handler=createPreviewProtocolHandler({registry});
 await actual.protocol.handle("onepix-media",request=>observer.trackPromise(`ui-preview-read:${input.label}`,handler(request)));
 const window=new BrowserWindow({show:false,width:1280,height:960,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,session:actual,preload:join(root,"build/ui-preload.cjs")}});
 observer.record({event:"quality-ui-created",label:input.label,id:window.id,os_pid:window.webContents.getOSProcessId()});window.once("closed",()=>observer.record({event:"quality-ui-closed",label:input.label}));window.webContents.on("render-process-gone",(_event,details)=>observer.record({event:"quality-ui-render-process-gone",label:input.label,details}));
 ipcMain.handle("quality-ui.load",event=>{assert.equal(event.sender,window.webContents);return {detail:input.detail};});
 ipcMain.handle("quality-ui.preview",(event,request)=>{assert.equal(event.sender,window.webContents);assert.equal(canonicalCreationValue(request),canonicalCreationValue(input.preview_request));return input.preview_detail;});
 try{
  await observer.trackPromise(`ui-load:${input.label}`,window.loadFile(join(root,"build/current-ui/creation-quality-ui.html")));
  const result=await observer.trackPromise(`ui-playback:${input.label}`,window.webContents.executeJavaScript(`(async()=>{
   const until=async(check)=>{const end=Date.now()+20000;while(!check()){if(Date.now()>end)throw Error('Current UI observation timeout');await new Promise(r=>setTimeout(r,40));}};
   await until(()=>document.body.dataset.qualityReady==='true');const report=document.querySelector('section[aria-label="作品质量报告"]');if(!report)throw Error('Actual current report missing');
   const reveal=()=>{const ancestors=[];for(let node=report.parentElement;node;node=node.parentElement)if(node.tagName==='DETAILS')ancestors.push(node);for(const node of ancestors.reverse())if(!node.open)node.querySelector(':scope > summary').click();};reveal();await until(()=>report.getBoundingClientRect().height>0&&report.innerText.includes('作品质量报告'));report.scrollIntoView();
   const preview=report.querySelector('.creation-preview-disclosure');if(!preview)throw Error('Actual report preview missing');if(!preview.open)preview.querySelector('summary').click();await until(()=>report.querySelector('video'));
   const video=report.querySelector('video');await until(()=>video.readyState>=1);video.muted=true;video.currentTime=31;await until(()=>!video.seeking);await video.play();const before=video.currentTime;await until(()=>video.currentTime>before+0.25);video.pause();
   const button=[...report.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(input.request_repair?"请求局部修复":"请求复查")});if(!button||button.disabled)throw Error('Current report action unavailable');button.click();await until(()=>document.querySelector('#task-session-message')?.textContent?.length>0);
   reveal();report.scrollIntoView({block:'start'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const bounds=video.getBoundingClientRect();if(!report.innerText.includes('作品质量报告')||bounds.width<=0||bounds.height<=0||bounds.bottom<=0||bounds.top>=innerHeight)throw Error('Current report/video must be visibly expanded');
   return {text:document.body.innerText,draft:document.querySelector('#task-session-message').innerText,video:{url:video.currentSrc,width:video.videoWidth,height:video.videoHeight,duration:video.duration,current_time:video.currentTime,advanced_from:before,error:video.error?.code??null},report_text:report.innerText};
  })()`));
  if(input.findings_view)await observer.trackPromise(`ui-findings:${input.label}`,window.webContents.executeJavaScript(`(()=>{const report=document.querySelector('section[aria-label="作品质量报告"]');for(const item of report.querySelectorAll('li > details'))if(!item.open)item.querySelector(':scope > summary').click();const findings=report.querySelector('ul');findings.scrollIntoView({block:'start'});if(findings.getBoundingClientRect().height<=0)throw Error('Findings must be visible');})()`));
  await writeFile(join(root,`ui-${input.label}.json`),JSON.stringify(result,null,2));const image=await observer.trackPromise(`ui-screenshot:${input.label}`,window.webContents.capturePage());await writeFile(join(root,`ui-${input.label}.png`),image.toPNG());return result;
 }finally{ipcMain.removeHandler("quality-ui.load");ipcMain.removeHandler("quality-ui.preview");registry.revoke(access);actual.protocol.unhandle("onepix-media");window.destroy();await observer.trackPromise(`ui-session-close:${input.label}`,actual.closeAllConnections());}
}
