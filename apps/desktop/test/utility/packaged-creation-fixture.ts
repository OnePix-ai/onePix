import {mkdir,realpath,readFile,cp,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
import {FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FsArtifactStore,TaskResourceStore,FileTaskSessionStore} from "@onepix/persistence";
import {renderTextMeasurementsSchema} from "@onepix/media";
import {createDesktopCreationResourceAccess} from "../../src/utility/resources/creation-access.js";
import {authenticateCreationPreparationOwner} from "../../src/utility/resources/creation-preparation-owner.js";
import {DesktopSystemStylePreparation} from "../../src/utility/resources/system-style-preparation.js";
import {DesktopSystemKnowledgePreparation} from "../../src/utility/resources/system-knowledge-preparation.js";
import {DesktopCreationEntry,type DesktopCreationEntryDependencies} from "../../src/utility/task-session/creation-entry.js";
import {nativeStyleRenderBridge} from "./native-style-render-bridge.js";
export async function packagedCreationFixture(options:{realRender?:boolean}={}){
 let time=Date.parse("2026-09-30T00:00:00Z");const h=await harness(),root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date(time)},metadata=new FileTaskSessionStore(root),workspaces=new FsTaskWorkspaceStore(tasksRoot),tasks=new FsTaskStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
 const consumer=new AbortController(),deadline=setTimeout(()=>consumer.abort(Error("fresh_admission_original_test_deadline")),options.realRender?120000:55000);let renders=0,previews=0,calls=0,preparations=0;const recoveries:Promise<unknown>[]=[],submissions:{task_id:string;options:unknown}[]=[];
 const dependencies:DesktopCreationEntryDependencies={root,clock,metadata,workspaces,tasks,artifacts,snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,_request,options)=>{calls++;submissions.push({task_id,options:structuredClone(options)});return {accepted:Promise.resolve(),completion:Promise.resolve()};}}};
 const entry=new DesktopCreationEntry(dependencies),recover=entry.controller.recover.bind(entry.controller);entry.controller.recover=(...args)=>{const work=recover(...args);recoveries.push(work);void work.catch(()=>undefined);return work;};let style!:DesktopSystemStylePreparation,knowledge!:DesktopSystemKnowledgePreparation;
 let native:Awaited<ReturnType<typeof nativeStyleRenderBridge>>|undefined;
 try{
 const access=createDesktopCreationResourceAccess({root,resourcesRoot:resolve("resources"),metadata,sessions:entry.sessions,now:()=>clock.now().toISOString(),preparation:{owner:(task,signal,operation)=>authenticateCreationPreparationOwner(entry,metadata,task,signal,operation),prepare:async(trigger,context,signal,check)=>{preparations++;const admission=await entry.admissions.get(trigger.owner.operation_id);if(!admission||admission.source.kind==="stage")throw Error("actual_original_direct_or_approved_required");if((await entry.sessions.get(trigger.task_session_id))?.operations.some(item=>item.id===admission.operation_id))throw Error("preparation_must_precede_operation");if(trigger.ref.kind==="style")await style.prepareCreator(trigger,context,signal,check);else await knowledge.prepareCreator(trigger,context,signal,check);},verify:(trigger,context,signal,check)=>trigger.ref.kind==="style"?style.verifyCreator(trigger,context,signal,check):knowledge.verifyCreator(trigger,context,signal,check)}});
 const sources=await access.sources();await mkdir(join(h.root,"planes"));
 const managedPlaneRoot=await realpath(join(h.root,"planes")),resources=new TaskResourceStore(tasksRoot);
 native=options.realRender?await nativeStyleRenderBridge({managedPlaneRoot,artifacts,resources}):undefined;
 style=new DesktopSystemStylePreparation({root,tasksRoot,sources,resourcesRoot:resolve("resources"),managedPlaneRoot,tasks,workspaces,checkpoints:new FsCheckpointStore(tasksRoot),artifacts,resources,projects:{get:async()=>undefined},runtime:h.runtime,utilityRoot:h.root,clock,ids:{nextTaskId:()=>`task_${String(++previews).padStart(26,"v")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"v")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"v")}`},bridge:native?.bridge??{render:async payload=>{const dir=resolve("packages/media/test/fixtures/composition-style"),captures=JSON.parse(await readFile(join(dir,"representative-captures.json"),"utf8"));const capture=captures.captures.find((item:any)=>item.file===`representative-${payload.request.measure_text?.[0]}.png`),png=new Uint8Array(await readFile(join(dir,capture.file)));return {schema_version:1,task_id:payload.request.task_id,correlation_id:payload.request.correlation_id,width:1080,height:1920,has_alpha:true,png:png.buffer,png_sha256:capture.original_capture.host.png_sha256,text_measurements:renderTextMeasurementsSchema.parse(capture.original_capture.text_measurements),diagnostics:[],render_duration_ms:30};}}});
 knowledge=new DesktopSystemKnowledgePreparation({root,sources,clock});dependencies.resources={...access,signal:consumer.signal};
 return {root,entry,submissions,access,sources,metadata,workspaces,consumer,clock,advance:(ms:number)=>{time+=ms;},stats:()=>({renders,calls,preparations}),nativeCaptures:()=>native?.captures()??0,async workspace(task_id:string){await workspaces.create({schema_version:1,task_id,display_title:"Fresh admitted work",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});},async close(passed:boolean){clearTimeout(deadline);consumer.abort(Error("fresh_admission_test_drain"));for(let count=-1;count!==recoveries.length;){count=recoveries.length;await Promise.allSettled(recoveries);}try{await style.close();}finally{await native?.close();await knowledge.close();}if(!passed)await cp(h.root,resolve('test-results/native-evidence',`fresh-admission-${process.pid}-${Date.now()}`),{recursive:true});await rm(h.root,{recursive:true,force:true});}};
 }catch(error){
  clearTimeout(deadline);consumer.abort(Error("fresh_admission_initialization_drain"));
  await Promise.allSettled(recoveries);
  try{await style?.close();await knowledge?.close();}finally{await native?.close();}
  try{await cp(h.root,resolve('test-results/native-evidence',`fresh-admission-initialization-${process.pid}-${Date.now()}`),{recursive:true});}finally{await rm(h.root,{recursive:true,force:true});}
  throw error;
 }
}
