import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { runAgentCli } from "@onepix/agent-execution";
import { creationJournalEventSchema } from "@onepix/agent-contracts";
import type { TaskSessionGetRequestV1 } from "@onepix/contracts";
import { createStandaloneCreationHost } from "../src/standalone.js";
import { projectCreationConversationEvent } from "../src/internal/utility/task-session/creation-conversation.js";

const { settle, get, getForTask, initialize, close, listCloud, recover, originalAdmission, list, update } = vi.hoisted(() => ({
  list: vi.fn(), update: vi.fn(),
  settle: vi.fn(), get: vi.fn(), getForTask: vi.fn(), initialize: vi.fn(), close: vi.fn(),
  listCloud: vi.fn(), recover: vi.fn(), originalAdmission: vi.fn(),
}));
const {loadRun,loadCheckpoint,withTask,resume,visit,getAdmission}=vi.hoisted(()=>({
  loadRun:vi.fn(async()=>({pipeline_id:"standard"})),loadCheckpoint:vi.fn(),withTask:vi.fn(),resume:vi.fn(),visit:vi.fn(),getAdmission:vi.fn()
}));
vi.mock("../src/host.js", () => ({
  createNodeCreationHost: async () => ({
    providerHost: { applyStartupSnapshot: vi.fn(), dispose: vi.fn() },
    runtimeOptions: { agentService: { initialize, getForTask } },
    taskStore: { loadRun },
    creationEntry: { originalAdmission, resume, journal:{visit},admissions:{get:getAdmission},
      dependencies:{ownership:{withTask},checkpoints:{load:loadCheckpoint}} },
    cloudTasks: { list: listCloud, recover },
    taskSessionService: { initialize: vi.fn(), get, list, update },
    taskResources: { dispose: vi.fn() }, close, settleOwnedWork: settle,
  }),
}));

it("inspects the requested page once and projects the retained planning status", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-inspect-"));
  const task = "task_session_" + "a".repeat(26);
  const input = { schema_version: 1 as const, task_session_id: task, conversation_page_size: 2, conversation_after_sequence: 49 };
  get.mockImplementation(async (request: TaskSessionGetRequestV1) => {
    const first = (request.conversation_after_sequence ?? -1) + 1;
    return { task_session_id: task, phase: "conversing", agent_attempt_ids: ["attempt"], runs: [],
      conversation: Array.from({ length: request.conversation_page_size ?? 50 }, (_, i) => ({
        sequence: first + i, timestamp:"2026-12-01T00:00:00Z", task_session_id:task,
        event_id:"task_session_event_" + String(i).padStart(26,"0"),
        payload:i===0?{type:"user.message",message:"private prompt"}:{type:"process.activity",kind:"planning",item_count:2,status:"completed"},
      })),
    };
  });
  getForTask.mockResolvedValue({ status: "failed" });
  let host: Awaited<ReturnType<typeof createStandaloneCreationHost>> | undefined;
  try {
    host = await createStandaloneCreationHost({
      schema_version: 1, onePixRoot: join(home, ".onepix"), repositoryRoot: resolve("."),
      resourcesRoot: resolve("resources"), nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard"),
      documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"), executionMode: "development",
    });
    const result = await host.execute({ command: "inspect", input });
    expect(result).toMatchObject({ status: "failed", value: { conversation: [{ sequence: 50 }, { sequence: 51 }] } });
    expect(result.value).toMatchObject({trace:{partial:true,turns:1,steps:1,events:[{sequence:51,type:"process.activity",status:"completed"}]}});
    expect(get).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
    expect(getForTask).toHaveBeenCalledExactlyOnceWith("attempt");
    const selection = {from_revision:2, to_revision:3};
    const comparison = {...selection, changes:[{kind:"caption", source_id:"shot", shot_id:"shot", before:"A", after:"B"}]};
    get.mockResolvedValueOnce({task_session_id:task, revision:7, creation_text_comparison:comparison, conversation:["private"]});
    const preview = await host.execute({command:"inspect", input:{schema_version:1,task_session_id:task,creation_text_comparison:selection}});
    expect(preview).toEqual({status:"ready",value:{schema_version:1,task_session_id:task,revision:7,creation_text_comparison:comparison}});
    const rows = ["Model request started","Model response received","Action started","Action completed"].map((label,i)=>({
      task_session_id:task, sequence:i+1, event_id:"task_session_event_"+String(i+1).padStart(26,"0"), timestamp:"2026-12-01T00:00:00Z",
      creation:{stage:"brief",document_revision:0,...(i<2?{request_event_id:"req1"}:{action_event_id:"call1"})},
      payload:{type:"creation.stage",status:i%2?"completed":"running",label,
        summary:i<2?{operation:"model",facts:[]}:{operation:"command",tool:"assets.query",facts:[]}}
    }));
    const user = {task_session_id:task,sequence:0,event_id:"task_session_event_"+"z".repeat(26),timestamp:"2026-12-01T00:00:00Z",payload:{type:"user.message",message:"private prompt"}};
    const request = (i:number, value:number) => ({...rows[i],creation:{stage:"brief",document_revision:0,request_event_id:"req"+(i+1)},payload:{...rows[0]!.payload,
      summary:{operation:"model",facts:[{kind:"input_tokens",value}],context_budget:{source:"declared",input_budget_tokens:2000}}}});
    get.mockResolvedValueOnce({task_session_id:task,phase:"running",agent_attempt_ids:[],runs:[],
      conversation:[user,request(0,1600),rows[1],request(2,800)]});
    const usage=await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    expect(usage.value).toMatchObject({trace:{estimated_input_tokens:2400,measured_requests:2,
      context:{input_tokens:800,input_budget_tokens:2000,utilization_percent:40}}});
    const blocked = {type:"assistant.failure",stage:"conversation",code:"CONFIG_INVALID",
      reason:"provider_target_dns_rejected",retryable:false};
    get.mockResolvedValueOnce({task_session_id:task,phase:"conversing",agent_attempt_ids:[],runs:[],
      conversation:[user,{...rows[0],payload:blocked}]});
    const paused = await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    expect(paused.value).toMatchObject({conversation:[{sequence:0},{payload:blocked}],
      trace:{events:[{type:"assistant.failure",code:"CONFIG_INVALID",retryable:false}]}});
    const exhausted = projectCreationConversationEvent(creationJournalEventSchema.parse({
      schema_version:2, task_session_id:task, event_id:"original:1", sequence:1, timestamp:user.timestamp,
      document_revision:12, stage:"brief", payload:{type:"control.notice",text:"Creation capability unavailable: recovery_exhausted"},
    }));
    get.mockResolvedValueOnce({task_session_id:task,phase:"conversing",agent_attempt_ids:[],runs:[],conversation:[user,exhausted]});
    const recovery = await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    const notice = {type:"system.notice",notice:"creation_no_progress",code:"recovery_exhausted"};
    expect(recovery.value).toMatchObject({conversation:[{sequence:0},{payload:notice}],trace:{events:[notice]}});
    const timing={kind:"tool",elapsed_ms:45000,execution_ms:8000,other_ms:37000};
    const workspaceFailure={...rows[0],creation:{event_id:"original:1",stage:"brief",document_revision:14,timing},
      payload:{type:"creation.stage",status:"failed",label:"Action failed",review:false,
      summary:{operation:"command",tool:"workspace.read",facts:[]},workspace_failure:"workspace_time_binding_mismatch"}};
    get.mockResolvedValueOnce({task_session_id:task,phase:"conversing",agent_attempt_ids:[],runs:[],conversation:[user,workspaceFailure]});
    const workspace=await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    expect(workspace.value).toMatchObject({conversation:[{sequence:0},{creation:{timing},payload:{workspace_failure:"workspace_time_binding_mismatch"}}],
      trace:{events:[{status:"failed",workspace_failure:"workspace_time_binding_mismatch",timing}]}});
    const interruption={schema_version:1,reason:"execution_lease_lost",model_id:"text-1",lease_reason:"keepalive",
      heartbeat_gap_ms:3000,request_status:"not_dispatched"};
    const interrupted=projectCreationConversationEvent(creationJournalEventSchema.parse({
      schema_version:2,task_session_id:task,event_id:"original:1",sequence:1,timestamp:user.timestamp,document_revision:14,stage:"brief",
      payload:{type:"continuation.yield",continuation_id:"run",reason:"execution_lease_lost",interruption},
    }));
    get.mockResolvedValueOnce({task_session_id:task,phase:"conversing",agent_attempt_ids:[],runs:[],conversation:[user,interrupted]});
    const localPause=await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    expect(localPause.value).toMatchObject({conversation:[{sequence:0},{payload:{interruption}}],
      trace:{model_requests:0,events:[{stage:"brief",document_revision:14,label:"Creation interrupted",status:"yielded",interruption}]}});
    const rate_limit={schema_version:1,http_status:429,reason:"tokens",attempt:3,outcome:"paused",
      model_id:"provider/text-model",request_id_hash:"0123456789ab",retry_after_ms:12000,retry_at:"2026-12-01T00:00:12Z"};
    const limited=projectCreationConversationEvent(creationJournalEventSchema.parse({
      schema_version:2, task_session_id:task, event_id:"original:2", sequence:2, timestamp:user.timestamp,
      document_revision:0,stage:"brief",payload:{type:"model.failure",request_event_id:"req1",continuation_id:"run",
        message:"Model request failed: RATE_LIMITED",provider_phase:"submit",rate_limit},
    }));
    get.mockResolvedValueOnce({task_session_id:task,phase:"conversing",agent_attempt_ids:[],runs:[],conversation:[user,rows[0],limited]});
    const throttled=await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    const failureReceipt={type:"assistant.failure",code:"PROVIDER_RATE_LIMITED",rate_limit};
    expect(throttled.value).toMatchObject({conversation:[{sequence:0},{sequence:1},{payload:failureReceipt}],
      trace:{model_requests:1,events:[{sequence:1},{request_event_id:"req1",request_number:1,...failureReceipt}]}});
    const compactionLimit={...rate_limit,attempt:1};
    const compaction=projectCreationConversationEvent(creationJournalEventSchema.parse({
      schema_version:2,task_session_id:task,event_id:"original:3",sequence:3,timestamp:user.timestamp,document_revision:0,stage:"brief",
      payload:{type:"context.compaction.failure",request_event_id:"context:2",continuation_id:"run",unknown:false,
        reason:"request_failed",provider_code:"RATE_LIMITED",provider_phase:"submit",rate_limit:compactionLimit},
    }));
    get.mockResolvedValueOnce({task_session_id:task,phase:"conversing",agent_attempt_ids:[],runs:[],conversation:[user,compaction]});
    const compacted=await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    const compactReceipt={type:"creation.stage",label:"Context compaction failed",summary:{operation:"compaction"},rate_limit:compactionLimit};
    expect(compacted.value).toMatchObject({conversation:[{sequence:0},{payload:compactReceipt}],
      trace:{model_requests:0,events:[{request_event_id:"context:2",...compactReceipt}]}});
    for(const count of [3,4]){
      get.mockResolvedValueOnce({task_session_id:task,phase:"running", agent_attempt_ids:[],runs:[],conversation:[user,...rows.slice(0,count)]});
      const snapshot = await host.execute({command:"inspect", input:{schema_version:1,task_session_id:task}});
      expect(snapshot.value).toMatchObject({trace:{turns:1,tools:1,model_requests:1,steps:2,events:expect.arrayContaining([
        expect.objectContaining({request_number:1,request_event_id:"req1",status:"completed"}),
        expect.objectContaining({sequence:count,action_event_id:"call1",status:count===3?"running":"completed",summary:{operation:"command",tool:"assets.query",facts:[]}}),
      ])}});
      expect(JSON.stringify((snapshot.value as {trace:unknown}).trace)).not.toContain("private prompt");
    }
    const failure = { ...rows[3],payload:{type:"creation.stage",label:"Action failed",status:"failed",review:false,
      summary:{operation:"command",tool:"asset.read",raw_input:"private arguments",result:"private output",
        facts:[{kind:"items",value:3},{kind:"error",value:"scope_denied"}]}}};
    get.mockResolvedValueOnce({task_session_id:task,phase:"running",agent_attempt_ids:[],runs:[],conversation:[user,failure]});
    const inspected = await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    expect(inspected.value).toMatchObject({trace:{events:[{action_event_id:"call1",document_revision:0,status:"failed",
      summary:{operation:"command",tool:"asset.read",facts:[{kind:"items",value:3},{kind:"error",value:"scope_denied"}]}}]}});
    expect(JSON.stringify((inspected.value as {trace:unknown}).trace)).not.toContain("private");
    const team = ["queued","running","succeeded"].map((status,i)=>({
      ...rows[2],sequence:4+i,event_id:"task_session_event_"+String(i+4).padStart(26,"0"),
      payload:{type:"creation.stage",label:"Collaboration progress",review:false,status:i<2?"running":"completed",
        collaboration:{role:"director",round:1,status,task:"private task",tools:i===0?[]:["work.read"],
          ...(i===2 && {advice:"private advice",sources:["private evidence"]})}},
    }));
    get.mockResolvedValueOnce({task_session_id:task,phase:"running",agent_attempt_ids:[],runs:[],
      conversation:[user,...rows.slice(0,2),{...rows[2],payload:{...rows[2]!.payload,
        summary:{operation:"command",tool:"creation.review.delegate",facts:[]}}},...team]});
    const review=await host.execute({command:"inspect",input:{schema_version:1,task_session_id:task}});
    expect(review.value).toMatchObject({conversation:expect.arrayContaining([team[2]]),
      trace:{tools:1,child_tools:1,model_requests:2,child_model_requests:1,
        collaborations:[{action_event_id:"call1",reports:[{role:"director",round:1,status:"succeeded"}]}]}});
    expect(JSON.stringify((review.value as {trace:unknown}).trace)).not.toContain("private");
    expect(settle).not.toHaveBeenCalled();
  } finally {
    await host?.close();
    await rm(home, { recursive: true, force: true });
  }
});

it("projects only the requested run's cloud jobs and recovers a single download independently", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-cloud-"));
  const session = "task_session_" + "a".repeat(26);
  const task_id = "task_" + "b".repeat(26);
  const other = "task_" + "c".repeat(26);
  const key = "d".repeat(64);
  const cloud = {cloud_task_key:key, cloud_task_id:"job-123", provider_id:"aliyun-token-plan",
    model_id:"happywan", capability:"video", status:"download_failed", can_recover:true};
  const artifact = {schema_version:1,task_id,kind:"video",id:"art_"+"e".repeat(26),digest:"f".repeat(64)};
  const result = {task_id,cloud_task_key:key,artifact};
  const input = {schema_version:1 as const,task_id};
  get.mockResolvedValue({ task_session_id:session, phase:"conversing", last_outcome:"failed",conversation:[],
    runs:[{task_id,selected:false,status:"failed"},{task_id:other,selected:true,status:"failed"}] });
  originalAdmission.mockResolvedValue({task_session_id:session});
  listCloud.mockImplementation(async id => id === task_id ? [cloud] : []);
  recover.mockResolvedValue(result);
  let host: Awaited<ReturnType<typeof createStandaloneCreationHost>> | undefined;
  try {
    host=await createStandaloneCreationHost({
      schema_version:1,onePixRoot:join(home,".onepix"),repositoryRoot:resolve("."),
      resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard"),
      documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development",
    });
    const work_status={task_id,receipts:[{cloud_task_key:key,state:"retrievable"}]};
    expect(await host.execute({command:"status",input})).toMatchObject({value:{task_id,cloud_tasks:[cloud],work_status}});
    expect(await host.execute({command:"inspect",input})).toMatchObject({value:{progress:{task_id,cloud_tasks:[cloud],work_status}}});
    get.mockResolvedValueOnce({task_session_id:session,phase:"running",creation:{recoverable_status:{code:"execution_result_unknown"}},runs:[{task_id,status:"failed"}]});
    listCloud.mockResolvedValueOnce([{...cloud,status:"accepted",next_action:"refresh_cloud_status"}]);
    expect(await host.execute({command:"status",input})).toMatchObject({status:"unknown",value:{
      task_id,next_action:"refresh_cloud_status",retry_generation:false,lookup:{task_id,cloud_task_key:key,refresh:true},
    }});
    get.mockResolvedValueOnce({task_session_id:session,phase:"running",creation_local_edit_available:true,
      creation:{recoverable_status:{code:"execution_result_unknown"}},runs:[{task_id,status:"failed"}]});
    listCloud.mockResolvedValueOnce([]);
    expect(await host.execute({command:"status",input})).toMatchObject({status:"unknown",value:{
      next_action:"reconcile",retry_generation:false,creation_local_edit_available:true,cloud_receipt:"unavailable",
    }});
    const selected = await host.execute({command:"status",input:{schema_version:1,task_session_id:session}});
    expect(listCloud).toHaveBeenLastCalledWith(other,expect.any(AbortSignal));
    expect(JSON.stringify(selected)).not.toContain("job-123");
    expect(await host.execute({command:"cloud-tasks",input})).toEqual({status:"ready",value:{task_id,cloud_tasks:[cloud]}});
    expect(recover).not.toHaveBeenCalled();
    expect(await host.execute({command:"recover-download",input:{...input,cloud_task_key:key}})).toEqual({status:"ready",value:result});
    expect(recover).toHaveBeenCalledExactlyOnceWith({task_id,cloud_task_key:key},expect.any(AbortSignal));
    const accepted = {...cloud,status:"accepted",remote_status:"running",next_action:"wait",retry_generation:false};
    recover.mockResolvedValueOnce({task_id,cloud_task_key:key,cloud_task:accepted});
    expect(await host.execute({command:"cloud-tasks",input:{...input,refresh:true,cloud_task_key:key}})).toMatchObject({value:{cloud_tasks:[accepted]}});
    expect(recover).toHaveBeenLastCalledWith({task_id,cloud_task_key:key,refresh_only:true}, expect.any(AbortSignal));
    expect(settle).not.toHaveBeenCalled();
    recover.mockResolvedValueOnce({...result,cloud_task_key:"a".repeat(64)});
    await expect(host.execute({command:"recover-download",input:{...input,cloud_task_key:key}})).rejects.toThrow();
    const oldJob = {...input,cloud_task_id:"legacy-job"};
    expect(await host.execute({command:"recover-download",input:oldJob})).toEqual({status:"ready",value:result});
    expect(recover).toHaveBeenLastCalledWith({task_id,cloud_task_id:"legacy-job"},expect.any(AbortSignal));
    recover.mockResolvedValueOnce({...result,task_id:other,artifact:{...artifact,task_id:other}});
    await expect(host.execute({command:"recover-download",input:oldJob})).rejects.toThrow();
    expect(settle).not.toHaveBeenCalled();
    listCloud.mockResolvedValueOnce([{...cloud,status:"downloaded",can_recover:false,artifact:{...artifact,task_id:other}}]);
    await expect(host.execute({command:"cloud-tasks",input})).rejects.toThrow();
    listCloud.mockRejectedValueOnce(Error("private cloud diagnostic"));
    const unavailable = await host.execute({command:"status",input});
    expect(unavailable).toMatchObject({value:{task_id,cloud_tasks_unavailable:true}});
    expect(JSON.stringify(unavailable)).not.toContain("private cloud diagnostic");
  } finally {
    await host?.close();
    await rm(home,{recursive:true,force:true});
  }
});

it("closes an assembled host when cancellation arrives while loading retained Agent sessions", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-startup-cancel-"));
  const controller = new AbortController();
  const reason = Error("startup_cancelled");
  initialize.mockImplementationOnce(async () => { controller.abort(reason); });
  close.mockClear();
  try {
    await expect(createStandaloneCreationHost({
      schema_version: 1, onePixRoot: join(home, ".onepix"), repositoryRoot: resolve("."),
      resourcesRoot: resolve("resources"), nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard"),
      documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"), executionMode: "development",
    }, { startupSignal: controller.signal })).rejects.toBe(reason);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("recovers only the exact abandoned local compose and leaves a running owner and completed result alone", async()=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),"onepix-compose-resume-"));
  const task_session_id="task_session_"+"c".repeat(26),task_id="task_"+"d".repeat(26),operation_id="task_session_operation_"+"b".repeat(26);
  const input={schema_version:1 as const,task_id,task_session_id};
  const admission={task_id,task_session_id,operation_id:"compose",source:{kind:"stage"},request:{pipeline_id:"creation.compose"}};
  const getRun=()=>({task_id,pipeline_id:"creation.compose",origin:{kind:"creation",task_session_id,operation_id:"compose"},
    status:resume.mock.calls.length?"completed":"running"});
  loadRun.mockImplementation(async()=>getRun());
  originalAdmission.mockResolvedValue(admission);
  getAdmission.mockResolvedValue(admission);
  visit.mockImplementation(async(_,callback)=>{
    callback({payload:{type:"control.notice",text:"Creation intent grant: "+operation_id+" "+"b".repeat(64)}});
    callback({payload:{type:"action.intent",operation_id:"compose"}});
  });
  loadCheckpoint.mockResolvedValue({task_id,pipeline_id:"creation.compose",completed_stage:"setup_environment",next_stage:"post_production"});
  listCloud.mockResolvedValue([]);
  get.mockImplementation(async()=>({task_session_id,phase:"running",conversation:[],runs:[{...getRun(),selected:true,artifact_available:true}]}));
  const host=await createStandaloneCreationHost({schema_version:1,onePixRoot:join(home,".onepix"),repositoryRoot:resolve("."),
    resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard"),
    documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development"});
  try {
    withTask.mockRejectedValue(Object.assign(Error(),{code:"EXECUTION_BUSY"}));
    expect(await host.execute({command:"resume",input})).toMatchObject({value:{progress:{next_action:"wait"}}});
    expect(resume).not.toHaveBeenCalled();
    withTask.mockResolvedValue("free");
    expect(await host.execute({command:"status",input:{schema_version:1,task_session_id,operation_id}}))
      .toMatchObject({value:{task_id,operation_id,dispatch_state:"accepted",next_action:"resume",recovery_scope:"local_composition"}});
    for(let i=0;i<2;i++)expect(await host.execute({command:"resume",input})).toMatchObject({status:"completed",value:{progress:{next_action:"export"}}});
    expect(resume).toHaveBeenCalledExactlyOnceWith(task_id,task_session_id);
  } finally {await host.close();await rm(home,{recursive:true,force:true});}
});

it("uses the desktop task archive service for CLI search, archive and restore without replaying production", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-archive-"));
  let host: Awaited<ReturnType<typeof createStandaloneCreationHost>> | undefined;
  try {
    host = await createStandaloneCreationHost({
      schema_version: 1, onePixRoot: join(home, ".onepix"), repositoryRoot: resolve("."),
      resourcesRoot: resolve("resources"), nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard"),
      documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"), executionMode: "development",
    });
    const invoke = async (name: "tasks" | "update" | "inspect", input: object, expected = 0) => {
      let output = "";
      const exit = await runAgentCli([name, "input.json"], {
        readText: async () => JSON.stringify(input),
        stdout: chunk => { output += chunk; }, stderr: () => {},
      }, host);
      expect(exit, output).toBe(expected);
      return JSON.parse(output);
    };
    const base = { schema_version: 1, task_session_id: "task_session_" + "a".repeat(26) };
    const project_id = "project_" + "c".repeat(26);
    const detail = { ...base, project_id, last_outcome: "failed", phase: "idle", conversation: [{ message: "private" }] };
    const archive = { ...base, archived: true, expected_revision: 2, idempotency_key: "task_session_operation_" + "b".repeat(26) };
    const restore = { ...base, archived: false, expected_revision: 3, idempotency_key: "task_session_operation_" + "d".repeat(26) };
    const archived_at = "2026-12-01T00:00:00Z";
    const query = { schema_version: 1, archived: true, project_id, search: "木木" };
    const page = { schema_version: 1, items: [{ ...base, project_id, display_title: "木木", revision: 3, archived_at }] };
    const initialReads = [get.mock.calls.length, settle.mock.calls.length, getForTask.mock.calls.length];
    update.mockResolvedValueOnce({ ...detail, revision: 3, archived_at }).mockResolvedValueOnce({ ...detail, revision: 4 });
    list.mockResolvedValueOnce(page);

    expect(await invoke("update", archive)).toEqual({ schema_version: 1, command: "update", status: "ready",
      value: { ...base, archived: true, archived_at, revision: 3 } });
    expect(update).toHaveBeenLastCalledWith(archive, expect.any(AbortSignal));
    expect(await invoke("tasks", query)).toEqual({ schema_version: 1, command: "tasks", status: "ready", value: page });
    expect(list).toHaveBeenLastCalledWith(query, expect.any(AbortSignal));
    expect(await invoke("update", restore)).toEqual({ schema_version: 1, command: "update", status: "ready",
      value: { ...base, archived: false, revision: 4 } });
    expect(update).toHaveBeenLastCalledWith(restore, expect.any(AbortSignal));
    update.mockResolvedValueOnce({ ...detail, revision: 4 });
    expect(await invoke("update", archive, 3)).toMatchObject({ status: "conflict", error: "REVISION_CONFLICT" });
    update.mockRejectedValueOnce(Object.assign(Error("private"), { code: "REVISION_CONFLICT" }));
    expect(await invoke("update", archive, 3)).toEqual({
      schema_version: 1, command: "update", status: "conflict", error: "REVISION_CONFLICT",
    });
    update.mockRejectedValueOnce(Object.assign(Error("unfinished task"), { code: "EXECUTION_BUSY" }));
    expect(await invoke("update", archive, 3)).toEqual({
      schema_version: 1, command: "update", status: "conflict", error: "EXECUTION_BUSY",
    });
    expect([get.mock.calls.length, settle.mock.calls.length, getForTask.mock.calls.length]).toEqual(initialReads);
    const lookup = { ...base, history: { mode: "search", scope: "project", query: "窗台", include_archived: true } };
    const history = { items: [{ task_session_id: "task_session_" + "b".repeat(26), sequence: 1, sha256: "a".repeat(64),
      archived: true, role: "user", turn: 1, display_title: "第一集", excerpt: "窗台" }] };
    get.mockResolvedValueOnce({ ...detail, revision: 4, history });
    expect(await invoke("inspect", lookup)).toEqual({ schema_version: 1, command: "inspect", status: "ready",
      value: { ...base, revision: 4, history } });
    expect(get).toHaveBeenLastCalledWith(lookup, expect.any(AbortSignal));
    expect([settle.mock.calls.length, getForTask.mock.calls.length]).toEqual(initialReads.slice(1));
  } finally {
    await host?.close();
    await rm(home, { recursive: true, force: true });
  }
});
