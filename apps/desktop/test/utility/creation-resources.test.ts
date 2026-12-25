import { ToolRegistry } from "@onepix/tools";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { unwrapResource } from "@onepix/application";
import { taskSessionSchema, type ResourceScope, type ResourceRevisionRef, type CreationStage } from "@onepix/domain";
import { SkillResourceOwner, StyleResourceOwner } from "@onepix/library-management";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { loadCreationResources } from "../../src/utility/task-session/creation-resources.js";

// These owner integration cases verify the actual packaged index via native leases.
vi.setConfig({ testTimeout: 75_000 });

const roots: string[] = [];
let packagedSeedRoot: string;
const openSources = (root: string, signal: AbortSignal) => createDesktopCreationResourceSources({
  now: () => "2026-10-21T00:00:00Z",
  signal,
  root,
  resourcesRoot: resolve("resources"),
  policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) },
});

beforeAll(async () => {
  packagedSeedRoot = await mkdtemp(join(tmpdir(), "onepix-creator-packaged-seed-"));
  await openSources(packagedSeedRoot, AbortSignal.timeout(150_000));
}, 180_000);
afterAll(async () => {
  try {
    if (packagedSeedRoot) await rm(packagedSeedRoot, { recursive: true, force: true });
  } finally {
    vi.resetConfig();
  }
});
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const global = { kind: "global" } as const;
const project = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
const now = "2026-09-10T00:00:00Z";
async function failStylePreparation(ref: ResourceRevisionRef): Promise<void> {
 if(ref.kind==="style")throw Error("system_style_adopted_readiness_missing");
}
it.each([false,true])("keeps resource maintenance available with an unprepared pinned style after adoption=%s",async readinessCommitted=>{
 const f=await fixture(),ref:ResourceRevisionRef={kind:"style",id:"onepix-neutral",scope:global,revision:0,digest:"6bdd69461d3db64545fb2780f5941846b5c89320b19019d6621f73638cbfe0db"};
 const exact=unwrapResource(await f.host.repositories.style.readVersion(f.access(),ref))!;
 expect(exact.recorded_state.status.validation.state).toBe("unverified");
 const knowledge=await f.save("Keep the verified workflow reusable");
 const boundResources=[{ref},{ref:knowledge.state.ref}];
 const boundary={taskSession:f.task,sources:async()=>f.host,metadata:{get:async()=>f.task},boundResources,readiness:{schema_version:1 as const,choices:[],rendering_fallback:null,style_root:ref},readinessCommitted,
  prepareResource:failStylePreparation};
 const resolved=await loadCreationResources({...boundary,purpose:"context"});
 expect(resolved.pages.some(page=>page.ref.kind==="knowledge"&&page.text.includes("Keep the verified workflow reusable"))).toBe(true);
 expect(resolved.pages.some(page=>page.ref.kind==="style")).toBe(false);
 expect(resolved.diagnostics).toContain("style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue");
 expect(boundResources).toEqual([{ref},{ref:knowledge.state.ref}]);
 for(const purpose of ["selection","adoption"] as const)await expect(loadCreationResources({...boundary,purpose})).rejects.toThrow("system_style_adopted_readiness_missing");
 expect(unwrapResource(await f.host.repositories.style.readVersion(f.access(),ref))?.recorded_state).toEqual(exact.recorded_state);
});
it("keeps maintenance readable when an adopted style source is no longer installed without making it renderable",async()=>{
 const f=await fixture(),ref:ResourceRevisionRef={kind:"style",id:"onepix-neutral",scope:global,revision:2,digest:"1b5858514a476c490973a3159a891185dbe3238c880a93671f1ea80cb86136a2"};
 expect(unwrapResource(await f.host.repositories.style.readVersion(f.access(),ref))).toBeUndefined();
 const layout={kind:"style" as const,id:"onepix-neutral.layout",scope:global,revision:0,digest:"de178f75daaf6b8601637da8fbf0689b5c027575915ed1af4002217ba32febb8"};
 const brand={kind:"style" as const,id:"onepix-neutral.brand",scope:global,revision:0,digest:"3f4f664ae1de00532081a742a28eaa267a6c641b64e54685d93c6035dbe0ad0f"};
 const knowledge=await f.save("Retain the current video and save resources only"),boundResources=[{ref,dependencies:[layout,brand]},{ref:knowledge.state.ref}];
 const boundary={taskSession:f.task,sources:async()=>f.host,metadata:{get:async()=>f.task},boundResources,boundStyleSelection:{schema_version:1 as const,preset:{...ref,kind:"style" as const},components:{layout,brand,art:null,camera:null}},readiness:{schema_version:1 as const,choices:[],rendering_fallback:null,style_root:ref},readinessCommitted:true,
  prepareResource:failStylePreparation};
 const resolved=await loadCreationResources({...boundary,purpose:"context"});
 expect(resolved.pages.some(page=>page.ref.kind==="knowledge"&&page.text.includes("Retain the current video"))).toBe(true);
 expect(resolved.pages.some(page=>page.ref.kind==="style")).toBe(false);
 expect(resolved.stylePins).toEqual([]);expect(resolved.diagnostics).toContain("style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue");
 for(const purpose of ["selection","adoption"] as const)await expect(loadCreationResources({...boundary,purpose})).rejects.toThrow("system_style_adopted_readiness_missing");
 await expect(loadCreationResources({...boundary,purpose:"context",readinessCommitted:false})).rejects.toThrow("creation_resource_selection_unavailable");
 expect(boundResources).toEqual([{ref,dependencies:[layout,brand]},{ref:knowledge.state.ref}]);
});
it.each(["absent","unknown"] as const)("builtin style: verified source ignores old %s preview receipts while retaining owner checks",async status=>{
 const f=await fixture(),ref=(await f.host.inventory.headers()).find(item=>item.metadata.ref.kind==="style"&&item.metadata.ref.id==="onepix-neutral")!.metadata.ref;
 const {FileSystemResourceAvailabilityStore}=await import("@onepix/persistence");
 const store=new FileSystemResourceAvailabilityStore(f.root),binding={ref,policy_key:f.host.policies.style};
 if(status==="unknown"){
  unwrapResource(await store.admit(binding,{actor:"system",allow_global:true,task_scope:global,operation_id:"resource_operation_original_unknown",timestamp:now}));
  unwrapResource(await store.validation(binding,0,{validation:{state:"passed",issues:[]},projection_required:true}));
  unwrapResource(await store.projection(binding,1,{ref,state:"pending",issues:["Style text rendering needs reconciliation: renderer_outcome_unknown"]}));
 }
 const original=await store.get(binding);let checks=0;
 const boundary={taskSession:f.task,sources:async()=>f.host,metadata:{get:async()=>f.task},readiness:{schema_version:1 as const,choices:[],rendering_fallback:ref},readinessCommitted:false,prepareResource:async()=>{checks++;return true;}};
 for(const purpose of ["context","selection","adoption"] as const){const result=await loadCreationResources({...boundary,purpose});expect(result.stylePins).toContainEqual(ref);expect(result.diagnostics).toEqual([]);}
 expect(checks).toBeGreaterThan(0);expect(await store.get(binding)).toEqual(original);
 await expect(loadCreationResources({...boundary,purpose:"context",prepareResource:async()=>{throw Error("original_owner_revoked");}})).rejects.toThrow("original_owner_revoked");
 expect(await store.get(binding)).toEqual(original);
});
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), "onepix-creator-context-")); roots.push(root);
 // Reopen an isolated copy of the verified package, as on a warm restart.
 await cp(packagedSeedRoot, root, { recursive: true, mode: constants.COPYFILE_FICLONE });
 const host = await openSources(root, new AbortController().signal);
 const owner = host.knowledge;
 let sequence=0;
 const access=(scope:ResourceScope=global)=>({actor:"user" as const,task_scope:scope,allow_global:true,operation_id:`resource_operation_context_${++sequence}`,timestamp:now});
 const task=taskSessionSchema.parse({schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,kind:"agent",phase:"draft",revision:0,created_at:now,updated_at:now,display_title:"Film",output_policy:"global",agent_session_ids:[],run_task_ids:[]});
 let current=task;
 const save=async(content:string,scope:ResourceScope=global,stages:CreationStage[]=[])=>{
   const identity={kind:"knowledge" as const,id:"knowledge.notes",scope}, old=unwrapResource(await owner.get(access(scope),identity));
   unwrapResource(await owner.mutate(access(scope),{schema_version:1,action:old?"update":"create",identity,...(old?{expected_revision:old.state.ref.revision}:{}),fields:{name:"Preference",summary:"Creator preference",applicability:{stages,tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:content},reason:"Save preference"}));
   const saved=unwrapResource(await owner.get(access(scope),identity))!;
   unwrapResource(await owner.mutate(access(scope),{schema_version:1,action:"validate",identity,expected_revision:saved.state.ref.revision,expected_state_revision:saved.state.state_revision,reason:"Validate saved preference"}));
   return unwrapResource(await owner.get(access(scope),identity))!;
 };
 const setDefault=async(ref:ResourceRevisionRef|null,scope:ResourceScope=global,purpose="creation")=>{const slot={scope,kind:"knowledge" as const,purpose},old=unwrapResource(await host.catalog.getDefault(access(scope),slot));unwrapResource(await owner.mutate(access(scope),{schema_version:1,action:"set_default",change:{slot,expected_revision:old?.revision??null,target:ref},reason:"Choose default"}));};
 const load=(boundary:{signal?:AbortSignal;stage?:CreationStage}={})=>loadCreationResources({taskSession:current,sources:async()=>host,metadata:{get:async()=>current},...boundary});
 return {root,host,owner,access,task,save,setDefault,load,setTask:(value:typeof task)=>{current=value;}};
}
it("discovers the creative roles through DSH and applies the same revisions to planning and creation with only text access",async()=>{
 const {readCreationManagedResourceDirectory}=await import("../../../../packages/node-engine/src/internal/utility/resources/creation-resource-discovery.js");
 const {loadPlanningMethods}=await import("../../../../packages/node-engine/src/internal/utility/resources/planning-methods.js");
 const f=await fixture(),host=f.host,signal=new AbortController().signal;
 const access={...f.access(),actor:"agent" as const},refs:ResourceRevisionRef[]=[];
 for(const [query,id] of [["导演","film-directing"],["摄影","cinematography"],["编剧","screenwriting"]] as const){
  const directory=await readCreationManagedResourceDirectory(host,access,signal,{kinds:["skill"],query});
  const item=directory.items.find(item=>item.managed_reference.kind==="resource"&&item.managed_reference.ref.id===id);
  expect(item).toMatchObject({ready:true,automatic_candidate:true,summary:expect.stringContaining(query)});
  if(item?.managed_reference.kind!=="resource")throw Error("missing_skill_ref");
  refs.push(item.managed_reference.ref);
 }
 const task=taskSessionSchema.parse({...f.task,agent_composition:{schema_version:3,permission_mode:"read-only",source_selections:{skills:refs,knowledge:[]}}});
 const tools=new ToolRegistry();
 const active=await loadCreationResources({taskSession:task,sources:async()=>host,metadata:{get:async()=>task},query:"Plan one scene",
  skillGrants:async()=>({tools,commands:[],capabilities:["text"],
   permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]}})});
 expect(active.diagnostics).toEqual([]);
 const plan=await loadPlanningMethods({host,access,selected:refs.map(ref=>({id:ref.id,version:"1.0.0"})),
  selected_refs:refs,primary:[],pipeline:{id:"creation.compose",version:"1.0.0"},registered_tools:[],check:async()=>{}});
 for(const ref of refs){
  const text=active.pages.filter(page=>page.ref.id===ref.id).map(page=>page.text).join("");
  expect(text).toContain("name: "+ref.id);
  expect(plan.pages.filter(page=>page.ref.id===ref.id).map(page=>page.text).join("")).toBe(text);
  expect(active.pages).toContainEqual(expect.objectContaining({ref,source:{kind:"skill_file",path:"SKILL.md"}}));
 }
},120_000);

it("uses shared actual owner mutations at the next boundary with exact text proofs and removes disabled guidance",async()=>{
 const f=await fixture();const first=await f.save("Keep captions concise");await f.setDefault(first.state.ref);
 const initial=await f.load();expect(initial.pages).toHaveLength(1);expect(initial.diagnostics).toEqual([]);
 expect(initial.pages[0]!.ref).toEqual(first.state.ref);expect(JSON.parse(initial.pages[0]!.text).description).toBe("Keep captions concise");
 expect(initial.pages[0]!.page_digest).toBe(createHash("sha256").update(initial.pages[0]!.text).digest("hex"));expect(initial.pages[0]!.page_digest).not.toBe(first.state.ref.digest);
 const second=await f.save("Use complete sentences");await f.setDefault(second.state.ref);expect((await f.load()).pages[0]!.ref).toEqual(second.state.ref);expect(initial.pages[0]!.ref).toEqual(first.state.ref);
 const current=unwrapResource(await f.owner.get(f.access(),{id:second.state.ref.id,kind:second.state.ref.kind,scope:second.state.ref.scope}))!;
 unwrapResource(await f.owner.mutate(f.access(),{schema_version:1,action:"set_enabled",identity:{kind:second.state.ref.kind,id:second.state.ref.id,scope:global},expected_revision:current.state.ref.revision,expected_state_revision:current.state.state_revision,enabled:false,reason:"Disable guidance"}));
 expect(await f.load()).toEqual({pages:[],stylePins:[],diagnostics:["knowledge:default_inactive:use resources.get-default with purpose creation and reselect an effective resource"]});
});
it("shows an admitted exact candidate as trial-only guidance before ordinary actions",async()=>{
 const f=await fixture(),host=f.host;
 const skill=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>({tools:new ToolRegistry(),commands:[],skills:[],capabilities:["text"],permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]}})}});
 const identity={kind:"skill" as const,id:"trial.method",scope:global};
 unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"create",identity,fields:{name:"Trial",summary:"Trial candidate",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,manifest:{schema_version:2,id:identity.id,version:"1.0.0",description:"Trial",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: trial.method\ndescription: Trial\n---\nRead source first.",files:[],resource_dependencies:[],examples:[{id:"example",input:"Read",criteria:[{id:"proof",instruction:"Cite source"}]}]},reason:"Save candidate"}));
 const saved=unwrapResource(await skill.get(f.access(),identity))!;
 const {CreationResourceSourceReader}=await import("@onepix/library-management");
 const page=unwrapResource(await new CreationResourceSourceReader({toolkit:host.toolkit,bytesDigest:host.bytesDigest}).read(f.access(),{ref:saved.state.ref,source:{kind:"skill_file",path:"SKILL.md"},offset:0,limit:32768}));
 const result=await loadCreationResources({taskSession:f.task,sources:async()=>host,metadata:{get:async()=>f.task},trial:{trial_id:"trial_original",candidate_ref:saved.state.ref,state_revision:saved.state.state_revision,page_digest:page.page_digest}});
 expect(result.pages).toMatchObject([{trial_id:"trial_original",ref:saved.state.ref,text:page.text}]);
 expect(saved.state.status.effective_ref).toBeNull();
 await expect(loadCreationResources({taskSession:f.task,sources:async()=>host,metadata:{get:async()=>f.task},max_context_bytes:128,trial:{trial_id:"trial_original",candidate_ref:saved.state.ref,state_revision:saved.state.state_revision,page_digest:page.page_digest}})).rejects.toThrow("context_limit");
});
it("resolves creation purpose only with project override, permitted fallback and intentional null",async()=>{
 const f=await fixture(),g=await f.save("Global");await f.setDefault(g.state.ref,global,"unrelated");expect((await f.load()).pages).toEqual([]);
 await f.setDefault(g.state.ref);f.setTask({...f.task,project_id:project.project_id});expect((await f.load()).pages[0]!.ref).toEqual(g.state.ref);
 const p=await f.save("Project",project);await f.setDefault(p.state.ref,project);expect((await f.load()).pages[0]!.ref).toEqual(p.state.ref);
 await f.setDefault(null,project);expect((await f.load()).pages).toEqual([]);
});
it("applies nonempty stages only at a matching trusted stage and accepts empty old composition",async()=>{
 const f=await fixture(),saved=await f.save("Script only",global,["script"]);await f.setDefault(saved.state.ref);
 f.setTask({...f.task,agent_composition:{context_documents:[],selected_skills:[],model_overrides:{schema_version:2,planning:null}}});
 expect((await f.load({stage:"script"})).pages).toHaveLength(1);expect((await f.load({stage:"research"})).pages).toEqual([]);expect((await f.load()).pages).toEqual([]);
});
it("rejects unresolved old identities before source initialization and snapshots ownership before awaits",async()=>{
 const f=await fixture(); const selected={...f.task,agent_composition:{context_documents:[{document_id:"old-document",display_label:"Old"}],selected_skills:[]}};
 await expect(loadCreationResources({taskSession:selected as typeof f.task,sources:async()=>{throw Error("must not initialize")},metadata:{get:async()=>f.task}})).rejects.toThrow("creation_resource_selection_unresolved");
 const controller=new AbortController();controller.abort();await expect(f.load({signal:controller.signal})).rejects.toThrow();
 const raw={...f.task};
 await expect(loadCreationResources({taskSession:raw,sources:async()=>{raw.project_id=project.project_id;return f.host;},metadata:{get:async()=>raw}})).rejects.toThrow("creation_resource_owner_mismatch");
});

it("loads actual SKILL.md and bounded real knowledge sections with honest continuation and no read effects",async()=>{
 const f=await fixture(),host=f.host;let runtimeCalls=0,evaluations=0;
 const permissions={browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]};
 const skill=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>{runtimeCalls++;return {tools:new ToolRegistry(),commands:[],skills:[],capabilities:["script.edit"],permissions};}},evaluation:{reconcile:async(_ctx,request)=>{evaluations++;return {status:"ok",value:{...request.binding,state:"completed",cases:request.examples.map(example=>({id:example.id,checks:example.criteria.map(criterion=>({id:criterion.id,passed:true,evidence:"deterministic test evaluator"}))}))}};}}});
 const fields={name:"Method",summary:"Source",applicability:{stages:[],tags:[],languages:[],condition:""}};
 const markdown="---\nname: skill.method\ndescription: Keep facts\n---\n"+"保持事实。".repeat(2500);
 const identity={kind:"skill" as const,id:"skill.method",scope:global};
 unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"create",identity,fields,body:{schema_version:1,manifest:{schema_version:2,id:identity.id,version:"1.0.0",description:"Keep facts",capabilities:["script.edit"],dependencies:{commands:[],skills:[]},permissions,execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["script"]}},markdown,files:[],resource_dependencies:[],examples:[{id:"facts",input:"Shorten",criteria:[{id:"preserve",instruction:"Keep facts"}]}]},reason:"Save method"}));
 unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate test method"}));
 const skillRef=unwrapResource(await skill.get(f.access(),identity))!.state.status.effective_ref!;expect(skillRef).not.toBeNull();
 unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"set_default",change:{slot:{kind:"skill",scope:global,purpose:"creation"},expected_revision:null,target:skillRef},reason:"Choose method"}));
 const collectionIdentity={kind:"knowledge" as const,id:"collection",scope:global};
 const collection=unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"create",identity:collectionIdentity,fields,body:{schema_version:1,subtype:"collection",description:"Sources"},reason:"Save collection"})).receipt.resource_ref!;
 const documentIdentity={kind:"knowledge" as const,id:"knowledge.document",scope:global};
 const full="真实来源🙂。".repeat(2000),second="Second actual section.";
 const attach=async(text:string)=>unwrapResource(await host.files.put(f.access(),documentIdentity,{media_type:"text/plain",bytes:new TextEncoder().encode(text)}));
 const firstRef=await attach(full),secondRef=await attach(second);
 const document=unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"create",identity:documentIdentity,fields,body:{schema_version:1,subtype:"document",collection,source:{origin:{kind:"authored",description:"Original"},snapshot:firstRef,captured_at:now,attribution:"test",usage:{state:"unknown"}},interpretation:"source_material",evidence:{authority:{level:"unassessed",rationale:""},inference:null,assessments:[],human_reviews:[]},sections:[{id:"first",title:"First",format:"text",content:firstRef},{id:"second",title:"Second",format:"text",content:secondRef}]},reason:"Save document"})).receipt.resource_ref!;
 unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"validate",identity:documentIdentity,expected_revision:0,expected_state_revision:0,reason:"Validate document"}));
 let state=unwrapResource(await host.knowledge.get(f.access(),documentIdentity))!;
 if(!state.state.status.effective_ref){unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"rebuild_projection",identity:documentIdentity,expected_revision:0,expected_state_revision:state.state.state_revision,reason:"Index source"}));state=unwrapResource(await host.knowledge.get(f.access(),documentIdentity))!;}
 expect(state.state.status.effective_ref).toEqual(document);
 unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"set_default",change:{slot:{kind:"knowledge",scope:global,purpose:"creation"},expected_revision:null,target:document},reason:"Choose evidence"}));
 const taskTools=new ToolRegistry();
 const load=()=>loadCreationResources({taskSession:f.task,sources:async()=>host,metadata:{get:async()=>f.task},skillGrants:async()=>({tools:taskTools,commands:[],skills:[],capabilities:["script.edit"],permissions})});
 const effects=[runtimeCalls,evaluations],result=await load();expect([runtimeCalls,evaluations]).toEqual(effects);
 const method=result.pages.find(page=>page.ref.kind==="skill")!;expect(method.source).toEqual({kind:"skill_file",path:"SKILL.md"});expect(markdown.startsWith(method.text)).toBe(true);expect(method.completeness).toBe("partial");expect(method.next_offset).toBe(new TextEncoder().encode(method.text).length);
 const progressive=await loadCreationResources({taskSession:f.task,sources:async()=>host,metadata:{get:async()=>f.task},query:"Keep facts",skillGrants:async()=>({tools:taskTools,commands:[],skills:[],capabilities:["script.edit"],permissions})});
 expect(progressive.pages.filter(page=>page.ref.kind==="skill").map(page=>page.text).join("")).toBe(markdown);
 const {loadPlanningMethods}=await import("../../../../packages/node-engine/src/internal/utility/resources/planning-methods.js");
 const planning=await loadPlanningMethods({host,access:f.access(),selected:[{id:identity.id,version:"1.0.0"}],selected_refs:[skillRef],primary:[],pipeline:{id:"creation.compose",version:"1.0.0"},registered_tools:[],check:async()=>{}});
 expect(planning.pages.map(page=>page.text).join("")).toBe(markdown);

 const sections=result.pages.filter(page=>page.source.kind==="knowledge_section");expect(sections).toHaveLength(2);expect(sections[0]).toMatchObject({ref:document,completeness:"partial",next_offset:expect.any(Number)});expect(full.startsWith(sections[0]!.text)).toBe(true);expect(sections[1]).toMatchObject({text:second,completeness:"whole"});
 for(const page of result.pages)expect(page.page_digest).toBe(createHash("sha256").update(page.text).digest("hex"));
 const current=unwrapResource(await skill.get(f.access(),identity))!;unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"set_enabled",identity,expected_revision:0,expected_state_revision:current.state.state_revision,enabled:false,reason:"Stop method"}));
 expect((await load()).pages.some(page=>page.ref.kind==="skill")).toBe(false);
},60000);
it("rejects context if cancellation or default eligibility changes during exact reads",async()=>{
 const f=await fixture(),saved=await f.save("Original");await f.setDefault(saved.state.ref);
 const controller=new AbortController();
 const wrapped=(during:()=>Promise<void>)=>({...f.host,toolkit:{operations:f.host.toolkit.operations.map(operation=>operation.id==="resources.read"?{...operation,execute:async(...args:Parameters<typeof operation.execute>)=>{const result=await operation.execute(...args);await during();return result;}}:operation)}});
 await expect(loadCreationResources({taskSession:f.task,signal:controller.signal,sources:async()=>wrapped(async()=>controller.abort()),metadata:{get:async()=>f.task}})).rejects.toThrow();
 await expect(loadCreationResources({taskSession:f.task,sources:async()=>wrapped(async()=>f.setDefault(null)),metadata:{get:async()=>f.task}})).rejects.toThrow("creation_resource_context_changed");
});

it("loads multiple exact explicit refs and refuses stale refs instead of silently choosing defaults",async()=>{
 const f=await fixture(); const refs=[];
 for (const id of ["selected.one","selected.two"]) {
  const identity={id,kind:"knowledge" as const,scope:global};
  const made=unwrapResource(await f.host.knowledge.mutate(f.access(),{schema_version:1,action:"create",identity,fields:{name:id,summary:"Selected",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:id},reason:"Save collection"}));
  unwrapResource(await f.host.knowledge.mutate(f.access(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate"}));
  refs.push({...made.receipt.resource_ref!,kind:"knowledge" as const});
 }
 f.setTask({...f.task,agent_composition:{schema_version:2,source_selections:{knowledge:refs,skills:[]}}});
 expect((await f.load()).pages.map(page=>page.ref)).toEqual(refs);
 const ref=refs[0]!; const current=unwrapResource(await f.host.knowledge.get(f.access(),{id:ref.id,kind:ref.kind,scope:ref.scope}))!;
 unwrapResource(await f.host.knowledge.mutate(f.access(),{schema_version:1,action:"set_enabled",identity:{id:ref.id,kind:ref.kind,scope:ref.scope},expected_revision:ref.revision,expected_state_revision:current.state.state_revision,enabled:false,reason:"Disable"}));
 await expect(f.load()).rejects.toThrow();
});

it("resolves explicit new-intent selections against unchanged original metadata only", async () => {
  const f = await fixture();
  const knowledge = await f.save("Keep the original narration");
  await f.setDefault(knowledge.state.ref);
  const candidate = taskSessionSchema.parse({ ...f.task, agent_composition: { schema_version: 2, source_selections: { knowledge: [], skills: [] } } });
  const boundary = { taskSession: candidate, original_metadata: f.task, sources: async () => f.host, metadata: { get: async () => f.task } };
  expect((await loadCreationResources(boundary)).pages).toHaveLength(1);
  await expect(loadCreationResources({ ...boundary, metadata: { get: async () => ({ ...f.task, revision: f.task.revision + 1 }) } })).rejects.toThrow("creation_resource_owner_mismatch");
  await expect(loadCreationResources({ ...boundary, taskSession: { ...candidate, project_id: project.project_id } })).rejects.toThrow("creation_resource_owner_mismatch");
});

it("carries an exact ready StyleProfile selection into the existing task source boundary", async () => {
 const f=await fixture();
 const {source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const style=new StyleResourceOwner({...f.host.ownerDependencies.style,files:f.host.files,bytesDigest:f.host.bytesDigest,validation:{validate:async()=>({state:"passed",issues:[]})},projections:{reconcile:async(_context,content)=>({status:"ok",value:{ref:content.metadata.ref,state:"ready",issues:[]}})}});
 const identity={kind:"style" as const,id:"style.explicit",scope:global},fields={name:"Exact Style",summary:"",applicability:{stages:["assets" as const],tags:[],languages:[],condition:""}};
 unwrapResource(await style.mutate(f.access(),{schema_version:1,action:"create",identity,fields,body:source().body,reason:"Save edited style"}));
 unwrapResource(await style.mutate(f.access(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate style"}));
 const validated=unwrapResource(await style.get(f.access(),identity))!;
 unwrapResource(await style.mutate(f.access(),{schema_version:1,action:"rebuild_projection",identity,expected_revision:0,expected_state_revision:validated.state.state_revision,reason:"Preview style"}));
 const ready=unwrapResource(await style.get(f.access(),identity))!,ref=ready.state.status.effective_ref!;
 expect(ref).toEqual(ready.content.metadata.ref);
 f.setTask({...f.task,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[],styles:[{...ref,kind:"style"}]}}});
 const initial=await f.load({stage:"brief"});
 expect(initial.pages.find(page=>page.ref.kind==="style")).toBeUndefined();
 expect(initial.stylePins).toEqual([ref]);
 expect((await f.load({stage:"assets"})).pages.find(page=>page.ref.kind==="style")?.ref).toEqual(ref);
 const current=unwrapResource(await style.get(f.access(),identity))!;
 unwrapResource(await style.mutate(f.access(),{schema_version:1,action:"update",identity,expected_revision:0,fields:{...fields,name:"Newer candidate"},body:{...source().body,description:"Newer candidate"},reason:"Edit style"}));
 expect(f.task.agent_composition).toBeUndefined();
 expect(initial.stylePins).toEqual([ref]);
 expect(current.content.metadata.ref).toEqual(ref);
},60000);

it.each(["explicit","default","denied-default","denied-explicit","selection-direct","selection-approved","entry-direct","entry-approved","unsupported-default","unsupported-explicit","unsupported-selection"] as const)("merges a trial with the same effective %s method page",async mode=>{
 const f=await fixture(),host=f.host,identity={kind:"skill" as const,id:"same.method",scope:global};
 const skill=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>({tools:new ToolRegistry(),commands:[{id:"web.search",version:"1.0.0"}],skills:[],capabilities:["text","research.web"],effect_availability:{schema_version:1,research:{policy_digest:"a".repeat(64),network_policy:"public_only",allowed_actions:["web.search"]}},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]}})},evaluation:{reconcile:async(_context,request)=>({status:"ok",value:{...request.binding,state:"completed",cases:request.examples.map(example=>({id:example.id,checks:example.criteria.map(criterion=>({id:criterion.id,passed:true,evidence:"Controlled source-readiness fixture"}))}))}})}});
 unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"create",identity,fields:{name:"Same",summary:"Same method",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,manifest:{schema_version:2,id:identity.id,version:"1.0.0",description:"Same",capabilities:["research.web"],dependencies:{commands:[{id:"web.search",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1,research:{network:{kind:"public_only"},actions:["web.search"]}},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: same.method\ndescription: Same\n---\nKeep the exact page.",files:[],resource_dependencies:[],examples:[{id:"example",input:"Read",execution:{kind:"effect",schema_version:1,checks:[{id:"proof",kind:"research",action:"web.search",min_sources:1,...(mode.startsWith("unsupported")?{}:{controlled_input:{schema_version:1 as const,literals:{schema_version:1,query:"Declared sample"},references:[]}})}]},criteria:[{id:"proof",instruction:"Cite source",assessment:"deterministic"}]}]},reason:"Save method"}));
 unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Prepare effective source"}));
 const saved=unwrapResource(await skill.get(f.access(),identity))!;
 const selectionMode=mode.startsWith("selection")||mode==="unsupported-selection",explicitMode=mode.endsWith("explicit")||selectionMode||mode.startsWith("entry");
 if(explicitMode)f.setTask({...f.task,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[{...saved.state.ref,kind:"skill"}]}}});
 else unwrapResource(await skill.mutate(f.access(),{schema_version:1,action:"set_default",change:{slot:{kind:"skill",scope:global,purpose:"creation"},expected_revision:null,target:saved.state.ref},reason:"Choose same method"}));
 if(mode.startsWith("entry")){
  const {DesktopCreationEntry}=await import("../../src/utility/task-session/creation-entry.js");
  const {FileTaskSessionStore}=await import("@onepix/persistence");
  const metadata=new FileTaskSessionStore(f.root),selected={...f.task,agent_composition:{schema_version:2 as const,source_selections:{knowledge:[],skills:[{...saved.state.ref,kind:"skill" as const}]}}};await metadata.save(selected,null);
  const task_id=mode==="entry-direct"?"task_selection_direct":"task_selection_approved";
  const workspace={schema_version:1 as const,task_id,display_title:"Selected method",output_policy:"global" as const,created_at:now,updated_at:now};let starts=0;
  const controller=new DesktopCreationEntry({root:f.root,metadata,resources:{resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>host,metadata})},workspaces:{load:async()=>workspace},clock:{now:()=>new Date(now)},snapshots:{retainForTasks:async()=>{throw Error("Local composition cannot acquire a provider");}},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance:()=>{starts++;return{accepted:Promise.resolve(),completion:Promise.resolve()};}}});
  const request={schema_version:1 as const,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,intent:{execution_id:"selected_execution",owner:{kind:"creation",admission_id:"selected_composition"}},expected_owner_digest:"b".repeat(64)}};
  if(mode==="entry-direct"){await controller.start(task_id,request,f.task.task_session_id);expect(starts).toBe(1);expect((await controller.originalAdmission(task_id))?.resources).toEqual([expect.objectContaining({ref:saved.state.ref})]);}
  else{const prepared=await controller.prepareApproved({task_id,task_session_id:f.task.task_session_id,operation_id:"selection_approved_operation",request,budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0}});expect(prepared.resources).toEqual([expect.objectContaining({ref:saved.state.ref})]);expect(starts).toBe(0);}
  expect((await metadata.get(f.task.task_session_id))?.agent_composition).toMatchObject({source_selections:{skills:[saved.state.ref]}});return;
 }
 const {CreationResourceSourceReader}=await import("@onepix/library-management");
 const page=unwrapResource(await new CreationResourceSourceReader({toolkit:host.toolkit,bytesDigest:host.bytesDigest}).read(f.access(),{ref:saved.state.ref,source:{kind:"skill_file",path:"SKILL.md"},offset:0,limit:32768}));
 const current=explicitMode?{...f.task,agent_composition:{schema_version:2 as const,source_selections:{knowledge:[],skills:[{...saved.state.ref,kind:"skill" as const}]}}}:f.task;
 const tools=new ToolRegistry();
 const skillGrants=async()=>({tools,commands:mode.startsWith("denied")?[]:[{id:"web.search",version:"1.0.0" as const}],capabilities:mode.startsWith("denied")?["text"]:["text","research.web"],permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_availability:mode.startsWith("denied")?{schema_version:1 as const}:{schema_version:1 as const,research:{policy_digest:"a".repeat(64),network_policy:"public_only" as const,allowed_actions:["web.search" as const]}}});
 const load=()=>loadCreationResources({...(selectionMode?{initializing:true,...(mode==="selection-approved"?{original_metadata:f.task}:{})}:{skillGrants}),taskSession:current,sources:async()=>host,metadata:{get:async()=>mode==="selection-approved"?f.task:current},...((mode.startsWith("denied")||mode.startsWith("unsupported")||selectionMode)?{}:{trial:{trial_id:"trial_original",candidate_ref:saved.state.ref,state_revision:saved.state.state_revision,page_digest:page.page_digest}})});
 const result=await load();
 if(selectionMode){expect(result.pages).toHaveLength(1);expect(result.pages[0]).toMatchObject({ref:saved.state.ref,text:page.text});expect(current.agent_composition).toMatchObject({source_selections:{skills:[saved.state.ref]}});return;}
 if(mode.startsWith("denied")||mode.startsWith("unsupported")){expect(result.pages).toHaveLength(1);expect(result.pages[0]).toMatchObject({ref:saved.state.ref,text:page.text});expect(result.diagnostics).toContain("skill:execution_unavailable:method guidance is readable; actual actions require current task grants");return;}
 expect(result.pages).toHaveLength(1);expect(result.pages[0]).toMatchObject({trial_id:"trial_original",ref:saved.state.ref,page_digest:page.page_digest,text:page.text});
});

it.each(["default","explicit"] as const)("refuses %s method adoption when an exact dependency is no longer effective",async mode=>{
 const f=await fixture(),host=f.host;
 let skills:import("@onepix/library-management").SkillRuntimeSnapshot["skills"]=[];
 const grants={tools:new ToolRegistry(),commands:[],capabilities:["text"],permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]}};
 const owner=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>({...grants,skills})},evaluation:{reconcile:async(_context,request)=>({status:"ok",value:{...request.binding,state:"completed",cases:request.examples.map(example=>({id:example.id,checks:example.criteria.map(criterion=>({id:criterion.id,passed:true,evidence:"Controlled text readiness fixture"}))}))}})}});
 const body=(id:string):import("@onepix/library-management").SkillResourceBody=>({schema_version:1,manifest:{schema_version:2,id,version:"1.0.0",description:"Exact dependency",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:grants.permissions,execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:`---\nname: ${id}\ndescription: Exact dependency\n---\nUse exact text.`,files:[],resource_dependencies:[],examples:[{id:"text",input:"Read",criteria:[{id:"text",instruction:"Use exact text",assessment:"semantic"}]}]});
 const create=async(id:string,source:ReturnType<typeof body>)=>{const identity={kind:"skill" as const,id,scope:global};unwrapResource(await owner.mutate(f.access(),{schema_version:1,action:"create",identity,fields:{name:id,summary:"Exact source",applicability:{stages:[],tags:[],languages:[],condition:""}},body:source,reason:"Prepare source"}));unwrapResource(await owner.mutate(f.access(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Prepare source readiness"}));return unwrapResource(await owner.get(f.access(),identity))!;};
 const child=await create("exact.child",body("exact.child"));
 const childSource=unwrapResource(await owner.readEffectiveSource(f.access(),child.state.ref))!;skills=[{ref:childSource.ref,bundle:childSource.bundle}];
 const parentBody=body("exact.parent");parentBody.manifest={...parentBody.manifest,dependencies:{...parentBody.manifest.dependencies,skills:[{id:child.state.ref.id,version:"1.0.0"}]}};parentBody.resource_dependencies=[child.state.ref];
 const parent=await create("exact.parent",parentBody);
 unwrapResource(await owner.mutate(f.access(),{schema_version:1,action:"set_enabled",identity:{kind:"skill",id:child.state.ref.id,scope:global},expected_revision:0,expected_state_revision:child.state.state_revision,enabled:false,reason:"Disable exact dependency"}));
 let current=f.task;
 if(mode==="explicit")current=taskSessionSchema.parse({...current,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[{...parent.state.ref,kind:"skill"}]}}});
 else unwrapResource(await owner.mutate(f.access(),{schema_version:1,action:"set_default",change:{slot:{kind:"skill",scope:global,purpose:"creation"},expected_revision:null,target:parent.state.ref},reason:"Choose dependent method"}));
 const load=()=>loadCreationResources({taskSession:current,metadata:{get:async()=>current},sources:async()=>host,skillGrants:async()=>grants});
 if(mode==="explicit")await expect(load()).rejects.toThrow("creation_resource_skill_unavailable");
 else expect(await load()).toMatchObject({pages:[],diagnostics:["skill:default_capability_unavailable:actual task grants or exact dependencies are unavailable"]});
 expect(unwrapResource(await owner.readRevision(f.access(),parent.state.ref))?.metadata.ref).toEqual(parent.state.ref);
});

it("builtin integration: selected skill guidance survives missing execution grants",async()=>{
 const f=await fixture(),host=f.host;
 const ref=(await host.inventory.headers()).find(item=>item.metadata.ref.kind==="skill"&&item.metadata.ref.id==="web-research")!.metadata.ref;
 const source=unwrapResource(await host.repositories.skill.readRevision(f.access(),ref))!;
 f.setTask({...f.task,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[{...ref,kind:"skill"}]}}});
 const result=await f.load();
 expect(result.pages.find(page=>page.ref.id===ref.id)?.text).toBe(source.body.markdown);
 expect(result.diagnostics.some(issue=>issue.startsWith("skill:execution_unavailable:"))).toBe(true);
 const {TaskBoundSkillRuntime}=await import("@onepix/library-management");
 const owner=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>{throw Error("no execution grants");}}});
 await expect(new TaskBoundSkillRuntime({bytesDigest:host.bytesDigest,sources:owner,resolveGrants:async()=>undefined}).snapshot(f.access(),[ref])).rejects.toThrow("grants are unavailable");
});
it("builtin integration: selected collection exposes documents and citations",async()=>{
 const f=await fixture(),host=f.host;
 const document=(await host.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
 const content=unwrapResource(await host.knowledge.readRevision(f.access(),document))!;if(content.body.subtype!=="document")throw Error("expected document");
 const ref=content.body.collection;
 f.setTask({...f.task,agent_composition:{schema_version:2,source_selections:{knowledge:[{...ref,kind:"knowledge"}],skills:[]}}});
 const result=await f.load(),section=result.pages.find(page=>page.ref.id===document.id&&page.source.kind==="knowledge_section");
 expect(result.pages.some(page=>page.ref.id===ref.id&&page.source.kind==="body")).toBe(true);
 expect(section?.text.toLowerCase()).toContain("audience");expect(section?.ref).toEqual(document);expect(section?.page_digest).toMatch(/^[a-f0-9]{64}$/);
 expect(unwrapResource(await host.knowledge.search(f.access(),document,{query:"audience",limit:1})).items[0]?.citation.resource_ref).toEqual(document);
 f.setTask({...f.task,agent_composition:{schema_version:2,source_selections:{knowledge:[{...ref,kind:"knowledge"},{...document,kind:"knowledge"}],skills:[]}}});
 const combined=await f.load();expect(combined.pages.filter(page=>page.ref.id===document.id&&page.source.kind==="knowledge_section")).toHaveLength(1);
});

it("builtin integration: oversized explicit selections report context_limit without dropping resources",async()=>{
 const f=await fixture(),headers=await f.host.inventory.headers();
 const styles=headers.filter(item=>item.metadata.ref.kind==="style");
 const styleRef=(id:string)=>({...styles.find(item=>item.metadata.ref.id===id)!.metadata.ref,kind:"style" as const});
 const art=styles.find(item=>item.metadata.style_type==="art")!,camera=styles.find(item=>item.metadata.style_type==="camera")!;
 // Stay within the explicit selection contract and overflow the assembled prompt instead.
 f.setTask(taskSessionSchema.parse({...f.task,agent_composition:{schema_version:3,source_selections:{
  knowledge:headers.filter(item=>item.metadata.ref.kind==="knowledge").slice(0,32).map(item=>({...item.metadata.ref,kind:"knowledge" as const})),
  skills:headers.filter(item=>item.metadata.ref.kind==="skill").map(item=>({...item.metadata.ref,kind:"skill" as const})),
  style:{schema_version:1,preset:styleRef("onepix-neutral"),components:{layout:styleRef("onepix-neutral.layout"),brand:styleRef("onepix-neutral.brand"),art:{...art.metadata.ref,kind:"style"},camera:{...camera.metadata.ref,kind:"style"}}}
 }}}));
 await expect(f.load()).rejects.toThrow("context_limit");
});


it("progressive Knowledge loading selects matching later source ranges and keeps unrelated collection documents out", async () => {
 const f=await fixture(),host=f.host;
 const fields={name:"Product sources",summary:"Current source",applicability:{stages:[],tags:[],languages:[],condition:""}};
 const collectionIdentity={kind:"knowledge" as const,id:"progressive.collection",scope:global};
 const collection=unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"create",identity:collectionIdentity,fields,body:{schema_version:1,subtype:"collection",description:"A large source collection"},reason:"Keep source collection"})).receipt.resource_ref!;
 unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"validate",identity:collectionIdentity,expected_revision:0,expected_state_revision:0,reason:"Validate collection"}));
 const save=async(id:string,texts:string[])=>{
  const identity={kind:"knowledge" as const,id,scope:global};
  const sections=[];
  for(const [index,text] of texts.entries()){const content=unwrapResource(await host.files.put(f.access(),identity,{media_type:"text/plain",bytes:new TextEncoder().encode(text)}));sections.push({id:`section-${index}`,title:`Section ${index}`,format:"text" as const,content});}
  const ref=unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"create",identity,fields,body:{schema_version:1,subtype:"document",collection,source:{origin:{kind:"authored",description:"Original source"},snapshot:sections[0]!.content,captured_at:now,attribution:"",usage:{state:"unknown"}},interpretation:"source_material",evidence:{authority:{level:"unassessed",rationale:""},inference:null,assessments:[],human_reviews:[]},sections},reason:"Save exact source"})).receipt.resource_ref!;
  unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate source"}));
  const current=unwrapResource(await host.knowledge.get(f.access(),identity))!;
  if(!current.state.status.effective_ref)unwrapResource(await host.knowledge.mutate(f.access(),{schema_version:1,action:"rebuild_projection",identity,expected_revision:0,expected_state_revision:current.state.state_revision,reason:"Index exact source"}));
  return ref;
 };
 const wanted=await save("progressive.wanted",["X","猫咪静坐",...Array.from({length:3},()=>"Clouds and mountains."),"Unrelated introduction. ".repeat(800)+"\n\n简短字幕应控制每行长度，并保留产品名称。"]);
 const unrelated=await save("progressive.unrelated",["The empty valley is quiet. ".repeat(1000)]);
 f.setTask({...f.task,agent_composition:{schema_version:3,source_selections:{knowledge:[{...collection,kind:"knowledge"},{...wanted,kind:"knowledge"}],skills:[]}}});
 const result=await loadCreationResources({taskSession:{...f.task,agent_composition:{schema_version:3,source_selections:{knowledge:[{...collection,kind:"knowledge"},{...wanted,kind:"knowledge"}],skills:[]}}},sources:async()=>host,metadata:{get:async()=>({...f.task,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[{...collection,kind:"knowledge" as const},{...wanted,kind:"knowledge" as const}],skills:[]}}})},query:"请生成使用简短字幕的产品视频"});
 const pages=result.pages.filter(page=>page.source.kind==="knowledge_section");
 expect(pages.some(page=>page.ref.id===wanted.id&&page.text.includes("简短字幕"))).toBe(true);
 expect(pages.some(page=>page.offset>8192)).toBe(true);
 expect(result.pages.some(page=>page.ref.id===unrelated.id)).toBe(false);
 const promptBytes=new TextEncoder().encode(JSON.stringify(result.pages)).byteLength;
 expect(promptBytes).toBeLessThan(24*1024);
 console.info("creation_knowledge_prompt_bytes",{prompt_bytes:promptBytes,pages:result.pages.length});
 expect(new Set(pages.map(page=>`${page.ref.digest}:${JSON.stringify(page.source)}:${page.offset}`)).size).toBe(pages.length);
 for(const page of result.pages)expect(page.page_digest).toBe(createHash("sha256").update(page.text).digest("hex"));
 const shortTask={...f.task,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[{...wanted,kind:"knowledge" as const}],skills:[]}}};
 const short=await loadCreationResources({taskSession:shortTask,sources:async()=>host,metadata:{get:async()=>shortTask},query:"X"});
 expect(short.pages.some(page=>page.source.kind==="knowledge_section"&&page.text==="X")).toBe(true);
 const han=await loadCreationResources({taskSession:shortTask,sources:async()=>host,metadata:{get:async()=>shortTask},query:"猫"});
 expect(han.pages.some(page=>page.source.kind==="knowledge_section"&&page.text.includes("猫咪"))).toBe(true);

},90000);

it("reports a recoverable context limit instead of dropping required knowledge", async () => {
 const f=await fixture(),saved=await f.save("Keep every required brand constraint. ".repeat(100));await f.setDefault(saved.state.ref);
 await expect(loadCreationResources({taskSession:f.task,sources:async()=>f.host,metadata:{get:async()=>f.task},max_context_bytes:512})).rejects.toThrow("context_limit");
});

it("discovers specialist method pages through DSH without overriding a user's Skill selection",async()=>{
 const {readSpecialistMethod}=await import("../../../../packages/node-engine/src/internal/utility/resources/creation-resource-discovery.js");
 const f=await fixture(),signal=new AbortController().signal;
 const access={...f.access(),actor:"agent" as const};
 const selections={skills:[],knowledge:[]};
 const first=await readSpecialistMethod(f.host,access,signal,{id:"film-directing",selections});
 expect(first?.text).toContain("name: film-directing");
 expect(first?.ref.kind).toBe("skill");
 const other=await readSpecialistMethod(f.host,access,signal,{id:"screenwriting",selections:{skills:[{...first!.ref,kind:"skill"}],knowledge:[]}});
 expect(other).toBeUndefined();
});
