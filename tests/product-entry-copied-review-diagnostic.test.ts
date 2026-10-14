import {cp,mkdir,mkdtemp,readdir,readFile,stat,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {join,resolve} from "node:path";
import {it,expect} from "vitest";
import {taskSessionIdSchema} from "@onepix/domain";
import {createNodeCreationHost} from "../packages/node-engine/src/host.js";

it.runIf(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC === "1")("records the actual host read boundary for copied Interactive05 evidence without rewriting its authority",async()=>{
 const source=resolve("test-results/playwright/product-entry-interactive-resource-recovery-05/e2e-product-entry-quick.el-04a93-ys-the-real-pipeline-output/original-b2c860ba-3ac2-46d2-9aa2-7c086519632c/profile/home/.onepix");
 const base=resolve("test-results/native-evidence");await mkdir(base,{recursive:true});const fixture=await mkdtemp(join(base,"product-entry-copied-review-")),copy=join(fixture,".onepix");
 const inventory=async(root:string):Promise<{path:string;bytes:number;mode:number;sha256:string}[]>=>{
  const walk=async(dir:string):Promise<string[]>=>{const entries=await readdir(dir,{withFileTypes:true});const rows=await Promise.all(entries.map(row=>row.isDirectory()?walk(join(dir,row.name)):row.isFile()?[join(dir,row.name)]:Promise.reject(Error("diagnostic_original_nonregular_entry"))));return rows.flat();};
  return Promise.all((await walk(root)).sort().map(async path=>{const bytes=await readFile(path),metadata=await stat(path);return {path:path.slice(root.length+1),bytes:bytes.length,mode:metadata.mode,sha256:createHash("sha256").update(bytes).digest("hex")};}));
 };
 const originalBefore=await inventory(source);await cp(source,copy,{recursive:true,preserveTimestamps:true,errorOnExist:true,force:false});const copiedBefore=await inventory(copy);expect(copiedBefore).toEqual(originalBefore);
 const id=taskSessionIdSchema.parse("task_session_8ac83d1d85944705b1c9982415"),steps:{label:string;start:string;duration_ms:number;status:string;error?:string;value?:unknown}[]=[],effects:string[]=[],events:unknown[]=[];
 const run=async(label:string,action:()=>Promise<unknown>)=>{const row:{label:string;start:string;duration_ms:number;status:string;error?:string;value?:unknown}={label,start:new Date().toISOString(),duration_ms:0,status:"running"};steps.push(row);const started=performance.now();try{row.value=await action();row.status="fulfilled";return row.value;}catch(error){row.status="rejected";row.error=error instanceof Error?error.message:String(error);return undefined;}finally{row.duration_ms=performance.now()-started;}};
 const deny=(kind:string)=>async():Promise<never>=>{effects.push(kind);throw Error("copied_diagnostic_effect_denied:"+kind);};
 let host:Awaited<ReturnType<typeof createNodeCreationHost>>|undefined;
 try{
  await run("actual-host.initialize",async()=>{host=await createNodeCreationHost({installation:{onePixRoot:copy,resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`),repositoryRoot:resolve("."),documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development"},events:{postMessage:event=>{events.push(event);}},adapters:async()=>({render:{render:deny("render")},credentials:{resolve:deny("credentials/provider")},workspace:{describe:deny("workspace-describe"),skillGrant:deny("skill-grant"),execute:deny("effect-skill"),lookup:deny("effect-lookup"),sourceRefresh:deny("source-refresh"),sourceAdmission:deny("source-admission")},browser:{open:deny("browser-open"),read:deny("browser-read"),find:deny("browser-find"),follow:deny("browser-follow"),close:deny("browser-close"),creator:deny("browser-creator")},search:{search:deny("search"),searchAdmitted:deny("search-admitted"),available:async()=>[]}})});return {root:copy};});
  if(host){
   const state=await host.creationEntry.sessions.get(id);await run("actual-host.get",()=>host!.taskSessionService.get({schema_version:1,task_session_id:id}));
   const preview=state?.production_phase?.preview;if(state&&preview)await run("actual-host.phasePreview",()=>host!.creationCompositionHost.phaseFeedback.verifyPreview(id,state.document.revision,preview,new AbortController().signal));
  }
 }finally{
  if(host)await run("actual-host.close",()=>host!.close());
  const originalAfter=await inventory(source),copiedAfter=await inventory(copy);expect(originalAfter).toEqual(originalBefore);expect(effects).toEqual([]);
  await writeFile(join(fixture,"copied-original-review-diagnostic.json"),JSON.stringify({schema_version:1,source,copy,scope:"Copied-state actual-host read diagnostic only; no UI completion, identity alias or authority rewrite",originalBefore,originalAfter,copiedBefore,copiedAfter,steps,effects,events},null,2)+"\n");
 }
},110000);
