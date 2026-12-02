import {expect,it} from "vitest";
import {build} from "esbuild";
import {spawn} from "node:child_process";
import {createRequire} from "node:module";
import {cp,mkdir,mkdtemp,realpath,readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {textPdf,docx} from "./document-fixtures.js";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import {verifyPackagedDocumentRuntime} from "../../../../scripts/verify-package.runtime.mjs";

it("runs the built document transport in a real Electron Utility process and awaits each worker exit",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-document-electron-"))),resources=join(root,"resources");await mkdir(resources);
 await cp(resolve("apps/desktop/out/document-runtime"),join(resources,"document-runtime"),{recursive:true});
 await verifyPackagedDocumentRuntime(resources,`${process.platform}-${process.arch}`);
 await writeFile(join(root,"text.pdf"),textPdf());await writeFile(join(root,"scan.pdf"),textPdf(true));await writeFile(join(root,"source.docx"),await docx());
 const utility=join(root,"utility.cjs"),main=join(root,"main.cjs");
 await build({stdin:{contents:`
 import {UtilityDocumentExtraction} from ${JSON.stringify(resolve("apps/desktop/src/utility/document-runtime.ts"))};
 import {readFileSync,appendFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import assert from 'node:assert/strict';
 const root=process.argv.at(-1),events=[];const record=value=>{events.push(value);appendFileSync(join(root,'worker-events.jsonl'),JSON.stringify({...value,at:new Date().toISOString()})+'\\n');};
 const request={schema_version:1,media_type:'application/pdf',max_pages:100,max_visual_pages:12,max_text_bytes:262144,timeout_ms:30000};
 (async()=>{const port=new UtilityDocumentExtraction(join(root,'resources/document-runtime'),record);
 const text=await port.extract({...request,bytes:readFileSync(join(root,'text.pdf'))},new AbortController().signal);assert.match(text.text,/onePix local document/);
 const scan=await port.extract({...request,bytes:readFileSync(join(root,'scan.pdf'))},new AbortController().signal);assert.equal(scan.coverage,'visual-unobserved');assert.ok(scan.pages[0].raster.bytes.length>100);
 const document=await port.extract({...request,media_type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',bytes:readFileSync(join(root,'source.docx'))},new AbortController().signal);assert.match(document.text,/onePix document source/);assert.equal(document.paragraphs[0].end,24);
 const controller=new AbortController(),cancelled=new UtilityDocumentExtraction(join(root,'resources/document-runtime'),event=>{record(event);if(event.event==='launch')queueMicrotask(()=>controller.abort(Error('electron-worker-cancel')));});
 await assert.rejects(cancelled.extract({...request,bytes:readFileSync(join(root,'text.pdf'))},controller.signal),/electron-worker-cancel/);
 assert.equal(events.filter(e=>e.event==='launch').length,4);assert.equal(events.filter(e=>e.event==='exit').length,4);
 writeFileSync(join(root,'result.json'),JSON.stringify({text,document,scan:{coverage:scan.coverage,raster_bytes:scan.pages[0].raster.bytes.length},versions:process.versions,resources:join(root,'resources'),pid:process.pid,events}));process.parentPort.postMessage({ok:true});process.exit(0);
 })().catch(error=>{record({event:'failure',error:String(error),stack:error.stack});process.parentPort.postMessage({ok:false,error:String(error)});process.exit(1);});
 `,resolveDir:resolve("."),sourcefile:"document-electron-test-utility.ts"},outfile:utility,bundle:true,platform:"node",format:"cjs",target:"node24"});
 await writeFile(main,`const {app,utilityProcess}=require('electron');const{appendFileSync}=require('node:fs');const{join}=require('node:path');const root=process.argv.at(-1),record=value=>appendFileSync(join(root,'utility-events.jsonl'),JSON.stringify({...value,at:new Date().toISOString()})+'\\n');app.setPath('userData',join(root,'user-data'));app.whenReady().then(()=>{record({event:'fork',entry:join(root,'utility.cjs'),argv:[root],cwd:root});const child=utilityProcess.fork(join(root,'utility.cjs'),[root],{cwd:root,stdio:'pipe',serviceName:'onePix document runtime test'});let ok=false;child.on('spawn',()=>record({event:'spawn',pid:child.pid}));for(const stream of [child.stdout,child.stderr])stream.on('data',data=>record({event:'diagnostic',text:String(data).slice(0,65536)}));child.on('message',value=>{record({event:'message',value});ok=value.ok===true;});const timer=setTimeout(()=>{record({event:'cancel',pid:child.pid});child.kill();},60000);child.on('exit',code=>{clearTimeout(timer);record({event:'exit',code});app.exit(code===0&&ok?0:1);});}).catch(error=>{record({event:'failure',error:String(error)});app.exit(1);});`);
 const recordPath=join(root,"document-electron.json");
 const executable=createRequire(import.meta.url)("electron") as string,argv=[main,root];const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_PATH;
 const started_at=new Date().toISOString();const child=spawn(executable,argv,{cwd:root,env,stdio:["ignore","pipe","pipe"]});let stdout="",stderr="";child.stdout.on("data",value=>stdout+=String(value));child.stderr.on("data",value=>stderr+=String(value));
 // Register real exit/close settlement before reporting can fail.
 let originalExit:{code:number|null;signal:NodeJS.Signals|null}|undefined,closed=false;
 child.once("exit",(code,signal)=>{originalExit={code,signal};});
 const settled=new Promise<{code:number|null;signal:NodeJS.Signals|null}>((done,fail)=>{
  child.once("error",fail);child.once("close",(code,signal)=>{closed=true;done({code,signal});});
 });void settled.catch(()=>undefined);
 const timer=setTimeout(()=>child.kill("SIGTERM"),75000),fallback=setTimeout(()=>child.kill("SIGKILL"),80000);
 let terminal:{code:number|null;signal:NodeJS.Signals|null};
 try{
  await writeFile(recordPath,JSON.stringify({root,executable,argv,cwd:root,pid:child.pid,started_at,status:"running"},null,2));
  terminal=await settled;
  await writeFile(recordPath,JSON.stringify({root,executable,argv,cwd:root,pid:child.pid,started_at,terminal_at:new Date().toISOString(),originalExit,terminal,stdout,stderr},null,2));
 }finally{
  try{if(!closed){child.kill("SIGTERM");await settled;}}finally{clearTimeout(timer);clearTimeout(fallback);}
 }
 expect(terminal).toEqual({code:0,signal:null});const result=JSON.parse(await readFile(join(root,"result.json"),"utf8"));expect(result.versions.electron).toBe("43.8.13");expect(result.events.filter((e:{event:string})=>e.event==="exit")).toHaveLength(4);
},90000);
