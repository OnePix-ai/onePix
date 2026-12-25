import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import type { TaskSessionGetRequestV1 } from "@onepix/contracts";
import { createStandaloneCreationHost } from "../src/standalone.js";

const { settle, get, getForTask, initialize, close, listCloud, recover, originalAdmission } = vi.hoisted(() => ({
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
    taskSessionService: { initialize: vi.fn(), get },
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
    const rows = ["Model request started","Model response received","Action started","Action completed"].map((label,i)=>({
      task_session_id:task, sequence:i+1, event_id:"task_session_event_"+String(i+1).padStart(26,"0"), timestamp:"2026-12-01T00:00:00Z",
      creation:{stage:"brief",document_revision:0,...(i<2?{request_event_id:"req1"}:{action_event_id:"call1"})},
      payload:{type:"creation.stage",status:i%2?"completed":"running",label,
        summary:i<2?{operation:"model",facts:[]}:{operation:"command",tool:"assets.query",facts:[]}}
    }));
    const user = {task_session_id:task,sequence:0,event_id:"task_session_event_"+"z".repeat(26),timestamp:"2026-12-01T00:00:00Z",payload:{type:"user.message",message:"private prompt"}};
    for(const count of [3,4]){
      get.mockResolvedValueOnce({task_session_id:task,phase:"running", agent_attempt_ids:[],runs:[],conversation:[user,...rows.slice(0,count)]});
      const snapshot = await host.execute({command:"inspect", input:{schema_version:1,task_session_id:task}});
      expect(snapshot.value).toMatchObject({trace:{turns:1,tools:1,model_requests:1,steps:2,events:expect.arrayContaining([
        expect.objectContaining({request_number:1,request_event_id:"req1",status:"completed"}),
        expect.objectContaining({sequence:count,action_event_id:"call1",status:count===3?"running":"completed",summary:{operation:"command",tool:"assets.query",facts:[]}}),
      ])}});
      expect(JSON.stringify((snapshot.value as {trace:unknown}).trace)).not.toContain("private prompt");
    }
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
    expect(await host.execute({command:"status",input})).toMatchObject({value:{task_id,cloud_tasks:[cloud]}});
    expect(await host.execute({command:"inspect",input})).toMatchObject({value:{progress:{task_id,cloud_tasks:[cloud]}}});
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
