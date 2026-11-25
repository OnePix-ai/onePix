import {createOnePixAgentsModelProvider} from "@onepix/agent-runtime";
import type {
  AudioTranscriptionPort,
  ProviderRegistryLease,
  TextGenerationPort,
  WorkflowExecutionPort,
} from "@onepix/model-ports";
import {selectImageGenerationSize} from "@onepix/model-ports";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  FsTaskResourceUsageStore,
  type TaskResourceUsageStore,
} from "@onepix/persistence";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AgentTaskResourceUsageRecorder,
  TaskResourceUsageRecorder,
  createTaskResourceUsageProviderHost,
} from "../src/utility/task-resource-usage.js";

const TASK_ID = "task_resource_usage_runtime";
const REQUEST_A = `task_usage_request_${"a".repeat(64)}`;
const REQUEST_B = `task_usage_request_${"b".repeat(64)}`;
const REQUEST_C = `task_usage_request_${"c".repeat(64)}`;
const INTERVAL_A = `task_usage_interval_${"d".repeat(64)}`;
const INTERVAL_B = `task_usage_interval_${"e".repeat(64)}`;
const OBSERVATION_A = `task_usage_observation_${"1".repeat(64)}`;
const OBSERVATION_B = `task_usage_observation_${"2".repeat(64)}`;
const OBSERVATION_C = `task_usage_observation_${"3".repeat(64)}`;
const OBSERVATION_D = `task_usage_observation_${"4".repeat(64)}`;
const pipelineUsageFailure = {
  error: { code: "WORKFLOW_FAILED", message: "Pipeline failed", retryable: false },
  schema_version: 1,
  sequence: 1,
  timestamp: "2026-08-12T09:00:00.000Z",
  type: "pipeline.failed",
} as const;

function pipelineUsageStart(type: "pipeline.started" | "pipeline.resumed") {
  return { pipeline_id: "short-drama", pipeline_version: "1.0.0", schema_version: 1, sequence: 0, timestamp: pipelineUsageFailure.timestamp, type } as const;
}

describe("TaskResourceUsageRecorder", () => {
  let tasksRoot = "";
  let monotonic = 0;
  let recorder: TaskResourceUsageRecorder;

  beforeEach(async () => {
    tasksRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-usage-runtime-")));
    await mkdir(tasksRoot, { recursive: true });
    monotonic = 0;
    recorder = new TaskResourceUsageRecorder({
      clock: { now: () => monotonic },
      epoch_id: `task_usage_epoch_${"f".repeat(26)}`,
      store: new FsTaskResourceUsageStore(tasksRoot),
    });
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("keeps the observed model with a settled request without using it for replay identity", async () => {
    await recorder.startGeneration({ idempotency_key: OBSERVATION_A, request_key: REQUEST_A, task_id: TASK_ID, token_applicable: false });
    const response = { idempotency_key: OBSERVATION_B, request_key: REQUEST_A, task_id: TASK_ID };
    await recorder.validateGeneration({ ...response, reported_model_id: "studio/revision-2" });
    await recorder.validateGeneration(response);
    const record = JSON.parse(await readFile(join(tasksRoot, TASK_ID, "resource-usage.json"), "utf8"));
    expect(record.requests).toContainEqual(expect.objectContaining({ request_key: REQUEST_A, validated: true, reported_model_id: "studio/revision-2" }));
    expect((await recorder.load(TASK_ID))?.generation_requests).toBe(1);
  });

  it("aggregates complete, partial, and not-applicable token reporting", async () => {
    await recorder.startGeneration({
      idempotency_key: OBSERVATION_A,
      request_key: REQUEST_A,
      task_id: TASK_ID,
      token_applicable: true,
    });
    expect(await recorder.load(TASK_ID)).toMatchObject({
      input_tokens: null,
      output_tokens: null,
      token_reporting: "partial",
    });
    monotonic = 10;
    await recorder.validateGeneration({
      idempotency_key: OBSERVATION_B,
      request_key: REQUEST_A,
      task_id: TASK_ID,
      usage: { input_tokens: 11, output_tokens: 5 },
    });
    expect(await recorder.load(TASK_ID)).toMatchObject({
      input_tokens: 11,
      output_tokens: 5,
      token_reporting: "complete",
    });

    monotonic = 20;
    await recorder.startGeneration({
      idempotency_key: OBSERVATION_C,
      request_key: REQUEST_B,
      task_id: TASK_ID,
      token_applicable: true,
    });
    monotonic = 30;
    await recorder.validateGeneration({
      idempotency_key: OBSERVATION_D,
      request_key: REQUEST_B,
      task_id: TASK_ID,
    });
    expect(await recorder.load(TASK_ID)).toMatchObject({
      input_tokens: 11,
      output_tokens: 5,
      token_reporting: "partial",
    });

    const otherTask = "task_resource_usage_media";
    await recorder.startGeneration({
      idempotency_key: `task_usage_observation_${"5".repeat(64)}`,
      request_key: REQUEST_C,
      task_id: otherTask,
      token_applicable: false,
    });
    monotonic = 40;
    await recorder.validateGeneration({
      idempotency_key: `task_usage_observation_${"6".repeat(64)}`,
      request_key: REQUEST_C,
      task_id: otherTask,
    });
    expect(await recorder.load(otherTask)).toMatchObject({
      input_tokens: null,
      output_tokens: null,
      token_reporting: "not_applicable",
    });
  });

  it("uses the first logical request and first validated response for latency", async () => {
    monotonic = 100;
    await recorder.startGeneration({
      idempotency_key: OBSERVATION_A,
      request_key: REQUEST_A,
      task_id: TASK_ID,
      token_applicable: false,
    });
    monotonic = 120;
    await recorder.startGeneration({
      idempotency_key: OBSERVATION_B,
      request_key: REQUEST_B,
      task_id: TASK_ID,
      token_applicable: false,
    });
    monotonic = 145;
    await recorder.validateGeneration({
      idempotency_key: OBSERVATION_C,
      request_key: REQUEST_B,
      task_id: TASK_ID,
    });
    monotonic = 200;
    await recorder.validateGeneration({
      idempotency_key: OBSERVATION_D,
      request_key: REQUEST_A,
      task_id: TASK_ID,
    });

    expect(await recorder.load(TASK_ID)).toMatchObject({
      first_response_ms: 45,
      generation_requests: 2,
    });
  });

  it("sums monotonic active intervals and excludes long user and approval waits", async () => {
    monotonic = 10;
    await recorder.startActive({
      idempotency_key: OBSERVATION_A,
      interval_key: INTERVAL_A,
      task_id: TASK_ID,
    });
    monotonic = 40;
    await recorder.pauseActive({
      idempotency_key: OBSERVATION_B,
      task_id: TASK_ID,
    });
    monotonic = 1_000_040;
    await recorder.startActive({
      idempotency_key: OBSERVATION_C,
      interval_key: INTERVAL_B,
      task_id: TASK_ID,
    });
    monotonic = 1_000_060;
    await recorder.pauseActive({
      idempotency_key: OBSERVATION_D,
      task_id: TASK_ID,
    });

    expect(await recorder.load(TASK_ID)).toMatchObject({
      active_execution_ms: 50,
    });
  });

  it("treats a terminal event before any active interval as a bounded no-op", async () => {
    monotonic = 20;
    await expect(recorder.observePipelineEvent(TASK_ID, {
      error: { code: "WORKFLOW_FAILED", message: "Pipeline failed", retryable: false },
      schema_version: 1,
      sequence: 0,
      timestamp: "2026-08-12T09:00:00.000Z",
      type: "pipeline.failed",
    })).resolves.toBeUndefined();

    expect(await recorder.load(TASK_ID)).toMatchObject({
      active_execution_ms: 0,
    });
  });

  it("preserves the active interval when another execution's start and terminal delivery fail", async () => {
    const original = { id: "original", resume: false };
    const duplicate = { id: "duplicate", resume: false };
    const start = pipelineUsageStart("pipeline.started");
    monotonic = 10;
    await recorder.observePipelineEvent(TASK_ID, start, original);
    monotonic = 20;
    await expect(recorder.observePipelineEvent(TASK_ID, start, duplicate)).rejects.toThrow();
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageFailure, duplicate);
    expect(await recorder.load(TASK_ID)).toMatchObject({ active_execution_ms: 0 });

    monotonic = 45;
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageFailure, original);
    expect(await recorder.load(TASK_ID)).toMatchObject({ active_execution_ms: 35 });
  });

  it("starts a verified same-epoch resume without charging an orphan interval or letting its late terminal stop the resume", async () => {
    const original = { id: "original", resume: false };
    const resumed = { id: "resumed", resume: true };
    monotonic = 10;
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageStart("pipeline.started"), original);

    monotonic = 10_000;
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageStart("pipeline.resumed"), resumed);
    monotonic = 10_005;
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageFailure, original);
    monotonic = 10_025;
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageFailure, resumed);
    expect(await recorder.load(TASK_ID)).toMatchObject({ active_execution_ms: 25 });
  });

  it("charges separate intervals when verified resumes repeat pipeline sequence zero", async () => {
    const first = { id: "first-resume", resume: true };
    const second = { id: "second-resume", resume: true };
    const start = pipelineUsageStart("pipeline.resumed");
    monotonic = 10;
    await recorder.observePipelineEvent(TASK_ID, start, first);
    monotonic = 25;
    await recorder.pauseInterruptedExecution(TASK_ID, first);
    await recorder.pauseInterruptedExecution(TASK_ID, first);

    monotonic = 10_000;
    await recorder.observePipelineEvent(TASK_ID, start, second);
    monotonic = 10_020;
    await recorder.observePipelineEvent(TASK_ID, pipelineUsageFailure, second);
    expect(await recorder.load(TASK_ID)).toMatchObject({ active_execution_ms: 35 });
  });

  it("projects cache rate only from explicit eligible hit or miss observations", async () => {
    await recorder.observeCache({
      eligible: false,
      idempotency_key: OBSERVATION_A,
      task_id: TASK_ID,
    });
    expect(await recorder.load(TASK_ID)).toMatchObject({
      cache_eligible_lookups: null,
      cache_hits: null,
    });
    await recorder.observeCache({
      eligible: true,
      hit: true,
      idempotency_key: OBSERVATION_B,
      task_id: TASK_ID,
    });
    await recorder.observeCache({
      eligible: true,
      hit: false,
      idempotency_key: OBSERVATION_C,
      task_id: TASK_ID,
    });
    expect(await recorder.load(TASK_ID)).toMatchObject({
      cache_eligible_lookups: 2,
      cache_hits: 1,
    });
  });

  it("counts one wrapped logical request while excluding transport retries and workflow polling", async () => {
    let transportAttempts = 0;
    let workflowPolls = 0;
    const text: TextGenerationPort = {
      async generate(request) {
        transportAttempts += 3;
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          diagnostics: [],
          response: "ok",
          response_format: request.response_format,
          usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
        } as never;
      },
    };
    const workflow: WorkflowExecutionPort = {
      async cancel() {},
      async collect(request) {
        workflowPolls += 1;
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          artifacts: [],
          diagnostics: [],
          external_task_ref: request.external_task_ref,
          task_id: request.task_id,
        };
      },
      async submit() {
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          external_task_ref: "external-task",
          schema_version: 1,
          submitted_at: "2026-08-12T09:00:00.000Z",
        };
      },
    };
    let imageReleased=false;
    const directVideo={output_sizes:[{width:1280,height:720}],max_reference_images:10,native_audio:true};
    const imageConfiguration={schema_version:1 as const,id:"original.image",version:"1",dimensions:{kind:"range" as const,multiple:16,min_edge:16,max_edge:3840,min_pixels:655360,max_pixels:8294400,max_aspect_ratio:3}};
    const accounted:unknown[]=[];
    const lease = {
      catalog: [],
      defaults: {},
      release() {imageReleased=true;},
      retain(){return this;},
      directVideo(selection:{model_id:string}){if(imageReleased||selection.model_id!=="fixture-model")throw Error("original_video_selection_unavailable");return directVideo;},
      imageConfiguration(selection:{model_id:string}){if(imageReleased||selection.model_id!=="fixture-model")throw Error("original_image_selection_unavailable");return imageConfiguration;},
      resolveImage:()=>({generate:async(request:import("@onepix/model-ports").ImageGenerationRequest)=>({adapter:{id:"fixture",version:"1.0.0"},artifact:artifactRefSchema.parse({schema_version:1,task_id:request.task_id,id:`art_${"a".repeat(26)}`,kind:"image",digest:"a".repeat(64)}),diagnostics:[],width:request.width,height:request.height,mime_type:"image/png",task_id:request.task_id})}),
      resolveText: () => text,
      resolveWorkflow: () => workflow,
      snapshot: { profiles: [] },
      snapshot_id: "snapshot_fixture",
      workflow_catalog: [],
    } as unknown as ProviderRegistryLease;
    const host = createTaskResourceUsageProviderHost({
      accounting:{run:async(input,_signal,dispatch)=>{accounted.push(structuredClone(input));return dispatch();}},
      host: {
        retainAgentCurrent: () => lease,
        retainCurrent: () => lease,
        restore: async () => lease,
      },
      recorder,
    });
    const wrapped = host.retainCurrent();
    const selectedText = wrapped.resolveText({
      model_id: "fixture-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider",
    });
    await selectedText.generate({
      correlation_id: `correlation_${"a".repeat(26)}`,
      max_output_tokens: 16,
      prompt: "safe prompt",
      response_format: "text",
      selection: {
        model_id: "fixture-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "fixture-provider",
      },
      task_id: TASK_ID,
      temperature: 0,
    }, new AbortController().signal);
    const selectedWorkflow = wrapped.resolveWorkflow({
      model_id: "fixture-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider",
    }, "fixture-workflow");
    const submission = await selectedWorkflow.submit({
      artifacts: [],
      correlation_id: `correlation_${"b".repeat(26)}`,
      parameters: {},
      resources: [],
      selection: {
        model_id: "fixture-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "fixture-provider",
      },
      task_id: TASK_ID,
    }, new AbortController().signal);
    await selectedWorkflow.collect({
      correlation_id: `correlation_${"c".repeat(26)}`,
      external_task_ref: submission.external_task_ref,
      profile_id: "provider_profile_01j00000000000000000000000",
      task_id: TASK_ID,
    }, new AbortController().signal);
    await selectedWorkflow.collect({
      correlation_id: `correlation_${"d".repeat(26)}`,
      external_task_ref: submission.external_task_ref,
      profile_id: "provider_profile_01j00000000000000000000000",
      task_id: TASK_ID,
    }, new AbortController().signal);

    const imageSelection={model_id:"fixture-model",profile_id:"provider_profile_01j00000000000000000000000",provider_id:"fixture-provider"};
    const restoredVideo=(await host.restore(lease.snapshot,TASK_ID,"agent-interactive")).retain();
    expect(restoredVideo.directVideo?.(imageSelection)).toEqual(directVideo);
    expect(()=>restoredVideo.directVideo!({...imageSelection,model_id:"foreign"})).toThrow("original_video_selection_unavailable");
    const output={width:1080,height:1920};
    expect(wrapped.imageConfiguration!(imageSelection)).toEqual(imageConfiguration);
    expect(()=>wrapped.imageConfiguration!({...imageSelection,model_id:"foreign"})).toThrow("original_image_selection_unavailable");
    const imageRequest={...selectImageGenerationSize(output,wrapped.imageConfiguration!(imageSelection)),task_id:TASK_ID,correlation_id:`correlation_${"e".repeat(26)}`,selection:imageSelection,inputs:[],parameters:{},prompt:"Original portrait material"};
    await wrapped.resolveImage(imageSelection).generate(imageRequest,new AbortController().signal);
    expect(accounted.at(-1)).toMatchObject({capability:"image",snapshot:lease.snapshot,request:{width:1088,height:1920,dimension_constraints:imageConfiguration}});
    expect(output).toEqual({width:1080,height:1920});wrapped.release();expect(()=>wrapped.imageConfiguration!(imageSelection)).toThrow("original_image_selection_unavailable");
    expect(transportAttempts).toBe(3);
    expect(workflowPolls).toBe(2);
    expect(await recorder.load(TASK_ID)).toMatchObject({
      generation_requests: 3,
      input_tokens: 4,
      output_tokens: 2,
      token_reporting: "complete",
    });
  });

  it("records one non-token transcription request after strict result validation", async () => {
    const transcription: AudioTranscriptionPort = {
      async transcribe() {
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          diagnostics: [],
          transcript: "你好，onePix。",
        };
      },
    };
    const lease = {
      catalog: [],
      defaults: {},
      release() {},
      resolveTranscription: () => transcription,
      snapshot: { profiles: [] },
      snapshot_id: "snapshot_fixture",
      workflow_catalog: [],
    } as unknown as ProviderRegistryLease;
    const wrapped = createTaskResourceUsageProviderHost({
      accounting:{run:async(_input,_signal,dispatch)=>dispatch()},
      host: {
        retainAgentCurrent: () => lease,
        retainCurrent: () => lease,
        restore: async () => lease,
      },
      recorder,
    }).retainAgentCurrent();

    await wrapped.resolveTranscription({
      model_id: "qwen-audio-3.0-asr-flash",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "aliyun-token-plan",
    }).transcribe({
      audio: resourceRefSchema.parse({
        digest: "a".repeat(64),
        id: `res_${"0".repeat(24)}as`,
        schema_version: 1,
        task_id: TASK_ID,
      }),
      correlation_id: `correlation_${"t".repeat(26)}`,
      language_hints: ["zh"],
      selection: {
        model_id: "qwen-audio-3.0-asr-flash",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "aliyun-token-plan",
      },
      task_id: TASK_ID,
    }, new AbortController().signal);

    expect(await recorder.load(TASK_ID)).toMatchObject({
      generation_requests: 1,
      input_tokens: null,
      output_tokens: null,
      token_reporting: "not_applicable",
    });
  });

  it("marks unavailable prior-process planning measurements without inventing observations", async () => {
    const session=`agt_${"a".repeat(32)}`, digest="b".repeat(64), task=`task_${"c".repeat(26)}` as const;
    const store=new FsTaskResourceUsageStore(tasksRoot);
    const fresh=new AgentTaskResourceUsageRecorder({clock:{now:()=>monotonic},epoch_id:`task_usage_epoch_${"f".repeat(26)}`,store});
    await expect(fresh.bindBeforeStart(digest,task)).rejects.toThrow("agent_resource_usage_binding_missing");
    fresh.restoreAuthenticatedPlan(session,digest);
    await fresh.bindBeforeStart(digest,task);
    const before=await store.load(task);
    expect(before).toMatchObject({planning_measurements:"unavailable",first_response_ms:null,input_tokens:null,output_tokens:null,generation_requests:0});
    const restarted=new AgentTaskResourceUsageRecorder({clock:{now:()=>monotonic},epoch_id:`task_usage_epoch_${"e".repeat(26)}`,store});
    restarted.restoreAuthenticatedPlan(session,digest);
    await restarted.bindBeforeStart(digest,task);
    expect(await store.load(task)).toEqual(before);
    await recorder.startGeneration({task_id:task,idempotency_key:`task_usage_observation_${"1".repeat(64)}`,request_key:`task_usage_request_${"2".repeat(64)}`,token_applicable:true});
    await recorder.validateGeneration({task_id:task,idempotency_key:`task_usage_observation_${"3".repeat(64)}`,request_key:`task_usage_request_${"2".repeat(64)}`,usage:{input_tokens:7,output_tokens:3}});
    const measured=await new FsTaskResourceUsageStore(tasksRoot).load(task);
    expect(measured).toMatchObject({planning_measurements:"unavailable",input_tokens:7,output_tokens:3,generation_requests:1,token_reporting:"complete"});
    await restarted.bindBeforeStart(digest,task);
    expect(await store.load(task)).toEqual(measured);
    const active=new AgentTaskResourceUsageRecorder({clock:{now:()=>monotonic},epoch_id:`task_usage_epoch_${"d".repeat(26)}`,store});
    active.beginPlanning(session);
    expect(()=>active.restoreAuthenticatedPlan(session,digest)).toThrow("agent_resource_usage_session_unavailable");
  });

  it.each(["ordinary", "managed"] as const)("counts repeated Agent %s model invocations with the same prompt separately", async kind => {
    const session=`agt_${"b".repeat(32)}`,digest="c".repeat(64),task=`task_${"d".repeat(26)}`;
    const provisional=new AgentTaskResourceUsageRecorder({clock:{now:()=>monotonic},epoch_id:`task_usage_epoch_${"f".repeat(26)}`,store:new FsTaskResourceUsageStore(tasksRoot)});
    const response=()=>{monotonic+=10;return{adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response:{answer:"plan"},response_format:"json" as const,usage:{input_tokens:7,output_tokens:3,total_tokens:10}};};
    const raw={generate:async()=>response(),generateManaged:async()=>({...response(),managed_tool_trace:[]})};
    provisional.beginPlanning(session);
    const text=provisional.wrapText(session,raw),managed=provisional.wrapManagedText(session,raw);
    const provider=createOnePixAgentsModelProvider({max_output_tokens:64,model_id:"fixture-model",profile_id:"provider_profile_01j00000000000000000000000",provider_id:"fixture-provider",text_generation:text,managed_text_generation:managed});
    const model=kind==="ordinary"?provider.getModel():provider.getManagedModel({tools:["web_search"],max_calls:1});
    const request:Parameters<typeof model.getResponse>[0]={handoffs:[],input:[{type:"message",role:"user",content:[{type:"input_text",text:"Plan the same short video."}]}],modelSettings:{},outputType:{name:"plan",type:"json_schema",strict:true,schema:{type:"object",properties:{answer:{type:"string"}},required:["answer"],additionalProperties:false}},systemInstructions:"Return JSON.",tools:[],tracing:false};
    monotonic=10;await model.getResponse(request);
    monotonic=30;await model.getResponse(request);
    provisional.finishPlanning(session);provisional.capturePlan(session,digest);
    await provisional.bindBeforeStart(digest,task);await provisional.bindBeforeStart(digest,task);
    expect(await recorder.load(task)).toMatchObject({generation_requests:2,input_tokens:14,output_tokens:6,token_reporting:"complete"});
  });

  it("buffers Agent planning usage by session and binds it only to the approved task", async () => {
    const agentSessionId = `agt_${"a".repeat(32)}`;
    const bundleDigest = "b".repeat(64);
    const approvedTaskId = `task_${"c".repeat(26)}`;
    const provisional = new AgentTaskResourceUsageRecorder({
      clock: { now: () => monotonic },
      epoch_id: `task_usage_epoch_${"f".repeat(26)}`,
      store: new FsTaskResourceUsageStore(tasksRoot),
    });
    const raw: TextGenerationPort = {
      async generate(request) {
        monotonic = 35;
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          diagnostics: [],
          response: "approved plan",
          response_format: request.response_format,
          usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
        } as never;
      },
    };

    monotonic = 10;
    provisional.beginPlanning(agentSessionId);
    monotonic = 20;
    await provisional.wrapText(agentSessionId, raw).generate({
      correlation_id: `correlation_${"d".repeat(26)}`,
      max_output_tokens: 32,
      prompt: "plan safely",
      response_format: "text",
      selection: {
        model_id: "fixture-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "fixture-provider",
      },
      task_id: `task_${"e".repeat(26)}`,
      temperature: 0,
    }, new AbortController().signal);
    monotonic = 40;
    provisional.finishPlanning(agentSessionId);
    provisional.capturePlan(agentSessionId, bundleDigest);

    expect(await readdir(tasksRoot)).toEqual([]);

    monotonic = 1_000_040;
    await provisional.bindBeforeStart(bundleDigest, approvedTaskId);
    await provisional.bindBeforeStart(bundleDigest, approvedTaskId);

    expect(await recorder.load(approvedTaskId)).toEqual({
      active_execution_ms: 30,
      cache_eligible_lookups: null,
      cache_hits: null,
      first_response_ms: 15,
      generation_requests: 1,
      input_tokens: 7,
      output_tokens: 3,
      schema_version: 1,
      token_reporting: "complete",
    });
    expect(await recorder.load(`task_${"e".repeat(26)}`)).toBeUndefined();
  });

  it("buffers managed Agent planning tokens without persisting raw managed traces", async () => {
    const agentSessionId = `agt_${"d".repeat(32)}`;
    const bundleDigest = "e".repeat(64);
    const approvedTaskId = `task_${"f".repeat(26)}`;
    const provisional = new AgentTaskResourceUsageRecorder({
      clock: { now: () => monotonic },
      epoch_id: `task_usage_epoch_${"a".repeat(26)}`,
      store: new FsTaskResourceUsageStore(tasksRoot),
    });
    const raw = {
      async generate() { throw new Error("ordinary generation must not run"); },
      async generateManaged(_request: unknown) {
        monotonic = 35;
        return {
          adapter: { id: "fixture-managed", version: "1.0.0" },
          diagnostics: [],
          managed_tool_trace: [{
            citations: [{ title: "Source", url: "https://example.test/source" }],
            elapsed_ms: 10,
            result_count: 1,
            status: "completed",
            tool: "web_search",
          }],
          response: { accepted: true },
          response_format: "json",
          usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
        };
      },
    } as never;

    monotonic = 10;
    provisional.beginPlanning(agentSessionId);
    monotonic = 20;
    const wrapped = (provisional as unknown as {
      wrapManagedText(owner: string, port: unknown): {
        generateManaged(request: unknown, signal: AbortSignal): Promise<unknown>;
      };
    }).wrapManagedText(agentSessionId, raw);
    await wrapped.generateManaged({
      correlation_id: `correlation_${"b".repeat(26)}`,
      managed_tool_budget: { max_calls: 1 },
      managed_tools: ["web_search"],
      max_output_tokens: 32,
      prompt: "research safely",
      response_format: "json",
      selection: {
        model_id: "fixture-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "fixture-provider",
      },
      task_id: `task_${"c".repeat(26)}`,
      temperature: 0,
    }, new AbortController().signal);
    monotonic = 40;
    provisional.finishPlanning(agentSessionId);
    provisional.capturePlan(agentSessionId, bundleDigest);
    await provisional.bindBeforeStart(bundleDigest, approvedTaskId);

    const persisted = await recorder.load(approvedTaskId);
    expect(persisted).toMatchObject({
      generation_requests: 1,
      input_tokens: 11,
      output_tokens: 4,
      token_reporting: "complete",
    });
    expect(JSON.stringify(persisted)).not.toContain("example.test");
    expect(JSON.stringify(persisted)).not.toContain("managed_tool_trace");
  });

  it("settles configuration planning usage to one typed owner task and releases provisional state", async () => {
    const agentSessionId = `agt_${"1".repeat(32)}`;
    const configurationTaskId = `task_${"2".repeat(26)}`;
    const provisional = new AgentTaskResourceUsageRecorder({
      clock: { now: () => monotonic },
      epoch_id: `task_usage_epoch_${"f".repeat(26)}`,
      store: new FsTaskResourceUsageStore(tasksRoot),
    });
    const raw: TextGenerationPort = {
      async generate(request) {
        monotonic = 35;
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          diagnostics: [],
          response: { accepted: true },
          response_format: request.response_format,
          usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
        } as never;
      },
    };

    monotonic = 10;
    provisional.beginPlanning(agentSessionId);
    monotonic = 20;
    await provisional.wrapText(agentSessionId, raw).generate({
      correlation_id: `correlation_${"3".repeat(26)}`,
      max_output_tokens: 32,
      prompt: "plan configuration safely",
      response_format: "json",
      selection: {
        model_id: "fixture-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "fixture-provider",
      },
      task_id: `task_${"4".repeat(26)}`,
      temperature: 0,
    }, new AbortController().signal);
    monotonic = 40;
    provisional.finishPlanning(agentSessionId);
    await provisional.settlePlanning(agentSessionId, configurationTaskId);

    expect(await recorder.load(configurationTaskId)).toEqual({
      active_execution_ms: 30,
      cache_eligible_lookups: null,
      cache_hits: null,
      first_response_ms: 15,
      generation_requests: 1,
      input_tokens: 7,
      output_tokens: 3,
      schema_version: 1,
      token_reporting: "complete",
    });
    expect(await recorder.load(`task_${"4".repeat(26)}`)).toBeUndefined();
    await expect(provisional.settlePlanning(agentSessionId, configurationTaskId))
      .rejects.toThrow(/session_unavailable/iu);
  });

  it("retains inactive provisional usage for an idempotent retry after a partial settlement failure", async () => {
    const agentSessionId = `agt_${"5".repeat(32)}`;
    const configurationTaskId = `task_${"6".repeat(26)}`;
    const persisted = new FsTaskResourceUsageStore(tasksRoot);
    let failSecondObservation = true;
    let observations = 0;
    const faultInjected: TaskResourceUsageStore = {
      delete: (taskId) => persisted.delete(taskId),
      load: (taskId) => persisted.load(taskId),
      async observe(taskId, mutation) {
        observations += 1;
        if (failSecondObservation && observations === 2) throw new Error("settlement interrupted");
        return persisted.observe(taskId, mutation);
      },
    };
    const provisional = new AgentTaskResourceUsageRecorder({
      clock: { now: () => monotonic },
      epoch_id: `task_usage_epoch_${"f".repeat(26)}`,
      store: faultInjected,
    });
    const raw: TextGenerationPort = {
      async generate(request) {
        monotonic = 35;
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          diagnostics: [],
          response: { accepted: true },
          response_format: request.response_format,
          usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
        } as never;
      },
    };
    monotonic = 10;
    provisional.beginPlanning(agentSessionId);
    monotonic = 20;
    await provisional.wrapText(agentSessionId, raw).generate({
      correlation_id: `correlation_${"7".repeat(26)}`,
      max_output_tokens: 32,
      prompt: "plan configuration safely",
      response_format: "json",
      selection: {
        model_id: "fixture-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "fixture-provider",
      },
      task_id: `task_${"8".repeat(26)}`,
      temperature: 0,
    }, new AbortController().signal);
    monotonic = 40;
    provisional.finishPlanning(agentSessionId);

    await expect(provisional.settlePlanning(agentSessionId, configurationTaskId))
      .rejects.toThrow("settlement interrupted");
    failSecondObservation = false;
    await expect(provisional.settlePlanning(agentSessionId, `task_${"9".repeat(26)}`))
      .rejects.toThrow(/binding_changed/iu);
    await expect(provisional.settlePlanning(agentSessionId, configurationTaskId)).resolves.toBeUndefined();
    expect(await persisted.load(configurationTaskId)).toMatchObject({
      active_execution_ms: 30,
      generation_requests: 1,
      input_tokens: 5,
      output_tokens: 2,
      token_reporting: "complete",
    });
    await expect(provisional.settlePlanning(agentSessionId, configurationTaskId))
      .rejects.toThrow(/session_unavailable/iu);
  });
});

it("requires provider accounting before any task provider can be dispatched",()=>{
 const host={retainAgentCurrent:()=>{throw Error("provider reached");},retainCurrent:()=>{throw Error("provider reached");},restore:async()=>{throw Error("provider reached");}};
 expect(()=>createTaskResourceUsageProviderHost({host,recorder:{} as TaskResourceUsageRecorder} as never)).toThrow("creation_provider_accounting_required");
});
