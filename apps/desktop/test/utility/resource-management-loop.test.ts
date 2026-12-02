import { expect, it } from "vitest";
import { taskSessionSchema, requireVideoCreationDocument, type ResourceRevisionRef } from "@onepix/domain";
import { unwrapResource } from "@onepix/application";
import { createDesktopCreationResourceAccess } from "../../src/utility/resources/creation-access.js";
import { CreationConversationReader } from "../../src/utility/task-session/creation-conversation.js";
import { resourceLoopFixture } from "./resource-loop-fixture.js";
const reply=(text="Done")=>({schema_version:2 as const,type:"reply" as const,assistant_message:text,rolling_summary:text});
const command=(id:string,input:unknown)=>({schema_version:2 as const,type:"command" as const,tool:{id,version:"1.0.0" as const},input:JSON.parse(JSON.stringify(input)) as import("@onepix/agent-contracts").JsonValue,assistant_message:"Maintain the requested resource"});
const fields={name:"Cafe episode summary",summary:"Two characters, one scene, three shots",applicability:{stages:[],tags:[],languages:[],condition:""}};
// Each case initializes a real native resource root, then reopens it to verify the retained publication.
const resourceLoopDeadlineMs=360_000;
it.each(["interactive","direct","plan_review"] as const)("closes the real %s conversation save→receipt→restart→new-task knowledge reference loop without generating media",async mode=>{
 const f=await resourceLoopFixture(mode,{automaticContext:false});
 try{
  const summary="Alice enters the cafe. Bob greets Alice. Both leave the cafe. Two characters, one scene, three shots.";
  const started=await f.message("请先整理这个短剧的三个镜头",async()=>reply(summary));expect(started,JSON.stringify(started)).toMatchObject({status:"yielded"});
  let step=0,handle="",saved:ResourceRevisionRef|undefined,originalReceipt:unknown;
  const authorInput=()=>({schema_version:1,kind:"knowledge",fields,source_handle:handle,content:summary});
  const result=await f.message("把刚才的短剧总结保存为本项目知识",async turn=>{
   expect(requireVideoCreationDocument(turn.document).shots).toHaveLength(3);
   if(step++===0)return command("resources.author.sources",{schema_version:1,offset:0,limit:16});
   if(step===2){const source=(turn.observations.at(-1)?.output as any)?.items.find((item:any)=>item.kind==="assistant"&&item.excerpt.includes("Alice enters"));expect(source).toBeDefined();handle=source.handle;return command("resources.author",authorInput());}
   if(step===3){const output=turn.observations.at(-1)?.output as any;expect(output).toMatchObject({saved:true,settlement:"settled",applied:false,readiness:{validation:"passed",projection:"ready",evaluation:"not_run"}});saved=output.receipt.resource_ref;originalReceipt=output;return command("resources.author",authorInput());}
   if(step===4){expect(turn.observations.at(-1)?.output).toEqual(originalReceipt);return command("resources.read",{ref:saved,offset:0,limit:65536});}
   return reply("知识已保存并索引，尚未应用到当前作品");
  });
  expect(result,JSON.stringify(f.turns.at(-1)?.observations)).toMatchObject({status:"yielded"});expect(saved).toBeDefined();
  expect(f.turns.at(-1)?.observations.every(row=>row.status==="succeeded")).toBe(true);
  const conversation=await new CreationConversationReader(f.entry.journal).page(f.id,{limit:100});
  expect(conversation.items.flatMap(row=>row.payload.type==="resource.activity"?row.payload.activities:[])).toContainEqual(expect.objectContaining({reference:{kind:"resource",ref:saved},state:"saved",validation:"passed",projection:"ready",applied:false}));
  // Use the same real packaged resource root while re-opening JSON owners from disk.
  const {resolve}=await import("node:path");
  const reopened=createDesktopCreationResourceAccess({root:f.root,resourcesRoot:resolve("resources"),metadata:f.metadata,sessions:f.entry.sessions,now:()=>f.clock.now().toISOString()});await reopened.initialize();
  const stored=unwrapResource(await (await reopened.sources()).repositories.knowledge.readRevision({actor:"agent",task_scope:f.scope,allow_global:true},saved!))!;
  const dependencies=stored.metadata.dependencies;
  const newId=`task_session_${"n".repeat(26)}`,old=(await f.metadata.get(f.id))!;
  const task=taskSessionSchema.parse({...old,task_session_id:newId,agent_composition:{schema_version:3,source_selections:{knowledge:[saved!],skills:[]}}});await f.metadata.save(task,null);
  const original=(await f.entry.sessions.get(f.id))!;await f.entry.sessions.create({task_session_id:newId,scope:"project",project_id:f.project,document:{...original.document,id:"new-episode",revision:0,resource_bindings:[{ref:saved!,dependencies}]},execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
  const selection=await reopened.resolve(task,{purpose:"context",stage:"brief",boundResources:[{ref:saved!,dependencies}],original:(await f.entry.sessions.get(newId))!.session});
  expect(selection.pages.some(page=>page.ref.digest===saved!.digest&&page.text.includes("Alice enters"))).toBe(true);
  const source=unwrapResource(await (await reopened.sources()).repositories.knowledge.readRevision({actor:"agent",task_scope:f.scope,allow_global:true},saved!));expect(source?.metadata.ref).toEqual(saved);
  let attempt=0;
  const denied=await f.message("继续制作这个短剧",async()=>attempt++===0?command("resources.author",authorInput()):reply());expect(denied).toMatchObject({status:"blocked",reason:"recovery_not_allowed"});
  const rejected=(await f.entry.journal.page(f.id,{limit:100})).items.findLast(event=>event.payload.type==="action.observation");
  expect(rejected?.payload).toMatchObject({status:"failed",output:{saved:false,applied:false,rejection:{code:"scope_denied",reason:expect.stringContaining("management_action_not_authorized")}}});
  const count=unwrapResource(await (await reopened.sources()).catalog.list({actor:"agent",task_scope:f.scope,allow_global:true},{scope:f.scope,kinds:["knowledge"],query:fields.name,lifecycle:"live",defaults_only:false,limit:64}));expect(count.items).toHaveLength(1);
  if(mode==="interactive"){
   const before=(await f.entry.sessions.get(f.id))!;
   await f.entry.sessions.submitReview({task_session_id:f.id,operation_id:"resource-loop-original-review",expected_revision:before.revision,stage:before.session.current_stage,document_revision:before.document.revision,artifacts:[],summary:"Keep this original review"});
   const pending=(await f.entry.sessions.get(f.id))!.session.pending_review!;let reviewStep=0;
   // The real controller resumes the original review continuation for maintenance.
   const reviewContinuation=(await f.entry.journal.readHead(f.id))!.continuation!.continuation_id;
   const reviewResult=await f.message("请保存简短字幕准则到本项目知识库",async turn=>{
    if(reviewStep++===0)return command("resources.author.sources",{schema_version:1,offset:0,limit:16});
    if(reviewStep===2){
     const source=(turn.observations.at(-1)?.output as any)?.items.find((item:any)=>item.kind==="user"&&item.excerpt.includes("简短字幕"));
     expect(source).toBeDefined();
     return command("resources.author",{schema_version:1,kind:"knowledge",fields:{...fields,name:"字幕编辑准则"},source_handle:source.handle,content:"使用简短字幕。"});
    }
    return reply();
   },reviewContinuation);
   expect(reviewResult,JSON.stringify({result:reviewResult,observations:f.turns.at(-1)?.observations})).toMatchObject({status:"yielded"});
   expect(f.turns.at(-1)?.observations.at(-1)).toMatchObject({status:"succeeded",output:{saved:true,readiness:{validation:"passed",projection:"ready"}}});
   const after=(await f.entry.sessions.get(f.id))!;expect(after.session.pending_review?.id).toBe(pending.id);expect(after.document).toEqual(before.document);expect(after.session.phase).toBe("awaiting_review");
  }
  expect(f.model.state.generates).toBe(0);expect((await f.entry.sessions.get(f.id))!.document.resource_bindings.some(binding=>binding.ref.id===saved!.id)).toBe(false);
 }finally{await f.close();}
},resourceLoopDeadlineMs);
