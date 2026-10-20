import {expect,it} from "vitest";
import {CreationSessionService,CreationRepairService,creationStateSchema,canonicalCreationValue,type CreationSessionStore,type CreationStateV2} from "@onepix/application";
import {creationQualityReportSchema} from "@onepix/domain";
import {creationFixture} from "./creation-fixture.js";
import {digest,json} from "./production-snapshot-fixture.js";
const session=`task_session_${"a".repeat(26)}`,signal=new AbortController().signal,at="2026-10-21T00:00:00Z";
async function fixture(){
 let state:CreationStateV2|undefined,paid=false,nodes=["video_S2"],sequence=0;
 const store:CreationSessionStore={get:async()=>state&&creationStateSchema.parse(structuredClone(state)),getDocument:async()=>state?.document,save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=creationStateSchema.parse(next);return true;}};
 const doc=creationFixture();await new CreationSessionService({store,clock:{now:()=>new Date(at)}}).create({task_session_id:session,scope:"global",document:doc,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});state!.parent_allowance={schema_version:1,owner_id:digest("original_allowance"),version:0,max_calls:30,max_cost_microunits:0};
 const target={kind:"work" as const,id:doc.id};
 const report=()=>creationQualityReportSchema.parse({schema_version:2,subject:"video",id:`quality_${sequence}`,task_session_id:session,work:{id:doc.id,revision:state!.document.revision,digest:digest(state!.document),render_input_digest:digest(state!.document)},stage:"final",policy_version:"quality-v2",created_at:at,origin:{operation_id:"original",admission_digest:digest("admission"),receipt:json({receipt:"original"})},artifacts:[{schema_version:1,task_id:"task_original",id:`art_${"a".repeat(26)}`,kind:"video",digest:digest("output")}],findings:[{id:"finding",category:"visual-content",source:"model-judgment",status:"concern",targets:[target],evidence:[],coverage:{kind:"authored-text",expected_ids:[doc.id],examined_ids:[doc.id]},uncertainty:"unknown",explanation:"Controlled repair target",remedies:[{kind:"text",target,explanation:"Local correction",estimated_cost:{kind:"local"}},{kind:"regenerate",target,explanation:"Directed paid correction",estimated_cost:{kind:"unknown"}}]}]});
 const authority={verify:async()=>({report:report(),policy_digest:digest("production_policy"),parent_allowance_id:state!.parent_allowance!.owner_id,max_automatic_attempts:1 as const,targets:[target],remedies:["text" as const,"regenerate" as const],production:{work_id:doc.id,paid_rounds_granted:paid?1 as const:0 as const,affected_media_nodes:nodes,snapshot_digest:digest("frozen_snapshot")}}),outcome:async()=>({status:"succeeded" as const})};
 const service=()=>new CreationRepairService({sessions:store,digest,clock:{now:()=>new Date(at)},authority}),request=(kind:"local"|"paid",operation=`repair_${sequence}`)=>({task_session_id:session,expected_revision:state!.revision,operation_id:operation,action_id:`action_${operation}`,report_id:report().id,finding_id:"finding",target,remedy:kind==="local"?"text" as const:"regenerate" as const,mode:"automatic" as const});
 return{service,request,get:()=>state!,grant(){paid=true;},nodes(value:string[]){nodes=value;},feedback(){sequence++;state!.revision++;state!.document.revision++;if(state!.document.work_kind!=="video")throw Error("video fixture");state!.document.shots[0]!.caption=`Feedback ${sequence}`;},serialized:()=>canonicalCreationValue(state)};
}
it("counts at most two local attempts cumulatively across feedback and service restart",async()=>{
 const f=await fixture();for(let i=0;i<2;i++){const reserved=await f.service().reserve(f.request("local"),signal);await f.service().reconcile(session,reserved.attempt.id,signal);f.feedback();}
 await expect(f.service().reserve(f.request("local"),signal)).rejects.toThrow("production_repair_local_limit");expect(f.get().repair_attempts).toHaveLength(2);
});
it("has zero paid rounds without an original grant and caps a granted round at three complete affected media nodes",async()=>{
 const f=await fixture(),before=f.serialized();await expect(f.service().reserve(f.request("paid"),signal)).rejects.toThrow("production_repair_paid_not_granted");expect(f.serialized()).toBe(before);
 f.grant();f.nodes(["asset_A","storyboard_S1","storyboard_S2","video_S1","video_S2"]);await expect(f.service().reserve(f.request("paid"),signal)).rejects.toThrow("production_repair_impact_required");expect(f.serialized()).toBe(before);
 f.nodes(["speech_B","video_S3","lip_S3"]);const first=await f.service().reserve(f.request("paid"),signal);expect((await f.service().reserve({...f.request("paid"),expected_revision:f.get().revision},signal)).created).toBe(false);await f.service().reconcile(session,first.attempt.id,signal);f.feedback();await expect(f.service().reserve(f.request("paid"),signal)).rejects.toThrow("production_repair_paid_limit");expect(f.get().repair_attempts).toHaveLength(1);
});
