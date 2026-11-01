import { requireVideoCreationDocument } from "@onepix/domain";
import {it,expect} from "vitest";
import {CreationSessionService,type CreationStateV2,type CreationSessionStore} from "@onepix/application";
import {creationQualityReportSchema} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import * as commands from "../../src/utility/task-session/creation-quality-commands.js";
const id=`task_session_${"a".repeat(26)}`,signal=new AbortController().signal,now="2026-10-02T00:00:00Z";
async function fixture(){
 let state:CreationStateV2|undefined;const documents=new Map<number,ReturnType<typeof creationFixture>>();
 const store:CreationSessionStore={get:async()=>structuredClone(state),getDocument:async(_id,revision)=>structuredClone(documents.get(revision)),save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);documents.set(next.document.revision,requireVideoCreationDocument(structuredClone(next.document)));return true;}};
 const sessions=new CreationSessionService({store,clock:{now:()=>new Date(now)}}),document=creationFixture();document.shots[0]!.caption="Your text here";
 await sessions.create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 state!.parent_allowance={schema_version:1,owner_id:hash("parent"),version:0,max_calls:10,max_cost_microunits:0};
 const target={kind:"cue" as const,id:"caption:shot_1"},input={schema_version:1,report_id:"report",finding_id:"placeholder",target,mode:"automatic",change:{schema_version:1,kind:"text",text:"Dawn"}};
 const report=creationQualityReportSchema.parse({subject:"video",schema_version:2,id:"report",task_session_id:id,work:{id:document.id,revision:0,digest:hash(document),render_input_digest:hash(document)},stage:"final",policy_version:"quality-v2",created_at:now,origin:{operation_id:"producer",admission_digest:hash("admission"),receipt:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:hash("receipt")}},artifacts:[{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_original",kind:"video",digest:hash("output")}],findings:[{id:"placeholder",category:"placeholder-copy",source:"hard-check",status:"concern",targets:[target],evidence:[],coverage:{kind:"authored-text",expected_ids:[target.id],examined_ids:[target.id]},uncertainty:"limited",explanation:"Example token",remedies:[{kind:"text",target,explanation:"Replace",estimated_cost:{kind:"local"}}]}]});
 let allowed=true,afterCommit=false,policy="policy";const originalRevise=sessions.reviseDocument.bind(sessions);
 sessions.reviseDocument=async(...args)=>{const receipt=await originalRevise(...args);if(afterCommit)throw Error("response_lost");return receipt;};
 const action={event_id:"action",document_revision:0,stage:"source",payload:{type:"action.intent",operation_id:"repair_action"}};
 const request={schema_version:1,command_id:"cmd_action",task_id:`agtask_${hash(id).slice(0,32)}`,command:{id:"creation.quality.repair",version:"1.0.0"},input,idempotency_key:hash({task_session_id:id,operation_id:"repair_action"})};
 const owned={task_session_id:id,source:"initialization",original:{operation_id:"original",document:{id:document.id}},action,decision:{payload:{type:"model.decision"}},request,revalidate:async()=>{if(!allowed)throw Error("revoked");}};
 const context={signal,request,task:{id:request.task_id}};
 // Controlled binding/quality boundary; the actual journal/binding route has separate factory controls.
 const entry={sessions,dependencies:{clock:{now:()=>new Date(now)}},journal:{visit:async(_id:unknown,visit:(value:unknown)=>void)=>{
  visit({...action,payload:{...action.payload,decision_event_id:"decision"}});
  visit({event_id:"decision",payload:{type:"model.decision",decision:{type:"command",tool:request.command,input}}});
 }}};
 const defs=commands.createCreatorQualityCommands({entry:entry as never,binding:{resolve:async()=>owned} as never,taskSessionId:id,
 quality:{current:async()=>({status:state!.document.revision===0?"current":"stale",report})} as never,
 scope:async()=>{if(!allowed)throw Error("revoked");return {policy_digest:hash(policy),parent_allowance_id:hash("parent"),max_automatic_attempts:1,remedies:["text"],targets:[target]};}});
 const repair=defs.find(row=>row.id==="creation.quality.repair")!;
 return {sessions,repair,review:defs.find(row=>row.id==="creation.quality.review")!,input,context:context as never,get:()=>state!,lose:()=>afterCommit=true,revoke:()=>allowed=false,changeScope:()=>policy="changed",document};
}
it("reserves, edits only the selected caption and recovers the original committed receipt",async()=>{
 const h=await fixture(),before=structuredClone(h.document);h.lose();
 await expect(h.repair.execute(h.input,h.context)).rejects.toThrow("response_lost");
 expect(requireVideoCreationDocument(h.get().document).shots[0]!.caption).toBe("Dawn");expect(h.get().repair_attempts).toHaveLength(1);
 expect(requireVideoCreationDocument(h.get().document).shots.slice(1)).toEqual(before.shots.slice(1));expect(requireVideoCreationDocument(h.get().document).audio_tracks).toEqual(before.audio_tracks);
 const revision=h.get().document.revision,result=await h.repair.lookup!(h.input,h.context);
 expect(result?.status).toBe("succeeded");expect(h.get().repair_attempts![0]!.status).toBe("succeeded");
 expect((await h.repair.lookup!(h.input,h.context))?.status).toBe("succeeded");expect(h.get().document.revision).toBe(revision);
});
it("refuses revoked authority before reserve and never redoes a reserved action lacking a receipt",async()=>{
 const h=await fixture();h.revoke();await expect(h.repair.execute(h.input,h.context)).rejects.toThrow("revoked");expect(h.get().repair_attempts??[]).toHaveLength(0);
 const pending=await fixture();pending.sessions.reviseDocument=async()=>{throw Error("interrupted_before_commit");};
 await expect(pending.repair.execute(pending.input,pending.context)).rejects.toThrow("interrupted_before_commit");
 expect((await pending.repair.lookup!(pending.input,pending.context))?.status).toBe("unknown");
 await expect(pending.repair.execute(pending.input,pending.context)).rejects.toThrow(/original_pending/);expect(pending.get().document.revision).toBe(0);
});

it("refuses changed policy between original reservation and document commit",async()=>{
 const h=await fixture(),revise=h.sessions.reviseDocument.bind(h.sessions);
 h.sessions.reviseDocument=async(...args)=>{h.changeScope();return revise(...args);};
 await expect(h.repair.execute(h.input,h.context)).rejects.toThrow("repair_authority_changed");
 expect(h.get().document.revision).toBe(0);expect(h.get().repair_attempts).toHaveLength(1);
});

it("reads the exact current report before a readable request becomes a typed repair",async()=>{
 const h=await fixture();
 const result=await h.review.execute({schema_version:1},h.context) as {status:string;report:ReturnType<typeof creationQualityReportSchema.parse>};
 expect(result.status).toBe("current");expect(h.get().document.revision).toBe(0);
 const finding=result.report.findings.find(row=>row.category==="placeholder-copy")!;
 const input={...h.input,report_id:result.report.id,finding_id:finding.id,target:finding.targets[0]!};
 expect(input).toEqual(h.input);
 await h.repair.execute(input,h.context);
 expect(requireVideoCreationDocument(h.get().document).shots[0]!.caption).toBe("Dawn");
 expect(h.get().repair_attempts![0]!.request).toMatchObject({report_id:result.report.id,finding_id:finding.id,target:finding.targets[0]});
});

it.each([["succeeded","succeeded"],["failed","failed"],["unknown","unknown"],["reserved","unknown"],["cancelled","failed"]] as const)("exposes the original %s repair status as %s instead of an outer success",async(status,expected)=>{
 const h=await fixture();expect(h.repair.outcomeStatus?.({attempt_id:"a".repeat(64),status})).toBe(expected);
});
