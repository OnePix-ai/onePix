import {it,expect} from "vitest";
import {readFile,readdir,stat,writeFile} from "node:fs/promises";
import {resolve,join,relative} from "node:path";
import {createHash} from "node:crypto";
import {creationAdmissionSchema,creationAdmissionIdentity} from "@onepix/agent-contracts";
import {compositionRequestSchema,createResourceOwnerSchemas,creationSourceAdoptionSchema} from "@onepix/application";
import {taskRunSchema,pipelineRequestSchema,videoCreationDocumentSchema,defaultRenderStyleIntent,defaultRenderStyleSpec,styleProfileBodySchema,resourceStateSchema} from "@onepix/domain";
import {FileResourceOwnerRepository,resourceContentDigest} from "../../../../packages/persistence/src/resource-owner-store.js";
import {DesktopCreationCompositionAuthority,compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import {DesktopCreationTaskInitializer} from "../../src/utility/task-session/creation-task-initializer.js";
import {DesktopSystemResourceAvailabilityReader} from "../../src/utility/resources/system-availability.js";
import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import {configureAgentRecordLeasePort,FileCreationSessionStore,FsArtifactStore} from "@onepix/persistence";
import {testRecordLeasePort} from "../../../../tests/support/configure-record-lease.js";
import {resolveCreationWorkspaceArtifact} from "../../src/utility/task-session/creation-source-adoption.js";

const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
/** Historical raw authentication only. Default functional composition controls are independent. */
it.skipIf(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1")("reads literal mixed03 and working02 admission inputs without reviving authority or effects",async()=>{
 const output=await freshOutputRoot("mixed03-admission-readonly");
 const roots=[resolve("test-results/playwright/whole-upgrade-fresh-mixed-03/e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video/fresh-mixed-b58922ee-35b5-4efd-a66d-757ab138fa0f/profile"),resolve("test-results/playwright/whole-upgrade-fresh-mixed-02/e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video/fresh-mixed-4a5fdbab-dcaf-4eba-bb04-20ca718e1af2/profile")];
 const files:unknown[]=[];
 async function inventory(root:string){const rows:unknown[]=[];async function walk(p:string){for(const entry of await readdir(p,{withFileTypes:true})){const path=join(p,entry.name);if(entry.isDirectory())await walk(path);else if(entry.isFile()){const bytes=await readFile(path);rows.push([relative(root,path),bytes.length,(await stat(path)).mode&0o777,sha(bytes)]);}else throw Error("Original profile contains unsupported entry");}}await walk(root);return rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}
 const before=await Promise.all(roots.map(inventory));await writeFile(join(output,"original-before.json"),JSON.stringify({roots,records:before}));
 const effects={native:0,provider:0,materialize:0,render:0,original_writes:0};
 const denied=async()=>{throw Error("controlled_unsampled_effect_port");};
 const outcomes:unknown[]=[];
 try{for(const [index,root]of roots.entries()){
  const data=join(root,"home/.onepix/data"),agent=join(data,"agent"),tasks=join(data,"tasks");
  async function json(path:string){const raw=await readFile(path),value=JSON.parse(raw.toString());files.push({root:index,path:relative(root,path),bytes:raw.length,mode:(await stat(path)).mode&0o777,sha256:sha(raw)});return value;}
  async function records(name:string){const rows=[];for(const file of await readdir(join(agent,name))){if(!file.endsWith(".json"))continue;const raw=await json(join(agent,name,file));expect(compositionDigest(raw.record)).toBe(raw.digest);rows.push(raw.record);}return rows;}
  const preparation=(await records("composition-preparations-v1"))[0];
  const admission=creationAdmissionSchema.parse((await records("creation-admissions-v2")).find(v=>v.task_id===preparation.origin.task_id));
  const state=(await records("creation-sessions-v2"))[0];
  const documents=(await records("creation-documents-v2")).map(v=>v.document),document=videoCreationDocumentSchema.parse(documents.find(v=>v.id===admission.document.id&&v.revision===admission.document.revision));
  const events=(await records("creation-journals-v2")).filter(v=>"payload"in v).sort((a,b)=>a.sequence-b.sequence);
  const adoption=(await records("creation-source-adoptions-v1")).map(v=>creationSourceAdoptionSchema.parse(v.receipt));
  const availability=(await records("system-resource-availability-v1"))[0],controls=await records("system-style-preparations-v1");
  const task=join(tasks,admission.task_id),run=taskRunSchema.parse(await json(join(task,"run.json"))),checkpoint=await json(join(task,"checkpoint.json")),workspace=await json(join(task,"workspace.json")),request=pipelineRequestSchema.parse(checkpoint.original_request);
  expect(compositionDigest(request)).toBe(admission.input_digest);expect(compositionDigest(creationAdmissionIdentity(admission))).toBe(admission.identity_digest);expect(compositionDigest(document)).toBe(compositionDigest(admission.document));
  let terminal:unknown={result:"not_invoked",reason:"Working02 is running; actual initializer would acquire native leases, outside this read-only diagnostic"};
  if(index===0){try{await new DesktopCreationTaskInitializer({root:agent,tasksRoot:tasks}).original(run,request);terminal={unexpected:"passed"};}catch(error){terminal={message:(error as Error).message,stack:(error as Error).stack};}}
  // mixed03 is terminal and must be refused before any namespace access. Working02 is
  // not sent through this initializer: original stores would create native read leases.
  if(index===0)expect(terminal).toMatchObject({message:"Original local composition run is unavailable"});
  const ref=preparation.styles[0].ref;
  const content=createResourceOwnerSchemas(styleProfileBodySchema).revision.parse({metadata:{schema_version:1,ref:{...ref,digest:"0".repeat(64)},name:"中性文字样式",summary:"清晰文字与安全区域；画面、镜头和运动按当前创作决定",origin:"system",dependencies:[],created_at:"2026-09-08T00:00:00Z",updated_at:"2026-09-08T00:00:00Z",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,description:"Neutral semantic text profile. Preserve the authored media, shot duration and motion; arrange readable titles and captions within safe areas.",guidance:{intent:defaultRenderStyleIntent,reference_images:[],motion:{amount:"unspecified",transition:"unspecified",rationale:"Use each shot's authored motion without imposing a template strategy"}},rules:{...structuredClone(defaultRenderStyleSpec),typography:{...defaultRenderStyleSpec.typography,body_size_px:48,panel:{schema_version:1,horizontal_padding_em:0.5,vertical_padding_em:0.25,height:"content",title_anchor:"bottom",caption_anchor:"top"}},fonts:[{kind:"packaged",id:"noto-sans",digest:"086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add"},{kind:"packaged",id:"noto-sans-sc",digest:"a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547"}],caption:{safe_area:{top:0.05,right:0.06,bottom:0.08,left:0.06},max_lines:3,background:"#171717",text_color:"#FFFFFF"}},locked_rules:[],layout_recipes:[]}});
  content.metadata.ref.digest=resourceContentDigest(content);expect(content.metadata.ref).toEqual(ref);
  const reader=new DesktopSystemResourceAvailabilityReader({store:{get:async()=>({status:"ok",value:availability})},source:{isSystemId:(kind,id)=>kind==="style"&&id===ref.id},policyKeys:{style:availability.binding.policy_key}});
  const styleState=resourceStateSchema.parse(await reader.read(ref));
  const styles=new FileResourceOwnerRepository({root:agent,kind:"style",body:styleProfileBodySchema,isSystemId:(_kind,id)=>id===ref.id,getSystem:async()=>({content,state:styleState}),readSystem:async()=>({content,state:styleState})});
  const artifactRecords=new Map<string,any[]>();
  for(const item of adoption){const path=join(tasks,item.artifact.task_id,"artifacts.json");if(!artifactRecords.has(item.artifact.task_id))artifactRecords.set(item.artifact.task_id,(await json(path)).artifacts);}
  const artifactStore={list:async(id:string)=>artifactRecords.get(id)??[],get:async(id:string,path:string)=>{const bytes=await readFile(join(tasks,id,path));const record=artifactRecords.get(id)?.find(v=>v.path===path);expect(sha(bytes)).toBe(record.sha256);files.push({root:index,path:relative(root,join(tasks,id,path)),bytes:bytes.length,sha256:sha(bytes)});return bytes;},put:denied};
  const authority=new DesktopCreationCompositionAuthority({admissions:{get:async()=>admission} as never,sessions:{get:async()=>state,getDocument:async()=>document} as never,tasks:{loadRun:async()=>run},workspaces:{load:async()=>workspace},journal:{visit:async(_id:string,visitor:(event:import("@onepix/agent-contracts").CreationJournalEventV2)=>void)=>{for(const event of events)visitor(event);}} as never,checkpoints:{load:denied,save:denied,remove:denied},artifacts:artifactStore as never,workspaceSource:async(_id,source)=>adoption.find(v=>compositionDigest(v.artifact)===compositionDigest(source)),researchSource:async()=>undefined,styles,catalog:{getDefault:denied}});
  const raw=compositionRequestSchema.parse({schema_version:1,id:preparation.id,parent_operation_id:admission.operation_id,expected_parent_digest:compositionDigest(admission),task_session_id:admission.task_session_id,work:{kind:"existing",revision:document.revision},variant:preparation.variant,styles:preparation.styles,origins:preparation.origins});
  let outcome:unknown;try{const value=await authority.prepare(raw,new AbortController().signal);outcome={result:"prepared",admission_digest:compositionDigest(value),source_count:value.sources.length,styles:value.styles};}catch(error){outcome={result:"throw",message:(error as Error).message,stack:(error as Error).stack};}
  outcomes.push({original:index===0?"mixed03":"mixed02",terminal_initializer:terminal,run,request_digest:compositionDigest(request),parent_digest:compositionDigest(admission),preparation_digest:compositionDigest(preparation),style_ref:ref,style_source_digest:resourceContentDigest(content),availability,controls,source_authority:outcome,scope:"Record-backed pure prepare comparison, not current original authority or observed original first throw; package neutral content reconstructed and exact digest verified; unsampled effect/checkpoint/default ports deny."});
 }}finally{const after=await Promise.all(roots.map(inventory));expect(after).toEqual(before);await writeFile(join(output,"diagnostic.json"),JSON.stringify({captured_at:new Date().toISOString(),roots,files,outcomes,effects,original_profile_byte_mode_sha_equal:true,scope:"No original mutation, revival, native/provider/materialization/render or completion claim"},null,2));}
 expect(effects).toEqual({native:0,provider:0,materialize:0,render:0,original_writes:0});
 console.log(JSON.stringify({output,outcomes,effects}));
},110000);

it.skipIf(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1")("authenticates literal mixed03 source-adoption callbacks with read-only journal access",async()=>{
 const output=await freshOutputRoot("mixed03-source-adoption-readonly"),root=resolve("test-results/playwright/whole-upgrade-fresh-mixed-03/e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video/fresh-mixed-b58922ee-35b5-4efd-a66d-757ab138fa0f/profile"),data=join(root,"home/.onepix/data"),agent=join(data,"agent"),tasksRoot=join(data,"tasks");
 async function inventory(){const rows:unknown[]=[];async function walk(p:string){for(const entry of await readdir(p,{withFileTypes:true})){const path=join(p,entry.name),metadata=await stat(path);if(entry.isDirectory()){rows.push([relative(root,path),"directory",metadata.mode&0o777,metadata.dev,metadata.ino]);await walk(path);}else if(entry.isFile()){const bytes=await readFile(path);rows.push([relative(root,path),"file",bytes.length,metadata.mode&0o777,sha(bytes)]);}else throw Error("Original profile contains unsupported entry");}}await walk(root);return rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}
 const before=await inventory();await writeFile(join(output,"original-before.json"),JSON.stringify({root,records:before}));
 const effects={writes:0,native:0,provider:0,materialize:0,render:0},leases:unknown[]=[],outcomes:unknown[]=[],files:unknown[]=[];
 const deny=async()=>{effects.writes++;throw Error("controlled_original_write_denied");};
 // Actual journal replay/schema/head checks and guarded Node reads remain. This
 // replacement of native acquisition is an explicit input-validation boundary;
 // it cannot prove the original OS lease/read or current execution authority.
 configureAgentRecordLeasePort({async acquire(request){expect(request.root).toBe(agent);expect(request.namespace).toBe("creation-journals-v2");expect(request.directory.realPath).toBe(join(agent,request.namespace));leases.push({root:request.root,namespace:request.namespace,directory:request.directory});return{write:deny,delete:deny,quarantine:deny,close:async()=>{}};}});
 try{
  const sessions=new FileCreationSessionStore(agent),artifacts=new FsArtifactStore(tasksRoot,{now:()=>new Date()});
  for(const name of await readdir(join(agent,"creation-source-adoptions-v1"))){if(!name.endsWith(".json"))continue;const path=join(agent,"creation-source-adoptions-v1",name),bytes=await readFile(path),raw=JSON.parse(bytes.toString());expect(compositionDigest(raw.record)).toBe(raw.digest);const receipt=creationSourceAdoptionSchema.parse(raw.record.receipt);files.push({path:relative(root,path),bytes:bytes.length,mode:(await stat(path)).mode&0o777,sha256:sha(bytes)});
   try{const result=await resolveCreationWorkspaceArtifact({root:agent,tasksRoot,sessions,artifacts},receipt.source.task_session_id,receipt.artifact);expect(result).toEqual(receipt);outcomes.push({id:receipt.id,kind:receipt.artifact.kind,result:"verified",receipt_digest:compositionDigest(receipt)});}catch(error){outcomes.push({id:receipt.id,kind:receipt.artifact.kind,result:"throw",message:(error as Error).message,stack:(error as Error).stack});break;}
  }
 }finally{
  configureAgentRecordLeasePort(testRecordLeasePort);const after=await inventory();expect(after).toEqual(before);await writeFile(join(output,"diagnostic.json"),JSON.stringify({captured_at:new Date().toISOString(),root,files,outcomes,leases,effects,original_profile_byte_mode_sha_equal:true,scope:"Actual source-adoption callback input validation with actual stores and journal semantic replay; native acquisition replaced by read-only port. Original acquired-only/code1 records and terminal authority are not reconstructed or proved. No original writes, native/provider/materialize/render or running-state mutation."},null,2));
 }
 expect(effects).toEqual({writes:0,native:0,provider:0,materialize:0,render:0});expect(outcomes).toHaveLength(3);expect(outcomes.every(value=>(value as {result:string}).result==="verified")).toBe(true);console.log(JSON.stringify({output,outcomes,effects}));
},110000);
