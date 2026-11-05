// @vitest-environment happy-dom
import {cleanup,fireEvent,screen,waitFor,within} from "@testing-library/react";
import {afterEach,expect,it,vi} from "vitest";
import type {ResourceDescriptor} from "@onepix/domain";
import type {OnePixApi} from "../../src/preload/api.js";
import {SkillWorkbench} from "../../src/renderer/src/features/libraries/SkillWorkbench.js";
import {KnowledgeWorkbench} from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import {MemoryWorkbench} from "../../src/renderer/src/features/libraries/MemoryWorkbench.js";
import {RenderStyleWorkbench} from "../../src/renderer/src/features/render-styles/RenderStyleWorkbench.js";
import {resourceDescriptor,taskResourceApi} from "../task-resource-fixtures.js";
import {renderSettings} from "./settings-resource-fixture.js";
afterEach(cleanup);
const project_id=`project_${"a".repeat(26)}`,projects=[{schema_version:1,project_id,display_name:"test1",availability:"available",revision:0}];
type Kind="skill"|"knowledge"|"memory"|"style";
function fixture(kind:Kind){
 const builtin={...resourceDescriptor(`${kind}.builtin`,kind,`内置 ${kind}`,0),origin:"system" as const,system_protected:true};
 const human=resourceDescriptor(`${kind}.human`,kind,`人工 ${kind}`,0);
 const agent={...resourceDescriptor(`${kind}.agent`,kind,"波西和皮普",1),origin:"agent" as const,updated_at:new Date().toISOString()};agent.ref={...agent.ref,scope:{kind:"project",project_id}};
 const records:ResourceDescriptor[]=[builtin,human,agent];
 const body=(d:ResourceDescriptor)=>kind==="memory"?{schema_version:1,preference_key:"concise",content:"Keep concise",basis:"inferred",evidence:[{kind:"inference",rationale:"Observed"}],merged_sources:[]}:kind==="knowledge"?{schema_version:1,subtype:"collection",description:"References"}:kind==="style"?{schema_version:2,style_type:"art",description:"Natural",spec:{schema_version:1,medium:"cinematic",palette:"warm",texture:"",lighting:"",details:"",reference_images:[],native_preset:null,policy:{importance:"preferred",mechanisms:["reference-conditioning"]}}}:{schema_version:1,manifest:{schema_version:2,id:d.ref.id,version:"1.0.0",description:"Method",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:1,max_retries:0,completion_artifact_kinds:["text"]}},markdown:`---\nname: ${d.ref.id}\ndescription: Method\n---\nKeep source facts.`,files:[],resource_dependencies:[],examples:[{id:"facts",input:"Facts",criteria:[{id:"keep",instruction:"Keep facts"}]}]};
 const settings=vi.fn<OnePixApi["taskResources"]["settings"]>(async({target,action})=>{
  const scope=target.project_id?{kind:"project" as const,project_id:target.project_id}:{kind:"global" as const};
  if(action.kind==="list"){
   const filter=action as typeof action&{origin?:string;updated_after?:string};
   const values=(kind==="knowledge"&&action.knowledge_subtype==="document"?[]:records).filter(d=>(d.ref.scope.kind==="global"||d.ref.scope.kind==="project"&&d.ref.scope.project_id===target.project_id)&&(!filter.origin||d.origin===filter.origin)&&(!filter.updated_after||Date.parse(d.updated_at)>=Date.parse(filter.updated_after)));
   const offset=action.cursor?.offset??0,page={schema_version:1 as const,scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset,total_count:values.length,items:values.slice(offset,offset+1)};
   return{kind:"settings",value:{kind:"list",page:{...page,...(offset+1<values.length?{next_cursor:{schema_version:1,scope,query_digest:page.query_digest,system_inventory_digest:page.system_inventory_digest,catalog_revision:0,offset:offset+1}}:{})}}} as any;
  }
  if(action.kind==="pending")return{kind:"settings",value:{kind:"pending",action:null,running:false}};
  if(action.kind==="changes")return{kind:"settings",value:{kind:"changes",page:{schema_version:1,scope,system_inventory_digest:"b".repeat(64),catalog_revision:0,after_revision:0,through_revision:0,items:[]}}};
  if(action.kind==="get"){const d=records.find(d=>d.ref.id===action.identity.id)!;return{kind:"settings",value:{kind:"get",descriptor:d,body_summary:{subtype:kind==="knowledge"?"collection":kind}}};}
  if(action.kind==="read"){const d=records.find(d=>d.ref.id===action.page.ref.id)!,text=JSON.stringify(body(d));return{kind:"settings",value:{kind:"read",page:{format:"json",ref:d.ref,metadata:d,recorded_state:{ref:d.ref,state_revision:d.state_revision,status:d.status},current_state:null,text,offset:0,total_bytes:new TextEncoder().encode(text).length}}};}
  if(action.kind==="effect_for_resource")return{kind:"settings",value:{kind:"effect_absent"}};
  if(action.kind==="get_default")return{kind:"settings",value:{kind:"get_default",binding:null}};
  throw Error(`Unexpected action ${action.kind}`);
 });
 return{settings,records,api:{...taskResourceApi(records),settings}};
}
const pages={skill:SkillWorkbench,knowledge:KnowledgeWorkbench,memory:MemoryWorkbench,style:(props:any)=><RenderStyleWorkbench {...props} api={{taskResources:props.api} as OnePixApi} active={false} useDisabled={false} onUseStyle={()=>{}}/>};
it.each(["skill","knowledge","memory","style"] as const)("filters %s origin before pagination and finds an Agent project resource beyond global pages",async kind=>{
 const f=fixture(kind);renderSettings(pages[kind],f.api,projects);
 const page=kind==="knowledge"?within(await screen.findByRole("region",{name:"知识集合"})):screen;
 const source=screen.getByRole("combobox",{name:/来源/});
 fireEvent.change(source,{target:{value:"system"}});
 await waitFor(()=>expect(f.settings.mock.calls.some(([r])=>r.action.kind==="list"&&(r.action as any).origin==="system")).toBe(true));
 await screen.findByText(`内置 ${kind}`,{selector:kind==="style"?".render-style-name":kind==="knowledge"?".knowledge-collection-name":".library-row-title"});
 await waitFor(()=>expect((page.getByRole("button",{name:"下一页"}) as HTMLButtonElement).disabled).toBe(true));
 fireEvent.change(source,{target:{value:"agent"}});
 await screen.findByText("波西和皮普",{selector:kind==="style"?".render-style-name":kind==="knowledge"?".knowledge-collection-name":".library-row-title"});
 expect(screen.queryByText(`内置 ${kind}`,{selector:kind==="style"?".render-style-name":kind==="knowledge"?".knowledge-collection-name":".library-row-title"})).toBeNull();
 expect(page.getByText("第 1 页")).toBeDefined();
 await waitFor(()=>expect((page.getByRole("button",{name:"下一页"}) as HTMLButtonElement).disabled).toBe(true));
});
it.each(["knowledge","memory"] as const)("passes a stable recent-date cutoff to the %s catalog",async kind=>{
 const f=fixture(kind);renderSettings(pages[kind],f.api,projects);
 const page=kind==="knowledge"?within(await screen.findByRole("region",{name:"知识集合"})):screen;
 fireEvent.change(screen.getByRole("combobox",{name:/更新时间/}),{target:{value:"recent"}});
 await screen.findByText("波西和皮普",{selector:kind==="knowledge"?".knowledge-collection-name":".library-row-title"});
 const requests=f.settings.mock.calls.map(([r])=>r.action).filter((a):a is typeof a&{updated_after:string}=>a.kind==="list"&&typeof(a as any).updated_after==="string");
 expect(requests.length).toBeGreaterThan(0);expect(new Set(requests.map(a=>a.updated_after)).size).toBe(1);
 expect(Math.abs(Date.parse(requests[0]!.updated_after)-(Date.now()-7*86400000))).toBeLessThan(3000);
 await waitFor(()=>expect((page.getByRole("button",{name:"下一页"}) as HTMLButtonElement).disabled).toBe(true));
});
