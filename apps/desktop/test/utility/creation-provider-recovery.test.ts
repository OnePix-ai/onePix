import {expect,it} from "vitest";
import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import {creationAdmissionAuthorization,creationAdmissionIdentity} from "@onepix/agent-contracts";
import {fixture} from "./creation-provider-recovery-fixture.js";
import {reconstructAcceptedStandardVideoRequest} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-recovery.js";
import {pipelineCheckpointSchema,requireVideoCreationDocument,resourceRefSchema} from "@onepix/domain";
import {standardContextSchema} from "@onepix/pipelines";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

it("reconstructs a single explicit native video size without accepting another source or shot",()=>{
 const f=fixture(true),phase=f.state.production_phase!,checkpoint=phase.checkpoint!;
 const context=standardContextSchema.parse(checkpoint.context),shot=phase.production!.effective.shots[0]!;
 const original={id:shot.id,visual_kind:"video" as const,video_size:{width:1280,height:720},selection:f.request.selection};
 const bind=(value:unknown,visual=context.input.visual)=>{
   checkpoint.context=pipelineCheckpointSchema.shape.context.parse({
     ...checkpoint.context,input:{...context.input,visual,authoring:{...context.input.authoring,shots:[value]}},
   });
 };
 bind(original);
 expect(reconstructAcceptedStandardVideoRequest(f.state,f.admission.task_id)).toEqual({...f.request,width:1280,height:720});
 bind(original,{mode:"none",min_prompt_words:1,max_prompt_words:60});
 expect(reconstructAcceptedStandardVideoRequest(f.state,f.admission.task_id)).toEqual({...f.request,width:1280,height:720});
 bind({...original,id:"wrong"});
 expect(()=>reconstructAcceptedStandardVideoRequest(f.state,f.admission.task_id)).toThrow("creation_accepted_video_recovery_denied");
 bind({id:shot.id,visual_kind:"video",source_work:{id:"retained",revision:0}});
 expect(()=>reconstructAcceptedStandardVideoRequest(f.state,f.admission.task_id)).toThrow("creation_accepted_video_recovery_denied");
});

it("prepares a running Agent-owned original call with its active continuation",async()=>{
 const f=fixture();const prepared=await f.recovery.prepareCall({snapshot:f.snapshot,request:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal);
 expect(prepared.binding_digest).toBe("e".repeat(64));expect(f.prepare).toHaveBeenCalledTimes(1);expect(f.execute).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();prepared.close();
});

it.each(["settled", "unknown", "failed", "foreign", "other-snapshot", "stopped"] as const)(
  "checks preceding Standard shots before recovering the active video (%s)", async mode => {
    const f = fixture(mode === "stopped");
    const operation = f.state.operations[0]!;
    const current = operation.provider_calls![0]!;
    const prior = {
      ...current, id: "previous-video-call", request_digest: "9".repeat(64),
      provider_snapshot_digest: mode === "other-snapshot" ? "8".repeat(64) : current.provider_snapshot_digest,
      status: "succeeded" as const,
      result_ref: resourceRefSchema.parse({ schema_version: 1, task_id: f.admission.task_id,
        id: `res_${"p".repeat(26)}`, digest: "a".repeat(64) }),
    };
    if (mode === "foreign") f.state.operations.unshift({ ...operation, id: "foreign-operation", provider_calls: [prior] });
    else operation.provider_calls!.unshift(mode === "unknown" || mode === "failed"
      ? { ...current, id: prior.id, request_digest: prior.request_digest, status: mode }
      : prior);
    const lease = f.recovery.prepareCall({
      snapshot: f.snapshot, request: f.request, task_session_id: f.admission.task_session_id,
      operation_id: f.admission.operation_id,
    }, new AbortController().signal);
    if (mode === "settled") {
      (await lease).close();
      expect(f.prepare).toHaveBeenCalledWith({ snapshot: f.snapshot, request: f.request, scope: "agent-interactive" }, expect.any(AbortSignal));
    } else {
      await expect(lease).rejects.toThrow("creation_accepted_video_recovery_denied");
      expect(f.prepare).not.toHaveBeenCalled();
    }
    expect(f.save).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  },
);

it("keeps the original running stage request and Agent invocation scope",async()=>{
 const f=fixture();
 f.admission.source={kind:"stage",continuation_id:"original-continuation",action_event_id:"original-action",action_digest:"a".repeat(64),decision_event_id:"original-decision",decision_digest:"b".repeat(64),command_input_digest:"c".repeat(64),model_digest:"d".repeat(64),execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:f.state.document.revision},authorization:{kind:"initialization",operation_id:"original-initialization",identity_digest:"e".repeat(64),approved_plan_revision:null}};
 f.admission.identity_digest=hash(creationAdmissionIdentity(f.admission));f.operation.authorization=creationAdmissionAuthorization(f.admission);
 f.state.operations[0]!.authorization=f.operation.authorization;
 const prepared=await f.recovery.prepareCall({snapshot:f.snapshot,request:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal);
 expect(f.prepare).toHaveBeenCalledWith({snapshot:f.snapshot,request:f.request,scope:"agent-interactive"},expect.any(AbortSignal));prepared.close();expect(f.save).not.toHaveBeenCalled();
});

it("revalidates a stopped owner after a post-CAS crash without another state transition",async()=>{
 const f=fixture(true),before=structuredClone(f.state);
 await f.recovery.resumeOwner(f.admission,new AbortController().signal);
 expect(f.state).toEqual(before);expect(f.save).not.toHaveBeenCalled();expect(f.prepare).toHaveBeenCalledTimes(2);expect(f.execute).not.toHaveBeenCalled();
});

it("recovers the exact accepted manual request with an explicit independent continuity declaration",async()=>{
 const f=fixture(true),continuity={schema_version:1 as const,requirements:[],visual_pins:[],voice_pins:[]};
 requireVideoCreationDocument(f.admission.document).continuity=structuredClone(continuity);
 requireVideoCreationDocument(f.state.document).continuity=structuredClone(continuity);
 f.state.production_phase!.production!.document.continuity=structuredClone(continuity);
 f.admission.identity_digest=hash(creationAdmissionIdentity(f.admission));f.operation.authorization=creationAdmissionAuthorization(f.admission);f.state.parent_allowance=f.operation.authorization.parent_allowance;
 expect(reconstructAcceptedStandardVideoRequest(f.state,f.admission.task_id)).toEqual(f.request);
 const before=structuredClone(f.state);
 await f.recovery.resumeOwner(f.admission,new AbortController().signal);
 expect(f.state).toEqual(before);expect(f.prepare).toHaveBeenCalledTimes(2);expect(f.execute).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();
});

it.each(["requirements","visual_pins","voice_pins"] as const)("keeps actual %s outside automatic text-only accepted-request reconstruction",kind=>{
 const f=fixture(true),document=f.state.production_phase!.production!.document;
 document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 if(kind==="requirements")document.continuity.requirements!.push({id:"shared_look",kind:"style",shot_ids:[document.shots[0]!.id],invariants:"Keep the exact shared watercolor treatment.",visual_inputs:[]});
 if(kind==="visual_pins")document.continuity.visual_pins.push({id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:true});
 if(kind==="voice_pins")document.continuity.voice_pins.push({id:"narrator",selection:f.request.selection,voice_id:"retained_voice",speed:1,locked:true});
 expect(()=>reconstructAcceptedStandardVideoRequest(f.state,f.admission.task_id)).toThrow("creation_accepted_video_recovery_denied");
 expect(f.prepare).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();
});

it("refuses post-submission intent changes before binding preparation after a reopen crash",async()=>{
 const f=fixture(true);f.changeIntent();
 await expect(f.recovery.resumeOwner(f.admission,new AbortController().signal)).rejects.toThrow("production_phase_unconsumed_intent");
 expect(f.prepare).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();
});

it.each(["ambiguous-ledger", "foreign-request", "foreign-snapshot", "cancelled"] as const)("rejects %s before opening a provider recovery lease",async mode=>{
 const f=fixture();
 if(mode==="ambiguous-ledger")f.state.operations.push({...f.state.operations[0]!,id:"another-operation",provider_calls:[{...f.state.operations[0]!.provider_calls![0]!,id:"another-video-call",status:"succeeded"}]});
 if(mode==="cancelled")f.state.operations[0]!.cancel_requested_at="2026-10-19T00:01:00.000Z";
 await expect(f.recovery.prepareCall({snapshot:mode==="foreign-snapshot"?{...f.snapshot,revision:99}:f.snapshot,request:mode==="foreign-request"?{...f.request,prompt:"New request"}:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal)).rejects.toBeDefined();
 expect(f.prepare).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();
});

it.each([false,true])("recovers the original project video with global output (stopped=%s)",async stopped=>{const f=fixture(stopped,true);const prepared=await f.recovery.prepareCall({snapshot:f.snapshot,request:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal);expect(prepared).toBeDefined();expect(f.prepare).toHaveBeenCalledOnce();expect(f.execute).not.toHaveBeenCalled();prepared.close();});
