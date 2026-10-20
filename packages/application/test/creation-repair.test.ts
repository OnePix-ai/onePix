import { requireVideoCreationDocument } from "@onepix/domain";
import {expect,it} from "vitest";
import {createHash} from "node:crypto";
import {canonicalCreationValue,CreationSessionService,type CreationSessionStore,type CreationStateV2} from "@onepix/application";
import {creationQualityReportSchema,creationShotRecipeSchema} from "@onepix/domain";
import {creationFixture} from "./creation-fixture.js";
import * as repair from "../src/creation/repair-service.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),id=`task_session_${"a".repeat(26)}`,now="2026-10-01T00:00:00Z",target={kind:"cue" as const,id:"caption:shot_1"};
async function fixture(){
 let state:CreationStateV2|undefined;const store:CreationSessionStore={get:async()=>structuredClone(state),getDocument:async()=>state?.document,save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);return true;}};
 const document=creationFixture();document.shots[0]!.caption="Your text here";
 await new CreationSessionService({store,clock:{now:()=>new Date(now)}}).create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 state!.parent_allowance={schema_version:1,owner_id:hash("original_pool"),version:0,max_calls:10,max_cost_microunits:0};
 const report=()=>creationQualityReportSchema.parse({subject:"video",schema_version:2,id:`quality_${state!.document.revision}`,task_session_id:id,work:{id:document.id,revision:state!.document.revision,digest:hash(state!.document),render_input_digest:hash(state!.document)},stage:"final",policy_version:"quality-v2",created_at:now,origin:{operation_id:"original",admission_digest:hash("admission"),receipt:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:hash("receipt")}},artifacts:[{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_original",kind:"video",digest:hash("output")}],findings:[{id:"placeholder",category:"placeholder-copy",source:"hard-check",status:"concern",targets:[target],evidence:[],coverage:{kind:"authored-text",expected_ids:[target.id],examined_ids:[target.id]},uncertainty:"limited",explanation:"Explicit example token",remedies:[{kind:"text",target,explanation:"Replace token",estimated_cost:{kind:"local"}}]}]});
 let permitted=true;
 const service=new repair.CreationRepairService({sessions:store,digest:hash,clock:{now:()=>new Date(now)},authority:{verify:async()=>{if(!permitted)throw Error("authority_revoked");return {report:report(),policy_digest:hash("original_policy"),parent_allowance_id:hash("original_pool"),max_automatic_attempts:1 as const,remedies:["text" as const],targets:[target]};},outcome:async()=>({status:"unknown" as const})}});
 const request=(operation_id="repair_1")=>({task_session_id:id,expected_revision:state!.revision,operation_id,action_id:`action_${operation_id}`,report_id:report().id,finding_id:"placeholder",target,remedy:"text" as const,mode:"automatic" as const});
 return {service,request,get:()=>state!,revise:()=>{state!.revision++;state!.document.revision++;requireVideoCreationDocument(state!.document).shots[2]!.caption="Unrelated change";},revoke:()=>{permitted=false;}};
}
it("CAS-reserves one automatic attempt and a new report or unrelated edit cannot reset it",async()=>{
 const h=await fixture();const results=await Promise.allSettled([h.service.reserve(h.request(),new AbortController().signal),h.service.reserve(h.request("repair_2"),new AbortController().signal)]);
 expect(results.filter(r=>r.status==="fulfilled"&&r.value.created)).toHaveLength(1);expect(h.get().repair_attempts).toHaveLength(1);
 h.revise();await expect(h.service.reserve(h.request("repair_later"),new AbortController().signal)).rejects.toThrow(/same_input/u);
});
it("never redispatches an original reservation and refuses a new explicit action over unknown effects",async()=>{
 const h=await fixture(),request=h.request(),first=await h.service.reserve(request,new AbortController().signal);
 expect((await h.service.reserve({...request,expected_revision:h.get().revision},new AbortController().signal)).created).toBe(false);
 await h.service.reconcile(id,first.attempt.id,new AbortController().signal);
 await expect(h.service.reserve({...h.request("explicit_again"),mode:"explicit",explicit_authorization_id:"intent_1"},new AbortController().signal)).rejects.toThrow(/same_input_unknown/u);
 h.revoke();await expect(h.service.reserve(h.request("revoked"),new AbortController().signal)).rejects.toThrow("authority_revoked");
});
it("rechecks the unchanged current owner before CAS and refuses changed repair authority",async()=>{
 const h=await fixture(),original=h.service.options.authority.verify;let calls=0;
 h.service.options.authority.verify=async(request,state,signal)=>{expect(state.revision).toBe(h.get().revision);expect(state.repair_attempts).toEqual(h.get().repair_attempts);calls++;return original(request,state,signal);};
 await h.service.reserve(h.request(),new AbortController().signal);expect(calls).toBe(2);
 const changed=await fixture(),verify=changed.service.options.authority.verify;let count=0;
 changed.service.options.authority.verify=async(...args)=>{const scope=await verify(...args);return ++count===2?{...scope,policy_digest:hash("changed-policy")}:scope;};
 await expect(changed.service.reserve(changed.request(),new AbortController().signal)).rejects.toThrow("repair_authority_changed");expect(changed.get().repair_attempts??[]).toHaveLength(0);
});

it("binds explicit attempts to the human intent across new action and report identities",async()=>{
 const h=await fixture(),signal=new AbortController().signal;
 h.service.options.authority.outcome=async()=>({status:"failed"});
 const request={...h.request(),mode:"explicit" as const,explicit_authorization_id:"intent_1"};
 const first=await h.service.reserve(request,signal);
 await h.service.reconcile(id,first.attempt.id,signal);
 expect((await h.service.reserve({...request,expected_revision:h.get().revision},signal)).created).toBe(false);
 h.revise();
 await expect(h.service.reserve({...h.request("new_action"),mode:"explicit",explicit_authorization_id:"intent_1"},signal)).rejects.toThrow("repair_same_input_attempted");
 const next=await h.service.reserve({...h.request("new_intent_action"),mode:"explicit",explicit_authorization_id:"intent_2"},signal);
 expect(next.created).toBe(true);expect(next.attempt.id).not.toBe(first.attempt.id);
 await expect(h.service.reserve({...h.request("another_intent"),mode:"explicit",explicit_authorization_id:"intent_3"},signal)).rejects.toThrow("repair_same_input_unknown");
});
it("requires the explicit intent field only in explicit requests",async()=>{
 const h=await fixture(),signal=new AbortController().signal;
 await expect(h.service.reserve({...h.request(),mode:"explicit"},signal)).rejects.toThrow();
 await expect(h.service.reserve({...h.request(),explicit_authorization_id:"intent_1"},signal)).rejects.toThrow();
 expect(h.get().repair_attempts??[]).toHaveLength(0);
});

it("CAS reserves only one concurrent explicit action per intent and rejects an original identity change",async()=>{
 const h=await fixture(),signal=new AbortController().signal;
 const make=(op:string)=>({...h.request(op),mode:"explicit" as const,explicit_authorization_id:"intent_1"});
 const results=await Promise.allSettled([h.service.reserve(make("first"),signal),h.service.reserve(make("second"),signal)]);
 expect(results.filter(row=>row.status==="fulfilled")).toHaveLength(1);
 const original=h.get().repair_attempts![0]!;
 await expect(h.service.reserve({...original.request,expected_revision:h.get().revision,explicit_authorization_id:"forged"},signal)).rejects.toThrow("repair_original_identity_conflict");
 await h.service.reconcile(id,original.id,signal);
 await expect(h.service.reserve({...make("later"),expected_revision:h.get().revision,explicit_authorization_id:"intent_2"},signal)).rejects.toThrow("repair_same_input_unknown");
 expect(h.get().repair_attempts).toHaveLength(1);
});

// Real reservation/CAS service; publication/current-authority and genuine intent are controlled ports.
it.each(["automatic", "explicit", "reserved", "unknown"] as const)("keeps the %s fence across same-shot title-only edits and a current report",async(fence)=>{
 const h=await fixture(),signal=new AbortController().signal,shot=requireVideoCreationDocument(h.get().document).shots[0]!;
 shot.caption="Example caption";
 shot.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"f".repeat(64)},parameters:{},title:"Original title",layout:{id:"fixture",description:"Measured title recipe",regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}},layers:["media","title"]},overrides:{}});
 const make=(op:string)=>fence==="automatic"?h.request(op):{...h.request(op),mode:"explicit" as const,explicit_authorization_id:"intent_1"};
 const first=await h.service.reserve(make("first"),signal);
 if(fence!=="reserved"){
  h.service.options.authority.outcome=async()=>({status:fence==="unknown"?"unknown":"failed"});
  await h.service.reconcile(id,first.attempt.id,signal);
 }
 const state=h.get();state.revision++;state.document.revision++;requireVideoCreationDocument(state.document).shots[0]!.recipe!.title="Different title only";
 const later=make("new_operation");
 if(fence==="reserved"||fence==="unknown")Object.assign(later,{explicit_authorization_id:"intent_2"});
 const current=await h.service.options.authority.verify(later,state,signal);
 expect(current.report.id).not.toBe(first.attempt.request.report_id);
 expect(current.report.work).toMatchObject({revision:state.document.revision,digest:hash(state.document)});
 await expect(h.service.reserve(later,signal)).rejects.toThrow(fence==="reserved"||fence==="unknown"?"repair_same_input_unknown":"repair_same_input_attempted");
 expect(h.get().repair_attempts).toHaveLength(1);
 // A genuinely different failing caption may reserve under the unchanged original scope.
 const changed=h.get();changed.revision++;changed.document.revision++;requireVideoCreationDocument(changed.document).shots[0]!.caption="Another example caption";
 const next=await h.service.reserve(make("changed_caption"),signal);
 expect(next.created).toBe(true);expect(next.attempt.stable_input_key).not.toBe(first.attempt.stable_input_key);
 expect(next.attempt.parent_allowance_id).toBe(first.attempt.parent_allowance_id);
});
