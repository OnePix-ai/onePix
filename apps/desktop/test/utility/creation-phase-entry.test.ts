import { expect,it } from "vitest";
import { creationAdmissionIdentity,creationAdmissionSchema } from "@onepix/agent-contracts";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";

it("exposes original interactive waiting as a running pending action rather than a terminal or unknown result",async()=>{
 const document=creationFixture(),task_id="task_phase",raw=creationAdmissionSchema.parse({schema_version:1,operation_id:"original",task_id,task_session_id:`task_session_${"s".repeat(26)}`,scope:"global",document,input_revision:document.revision,resource_catalog_revision:0,request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}},resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},input_digest:"a".repeat(64),identity_digest:"b".repeat(64),admitted_at:"2026-09-08T00:00:00Z",intent_journal_revision:null});
 const pinned={...raw,input_digest:compositionDigest(raw.request)},admission={...pinned,identity_digest:compositionDigest(creationAdmissionIdentity(pinned))};
 const subject={sessions:{get:async()=>undefined},dependencies:{tasks:{loadRun:async()=>({task_id,status:"awaiting_review",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id}})}},isLocal:()=>false};
 const lookup=DesktopCreationEntry.prototype.lookup as unknown as (this:typeof subject,value:typeof admission)=>Promise<unknown>;
 expect(await lookup.call(subject,admission)).toEqual({status:"running",provider_receipt:task_id});
});

it("resumes the same waiting task only with its current exact phase confirmation",async()=>{
 const task_id="task_phase",session_id=`task_session_${"s".repeat(26)}`,document=creationFixture(),digest=compositionDigest(document),request_digest="a".repeat(64),calls:string[]=[];
 const proof={pipeline_operation_id:"original",task_id,phase_id:"phase_original",request_digest,checkpoint_digest:"b".repeat(64),prepared_document_revision:document.revision,prepared_document_digest:digest};
 const state={document,production_phase:{proof,review:{id:"phase_original",stage:"rough_cut",document_revision:document.revision,artifacts:[],summary:"Ready"}},session:{execution_policy:{schema_version:1,mode:"interactive"},confirmations:[] as unknown[],pending_review:undefined},operations:[{id:"original",status:"running",dispatched_at:"2026-10-01T00:00:00Z"}]};
 const admission={task_id,task_session_id:session_id,operation_id:"original",input_digest:request_digest,request:{pipeline_id:"standard",pipeline_version:"1.0.0"},source:{kind:"direct"}};
 const run={task_id,status:"awaiting_review",review:{phase_id:proof.phase_id,request_digest,checkpoint_digest:proof.checkpoint_digest,work:{id:document.id,revision:document.revision}}};
 const dependencies={root:"/tmp/onepix-phase-entry-unused",clock:{now:()=>new Date()},tasks:{loadRun:async()=>run},kernel:{resume:async(id:string)=>{calls.push(id);}}};
 const subject=new DesktopCreationEntry(dependencies as unknown as ConstructorParameters<typeof DesktopCreationEntry>[0]);
 subject.originalAdmission=async()=>admission as Awaited<ReturnType<typeof subject.originalAdmission>>;
 subject.sessions.get=async()=>state as unknown as Awaited<ReturnType<typeof subject.sessions.get>>;
 subject.journal.visit=async()=>{};
 subject.controller.recover=async()=>{calls.push("recover");return {} as Awaited<ReturnType<typeof subject.controller.recover>>;};
 await expect(subject.resume(task_id,session_id)).rejects.toThrow(/confirmation/u);expect(calls).toEqual([]);
 state.session.confirmations.push({...state.production_phase.review,confirmed_at:"2026-10-01T00:00:00Z"});
 await subject.resume(task_id,session_id);expect(calls).toEqual([task_id,"recover"]);
});
