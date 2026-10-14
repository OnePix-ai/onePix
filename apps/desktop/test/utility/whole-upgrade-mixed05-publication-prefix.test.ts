import {it,expect,vi} from "vitest";
import {readFile,readdir,lstat,readlink,writeFile,mkdir} from "node:fs/promises";
import {resolve,join,relative} from "node:path";
import {createHash} from "node:crypto";
import {canonicalCreationValue,creationStateSchema} from "@onepix/application";
import {creationAdmissionSchema,creationAdmissionIdentity,creationJournalEventSchema,creationJournalHeadSchema} from "@onepix/agent-contracts";
import {taskSessionSchema,taskRunSchema,taskEventRecordSchema} from "@onepix/domain";
import {creationCompositionOutputSchema} from "@onepix/pipelines/creation-composition";
import {DesktopCreationEntry} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-service.js";
import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";

const sha=(raw:Uint8Array)=>createHash("sha256").update(raw).digest("hex");
const digest=(value:unknown)=>sha(Buffer.from(canonicalCreationValue(value)));

/** Explicit historical input diagnosis only. Default tests never access an ignored original. */
it.skipIf(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1")("locates the literal mixed05 completion callback prefix without authority or effects",async()=>{
 const output=freshOutputRoot("mixed05-publication-prefix"),root=resolve("test-results/playwright/whole-upgrade-fresh-mixed-05/e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video/fresh-mixed-dc2850c9-411e-4460-bdb9-a777d064e527/profile");
 async function inventory(){const rows:unknown[]=[];async function walk(path:string){for(const item of await readdir(path,{withFileTypes:true})){const p=join(path,item.name),s=await lstat(p);if(item.isDirectory()){rows.push([relative(root,p),"directory",s.mode&0o777]);await walk(p);}else if(item.isFile()){const raw=await readFile(p);rows.push([relative(root,p),"file",raw.length,s.mode&0o777,sha(raw)]);}else if(item.isSymbolicLink())rows.push([relative(root,p),"symlink",s.mode&0o777,await readlink(p)]);else throw Error("original_entry_type_unsampled");}}await walk(root);return rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}
 const before=await inventory();await writeFile(join(output,"original-before.json"),JSON.stringify({root,rows:before}));
 const files:unknown[]=[],calls={metadata_list:0,metadata_get:0,state_get:0,admission_get:0,entry_lookup:0,composition_verify:0,denied_commit:0},effects={original_writes:0,native:0,provider:0,materialize:0,render:0,commit:0};
 let phase="load_inputs",first:unknown,outer:unknown;
 const boundary=Error("controlled_composition_verify_entry"),commitDenied=Error("controlled_readonly_commit_denied");
 const errorRecord=(error:unknown)=>error instanceof Error?{name:error.name,message:error.message,stack:error.stack,cause:error.cause instanceof Error?{name:error.cause.name,message:error.cause.message,stack:error.cause.stack}:undefined}:{type:typeof error};
 const denied=async()=>{calls.denied_commit++;throw commitDenied;};
 try{
  const data=join(root,"home/.onepix/data"),agent=join(data,"agent");
  async function json(path:string){const raw=await readFile(path);files.push({path:relative(root,path),bytes:raw.length,mode:(await lstat(path)).mode&0o777,sha256:sha(raw)});return JSON.parse(raw.toString());}
  async function records(namespace:string){const values=[];for(const name of await readdir(join(agent,namespace))){if(!name.endsWith(".json"))continue;const x=await json(join(agent,namespace,name));expect(digest(x.record)).toBe(x.digest);values.push(x.record);}return values;}
  const admission=creationAdmissionSchema.parse((await records("creation-admissions-v1"))[0]);
  const state=creationStateSchema.parse((await records("creation-sessions-v1"))[0]);
  const metadata=taskSessionSchema.parse((await records("task-sessions")).find(x=>x.task_session_id===admission.task_session_id));
  const rawJournal=await records("creation-journals-v1"),events=rawJournal.filter(x=>"payload"in x).map(x=>creationJournalEventSchema.parse(x)).sort((a,b)=>a.sequence-b.sequence),head=creationJournalHeadSchema.parse(rawJournal.find(x=>"event_count"in x));
  const tasksRoot=join(data,"tasks",admission.task_id),run=taskRunSchema.parse(await json(join(tasksRoot,"run.json"))),terminalEvents=(await readFile(join(tasksRoot,"events.ndjson"),"utf8")).trim().split("\n").map(x=>taskEventRecordSchema.parse(JSON.parse(x)));
  const terminal=terminalEvents.findLast(x=>x.kind==="pipeline"&&x.event.type==="pipeline.completed");
  if(terminal?.kind!=="pipeline"||terminal.event.type!=="pipeline.completed")throw Error("literal_completed_event_missing");
  const completed=creationCompositionOutputSchema.parse(terminal.event.output);
  expect(digest(creationAdmissionIdentity(admission))).toBe(admission.identity_digest);expect(digest(admission.request)).toBe(admission.input_digest);expect(run.status).toBe("completed");expect(metadata.run_task_ids).toContain(admission.task_id);expect(state.document).toEqual(admission.document);expect(completed.task_id).toBe(admission.task_id);
  files.push({path:relative(root,join(tasksRoot,"events.ndjson")),bytes:(await readFile(join(tasksRoot,"events.ndjson"))).length,mode:(await lstat(join(tasksRoot,"events.ndjson"))).mode&0o777,sha256:sha(await readFile(join(tasksRoot,"events.ndjson")))});
  phase="wire_readonly_ports";
  const evidenceRoot=join(output,"isolated-evidence");await mkdir(evidenceRoot);
  const metadataPort={get:async(id:string)=>{calls.metadata_get++;expect(id).toBe(admission.task_session_id);return structuredClone(metadata);},list:async()=>{calls.metadata_list++;return {items:[structuredClone(metadata)]};},save:denied,remove:denied};
  const entry=new DesktopCreationEntry({root:evidenceRoot,clock:{now:()=>new Date()},metadata:metadataPort as never,workspaces:{load:async()=>{throw Error("controlled_unsampled_workspace_port");}},tasks:{loadRun:async(id)=>{expect(id).toBe(admission.task_id);return structuredClone(run);},loadMetadata:async()=>{throw Error("controlled_unsampled_metadata_port");}},artifacts:{list:async()=>{throw Error("controlled_unsampled_artifact_port");},get:async()=>{throw Error("controlled_unsampled_artifact_port");}},events:{read:async(id)=>{expect(id).toBe(admission.task_id);return structuredClone(terminalEvents);}},kernel:{startWithAcceptance:()=>{throw Error("controlled_native_dispatch_denied");},cancel:denied},snapshots:{retainForTasks:async()=>{throw Error("controlled_provider_snapshot_denied");}},composition:{verify:async(original,value)=>{calls.composition_verify++;expect(original).toEqual(admission);expect(value).toEqual(completed);first??={layer:"composition.verify_entry",intentional:true,error:errorRecord(boundary)};throw boundary;}}});
  vi.spyOn(entry.sessions.store,"get").mockImplementation(async id=>{calls.state_get++;expect(id).toBe(admission.task_session_id);return structuredClone(state);});
  vi.spyOn(entry.sessions.store,"getDocument").mockImplementation(async(id,revision)=>{expect(id).toBe(admission.task_session_id);expect(revision).toBe(state.document.revision);return structuredClone(state.document);});
  vi.spyOn(entry.sessions.store,"save").mockImplementation(denied);
  vi.spyOn(entry.admissions,"get").mockImplementation(async id=>{calls.admission_get++;expect(id).toBe(admission.operation_id);return structuredClone(admission);});
  vi.spyOn(entry.admissions,"save").mockImplementation(denied);
  vi.spyOn(entry.journal,"readHead").mockImplementation(async()=>structuredClone(head));
  vi.spyOn(entry.journal,"visit").mockImplementation(async(_id,visitor)=>{for(const event of events)visitor(structuredClone(event));});
  vi.spyOn(entry.journal,"append").mockImplementation(denied);
  const actualLookup=entry.lookup.bind(entry);vi.spyOn(entry,"lookup").mockImplementation(async value=>{calls.entry_lookup++;try{return await actualLookup(value);}catch(error){first??={layer:"DesktopCreationEntry.lookup",intentional:false,error:errorRecord(error)};throw error;}});
  const service=new CreationTaskSessionService({entry,metadata:metadataPort as never,clock:{now:()=>new Date()},planner:{plan:denied,recoverGenerate:denied} as never});
  phase="actual_observeRunOutcome";
  try{await service.observeRunOutcome(admission.task_id,"completed");}catch(error){outer=errorRecord(error);first??={layer:phase,intentional:error===commitDenied,error:errorRecord(error)};}
  // Actual OperationService catches lookup exceptions and attempts an UNKNOWN
  // observation commit. The read-only store refuses that write; it cannot repair
  // the original operation, authorize recovery, or publish a final artifact.
  expect(calls.metadata_list).toBe(1);expect(calls.entry_lookup).toBe(1);expect(calls.composition_verify).toBe(1);expect(calls.denied_commit).toBe(1);expect(outer).toMatchObject({message:commitDenied.message});
 }catch(error){outer??=errorRecord(error);first??={layer:phase,intentional:false,error:errorRecord(error)};throw error;}
 finally{
  vi.restoreAllMocks();const after=await inventory();expect(after).toEqual(before);
  await writeFile(join(output,"diagnostic.json"),JSON.stringify({captured_at:new Date().toISOString(),root,files,calls,effects,phase,first,outer,original_profile_byte_mode_sha_equal:true,before_inventory_digest:digest(before),after_inventory_digest:digest(after),scope:"Actual Service/schedule/Controller/OperationService/Entry.lookup using authenticated literal05 records. All stores/metadata/journal/terminal reads are substituted read-only record ports; no original native journal success, Main/Utility callback invocation, active ownership, original clock, lease or authority is proved. Real composition.verify entry intentionally throws before implementation/native/media. OperationService UNKNOWN persistence is denied. No original revival/write/provider/native/materialization/render/commit or film completion."},null,2));
  console.log(JSON.stringify({output,phase,calls,effects,first,outer}));
 }
},110000);
