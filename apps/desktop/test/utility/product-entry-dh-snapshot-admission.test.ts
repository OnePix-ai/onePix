import {createHash, randomUUID} from "node:crypto";
import {mkdir, readFile, readdir, stat, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {expect, it} from "vitest";
import {canonicalJson} from "@onepix/agent-planning";
import {canonicalCreationValue} from "@onepix/application";
import {creationAdmissionIdentity, creationAdmissionSchema, creationInitializationInputSchema, creationResourceSelectionIntentSchema, type CreationAdmissionV2, type CreationDirectInput} from "@onepix/agent-contracts";
import {providerConfigSnapshotSchema} from "@onepix/model-ports";
import {FileTaskSessionStore, FsTaskWorkspaceStore} from "@onepix/persistence";
import {taskSessionSchema,videoCreationDocumentSchema,type ResourceRevisionRef} from "@onepix/domain";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";

const fixturePath=resolve("tests/fixtures/product-entry/dh-script01-admission-input.json");
const fixture=JSON.parse(await readFile(fixturePath,"utf8")) as {
 original_root:string;original_home:string;request:{request:{task_id:string;task_session_id:string;input:CreationDirectInput["request"]}};
 sources:{path:string;mode:number;bytes:number;sha256:string;text:string}[];
};
const sha=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");
const digest=(value:unknown)=>sha(canonicalCreationValue(value));
const snapshot=providerConfigSnapshotSchema.parse(JSON.parse(fixture.sources.find(row=>row.path.endsWith("provider-snapshot.json"))!.text));
const archivedInitialization=JSON.parse(fixture.sources.find(row=>row.path.includes("creation-initializations-v1"))!.text).record;
const archivedWork=JSON.parse(fixture.sources.find(row=>row.path.includes("creation-sessions-v1"))!.text).record;
const {schema_version:_schema,identity_digest:_identity,created_at:_created,...archivedInput}=archivedInitialization;
const currentInitialization=creationInitializationInputSchema.parse({...archivedInput,document:videoCreationDocumentSchema.parse({...archivedInitialization.document,schema_version:2,work_kind:"video"})});
const currentResourceSelection=creationResourceSelectionIntentSchema.parse(currentInitialization.resource_selection_intent);
const currentDocument=videoCreationDocumentSchema.parse({...archivedWork.document,schema_version:2,work_kind:"video"});
async function inventory(root:string):Promise<unknown[]> {
 const rows:unknown[]=[];
 for(const entry of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const path=join(root,entry.name);if(entry.isDirectory())rows.push([entry.name,await inventory(path)]);
  else if(entry.isFile()){const bytes=await readFile(path);rows.push([entry.name,bytes.length,(await stat(path)).mode&511,sha(bytes)]);}
 }
 return rows;
}
async function host(){
 const root=resolve("test-results/native-evidence",`dh-snapshot-admission-${randomUUID()}`);
 await mkdir(root,{recursive:true});
 for(const source of fixture.sources){expect(sha(source.text)).toBe(source.sha256);expect(Buffer.byteLength(source.text)).toBe(source.bytes);const path=join(root,"archive",source.path);await mkdir(dirname(path),{recursive:true});await writeFile(path,source.text,{mode:source.mode});}
 const counters={activate:0,release:0,restore:0,startDirect:0,admissionSave:0,kernelBoundary:0,generation:0,materialization:0,render:0,nativeMedia:0};
 let savedSnapshot=snapshot;let raw:CreationDirectInput|undefined,admitted:CreationAdmissionV2|undefined;
 const dataRoot=join(root,"current","data");
 const agentRoot=join(dataRoot,"agent");
 const metadata=new FileTaskSessionStore(agentRoot),workspaces=new FsTaskWorkspaceStore(join(dataRoot,"tasks"));
 const archivedMetadata=JSON.parse(fixture.sources.find(row=>row.path.includes("/task-sessions/"))!.text).record;
 expect(await metadata.save(taskSessionSchema.parse({...archivedMetadata,revision:0}),null)).toBe(true);
 await workspaces.create(JSON.parse(fixture.sources.find(row=>row.path.endsWith("workspace.json"))!.text));
 const entry=new DesktopCreationEntry({root:agentRoot,clock:{now:()=>new Date("2026-10-07T08:45:26Z")},metadata,workspaces,tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},
  resources:{observe:async()=>structuredClone(currentResourceSelection),resolve:async()=>({pages:[],diagnostics:[],stylePins:currentDocument.resource_bindings.map((binding:{ref:ResourceRevisionRef})=>binding.ref)})},
  snapshots:{retainForTasks:async(_ids,_scope,options)=>{if(options){counters.restore++;expect(options.recoverySnapshot).toEqual(savedSnapshot);}return {snapshot:savedSnapshot,activate:async()=>{counters.activate++;},release:async()=>{counters.release++;}};}},savedSnapshots:{loadForTask:async()=>savedSnapshot},
  kernel:{cancel:async()=>{throw Error("forbidden_kernel_cancel");},startWithAcceptance:()=>{counters.kernelBoundary++;throw Error("controlled_kernel_boundary");}}
 });
 await entry.controller.create(currentInitialization);
 await entry.sessions.reviseDocument({task_session_id:currentInitialization.task_session_id,expected_revision:0,operation_id:"current_fixture_style_binding",document:currentDocument});
 const original=(await entry.initializations.get(currentInitialization.task_session_id))!,work=(await entry.sessions.get(currentInitialization.task_session_id))!;
 const actualStart=entry.controller.startDirect.bind(entry.controller);
 entry.controller.startDirect=async(input,...rest)=>{counters.startDirect++;raw=structuredClone(input);return actualStart(input,...rest);};
 entry.admissions.save=async input=>{counters.admissionSave++;admitted=creationAdmissionSchema.parse(input);throw Error("controlled_admission_boundary");};
 return {root,entry,counters,original,work,setSnapshot:(value:typeof snapshot)=>{savedSnapshot=value;},raw:()=>raw,admitted:()=>admitted};
}
async function record(h:Awaited<ReturnType<typeof host>>,error:unknown){
 await writeFile(join(h.root,"boundary-result.json"),JSON.stringify({scope:"Actual Entry/Controller boundary only; no current UI completion or fresh authority claim",counters:h.counters,raw:h.raw()??null,admission:h.admitted()??null,error:error instanceof Error?{message:error.message,stack:error.stack,issues:"issues" in error?error.issues:undefined}:String(error)},null,2)+"\n");
 console.log(JSON.stringify({boundary_root:h.root,counters:h.counters,error:error instanceof Error?error.message:String(error)}));
 expect([h.counters.generation,h.counters.materialization,h.counters.render,h.counters.nativeMedia]).toEqual([0,0,0,0]);
}
it("admits the literal Product snapshot through the actual Entry and Controller without history text filtering",async()=>{
 let before:unknown;
 if(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC==="1"){
  before=await inventory(fixture.original_root);
  for(const source of fixture.sources){const path=join(fixture.original_home,source.path);expect(sha(await readFile(path))).toBe(source.sha256);expect((await stat(path)).mode&511).toBe(source.mode);}
 }
 const h=await host();let error:unknown;
 try{await h.entry.start(fixture.request.request.task_id,fixture.request.request.input,fixture.request.request.task_session_id);}catch(value){error=value;}
 await record(h,error);
 if(before)expect(await inventory(fixture.original_root)).toEqual(before);
 expect(error instanceof Error?error.message:String(error)).toBe("controlled_admission_boundary");
 expect(h.counters).toMatchObject({activate:1,startDirect:1,admissionSave:1,kernelBoundary:0});
 expect(h.raw()?.provider_snapshot).toEqual({id:snapshot.snapshot_id,digest:digest(snapshot)});
 expect(h.raw()?.request).toEqual(fixture.request.request.input);
 expect(h.raw()?.document).toEqual(h.work.document);
 expect(h.raw()?.parent_allowance).toMatchObject({owner_id:h.original.identity_digest,...h.original.budget});
 expect(h.admitted()?.identity_digest).toBe(digest(creationAdmissionIdentity(h.admitted()!)));
},30000);
it("uses the same full snapshot identity for actual plan preparation",async()=>{
 const h=await host();let result:Awaited<ReturnType<typeof h.entry.prepareApproved>>|undefined,error:unknown;
 try{result=await h.entry.prepareApproved({task_id:fixture.request.request.task_id,task_session_id:fixture.request.request.task_session_id,operation_id:"plan_snapshot_boundary",request:fixture.request.request.input,budget:h.original.budget,estimated_cost:{kind:"unknown"}});}catch(value){error=value;}
 await record(h,error??"controlled_plan_input_boundary");
 expect(error).toBeUndefined();expect(result?.provider_snapshot).toEqual({id:snapshot.snapshot_id,digest:digest(snapshot)});expect(h.counters.kernelBoundary).toBe(0);
});
it.each(["original","foreign-id","changed-content"] as const)("recovery verifies the %s snapshot before the actual kernel boundary",async variant=>{
 const h=await host(),input:CreationDirectInput={operation_id:"direct_snapshot_boundary",task_id:fixture.request.request.task_id,task_session_id:fixture.request.request.task_session_id,scope:"global",provider_snapshot:{id:snapshot.snapshot_id,digest:digest(snapshot)},input_revision:h.work.document.revision,document:h.work.document,resource_catalog_revision:0,resources:[],models:[],budget:h.original.budget,estimated_cost:{kind:"unknown"},request:fixture.request.request.input};
 const admission=creationAdmissionSchema.parse({...input,schema_version:2,identity_digest:digest({kind:"direct",...input}),input_digest:digest(input.request),intent_journal_revision:null,admitted_at:"2026-10-07T08:45:26Z",source:{kind:"direct"}});
 if(variant==="foreign-id")h.setSnapshot({...snapshot,snapshot_id:"provider_snapshot_foreign"});
 if(variant==="changed-content")h.setSnapshot({...snapshot,revision:snapshot.revision+1});
 let error:unknown;try{await h.entry.controller.dependencies.kernel.submit(admission);}catch(value){error=value;}await record(h,error);
 expect(error instanceof Error?error.message:String(error)).toBe(variant==="original"?"controlled_kernel_boundary":"creation_original_provider_snapshot_unavailable");
 expect(h.counters.restore).toBe(variant==="original"?1:0);expect(h.counters.kernelBoundary).toBe(variant==="original"?1:0);
});
it("keeps planner history safety and canonical full-byte snapshot identity distinct",()=>{
 expect(canonicalJson(snapshot)).toBe(canonicalCreationValue(snapshot));
 expect(()=>canonicalJson({api_key:"do-not-store"})).toThrow("Secret-bearing keys");
 expect(()=>canonicalJson({value:"Bearer abcdefghijklmnop"})).toThrow("Secret-bearing strings");
 expect(digest(JSON.parse(JSON.stringify(snapshot)))).toBe(digest(snapshot));
 expect(digest({...snapshot,revision:snapshot.revision+1})).not.toBe(digest(snapshot));
});
