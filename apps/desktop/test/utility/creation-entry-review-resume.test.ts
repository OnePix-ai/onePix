import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {FileTaskSessionStore} from "@onepix/persistence";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
it("resumes confirmed derived feedback against the immutable original waiting checkpoint",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-phase-resume-")),clock={now:()=>new Date("2026-10-21T00:00:00Z")};try{
 let waiting:any,resumes=0,verified=0;const entry=new DesktopCreationEntry({root,clock,metadata:new FileTaskSessionStore(root),tasks:{loadRun:async()=>waiting,loadMetadata:async()=>undefined},workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Film",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()})},artifacts:{get:async()=>undefined,list:async()=>[]},snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},kernel:{startWithAcceptance:()=>({accepted:Promise.resolve(),completion:Promise.resolve()}),cancel:async()=>{},resume:async()=>{resumes++;}},phaseResume:async()=>{verified++;}});
 const task="task_feedback_revision";await entry.start(task,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Initial"}});const admission=(await entry.originalAdmission(task))!,state=(await entry.sessions.get(admission.task_session_id))!;if(state.document.work_kind!=="video")throw Error("video");const prepared={...state.document,revision:1},document={...prepared,revision:2,brief:{...prepared.brief,title:"Corrected"}},hash="a".repeat(64),review={id:"original_phase",stage:"rough_cut" as const,document_revision:2,artifacts:[],summary:"Corrected preview"};
 const before=structuredClone(state),previous=before.revision;before.document=prepared;before.revision++;await entry.sessions.store.save(before,previous);state.revision=before.revision;
 state.document=document;state.operations[0]!.status="running";state.operations[0]!.outcome={status:"running"};state.operations[0]!.dispatched_at=clock.now().toISOString();state.session.execution_policy={schema_version:1,mode:"interactive"};state.session.phase="working";delete state.session.pending_review;state.session.confirmations=[{...review,confirmed_at:clock.now().toISOString()}];state.production_phase={proof:{schema_version:1,pipeline_operation_id:admission.operation_id,task_id:task,phase_id:review.id,request_digest:admission.input_digest,checkpoint_digest:hash,original_document_revision:0,prepared_document_revision:1,prepared_document_digest:productionDigest(prepared),owner_id:"original_owner",owner_digest:hash},publication_digest:hash,review,derivations:[{proof:{schema_version:1,operation_id:"feedback_operation",feedback_event_id:"feedback_event",binding_digest:hash,from:{revision:1,digest:productionDigest(prepared)},to:{revision:2,digest:productionDigest(document)},owner:{id:"feedback_owner",digest:hash}},review,publication_digest:hash,receipt_revision:state.revision+1}]};const revision=state.revision;state.revision++;await entry.sessions.store.save(state,revision);
 waiting={origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id},status:"awaiting_review",review:{schema_version:1,phase_id:review.id,stage:"rough_cut",work:{id:document.id,revision:1},request_digest:admission.input_digest,checkpoint_digest:hash,artifacts:[]}};
 const signal=new AbortController().signal;
 await expect(entry.resume(task,admission.task_session_id,{publicationOnly:admission.identity_digest,signal})).rejects.toThrow("publication_admission_mismatch");
 expect(verified).toBe(0);expect(resumes).toBe(0);
 await entry.resume(task,admission.task_session_id);expect(verified).toBe(1);expect(resumes).toBe(1);
 }finally{await rm(root,{recursive:true,force:true});}
});
