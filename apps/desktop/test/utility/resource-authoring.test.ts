import type {z} from "zod";
import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {canonicalCreationValue,unwrapResource,ResourceOwnerError} from "@onepix/application";
import {KnowledgeResourceOwner,knowledgeResourceBodySchema,MemoryResourceOwner,memoryResourceBodySchema,SkillResourceOwner,skillResourceBodySchema,StyleResourceOwner} from "@onepix/library-management";
import {styleSourceBodySchema,resourceOperationSchema} from "@onepix/domain";
import {FileResourceAttachmentStore,FileResourceIntentAdmissionStore,FileResourceOwnerRepository,FileKnowledgeProjectionStore,FileResourceCatalog,FileResourceManagementStore,resourceContentDigest} from "@onepix/persistence";
import {ToolRegistry} from "@onepix/tools";
import {authorCreationResource,lookupAuthoredResource,runResourceAuthorCommand,resourceAuthorInputPreflight} from "../../../../packages/node-engine/src/internal/utility/resources/resource-authoring.js";
const roots:string[]=[];afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const bytesHash=(value:Uint8Array|string)=>createHash("sha256").update(value).digest("hex");
const scope={kind:"project" as const,project_id:`project_${"b".repeat(26)}`};
const fields={name:"Saved summary",summary:"Reusable",applicability:{stages:[],tags:[],languages:[],condition:""}};
async function setup(message="把这段总结保存为知识",system?:any){
 const root=await mkdtemp(join(tmpdir(),"author-resource-"));roots.push(root);
 const isSystemId=(kind:string,id:string)=>kind==="style"&&id==="style.builtin";
 const files=new FileResourceAttachmentStore({root,isSystemId});
 const common=<T>(kind:"knowledge"|"memory"|"skill"|"style",body:z.ZodType<T>)=>({repository:new FileResourceOwnerRepository({root,kind,body,isSystemId,...(kind==="style"&&system?{readSystem:async()=>system,getSystem:async()=>system}:{})}),admissions:new FileResourceIntentAdmissionStore({root,kind,body,isSystemId}),digests:{digest:async(value:unknown)=>hash(value)},isSystemId});
 const knowledge=new KnowledgeResourceOwner({...common("knowledge",knowledgeResourceBodySchema),files,projections:new FileKnowledgeProjectionStore({root,files})});
 const memory=new MemoryResourceOwner({...common("memory",memoryResourceBodySchema),evidence:{resolve:async()=>undefined}});
 let evaluations=0;
 const skill=new SkillResourceOwner({...common("skill",skillResourceBodySchema),files,bytesDigest:{digest:async bytes=>bytesHash(bytes)},runtime:{snapshot:async()=>({tools:new ToolRegistry(),commands:[],skills:[],capabilities:[],permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]}})},evaluation:{reconcile:async()=>{evaluations++;throw Error("save must not evaluate");}}});
 const style=new StyleResourceOwner({...common("style",styleSourceBodySchema),files,bytesDigest:{digest:async bytes=>bytesHash(bytes)},validation:{validate:async()=>({state:"passed",issues:[]})} as any});
 const evidence={task_session_id:"task",event_id:"event",sequence:1,message,digest:bytesHash(message),scope};
 const execution={task_session_id:"task",access:{actor:"agent",task_scope:scope,allow_global:true},management_evidence:evidence,action:{timestamp:"2026-10-23T00:00:00Z"},revalidate:async()=>{}} as any;
 const source={handle:"source_summary",kind:"assistant",digest:bytesHash("Original script summary"),media_type:"text/plain",base64:Buffer.from("Original script summary").toString("base64"),provenance:"assistant event 0"};
 const catalog=new FileResourceCatalog({root,describe:value=>({...value.metadata,state_revision:value.state.state_revision,status:value.state.status,default_bindings:[...value.defaults],system_protected:false,allowed_operations:[...resourceOperationSchema.options],restrictions:[]})});
 const options={root,host:{owners:{knowledge,memory,skill,style},files,catalog},execution,resolveSources:async()=>[source],signal:new AbortController().signal} as any;
 return {root,files,knowledge,skill,style,options,source,execution,evaluations:()=>evaluations};
}
it("saves owned knowledge source and sections, indexes them, and replays one original save after a fresh action",async()=>{
 const app=await setup();const input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 const saved=await authorCreationResource(app.options,input);
 expect(saved).toMatchObject({saved:true,applied:false,readiness:{validation:"passed",projection:"ready"}});
 const ref=saved.receipt.resource_ref!;const read=unwrapResource(await app.knowledge.readRevision(app.execution.access,ref))!;
 expect(read.body).toMatchObject({subtype:"document",source:{snapshot:{owner:{id:ref.id}}},evidence:{authority:{level:"unassessed"},human_reviews:[]}});
 const second=await authorCreationResource({...app.options,execution:{...app.execution,action:{timestamp:"2026-10-24T00:00:00Z"}}},input);
 expect(second).toEqual(saved);
 expect(await lookupAuthoredResource(app.options,input)).toEqual(saved);
 await expect(authorCreationResource(app.options,{...input,fields:{...fields,name:"Different"}})).rejects.toThrow(/conflict/);
});
it("rejects invented source handles and revoked authority before writing attachments",async()=>{
 const app=await setup();
 await expect(authorCreationResource(app.options,{schema_version:1,kind:"knowledge",fields,source_handle:"/etc/passwd"})).rejects.toThrow();
 await expect(authorCreationResource({...app.options,execution:{...app.execution,revalidate:async()=>{throw Error("revoked");}}},{schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle})).rejects.toThrow("revoked");
});
it("read-only lookup does not resolve sources or create an admission",async()=>{
 const app=await setup();
 expect(await lookupAuthoredResource({...app.options,resolveSources:async()=>{throw Error("lookup must not resolve");}},{schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle})).toBeUndefined();
});
it("recovers a completed knowledge save from original child receipts when final delivery was interrupted",async()=>{
 const app=await setup(),input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 const complete=vi.spyOn(FileResourceManagementStore.prototype,"complete").mockRejectedValueOnce(Error("reply interrupted"));
 try{
  await expect(authorCreationResource(app.options,input)).rejects.toThrow("reply interrupted");
  const mutate=vi.spyOn(app.knowledge,"mutate").mockRejectedValue(Error("lookup must never mutate"));
  const recovered=await lookupAuthoredResource({...app.options,resolveSources:async()=>{throw Error("lookup must not reread source media");}},input);
  expect(recovered).toMatchObject({saved:true,applied:false,settlement:"settled",readiness:{validation:"passed",projection:"ready",evaluation:"not_run"}});
  expect(mutate).not.toHaveBeenCalled();expect(complete).toHaveBeenCalledTimes(1);
  await expect(lookupAuthoredResource(app.options,{...input,fields:{...fields,name:"Different"}})).rejects.toThrow("resource_management_original_conflict");
 }finally{vi.restoreAllMocks();}
});
it("does not infer a completed knowledge save when the original indexing step is missing",async()=>{
 const app=await setup(),input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 const original=app.knowledge.mutate.bind(app.knowledge);
 vi.spyOn(app.knowledge,"mutate").mockImplementation((context,intent)=>(intent as {action?:string}).action==="rebuild_projection"?Promise.reject(Error("index interrupted")):original(context,intent));
 try{await expect(authorCreationResource(app.options,input)).rejects.toThrow("index interrupted");expect(await lookupAuthoredResource(app.options,input)).toBeUndefined();}
 finally{vi.restoreAllMocks();}
});
const skillInput=()=>({schema_version:1,kind:"skill",fields,manifest:{schema_version:2,id:"method",version:"1.0.0",description:"Reusable method",capabilities:["script.edit"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:4,max_retries:1,completion_artifact_kinds:["script"]}},markdown:"---\nname: method\ndescription: Reusable method\n---\nRead references/guide.md and preserve source facts.",examples:[{id:"facts",input:"Preserve these facts",criteria:[{id:"unchanged",instruction:"No new facts"}]}],resource_dependencies:[],files:[{path:"references/guide.md",media_type:"text/markdown",text:"Retain all source facts."},{path:"tests/example.txt",media_type:"text/plain",text:"Two characters and one scene."}]});
it("compiles authored skills when the model supplies a shorter Markdown description than its manifest",async()=>{
 const app=await setup("把这个方法保存为技能"),input=skillInput();input.manifest.description="Reusable method with detailed source and continuity constraints";
 const saved=await authorCreationResource(app.options,input);
 expect(saved.structural_diagnostic).toBeUndefined();expect(saved.structural_proof?.ref).toEqual(saved.receipt.resource_ref);
 const read=unwrapResource(await app.skill.readRevision(app.execution.access,saved.receipt.resource_ref!))!;
 expect(read.body.markdown).toContain(`description: ${JSON.stringify(input.manifest.description)}`);
 expect(read.body.markdown).toContain("Read references/guide.md and preserve source facts.");
});
it("reports a changed retry input as a known conflict without repeating an admitted save",async()=>{
 const app=await setup("把这个方法保存为技能"),input=skillInput(),saved=await authorCreationResource(app.options,input);
 const put=vi.spyOn(app.files,"put"),mutate=vi.spyOn(app.skill,"mutate"),changed={...input,manifest:{...input.manifest,description:"Changed retry"}};
 for(const lookup of [false,true])expect(await runResourceAuthorCommand(app.options,changed,lookup)).toMatchObject({saved:false,rejection:{code:"revision_conflict",reason:"resource_management_original_conflict"}});
 expect(put).not.toHaveBeenCalled();expect(mutate).not.toHaveBeenCalled();expect(await lookupAuthoredResource(app.options,input)).toEqual(saved);
});
it("rejects retaining old files on a new skill before admitting sources or publishing attachments",async()=>{
 const app=await setup("把这个方法保存为技能"),resolveSources=vi.fn(app.options.resolveSources),put=vi.spyOn(app.files,"put");
 try{
  expect(await runResourceAuthorCommand({...app.options,resolveSources},{...skillInput(),retain_files:["references/guide.md"]})).toMatchObject({saved:false,applied:false,rejection:{code:"validation_failed",reason:"resource_authoring_retained_skill_source_required"}});
  expect(resolveSources).not.toHaveBeenCalled();expect(put).not.toHaveBeenCalled();
  const{readdir}=await import("node:fs/promises");expect(await readdir(join(app.root,"resource-management-v1")).catch(()=>[])).toEqual([]);
 }finally{vi.restoreAllMocks();}
});
it("authors a complete skill inventory with owned files and no evaluation or provider call",async()=>{
 const app=await setup("把这个方法保存为技能");
 const saved=await authorCreationResource(app.options,skillInput());
 expect(saved.readiness).toEqual({validation:"unverified",projection:"not_required",evaluation:"not_run"});
 expect(saved.structural_proof).toMatchObject({ref:saved.receipt.resource_ref,bundle_digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
 const ref=saved.receipt.resource_ref!,read=unwrapResource(await app.skill.readRevision(app.execution.access,ref))!;
 expect(read.body.manifest.id).toBe(ref.id);expect(read.body.examples).toHaveLength(1);expect(read.body.files).toHaveLength(2);
 const file=read.body.files[0]!;expect(file.ref.owner.id).toBe(ref.id);
 expect(unwrapResource(await app.files.readRange(app.execution.access,file.ref,{offset:0,limit:64}))?.bytes).toEqual(new Uint8Array(Buffer.from("Retain all source facts.")));
 expect(app.evaluations()).toBe(0);
 await expect(authorCreationResource({...app.options,execution:{...app.execution,management_evidence:{...app.execution.management_evidence,event_id:"other"}}},{...skillInput(),files:[{path:"../outside",media_type:"text/plain",text:"bad"}]})).rejects.toThrow();
});
it("rejects missing skill frontmatter before admitting sources or writing attachments",async()=>{
 const app=await setup("把这个方法保存为技能"),resolveSources=vi.fn(app.options.resolveSources),put=vi.spyOn(app.files,"put"),input={...skillInput(),markdown:"# Reusable method\nRead references/guide.md."};
 try{
  expect(await runResourceAuthorCommand({...app.options,resolveSources},input)).toMatchObject({saved:false,applied:false,rejection:{code:"validation_failed",reason:"resource_authoring_skill_markdown_invalid"}});
  expect(resolveSources).not.toHaveBeenCalled();expect(put).not.toHaveBeenCalled();
  const{readdir}=await import("node:fs/promises");expect(await readdir(app.root)).toEqual([]);
 }finally{vi.restoreAllMocks();}
});
it("only reconciles invalid skill frontmatter when the original could not mutate a resource",()=>{
 const input={...skillInput(),markdown:"# Missing frontmatter"} as any;
 expect(resourceAuthorInputPreflight(input,true)).toMatchObject({code:"resource_authoring_skill_markdown_invalid",retryable:true,message:expect.stringContaining("description:")});
 const update={...input,target:{ref:{kind:"skill"},expected_state_revision:0}};
 expect(resourceAuthorInputPreflight(update,true)).toBeUndefined();
 expect(resourceAuthorInputPreflight(update,false)).toMatchObject({code:"resource_authoring_skill_markdown_invalid"});
});
it.each(["foreign dependency","duplicate dependency","duplicate example"])("rejects a skill with %s before admission or attachment writes",async issue=>{
 const app=await setup("将本次流程保存为技能"),input=skillInput(),ref={kind:"skill",id:"skill.fixture",scope,revision:0,digest:"a".repeat(64)};
 const invalid={...input,...(issue==="foreign dependency"?{resource_dependencies:[{...ref,kind:"knowledge"}]}:issue==="duplicate dependency"?{resource_dependencies:[ref,ref]}:{examples:[input.examples[0],input.examples[0]]})};
 const resolveSources=vi.fn(app.options.resolveSources),put=vi.spyOn(app.files,"put");
 try{
  const code=issue==="duplicate example"?"resource_authoring_skill_examples_invalid":"resource_authoring_skill_dependencies_invalid";
  expect(await runResourceAuthorCommand({...app.options,resolveSources},invalid)).toMatchObject({saved:false,applied:false,rejection:{code:"validation_failed",reason:code}});
  expect(resolveSources).not.toHaveBeenCalled();expect(put).not.toHaveBeenCalled();
  const{readdir}=await import("node:fs/promises");expect(await readdir(app.root)).toEqual([]);
 }finally{vi.restoreAllMocks();}
});
it("recovers a save interrupted after source admission without creating a second identity",async()=>{
 const app=await setup();let writes=0;
 const flaky={...app.options,host:{...app.options.host,files:{put:async(...args:any[])=>{if(++writes===2)throw Error("interrupted");return (app.files.put as any)(...args);},readRange:app.files.readRange.bind(app.files)}}};
 const input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 await expect(authorCreationResource(flaky,input)).rejects.toThrow("interrupted");
 const saved=await authorCreationResource(app.options,input);
 expect(saved.saved).toBe(true);expect(await lookupAuthoredResource(app.options,input)).toEqual(saved);
 const read=unwrapResource(await app.knowledge.readRevision(app.execution.access,saved.receipt.resource_ref!));expect(read?.body.subtype).toBe("document");
});
it("updates an exact authored knowledge version with owned replacement text and rejects stale revisions",async()=>{
 const app=await setup(),create={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 const first=await authorCreationResource(app.options,create),ref=first.receipt.resource_ref!;
 const current=unwrapResource(await app.knowledge.get(app.execution.access,{id:ref.id,kind:ref.kind,scope:ref.scope}))!;
 const message="修改知识 Saved summary",execution={...app.execution,management_evidence:{...app.execution.management_evidence,event_id:"edit",message,digest:bytesHash(message)}};
 const update={...create,target:{ref,expected_state_revision:current.state.state_revision},content:"Updated summary"};
 const second=await authorCreationResource({...app.options,execution},update);
 expect(second.receipt.resource_ref).toMatchObject({id:ref.id,revision:1});expect(second.completion_receipt).toBeDefined();expect(second.settlement).toBe("settled");
 expect(unwrapResource(await app.knowledge.readRevision(app.execution.access,ref))?.body).toEqual(current.content.body);
 await expect(authorCreationResource({...app.options,execution:{...execution,management_evidence:{...execution.management_evidence,event_id:"stale-edit"}}},update)).rejects.toThrow(/revision/);
});
it("clones and edits a style while re-owning an image and retaining the original version",async()=>{
 const app=await setup("保存样式"),pixels=Buffer.from("controlled image");
 app.options.resolveSources=async()=>[{handle:"source_image",kind:"retained_file",digest:bytesHash(pixels),media_type:"image/png",base64:pixels.toString("base64"),provenance:"verified owned image"}];
 const styleBody={schema_version:2,style_type:"art",description:"Source",spec:{schema_version:1,medium:"cinematic",palette:"warm",texture:"",lighting:"",details:"",reference_images:[],native_preset:null,policy:{importance:"preferred",mechanisms:["reference-conditioning"]}}};
 const created=await authorCreationResource(app.options,{schema_version:1,kind:"style",fields,body:styleBody,references:[{slot:"reference_image",source_handle:"source_image",purpose:"Mood"}]});
 const ref=created.receipt.resource_ref!,original=unwrapResource(await app.style.readRevision(app.execution.access,ref))!;
 const {readdir}=await import("node:fs/promises"),before=await readdir(join(app.root,"resource-management-v1"));
 const deniedMessage="复制样式 Other",deniedExecution={...app.execution,management_evidence:{...app.execution.management_evidence,event_id:"denied-clone",message:deniedMessage,digest:bytesHash(deniedMessage)}};
 await expect(authorCreationResource({...app.options,execution:deniedExecution},{schema_version:1,kind:"style",fields,clone_source:ref,references:[]})).rejects.toThrow(/target/);
 expect(await readdir(join(app.root,"resource-management-v1"))).toEqual(before);
 const message="复制样式 Saved summary";
 const execution={...app.execution,management_evidence:{...app.execution.management_evidence,event_id:"clone",message,digest:bytesHash(message)}};
 const copied=await authorCreationResource({...app.options,execution},{schema_version:1,kind:"style",fields,clone_source:ref,body:{...original.body,description:"Customized"},references:[]});
 const copy=unwrapResource(await app.style.readRevision(app.execution.access,copied.receipt.resource_ref!))!;
 expect(copy.metadata.ref.id).not.toBe(ref.id);expect(copy.body).toMatchObject({description:"Customized",spec:{reference_images:[{file:{owner:{id:copy.metadata.ref.id}}}]}});
 expect(unwrapResource(await app.style.readRevision(app.execution.access,ref))).toEqual(original);
 expect(copied.readiness.validation).toBe("unverified");
});
it("archives large controlled style image bytes within the bounded private admission and owns the attachment",async()=>{
 const app=await setup("保存样式"),pixels=Buffer.alloc(1024*1024,21);
 const source={handle:"source_large_image",kind:"retained_file",digest:bytesHash(pixels),media_type:"image/png",base64:pixels.toString("base64"),byte_length:pixels.length,provenance:"verified original image"};app.options.resolveSources=async()=>[source];
 const body={schema_version:2,style_type:"art",description:"Source",spec:{schema_version:1,medium:"cinematic",palette:"warm",texture:"",lighting:"",details:"",reference_images:[],native_preset:null,policy:{importance:"preferred",mechanisms:["reference-conditioning"]}}};
 const output=await authorCreationResource(app.options,{schema_version:1,kind:"style",fields,body,references:[{slot:"reference_image",source_handle:source.handle,purpose:"Mood"}]});
 const saved=unwrapResource(await app.style.readRevision(app.execution.access,output.receipt.resource_ref!));expect(saved?.body).toMatchObject({spec:{reference_images:[{file:{byte_length:pixels.length,digest:source.digest}}]}});
 const {readdir,readFile}=await import("node:fs/promises");const directory=join(app.root,"resource-management-v1");for(const name of await readdir(directory)){if(name.endsWith(".json"))expect((await readFile(join(directory,name))).length).toBeLessThan(8*1024*1024);}
});

it("retains a saved skill candidate and reports structural failure without running evaluation",async()=>{
 const app=await setup("保存技能"),input=skillInput();
 input.files=[{path:"scripts/undeclared.js",media_type:"text/javascript",text:"export const example=1;"}];
 const saved=await authorCreationResource(app.options,input);
 expect(saved.saved).toBe(true);expect(saved.structural_proof).toBeUndefined();
 expect(saved.structural_diagnostic).toMatchObject({state:"failed",code:"validation_failed"});
 expect(saved.readiness.validation).toBe("unverified");expect(app.evaluations()).toBe(0);
 expect(unwrapResource(await app.skill.readRevision(app.execution.access,saved.receipt.resource_ref!))).toBeDefined();
});
it("rejects a state-only target race after admission before replacing its content",async()=>{
 const app=await setup(),input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 const first=await authorCreationResource(app.options,input),ref=first.receipt.resource_ref!,identity={id:ref.id,kind:ref.kind,scope:ref.scope};
 const current=unwrapResource(await app.knowledge.get(app.execution.access,identity))!;
 const message="修改知识 Saved summary",execution={...app.execution,management_evidence:{...app.execution.management_evidence,event_id:"racing-edit",message,digest:bytesHash(message)}};
 let raced=false;
 const options={...app.options,execution,host:{...app.options.host,files:{put:async(...args:any[])=>{if(!raced){raced=true;unwrapResource(await app.knowledge.mutate({...execution.access,actor:"user",operation_id:"resource_operation_state_race",timestamp:"2026-10-23T01:00:00Z"},{schema_version:1,action:"set_enabled",identity,expected_revision:ref.revision,expected_state_revision:current.state.state_revision,enabled:false,reason:"Concurrent direct user state change"}));}return(app.files.put as any)(...args);}}}};
 await expect(authorCreationResource(options,{...input,target:{ref,expected_state_revision:current.state.state_revision},content:"Racing replacement"})).rejects.toThrow(/state changed/);
 expect(unwrapResource(await app.knowledge.get(execution.access,identity))?.content.metadata.ref).toEqual(ref);
});

it("interprets editing a protected style as a custom clone while preserving the exact packaged source",async()=>{
 const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const content=source();content.metadata.origin="system";content.metadata.ref.id="style.builtin";content.metadata.ref.digest=resourceContentDigest(content);
 const ref=content.metadata.ref,system={content,state:{ref,state_revision:0,status:{lifecycle:"live",requested_enabled:true,effective_ref:ref,validation:{ref,state:"passed",issues:[]},projection:{ref,state:"not_required",issues:[]}}}};
 const before=structuredClone(system),app=await setup("修改系统样式 style.builtin",system);
 expect(ref.scope).toEqual({kind:"global"});expect(app.execution.access.task_scope).toEqual(scope);expect(app.execution.access.allow_global_write).not.toBe(true);
 const saved=await authorCreationResource(app.options,{schema_version:1,kind:"style",fields,target:{ref,expected_state_revision:0},body:content.body,references:[]});
 expect(saved.receipt.resource_ref).toMatchObject({kind:"style",revision:1,scope});expect(saved.receipt.resource_ref!.id).not.toBe(ref.id);
 expect(unwrapResource(await app.style.readRevision(app.execution.access,saved.receipt.resource_ref!))?.metadata).toMatchObject({origin:"agent",derived_from:ref});
 expect(system).toEqual(before);expect(unwrapResource(await app.style.readRevision(app.execution.access,ref))).toEqual(content);
});

it("returns a definitive author rejection before admission while retaining possible-effect failures",async()=>{
 const app=await setup("make a video"),input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 expect(await runResourceAuthorCommand(app.options,input)).toMatchObject({saved:false,applied:false,rejection:{code:"scope_denied"}});
 expect(await runResourceAuthorCommand(app.options,input,true)).toMatchObject({saved:false,rejection:{code:"scope_denied"}});
 const {readdir}=await import("node:fs/promises");expect(await readdir(app.root)).toEqual([]);
 const allowed=await setup(),{CreationManagementIntentError}=await import("../../../../packages/node-engine/src/internal/utility/resources/resource-management-intent.js");
 await expect(runResourceAuthorCommand({...allowed.options,host:{...allowed.options.host,files:{put:async()=>{throw new CreationManagementIntentError("effect may have committed");}}}},input)).rejects.toThrow("effect may have committed");
});
it("reports unavailable sources and invalid Skill inventory as known pre-admission failures",async()=>{
 const app=await setup();expect(await runResourceAuthorCommand(app.options,{schema_version:1,kind:"knowledge",fields,source_handle:"source_missing"})).toMatchObject({saved:false,rejection:{code:"not_found",reason:"resource_authoring_source_unavailable"}});
 const skill=await setup("save skill"),input=skillInput();input.files=[{path:"SKILL.md",media_type:"text/plain",text:"replacement"}];
 expect(await runResourceAuthorCommand(skill.options,input)).toMatchObject({saved:false,rejection:{code:"validation_failed",reason:"resource_authoring_skill_path_invalid"}});
 const memory=await setup("请记住这次不要大标题"),task=`task_session_${"b".repeat(26)}`;memory.execution.task_session_id=task;memory.execution.management_evidence.task_session_id=task;
 expect(await runResourceAuthorCommand(memory.options,{schema_version:1,kind:"memory",fields,preference_key:"titles"})).toMatchObject({saved:false,rejection:{code:"validation_failed",reason:"resource_authoring_stable_preference_required"}});
 const {readdir}=await import("node:fs/promises");for(const fixture of [app,skill,memory])expect(await readdir(fixture.root)).toEqual([]);
});

it("turns a typed source scope denial into a bounded known rejection before admission",async()=>{
 const app=await setup();app.options.resolveSources=async()=>{throw new ResourceOwnerError("scope_denied","private path must not escape");};
 expect(await runResourceAuthorCommand(app.options,{schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle})).toMatchObject({saved:false,rejection:{code:"scope_denied",reason:"resource_authoring_source_scope_denied"}});
});

it("classifies real author rejection and save receipts without equating pending settlement with completion",async()=>{
 const author=await import("../../../../packages/node-engine/src/internal/utility/resources/resource-authoring.js"),app=await setup(),input={schema_version:1,kind:"knowledge",fields,source_handle:app.source.handle};
 const rejected=await runResourceAuthorCommand(app.options,{...input,source_handle:"source_unknown"});expect(rejected).toMatchObject({saved:false});
 expect(author.resourceAuthorOutcomeStatus?.(rejected!)).toBe("failed");
 const saved=await authorCreationResource(app.options,input);expect(author.resourceAuthorOutcomeStatus?.(saved)).toBe("succeeded");
 expect(author.resourceAuthorOutcomeStatus?.({...saved,settlement:"pending"})).toBe("running");
 expect(author.resourceAuthorOutcomeStatus?.({...saved,settlement:"superseded"})).toBe("succeeded");
});
