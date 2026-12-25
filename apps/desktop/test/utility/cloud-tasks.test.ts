import { expect, it, vi } from "vitest";
import type { CloudTaskSummaryV1 } from "@onepix/contracts";
import { isolateCloudEdit } from "../../../../packages/node-engine/src/internal/utility/provider/cloud-reconciliation.js";
import { taskSessionCreationNewIntentRequestSchema } from "@onepix/contracts";
import { createHash } from "node:crypto";
import { canonicalCreationValue, creationStateSchema } from "@onepix/application";
import { creationAdmissionIdentity, creationJournalHeadSchema, reduceCreationJournal, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { artifactRefSchema, resourceRefSchema, taskRunSchema } from "@onepix/domain";
import { createTokenPlanVideoBindings, DefaultDirectMediaTaskBindingStore } from "@onepix/provider-adapters";
import { createCloudTaskService } from "../../../../packages/node-engine/src/internal/utility/provider/cloud-tasks.js";
import { cloudTaskKey } from "../../../../packages/node-engine/src/internal/utility/provider/direct-media-observations.js";
import { fixture } from "./creation-provider-recovery-fixture.js";

const signal = new AbortController().signal;
async function setup(pause?: (ms:number,signal:AbortSignal)=>Promise<void>) {
  const f = fixture(true);
  f.run.provider_invocation_scope = "agent-interactive";
  const task_id = f.run.task_id;
  const profile = f.snapshot.profiles[0]!, model = profile.models[0]!;
  const call = f.state.operations[0]!.provider_calls![0]!;
  let stored: unknown;
  const bindings = new DefaultDirectMediaTaskBindingStore({
    load: async () => stored, update: async op => { stored = op(stored); },
  }, { isDurable: async () => true });
  const binding = await bindings.withOutputHandoff({
    task_id, call_id: call.id, request_digest: call.request_digest!, provider_snapshot_digest: call.provider_snapshot_digest!,
  }, () => bindings.bind({
    task_id, request_digest: call.request_digest!, external_task_ref: "test-original-job",
    profile, model, credential_ref: profile.credential_ref!, snapshot: f.snapshot,
    protocol: createTokenPlanVideoBindings(profile)[0]!.protocol,
  }));
  const polling = await bindings.transition({identity:binding.identity, expected_state:"submitted", next_state:"polling"});
  const mark = () => bindings.markDownloadFailed(polling);
  const request = {task_id, cloud_task_key:cloudTaskKey(polling)};
  const artifact = artifactRefSchema.parse({ schema_version:1, id:`art_${"a".repeat(26)}`, task_id, digest:"b".repeat(64), kind:"video" });
  const downloadAcceptedMedia = vi.fn(async () => ({
    kind:"video" as const, mime_type:"video/mp4" as const, duration_seconds:5, width:1280, height:720, task_id,
    artifact: {...artifact, kind:"video" as const},
  }));
  const inspectAcceptedMedia = vi.fn(async (): Promise<"running"|"succeeded"|"failed"|"cancelled"> => "running");
  const journal: CloudTaskSummaryV1[] = [];
  let busy=false;
  const locks: string[] = [];
  const lock = async <T>(id:string, active:AbortSignal, fn:(s:AbortSignal)=>Promise<T>) => {
    if(busy)throw Object.assign(Error("busy"),{code:"EXECUTION_BUSY"});
    locks.push(id);
    try { return await fn(active); } finally { locks.pop(); }
  };
  const isDurable = vi.fn(async () => true);
  const putJson = vi.fn(async (_taskId:string, _proof:unknown) => resourceRefSchema.parse({
    task_id,schema_version:1,id:"res_"+"a".repeat(26),digest:"d".repeat(64),
  }));
  const create = () => createCloudTaskService({
    ...(pause && {pause}),
    resources:{putJson},
    bindings, entry:f.entry, providers:{downloadAcceptedMedia,inspectAcceptedMedia},
    ownership:{withSession:lock,withTask:lock,verifyTask:async () => {expect(locks).toEqual([f.admission.task_session_id,task_id]);}},
    observations:{
      listCloudTasks:async () => [...journal], isDurable,
      recordCloudTask:async (row,status,artifact,details) => {
        journal.push({cloud_task_key:cloudTaskKey(row),cloud_task_id:row.identity.external_task_ref,capability:"video",
          model_id:model.model_id,provider_id:profile.provider_id,status,can_recover:false,...details,...(artifact && {artifact})});
      },
    },
  });
  return {...f,locks,setBusy:(value:boolean)=>{busy=value;}, putJson, inspectAcceptedMedia, request, call, mark, artifact, bindings, create, service:create(), isDurable, downloadAcceptedMedia,
    erase:()=>{stored=undefined;}};
}

it("follows one accepted receipt, releases leases between checks and downloads its verified result once",async()=>{
  let elapsed=0;
  const waits:number[]=[];
  const f=await setup(async(ms,active)=>{
    waits.push(ms);
    expect(active.aborted).toBe(false);
    expect(f.locks).toEqual([]);
    elapsed+=ms;
  });
  vi.spyOn(f.entry.dependencies.clock,"now").mockImplementation(()=>new Date(Date.UTC(2026,9,19)+elapsed));
  f.inspectAcceptedMedia.mockResolvedValueOnce("running").mockResolvedValueOnce("succeeded");
  const request={...f.request,follow_until_ready:true as const};
  const results=await Promise.all([f.service.recover(request,signal),f.service.recover(request,signal)]);
  expect(results).toEqual([0,1].map(()=>({...f.request,artifact:f.artifact})));
  expect(waits).toEqual([5000]);
  expect(f.inspectAcceptedMedia).toHaveBeenCalledTimes(2);
  expect(f.downloadAcceptedMedia).toHaveBeenCalledOnce();
});

it("stops following on cancellation and checks receipt ownership anew after waiting",async()=>{
  for(const cancel of [true,false]){
    const controller=new AbortController();
    const f=await setup(async()=>{
      if(cancel) controller.abort(Error("stopped"));
      else f.erase();
    });
    await expect(f.service.recover({...f.request,follow_until_ready:true},controller.signal))
      .rejects.toThrow(cancel?"stopped":"cloud_download_unavailable");
    expect(f.inspectAcceptedMedia).toHaveBeenCalledOnce();
    expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
  }
});

it("ends a follow after five minutes, a provider refusal or an unavailable check without a download",async()=>{
  for (const mode of ["running","cancelled","unavailable"]) {
    let elapsed=0;
    const f=await setup(async(ms)=>{elapsed+=ms;});
    vi.spyOn(f.entry.dependencies.clock,"now").mockImplementation(()=>new Date(Date.UTC(2026,9,19)+elapsed));
    if (mode==="cancelled") f.inspectAcceptedMedia.mockResolvedValueOnce("cancelled");
    if (mode==="unavailable") f.inspectAcceptedMedia.mockRejectedValueOnce(Error("network unavailable"));
    const value=await f.service.recover({...f.request,follow_until_ready:true},signal);
    expect(value.cloud_task?.retry_generation).toBe(false);
    expect(elapsed).toBe(mode==="running"?300_000:0);
    expect(f.inspectAcceptedMedia.mock.calls.length).toBeLessThanOrEqual(60);
    expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
  }
});

async function stageJob() {
  const f=await setup();
  const {admission,entry,operation,state}=f;
  const {task_session_id,operation_id,task_id}=admission;
  const at=admission.admitted_at;
  const continuation_id="continuation", decision_event_id="decision", action_event_id="action";
  Object.assign(admission,{source:{kind:"stage",action_event_id,decision_event_id,continuation_id,
    authorization:{kind:"initialization"}}});
  Object.assign(admission.request,{pipeline_id:"image-to-video"});
  admission.input_digest=createHash("sha256").update(canonicalCreationValue(admission.request)).digest("hex");
  Object.assign(operation,{capability:"image-to-video",input_digest:admission.input_digest});
  f.run.pipeline_id="image-to-video";
  admission.identity_digest=createHash("sha256").update(canonicalCreationValue(creationAdmissionIdentity(admission))).digest("hex");
  Object.assign(operation,{admission_digest:admission.identity_digest,created_at:at,updated_at:at,
    status:"unknown",outcome:{status:"unknown",provider_receipt:task_id}});
  delete state.production_phase;
  Object.assign(state,{receipts:[],undo_stack:[],redo_stack:[]});
  Object.assign(state.session,{created_at:at,updated_at:at,resource_catalog_revision:0,confirmations:[]});
  creationStateSchema.parse(state);
  entry.sessions.store.save=async (next,expected)=>{
    if(expected!==state.revision)return false;
    Object.assign(state,structuredClone(next));
    return true;
  };
  const binding={document_revision:state.document.revision,stage:"brief"};
  let head=creationJournalHeadSchema.parse({
    schema_version:2,task_session_id,revision:18,event_count:18,continuation:{
      continuation_id,status:"active",model_call_limit:null,tool_call_limit:null,tool_calls:1,model_calls:2,
      active_action:{...binding,operation_id,decision_event_id,event_id:action_event_id},
      active_decision:{...binding,event_id:decision_event_id,type:"command",action_status:"pending"},
    },
  });
  const events:CreationJournalEventV2[]=[];
  entry.journal.readHead=async()=>structuredClone(head);
  entry.journal.visit=async(_id,visit)=>{for(const event of events)await visit(event);};
  entry.journal.append=async(event,expected)=>{
    expect(expected).toBe(head.revision);
    head=reduceCreationJournal(head,event);
    events.push(event);
    return {event,head,appended:true};
  };
  return {...f,events,head:()=>head};
}

it("settles only the original stage after a lost journal write and reuses its verified output",async()=>{
  const f=await stageJob();
  const original=structuredClone(f.state.document);
  vi.spyOn(f.entry.journal,"append").mockRejectedValueOnce(Error("interrupted"));
  await expect(f.service.recover(f.request,signal)).rejects.toThrow();
  expect(await f.create().list(f.run.task_id,signal)).toMatchObject([{next_action:"reconcile"}]);
  const restarted=f.create();
  const [first,second]=await Promise.all([restarted.recover(f.request,signal),restarted.recover(f.request,signal)]);
  expect(first).toEqual(second);
  expect(first.artifact).toEqual(f.artifact);
  expect(f.state.operations[0]?.provider_calls?.[0]).toMatchObject({status:"succeeded",result_ref:{task_id:f.run.task_id}});
  expect(f.state.operations[0]?.status).toBe("failed");
  expect(f.head().continuation?.active_action).toBeUndefined();
  expect(f.head().continuation?.status).toBe("yielded");
  expect(f.events.filter(row=>row.payload.type==="action.observation")).toHaveLength(1);
  expect(f.state.document).toEqual(original);
  expect(f.putJson).toHaveBeenCalledOnce();
  expect(f.downloadAcceptedMedia).toHaveBeenCalledOnce();
});

it("isolates only a verified local edit while leaving the original video call recoverable",async()=>{
  const f=await stageJob();
  const {task_session_id,operation_id}=f.admission;
  const clips=Array.from({length:4},(_,i)=>({schema_version:1,id:"agent_file_"+String(i).repeat(32),
    kind:"video",scope:{kind:"global"},display_name:"take.mp4",digest:String(i+1).repeat(64)}));
  const request=taskSessionCreationNewIntentRequestSchema.parse({
    task_session_id,schema_version:1,operation_id:"task_session_operation_"+"a".repeat(26),
    expected_revision:f.state.revision,expected_metadata_revision:2,document_revision:f.state.document.revision,
    message:"Edit the four local clips",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]},file_references:clips},
    creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:2}},
  });
  const local="task_"+"m".repeat(26);
  const materialize=vi.fn(async (_id:string,reference:typeof clips[number])=>({
    schema_version:1,reference,resource:{schema_version:1,id:"res_"+"a".repeat(26),task_id:local,digest:reference.digest},
    byte_count:24,media_type:"video/mp4",materialization_digest:"c".repeat(64),
    media:{assessment:"unassessed",artifact:{...f.artifact,task_id:local,digest:reference.digest},
      record:{schema_version:1,kind:"video",created_at:f.admission.admitted_at,task_id:local,path:"video.mp4",size:24,sha256:reference.digest}},
  }));
  Object.assign(f.entry.dependencies,{fileReferences:{materialize}});
  const authorize=()=>isolateCloudEdit(f.entry,f.state,request,signal);
  request.creation_authorization.capabilities.push("image-to-video");
  expect(await authorize()).toBeUndefined();
  request.creation_authorization.capabilities.pop();
  materialize.mockRejectedValueOnce(Error("missing"));
  await expect(authorize()).rejects.toMatchObject({code:"COMPOSITION_SOURCE_UNAVAILABLE"});
  expect(f.head().continuation?.active_action).toBeDefined();
  expect(await authorize()).toBe(operation_id);
  expect(f.head().continuation?.active_action).toBeUndefined();
  expect(f.state.operations[0]).toMatchObject({status:"failed",provider_calls:[{status:"unknown"}]});
  expect(f.inspectAcceptedMedia).not.toHaveBeenCalled();
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
  expect(await f.service.list(f.run.task_id,signal)).toMatchObject([{can_recover:true}]);
  const before=structuredClone(f.state.document);
  await f.service.recover(f.request,signal);
  expect(f.state.document).toEqual(before);
  expect(f.state.operations[0]?.provider_calls?.[0]?.status).toBe("succeeded");
  expect(f.events.filter(e=>e.payload.type==="action.observation")).toHaveLength(1);
});

it("authorizes only the verified recovered clip in its original session for later composition",async()=>{
  const f=await stageJob();
  const bytes=Buffer.alloc(1024,42);
  f.artifact.digest=createHash("sha256").update(bytes).digest("hex");
  await f.service.recover(f.request,signal);
  const {resolveRecoveredCloudSource}=await import("../../../../packages/node-engine/src/internal/utility/provider/cloud-source.js");
  const {compositionRequestSchema}=await import("@onepix/application");
  const {task_session_id}=f.admission;
  const record={schema_version:1,task_id:f.run.task_id,kind:"video",path:"media/"+f.artifact.id+".mp4",
    sha256:f.artifact.digest,size:1024,created_at:f.admission.admitted_at} as const;
  const proof=f.putJson.mock.calls[0]![1] as Record<string,unknown>;
  const options={
    sessions:f.entry.sessions.store,
    artifacts:{list:async()=>[record],get:async()=>bytes},
    resources:{resolve:async(reference:import("@onepix/domain").ResourceRef)=>{
      const bytes=Buffer.from(JSON.stringify(proof));
      return {bytes,reference,size:bytes.length,mediaType:"application/json",displayName:"result.json"};
    }},
  };
  const resolve=async(id:string,ref=f.artifact)=>resolveRecoveredCloudSource(options,id,ref,signal);
  const source=await resolve(task_session_id);
  expect(source?.record).toEqual(record);
  expect(source?.origin).toMatchObject({operation_id:f.admission.operation_id,call_id:f.call.id});
  expect(compositionRequestSchema.shape.origins.safeParse([{
    artifact:{id:"selected",revision:0},recovered_media:source?.origin,
  }]).success).toBe(true);
  const {DesktopCreationCompositionAuthority}=await import("../../../../packages/node-engine/src/internal/utility/media/creation-composition-authority.js");
  const authority=new DesktopCreationCompositionAuthority(options as unknown as ConstructorParameters<typeof DesktopCreationCompositionAuthority>[0]);
  const parent=structuredClone(f.admission);
  const artifact=parent.document.artifacts[0]!;
  Object.assign(artifact,{content:f.artifact,kind:"video",digest:f.artifact.digest});
  vi.spyOn(authority,"resolveProducerOwner").mockResolvedValue({parent,run:taskRunSchema.parse({...f.run,updated_at:f.run.created_at})});
  const selection=await authority.originalSourceSelection(parent.operation_id,{id:artifact.id,revision:artifact.revision},
    {role:"visual",shot_id:"shot_1"},signal);
  expect(selection.origin).toMatchObject({recovered_media:source?.origin});
  expect((await authority.readOriginalSource(selection,signal)).bytes).toEqual(new Uint8Array(bytes));
  expect(await resolve("task_session_"+"x".repeat(26))).toBeUndefined();
  expect(await resolve(task_session_id,{...f.artifact,digest:"a".repeat(64)})).toBeUndefined();
  proof.request_digest="a".repeat(64);
  expect(await resolve(task_session_id)).toBeUndefined();
  await expect(authority.readOriginalSource(selection,signal)).rejects.toThrow("composition_recovered_source_mismatch");
});

it("honors the poll interval if the provider still queues a requested download",async()=>{
  const f=await stageJob();
  const {AcceptedTaskNotReadyError}=await import("@onepix/provider-adapters");
  f.downloadAcceptedMedia.mockRejectedValueOnce(new AcceptedTaskNotReadyError("queued"));
  const wait=await f.service.recover(f.request,signal);
  expect(wait.cloud_task).toMatchObject({remote_status:"queued",next_action:"wait",retry_generation:false});
  expect((await f.create().recover(f.request,signal)).cloud_task?.next_action).toBe("wait");
  expect(f.downloadAcceptedMedia).toHaveBeenCalledOnce();
  expect(f.putJson).not.toHaveBeenCalled();
});

it("does not turn a failed status query into a terminal generation failure",async()=>{
  const f=await stageJob();
  f.inspectAcceptedMedia.mockRejectedValueOnce(Error("https://private.invalid/?signature=secret"));
  const result=await f.create().recover({...f.request,refresh_only:true},signal);
  expect(result.cloud_task).toMatchObject({status:"accepted",issue:"check_unavailable",retry_generation:false});
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(f.state.operations[0]?.provider_calls?.[0]?.status).toBe("unknown");
  expect(f.head().continuation?.active_action).toBeDefined();
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
});

it("replays a terminal refusal after an interrupted journal append without polling twice",async()=>{
  const f=await stageJob();
  f.inspectAcceptedMedia.mockResolvedValue("failed");
  vi.spyOn(f.entry.journal,"append").mockRejectedValueOnce(Error("interrupted"));
  await expect(f.service.recover({...f.request,refresh_only:true},signal)).rejects.toThrow();
  expect(await f.create().list(f.run.task_id,signal)).toMatchObject([{next_action:"reconcile"}]);
  expect(await f.create().recover(f.request,signal)).toMatchObject({cloud_task:{next_action:"report"}});
  expect(f.head().continuation?.status).toBe("yielded");
  expect(f.inspectAcceptedMedia).toHaveBeenCalledOnce();
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
});

it("checks an abandoned image-to-video stage only with its own key under an exclusive lease",async()=>{
  const f=await stageJob();
  f.run.status="running";
  let busy=true;
  const interruptAbandoned=vi.fn(async(_id:string,verify:(r:unknown,s:AbortSignal)=>Promise<boolean>)=>{
    if(busy || !await verify(f.run,signal))return false;
    f.run.status="interrupted";
    return true;
  });
  Object.assign(f.entry.dependencies,{kernel:{interruptAbandoned}});
  const check={...f.request,refresh_only:true as const};
  f.setBusy(true);
  expect(await f.service.list(f.run.task_id,signal)).toMatchObject([{next_action:"wait",can_recover:false,issue:"execution_busy"}]);
  expect(f.inspectAcceptedMedia).not.toHaveBeenCalled();
  busy=false;
  f.setBusy(false);
  expect(await f.service.list(f.run.task_id,signal)).toMatchObject([{next_action:"refresh_cloud_status"}]);
  await expect(f.service.recover({...check,cloud_task_key:"a".repeat(64)},signal)).rejects.toThrow();
  expect(f.run.status).toBe("running");
  expect(await f.service.recover(check,signal)).toMatchObject({cloud_task:{remote_status:"running",next_action:"wait"}});
  expect(f.run.status).toBe("interrupted");
  expect(f.inspectAcceptedMedia).toHaveBeenCalledOnce();
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
});

it("closes a confirmed failed cloud job without downloading or rewriting the timeline", async()=>{
  const f=await stageJob();
  f.inspectAcceptedMedia.mockResolvedValue("failed");
  const result=await f.service.recover({...f.request,refresh_only:true},signal);
  expect(result.cloud_task).toMatchObject({remote_status:"failed",next_action:"report",can_recover:false});
  expect(f.state.operations[0]?.provider_calls?.[0]?.status).toBe("failed");
  expect(f.head().continuation?.active_action).toBeUndefined();
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
  expect(f.putJson).not.toHaveBeenCalled();
});

it("refreshes an accepted job after timeout across restarts and never downloads while pending", async () => {
  const f = await setup();
  const check = {...f.request,refresh_only:true as const};
  expect(await f.create().list(f.run.task_id,signal)).toMatchObject([{can_recover:true,next_action:"refresh_cloud_status"}]);
  expect(await f.service.recover(check,signal)).toMatchObject({cloud_task:{remote_status:"running",next_action:"wait",retry_generation:false}});
  expect(await f.create().list(f.run.task_id,signal)).toMatchObject([{remote_status:"running",next_action:"wait"}]);
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
  f.inspectAcceptedMedia.mockResolvedValue("succeeded");
  vi.spyOn(f.entry.dependencies.clock,"now").mockReturnValue(new Date("2026-10-19T00:01:00Z"));
  expect(await f.create().recover(check,signal)).toMatchObject({cloud_task:{remote_status:"succeeded",next_action:"recover-download"}});
  expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
  const result = await f.create().recover(f.request,signal);
  expect(result).toMatchObject({artifact:f.artifact});
  expect(await f.create().recover(f.request,signal)).toEqual(result);
  expect(f.downloadAcceptedMedia).toHaveBeenCalledOnce();
});

it("recovers the one failed download under both owners and leaves the run and accounting alone", async () => {
  const f = await setup();
  const {task_id} = f.request;
  expect(await f.service.list(task_id,signal)).toMatchObject([{status:"accepted",can_recover:true}]);
  await f.mark();
  expect(await f.create().list(task_id,signal)).toMatchObject([{
    cloud_task_id:"test-original-job", cloud_task_key:f.request.cloud_task_key, status:"download_failed", can_recover:true,
  }]);
  await expect(f.service.recover(f.request,signal)).resolves.toEqual({...f.request,artifact:f.artifact});
  expect(f.run.status).toBe("failed");
  expect(f.call.status).toBe("unknown");
  expect(f.save).not.toHaveBeenCalled();
  expect((await f.bindings.listForTask(task_id))[0]?.state).toEqual("completed");
  f.erase();
  expect(await f.create().list(task_id,signal)).toMatchObject([{artifact:f.artifact,status:"downloaded",can_recover:false}]);
  await expect(f.create().recover(f.request,signal)).rejects.toThrow();
  expect(f.downloadAcceptedMedia).toHaveBeenCalledOnce();
});

it.each(["cancelled", "running", "completed", "foreign-call", "missing-binding", "mismatched-key", "typed-id"] as const)(
  "does not query any remote for %s", async mode => {
    const f = await setup();
    await f.mark();
    if (mode==="foreign-call") Object.assign(f.call,{request_digest:"0".repeat(64)});
    else if (mode==="missing-binding") f.erase();
    else if (mode==="mismatched-key") f.request.cloud_task_key="1".repeat(64);
    else if (mode!=="typed-id") f.run.status=mode;
    const input=mode==="typed-id"?{task_id:f.run.task_id,cloud_task_id:"foreign-job"}:f.request;
    await expect(f.create().recover(input,signal)).rejects.toThrow();
    expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
    if (mode!=="mismatched-key"&&mode!=="typed-id") {
      expect((await f.create().list(f.run.task_id,signal)).some(item=>item.can_recover)).toBe(false);
    }
  },
);

it("keeps the original receipt on a second interruption or a failed output verification", async () => {
  const f=await setup();
  await f.mark();
  f.downloadAcceptedMedia.mockRejectedValueOnce(Error("transfer interrupted"));
  await expect(f.service.recover(f.request,signal)).rejects.toThrow();
  f.isDurable.mockResolvedValueOnce(false);
  await expect(f.service.recover(f.request,signal)).rejects.toThrow();
  expect(await f.create().list(f.run.task_id,signal)).toMatchObject([{status:"download_failed",can_recover:true}]);
  await expect(f.create().recover(f.request,signal)).resolves.toEqual({...f.request, artifact:f.artifact});
});

it("allows the same typed ID to retry after a legacy receipt was restored but the first transfer failed", async () => {
  const f = await setup();
  await f.mark();
  const input = {task_id:f.run.task_id, cloud_task_id:"test-original-job"};
  f.downloadAcceptedMedia.mockRejectedValueOnce(Error("interrupted"));
  await expect(f.service.recover(input,signal)).rejects.toThrow();
  await expect(f.service.recover(input,signal)).resolves.toEqual({...f.request,artifact:f.artifact});
  expect(f.downloadAcceptedMedia).toHaveBeenCalledTimes(2);
});
