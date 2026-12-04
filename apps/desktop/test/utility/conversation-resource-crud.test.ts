import {expect,it} from "vitest";
import {unwrapResource,type ResourceOwnedRevision} from "@onepix/application";
import type {CreationTurnV2,CreationDecisionV2,JsonValue} from "@onepix/agent-contracts";
import type {ResourceRevisionRef} from "@onepix/domain";
import {resourceLoopFixture} from "./resource-loop-fixture.js";
const kinds=["skill","knowledge","style"] as const;
type Kind=typeof kinds[number];
const names={skill:"跳舞制作方法",knowledge:"角色资料",style:"柔和自然"};
const command=(id:string,input:unknown):CreationDecisionV2=>({schema_version:2,type:"command",tool:{id,version:"1.0.0"},input:JSON.parse(JSON.stringify(input)) as JsonValue,assistant_message:"维护用户指定的资源"});
let stepFailure="";
function script(steps:Generator<CreationDecisionV2,void,any>){return async(turn:CreationTurnV2)=>{let next:IteratorResult<CreationDecisionV2,void>;try{next=steps.next(turn.observations.at(-1)?.output);}catch(error){stepFailure=error instanceof Error?error.message.slice(0,1600):String(error);throw error;}return next.done?{schema_version:2 as const,type:"reply" as const,assistant_message:"已完成并读回确认",rolling_summary:"资源维护已完成"}:next.value;};}
const fields=(kind:Kind,updated=false)=>({name:names[kind]+(updated?"新版":""),summary:updated?"修改后的内容":"对话中保存",applicability:{stages:[],tags:[],languages:[],condition:""}});
const skill={manifest:{schema_version:2,id:"dance-method",version:"1.0.0",description:"可复用的制作方法",capabilities:["script.edit"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:4,max_retries:1,completion_artifact_kinds:["script"]}},markdown:"---\nname: dance-method\ndescription: 可复用的制作方法\n---\n读取 references/guide.md，保留角色特征。",examples:[{id:"facts",input:"保留角色特征",criteria:[{id:"unchanged",instruction:"不改变角色"}]}],resource_dependencies:[],files:[{path:"references/guide.md",media_type:"text/markdown",text:"先理解素材，再规划分镜，生成后检查。"}]};
const body={schema_version:2,style_type:"art",description:"自然色彩",spec:{schema_version:1,medium:"cinematic",palette:"warm",texture:"",lighting:"",details:"",reference_images:[],native_preset:null,policy:{importance:"preferred",mechanisms:["reference-conditioning"]}}};
// A fresh native resource root verifies the real packaged index before each preflight correction.
const skillCorrectionDeadlineMs=360_000;
it.each([
 {name:"retained files",patch:{retain_files:["references/guide.md"]},code:"resource_authoring_retained_skill_source_required"},
 {name:"missing frontmatter",patch:{markdown:"# Instructions\nRead references/guide.md."},code:"resource_authoring_skill_markdown_invalid"},
 {name:"foreign dependency",patch:{resource_dependencies:[{kind:"knowledge",id:"knowledge.fixture",scope:{kind:"global"},revision:0,digest:"a".repeat(64)}]},code:"resource_authoring_skill_dependencies_invalid"},
])("corrects invalid new-skill $name within the same conversation without an unknown write",async({patch,code})=>{
 const f=await resourceLoopFixture("interactive",{automaticContext:false});let step=0;
 const input={schema_version:1,kind:"skill",fields:fields("skill"),...skill};
 try{
  const result=await f.message("将本次流程保存为本项目技能",async turn=>{
   if(step++===0)return command("resources.author",{...input,...patch});
   if(step===2){expect(turn.observations.at(-1)).toMatchObject({status:"failed",output:{phase:"preflight",code,applied:false}});return command("resources.author",input);}
   expect(turn.observations.at(-1)).toMatchObject({status:"succeeded",output:{saved:true}});return{schema_version:2,type:"reply",assistant_message:"已保存技能",rolling_summary:"已保存技能"};
  });
  expect(result).toMatchObject({status:"yielded"});expect(f.model.state.generates).toBe(0);
 }finally{await f.close();}
},skillCorrectionDeadlineMs);
it("maintains skill, knowledge and style through real conversation commands, disk owners and exact revisions",async()=>{
 const f=await resourceLoopFixture("interactive",{automaticContext:false}),refs={} as Record<Kind,ResourceRevisionRef>,old={} as Record<Kind,ResourceRevisionRef>;
 try{
 const summary="角色保持原有外观，规划三段跳舞镜头，检查画面连续性。";
 expect(await f.message("整理本次制作的方法",async()=>({schema_version:2,type:"reply",assistant_message:summary,rolling_summary:summary}))).toMatchObject({status:"yielded"});
 let handle="";
 const input=(kind:Kind,updated=false,target?:unknown)=>({schema_version:1,kind,fields:fields(kind,updated),...(target?{target}:{}),...(kind==="skill"?{...skill,manifest:{...skill.manifest,description:"可复用的制作方法，保持素材与角色连续性"},files:[{...skill.files[0]!,text:updated?"修改后先核对角色，再规划和检查。":skill.files[0]!.text}]}:kind==="knowledge"?{source_handle:handle,content:updated?"修改后的角色资料":summary}:{body:{...body,description:updated?"更柔和的自然色彩":body.description},references:[]})});
 const created=await f.message("将本次生成操作保存成技能存入技能库，角色知识保存到知识库；创建柔和自然样式。",script((function*():Generator<CreationDecisionV2,void,any>{
  const sources=yield command("resources.author.sources",{schema_version:1,offset:0,limit:16});handle=sources.items.find((item:any)=>item.kind==="assistant"&&item.excerpt.includes("角色保持"))?.handle;expect(handle).toBeTruthy();
  for(const kind of kinds){const saved=yield command("resources.author",input(kind));expect(saved,JSON.stringify({kind,saved})).toMatchObject({saved:true,applied:false});if(kind==="skill")expect(saved.structural_proof?.ref).toEqual(saved.receipt.resource_ref);refs[kind]=saved.receipt.resource_ref;old[kind]=refs[kind];const read=yield command("resources.read",{ref:refs[kind],offset:0,limit:65536});expect(read).toMatchObject({status:"ok"});}
 })()),undefined,{model_call_limit:24,tool_call_limit:20});expect(created,JSON.stringify({created,stepFailure})).toMatchObject({status:"yielded"});
 const access={actor:"agent" as const,task_scope:f.scope,allow_global:true};
 const updated=await f.message("修改技能 跳舞制作方法；修改知识 角色资料；修改样式 柔和自然。",script((function*():Generator<CreationDecisionV2,void,any>{
  for(const kind of kinds){const current=yield command("resources.get",{identity:{kind,id:refs[kind].id,scope:f.scope}});expect(current).toMatchObject({status:"ok"});const saved=yield command("resources.author",input(kind,true,{ref:current.value.metadata.ref,expected_state_revision:current.value.state.state_revision}));expect(saved,JSON.stringify({kind,saved})).toMatchObject({saved:true});refs[kind]=saved.receipt.resource_ref;expect(refs[kind].revision).toBe(old[kind].revision+1);const read=yield command("resources.read",{ref:refs[kind],offset:0,limit:65536});expect(read).toMatchObject({status:"ok"});}
 })()),undefined,{model_call_limit:24,tool_call_limit:20});expect(updated,JSON.stringify({updated,stepFailure})).toMatchObject({status:"yielded"});
 for(const kind of kinds){const stored=unwrapResource<ResourceOwnedRevision<unknown>|undefined>(await f.sources.repositories[kind].readRevision(access,refs[kind]));expect(stored?.metadata.name).toBe(names[kind]+"新版");expect(unwrapResource<ResourceOwnedRevision<unknown>|undefined>(await f.sources.repositories[kind].readRevision(access,old[kind]))?.metadata.name).toBe(names[kind]);}
 const deleted=await f.message("删除技能 跳舞制作方法新版；删除知识 角色资料新版；删除样式 柔和自然新版。",script((function*():Generator<CreationDecisionV2,void,any>{
  for(const kind of kinds){const current=yield command("resources.get",{identity:{kind,id:refs[kind].id,scope:f.scope}});const removed=yield command(`resources.${kind}.mutate`,{schema_version:1,action:"trash",identity:{kind,id:refs[kind].id,scope:f.scope},expected_revision:current.value.metadata.ref.revision,expected_state_revision:current.value.state.state_revision,reason:"按用户对话删除指定资源"});expect(removed).toMatchObject({status:"ok"});}
  const listed=yield command("resources.list",{scope:f.scope,kinds:[...kinds],query:"",lifecycle:"live",defaults_only:false,limit:64});expect(listed).toMatchObject({status:"ok"});expect(listed.value.items.every((item:any)=>!kinds.some(kind=>item.ref.id===refs[kind].id))).toBe(true);
 })()),undefined,{model_call_limit:24,tool_call_limit:20});expect(deleted,JSON.stringify({deleted,stepFailure})).toMatchObject({status:"yielded"});
 expect(f.model.state.generates).toBe(0);
 }finally{await f.close();}
},300_000);
