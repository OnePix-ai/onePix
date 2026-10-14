import {it,expect} from "vitest";
import {defaultProductionPhasePolicy,productionPhaseTargets} from "@onepix/application";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import * as scope from "../../src/utility/composition/quality-repair-scope.js";
const signal=new AbortController().signal,id=`task_session_${"a".repeat(26)}`;
function fixture(){
 const document=creationFixture(),policy=defaultProductionPhasePolicy(),request={pipeline_id:"standard",input:{production_phase:policy}},parent={operation_id:"producer",task_session_id:id,task_id:"task_original",document:{...document,revision:0},request,parent_allowance:{owner_id:hash("parent")}},run={status:"completed"};
 const owner={id:"storyboard",phase:{kind:"storyboard",phase_id:"phase"},run:{task_id:parent.task_id},document,document_digest:hash(document),request,request_digest:hash(request),snapshots:{creation:{admission_digest:hash(parent)}}};
 let assessment={kind:"production-phase-assessment",phase_id:"phase",owner_id:owner.id,owner_digest:hash(owner),target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:hash(request),policy_digest:hash(policy),draft_digest:hash(document),targets:productionPhaseTargets(document)}};
 const resource={schema_version:1,id:`res_${"a".repeat(26)}`,task_id:parent.task_id,digest:hash(assessment)};
 const preparation={schema_version:1,phase_id:"phase",request_digest:hash(request),draft:document,draft_ref:resource,assessment_ref:resource,status:"unavailable",reason:"Controlled direct scope fixture"};
 const checkpoint={task_id:parent.task_id,request_sha256:hash(request),original_request:request,completed_stage:"prepare_production",next_stage:"produce_assets",context:{production_preparation:preparation}};
 const state={session:{task_session_id:id,scope:"global"},document,parent_allowance:{owner_id:hash("parent")},operations:[{id:"producer",status:"succeeded",authorization:{parent_allowance:parent.parent_allowance}}],production_phase:{checkpoint,proof:{pipeline_operation_id:"producer",task_id:parent.task_id,phase_id:"phase",request_digest:hash(request),checkpoint_digest:hash(checkpoint),original_document_revision:0,prepared_document_revision:0,prepared_document_digest:hash(document),owner_id:owner.id,owner_digest:hash(owner)}}};
 const owned={task_session_id:id,source:"initialization",original:{identity_digest:hash("parent"),document:{id:document.id}},revalidate:async()=>{}};
 const service=new scope.DesktopCreationRepairScope({owners:{get:async()=>structuredClone(owner)},resources:{resolve:async()=>({bytes:new TextEncoder().encode(JSON.stringify(assessment))})},authority:{resolveProducerOwner:async()=>({parent,run})}} as never);
 return {service,state,owned,owner,parent,policy,alter:()=>assessment={...assessment,target_seal:{...assessment.target_seal,targets:[{kind:"work",id:"foreign"}]}}};
}
it("reads the exact original phase target seal and same parent without selecting mutable targets",async()=>{
 const h=fixture(),result=await h.service.resolve(h.owned as never,h.state as never,signal);
 expect(result.policy_digest).toBe(hash(h.policy));expect(result.targets).toEqual(productionPhaseTargets(h.owner.document));expect(result.parent_allowance_id).toBe(hash("parent"));expect(result.max_automatic_attempts).toBe(1);
 h.alter();await expect(h.service.resolve(h.owned as never,h.state as never,signal)).rejects.toThrow(/assessment/);
});
it("refuses foreign parent, changed original owner and cancellation before repair",async()=>{
 for(const mutation of [ (h:ReturnType<typeof fixture>)=>{h.state.parent_allowance.owner_id=hash("foreign");},(h:ReturnType<typeof fixture>)=>{h.owner.document_digest=hash("changed");},(h:ReturnType<typeof fixture>)=>{Object.assign(h.state.operations[0]!,{cancel_requested_at:"2026-10-02T00:00:00Z"});}]){
  const h=fixture();mutation(h);await expect(h.service.resolve(h.owned as never,h.state as never,signal)).rejects.toThrow();
 }
});
