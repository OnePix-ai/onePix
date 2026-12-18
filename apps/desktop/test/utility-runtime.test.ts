import { cloudFixture } from "./cloud-task-fixture.js";
import {createHash} from "node:crypto";
import {canonicalCreationValue,type CheckpointStore} from "@onepix/application";
import {pipelineCheckpointSchema} from "@onepix/domain";
import {
  batchActivitySchema,
  desktopBatchCreateInputSchema,
  historyDeleteResultSchema,
  historyExportResultSchema,
  historyPageSchema,
  historyUtilityDetailSchema,
  historyVideoSaveResultSchema,
  utilityEventSchema,
  utilityCommandSchema,
  type HistoryListQueryV1,
  type PreparedProviderWorkflowRefresh,
  type ProviderUtilityControl,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  batchCreateOutputSchema,
  type BatchCreateOutputV1,
} from "@onepix/application/batch";
import {
  previewRefSchema,
  type PipelineRequestV1,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";
import { ProviderOperationError } from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  runningHubMappingDigest,
  runningHubWorkflowBundleSchema,
  WorkflowTaskBindingStore,
  type WorkflowTaskBinding,
  type WorkflowTaskOwnership,
} from "@onepix/provider-adapters";
import type {
  ProviderConfigSnapshot,
  ProviderProfileId,
  ProviderRegistryLease,
} from "@onepix/model-ports";
import type { TaskCoordinator } from "@onepix/application";
import { describe, expect, it } from "vitest";

import {
  createUtilityTaskEventPublisher,
  createUtilityRuntime,
  UtilityPipelineExecutionAdapter,
  type UtilityPort,
} from "../src/utility/runtime.js";
import type {
  UtilityBridgeMessagePort,
} from "../src/utility/media/preview-service.js";
import type {
  UtilityBatchProgressObserver,
  UtilityBatchService,
} from "../src/utility/batch/service.js";

const PIPELINE_REQUEST: PipelineRequestV1 = {
  input: { files: ["/media/clip.mov"] },
  pipeline_id: "asset-based",
  pipeline_version: "1.0.0",
  schema_version: 1,
};
const STANDARD_REQUEST: PipelineRequestV1 = {
  input: { mode: "fixed", schema_version: 1, text: "Provider task." },
  pipeline_id: "standard",
  pipeline_version: "1.0.0",
  schema_version: 1,
};
const DIGITAL_HUMAN_REQUEST: PipelineRequestV1 = {
  input: { mode: "custom", schema_version: 1 },
  pipeline_id: "digital-human",
  pipeline_version: "1.0.0",
  schema_version: 1,
};
const IMAGE_TO_VIDEO_REQUEST: PipelineRequestV1 = {
  input: {
    height: 720,
    images: [{
      digest: "a".repeat(64),
      id: `res_${"0".repeat(25)}1`,
      schema_version: 1,
      task_id: "task_start",
    }],
    parameters: {},
    prompt: "A slow camera orbit.",
    schema_version: 1,
    selection: { model_id: "fixture-i2v", provider_id: "fixture" },
    width: 1_280,
  },
  pipeline_id: "image-to-video",
  pipeline_version: "1.0.0",
  schema_version: 1,
};
const ACTION_TRANSFER_REQUEST: PipelineRequestV1 = {
  input: {
    character_image: {
      digest: "a".repeat(64),
      id: `res_${"0".repeat(25)}1`,
      schema_version: 1,
      task_id: "task_start",
    },
    height: 720,
    parameters: {},
    prompt: "Match the reference dance",
    reference_video: {
      digest: "b".repeat(64),
      id: `res_${"0".repeat(25)}2`,
      schema_version: 1,
      task_id: "task_start",
    },
    schema_version: 1,
    selection: {
      model_id: "fixture-action-transfer",
      provider_id: "fixture",
    },
    width: 1_280,
  },
  pipeline_id: "action-transfer",
  pipeline_version: "1.0.0",
  schema_version: 1,
};
const AUDIO_TRANSCRIPTION_REQUEST: PipelineRequestV1 = {
  input: {
    audio: {
      digest: "c".repeat(64),
      id: `res_${"0".repeat(25)}3`,
      schema_version: 1,
      task_id: "task_provider_audio_transcription",
    },
    language_hints: ["zh"],
    schema_version: 1,
    selection: {
      model_id: "qwen-audio-3.0-asr-flash",
      profile_id: "provider_profile_01j80000000000000000000000",
      provider_id: "aliyun-token-plan",
    },
  },
  pipeline_id: "audio-transcription",
  pipeline_version: "1.0.0",
  schema_version: 1,
};
const BATCH_INPUT = desktopBatchCreateInputSchema.parse({
  configuration: {
    n_scenes: 3,
    speech: {
      mode: "direct",
      selection: {
        model_id: "speech-a",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "provider-a",
      },
    },
    text_selection: {
      model_id: "text-a",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "provider-a",
    },
    visual: {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: "visual-a",
      profile_id: "provider_profile_01j00000000000000000000003",
      provider_id: "provider-a",
    },
  },
  schema_version: 2,
  topics: ["first", "second", "third"],
});
const HISTORY_TASK_ID = "task_history_runtime" as TaskId;
const HISTORY_TIMESTAMP = "2026-07-11T12:34:56.000Z";
const HISTORY_QUERY: HistoryListQueryV1 = {
  page: 1,
  page_size: 20,
  schema_version: 1,
  sort: "created_desc",
};
const HISTORY_SUMMARY = {
  completed_at: HISTORY_TIMESTAMP,
  created_at: HISTORY_TIMESTAMP,
  diagnostic_code: null,
  duration_seconds: 4,
  export_available: true,
  frame_count: 2,
  has_final_video: true,
  persistence_warning: false,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1 as const,
  status: "completed" as const,
  task_id: HISTORY_TASK_ID,
  title: "Runtime history",
  updated_at: HISTORY_TIMESTAMP,
};
const HISTORY_PAGE = historyPageSchema.parse({
  items: [HISTORY_SUMMARY],
  page: 1,
  page_size: 20,
  schema_version: 1,
  stats: {
    cancelled: 0,
    completed: 1,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1,
    total: 1,
  },
  total: 1,
  total_pages: 1,
});
const HISTORY_DETAIL = historyUtilityDetailSchema.parse({
  delete_eligible: true,
  export_eligible: true,
  facts: [],
  frames: [],
  schema_version: 1,
  summary: HISTORY_SUMMARY,
  terminal_diagnostic: null,
  warnings: [],
});
const HISTORY_EXPORT_RESULT = historyExportResultSchema.parse({
  display_name: "history.zip",
  schema_version: 1,
  status: "exported",
});
const HISTORY_VIDEO_SAVE_RESULT = historyVideoSaveResultSchema.parse({
  display_name: "history.mp4",
  schema_version: 1,
  status: "saved",
});
const HISTORY_DELETE_RESULT = historyDeleteResultSchema.parse({
  schema_version: 1,
  status: "deleted",
  task_id: HISTORY_TASK_ID,
});

async function settleBackground(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function unusedWorkflowRefresh(
  profileId: ProviderProfileId,
  snapshot: ProviderConfigSnapshot,
  _signal: AbortSignal,
): Promise<PreparedProviderWorkflowRefresh> {
  return {
    prepared_id: "provider_prepared_01j00000000000000000000000",
    profile_id: profileId,
    snapshot_id: snapshot.snapshot_id,
    workflow_availability: {
      mapping_required: 0,
      ready: 21,
      total: 21,
      unsupported_output: 0,
    },
  };
}

async function unusedModelRefresh(): Promise<never> {
  throw new Error("Model refresh is unused");
}

async function unusedVoiceCatalog(): Promise<never> {
  throw new Error("Voice catalog is unused");
}

class FakeCoordinator implements TaskCoordinator {
  async interrupt(taskId: TaskId): Promise<void> { this.calls.push(`interrupt:${taskId}`); }
  readonly calls: string[] = [];
  interrupted: readonly TaskId[] = [];
  startOperation: () => Promise<void> = async () => undefined;

  async start(taskId: TaskId, request: PipelineRequestV1): Promise<void> {
    this.calls.push(`start:${taskId}:${request.pipeline_id}@${request.pipeline_version}`);
    await this.startOperation();
  }

  async cancel(taskId: TaskId): Promise<void> {
    this.calls.push(`cancel:${taskId}`);
  }

  async resume(taskId: TaskId): Promise<void> {
    this.calls.push(`resume:${taskId}`);
  }

  async interruptAll(): Promise<readonly TaskId[]> {
    this.calls.push("interruptAll");
    return this.interrupted;
  }
}

class FakeBatchService implements UtilityBatchService {
  readonly calls: string[] = [];
  executeOperation: (
    signal: AbortSignal,
    observer: UtilityBatchProgressObserver,
  ) => Promise<BatchCreateOutputV1> = async () => batchResult([
    "succeeded",
    "succeeded",
    "succeeded",
  ]);

  async execute(request: Parameters<UtilityBatchService["execute"]>[0], signal: AbortSignal, observer: UtilityBatchProgressObserver): Promise<BatchCreateOutputV1> {
    this.calls.push(`execute:${request.batchId}:${request.childTaskIds.join(",")}`);
    return this.executeOperation(signal, observer);
  }
}

function batchResult(
  statuses: readonly ("cancelled" | "failed" | "not_started" | "succeeded")[],
): BatchCreateOutputV1 {
  const items = statuses.map((status, index) => {
    const topic = BATCH_INPUT.topics[index] ?? `topic ${index}`;
    if (status === "not_started") {
      return { index, status, task_id: null, topic } as const;
    }
    const taskId = `task_child_${index}`;
    if (status === "succeeded") {
      return {
        index,
        output: { task_id: taskId },
        status,
        task_id: taskId,
        topic,
      } as const;
    }
    return {
      error: {
        code: status === "cancelled" ? "TASK_CANCELLED" as const : "WORKFLOW_FAILED" as const,
        message: status === "cancelled" ? "Batch item cancelled" : "Batch item failed",
        retryable: false,
      },
      index,
      status,
      task_id: taskId,
      topic,
    } as const;
  });
  return batchCreateOutputSchema.parse({
    batch_id: "task_batch",
    counts: {
      cancelled: statuses.filter((status) => status === "cancelled").length,
      failed: statuses.filter((status) => status === "failed").length,
      not_started: statuses.filter((status) => status === "not_started").length,
      succeeded: statuses.filter((status) => status === "succeeded").length,
      total: statuses.length,
    },
    items,
    schema_version: 1,
  });
}

class FakeUtilityPort implements UtilityPort {
  readonly posted: UtilityEvent[] = [];
  private readonly listeners = new Set<
    (value: unknown, ports?: readonly UtilityBridgeMessagePort[]) => void
  >();

  emit(
    value: unknown,
    ports: readonly UtilityBridgeMessagePort[] = [],
  ): void {
    for (const listener of this.listeners) {
      listener(value, ports);
    }
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  onMessage(
    listener: (
      value: unknown,
      ports?: readonly UtilityBridgeMessagePort[],
    ) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  postMessage(message: UtilityEvent): void {
    this.posted.push(message);
  }
}

describe("createUtilityRuntime", () => {
  it("keeps only an original correlated render bridge reply live while accepted work drains", async()=>{
    const {UtilityRenderBridgeClient}=await import("../src/utility/media/preview-service.js");
    const {PNG}=await import("pngjs"),{createHash}=await import("node:crypto");
    const port=new FakeUtilityPort(),coordinator=new FakeCoordinator(),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const request={schema_version:1 as const,request_id:`render_${"a".repeat(26)}`,correlation_id:`correlation_${"a".repeat(26)}`,task_id:"task_shutdown_original",bundle:{id:"onepix.320x180.test-card",version:"1.0.0",digest:"a".repeat(64)},expected_canvas:{width:320,height:180},parameters:{title:"Original"},resource_grants:{},purpose:"preview" as const,timeout_ms:15000,max_png_bytes:24*1024*1024};
    const bridge=new UtilityRenderBridgeClient({clock,publish:event=>port.postMessage(utilityEventSchema.parse(event)),timer:{setTimeout:(callback,ms)=>setTimeout(callback,ms),clearTimeout:handle=>clearTimeout(handle as NodeJS.Timeout)}});
    let rendered=false,drain:Promise<PromiseSettledResult<void>[]>|undefined;
    coordinator.startOperation=async()=>{entered.resolve();await release.promise;await bridge.render({request:request as never,grant_scope:{bundle:request.bundle as never,purpose:"preview",task_id:request.task_id,media:[],resources:[]}},new AbortController().signal);rendered=true;};
    const runtime=createUtilityRuntime(port,clock,{coordinator,renderBridge:bridge,onShutdown(original){drain=original;}});await settleBackground();
    port.emit({schema_version:1,request_id:"start_original_render",timestamp:HISTORY_TIMESTAMP,type:"task.start",task_id:request.task_id,input:PIPELINE_REQUEST});await entered.promise;
    const listeners=new Map<string,Set<(...args:unknown[])=>void>>();let started=0,closed=0;
    const reply={on(event:string,listener:(...args:unknown[])=>void){const set=listeners.get(event)??new Set();set.add(listener);listeners.set(event,set);},off(event:string,listener:(...args:unknown[])=>void){listeners.get(event)?.delete(listener);},start(){started++;},close(){closed++;}};
    try{
      port.emit({schema_version:1,request_id:"shutdown_render_owner",timestamp:HISTORY_TIMESTAMP,type:"utility.shutdown"});
      expect(port.listenerCount()).toBe(1);expect(drain).toBeDefined();
      port.emit({schema_version:1,request_id:"refused_new_render_task",timestamp:HISTORY_TIMESTAMP,type:"task.start",task_id:"task_new",input:PIPELINE_REQUEST});
      expect(coordinator.calls).toEqual(["start:task_shutdown_original:asset-based@1.0.0"]);
      release.resolve();await settleBackground();expect(port.posted.at(-1)).toMatchObject({type:"render.requested",request_id:request.request_id});
      port.emit({schema_version:1,type:"render.bridge",timestamp:HISTORY_TIMESTAMP,request_id:request.request_id,correlation_id:request.correlation_id,task_id:request.task_id},[reply]);expect(started).toBe(1);
      const png=PNG.sync.write(new PNG({width:320,height:180})),bytes=new Uint8Array(png);
      for(const listener of [...listeners.get("message")??[]])listener({data:{schema_version:1,type:"render.completed",request_id:request.request_id,result:{schema_version:1,correlation_id:request.correlation_id,task_id:request.task_id,png:bytes.buffer,png_sha256:createHash("sha256").update(bytes).digest("hex"),width:320,height:180,has_alpha:true,render_duration_ms:1,diagnostics:[]}}});
      expect(await drain).toEqual([{status:"fulfilled",value:undefined}]);expect(rendered).toBe(true);expect(closed).toBe(1);expect(port.listenerCount()).toBe(0);
    }finally{release.resolve();bridge.dispose();await drain;runtime.dispose();}
  });
  const clock = { now: () => new Date("2026-07-11T12:34:56.000Z") };
  const shutdownCommand = {
    request_id: "request_shutdown",
    schema_version: 1 as const,
    timestamp: "2026-07-11T12:00:00.000Z",
    type: "utility.shutdown" as const,
  };
  const providerSnapshot = createProviderConfigSnapshot({
    defaults: {},
    profiles: [],
    revision: 1,
    agent_defaults: {},
    schema_version: 6,
  });

  const probeCommand = {
    probe_authorization: { allow_unknown_cost: true, max_calls: 1 },
    model_id: "selected-model", profile_id: "provider_profile_01j00000000000000000000000",
    request_id: "provider_request_01j00000000000000000000000", schema_version: 1,
    timestamp: "2026-10-22T00:00:00.000Z", type: "provider.model-capability-probe",
  } as const;
  const probeResult = {
    model_id: "selected-model", profile_id: probeCommand.profile_id, schema_version: 1,
    snapshot_id: providerSnapshot.snapshot_id,
    observation: {
      execution_fingerprint: "a".repeat(64), feature: "json_object", observed_at: "2026-10-22T00:00:00.000Z",
      reason: "verified-json-object", schema_version: 1, source: "probe", state: "supported",
    },
  } as const;
  const probeHost = (probe?: NonNullable<ProviderUtilityControl["probeModelCapabilities"]>): ProviderUtilityControl => ({
    activatePrepared: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
    applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
    discardPrepared: async () => undefined,
    listActionTransferCapabilities: async () => [], listConnectionCapabilities: async () => [],
    listImageToVideoCapabilities: async () => [], listWorkflowCatalog: async () => [],
    prepareSnapshot: async () => ({ prepared_id: "provider_prepared_01j00000000000000000000000", snapshot_id: providerSnapshot.snapshot_id }),
    prepareWorkflowRefresh: unusedWorkflowRefresh, refreshModels: unusedModelRefresh,
    refreshVoices: unusedVoiceCatalog, listVoices: unusedVoiceCatalog,
    ...(probe === undefined ? {} : { probeModelCapabilities: probe }),
    testConnection: async () => ({ mode: "local-validation", model_id: "unused", provider_id: "unused" }),
  });

  it("routes an authorized exact capability probe once and returns only source-bound evidence", async () => {
    const port = new FakeUtilityPort();
    const calls: unknown[] = [];
    const runtime = createUtilityRuntime(port, clock, { providerHost: probeHost(async (profileId, modelId, signal) => {
      calls.push({ profileId, modelId, signal }); return probeResult;
    }) });
    await settleBackground();
    expect(calls).toEqual([]);
    port.emit(probeCommand);
    await settleBackground();
    expect(calls).toEqual([{ profileId: probeCommand.profile_id, modelId: "selected-model", signal: expect.any(AbortSignal) }]);
    expect(port.posted.at(-1)).toEqual({
      ...probeResult, request_id: probeCommand.request_id, timestamp: clock.now().toISOString(), type: "provider.model-capabilities-probed",
    });
    port.emit(probeCommand);
    await settleBackground();
    expect(calls).toHaveLength(1);
    runtime.dispose();
  });

  it("forwards planning and vision evidence only for a two-call capability probe", async () => {
    const port = new FakeUtilityPort();
    const calls: unknown[] = [];
    const vision_observation = {
      ...probeResult.observation,
      feature: "vision" as const,
      state: "unknown" as const,
      reason: "invalid-output" as const,
    };
    const result = { ...probeResult, vision_observation };
    const runtime = createUtilityRuntime(port, clock, { providerHost: probeHost(async (...args) => {
      calls.push(args); return result;
    }) });
    await settleBackground();
    port.emit({ ...probeCommand, probe_authorization: { allow_unknown_cost: true, max_calls: 2 }, reuse_verified: true });
    await settleBackground();
    expect(calls[0]).toEqual([probeCommand.profile_id, probeCommand.model_id, expect.any(AbortSignal), undefined, true, true]);
    expect(port.posted.at(-1)).toMatchObject({ ...result, type: "provider.model-capabilities-probed" });

    port.emit({ ...probeCommand, request_id: "provider_request_01j00000000000000000000001" });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({ type: "provider.failed", error: { code: "PROVIDER_UTILITY_INVALID_RESPONSE" } });
    runtime.dispose();
  });

  it("fails capability probes closed when host support or authorization is absent", async () => {
    const port = new FakeUtilityPort();
    const runtime = createUtilityRuntime(port, clock, { providerHost: probeHost() });
    await settleBackground();
    port.emit(probeCommand);
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({ type: "provider.failed", error: { code: "PROVIDER_UNAVAILABLE" } });
    port.emit({ ...probeCommand, probe_authorization: undefined });
    expect(port.posted.at(-1)).toMatchObject({ type: "utility.error" });
    runtime.dispose();
  });

  it("does not start a capability probe cancelled before queued dispatch", async () => {
    const port = new FakeUtilityPort();
    let calls = 0;
    const runtime = createUtilityRuntime(port, clock, { providerHost: probeHost(async () => {
      calls += 1; return probeResult;
    }) });
    await settleBackground();
    port.emit(probeCommand);
    port.emit({ request_id: probeCommand.request_id, schema_version: 1, timestamp: probeCommand.timestamp, type: "provider.model-capability-probe-cancel" });
    await settleBackground();
    expect(calls).toBe(0);
    expect(port.posted.filter((event) => event.type === "provider.model-capabilities-probed")).toEqual([]);
    runtime.dispose();
  });

  it("aborts only the exact live capability probe and suppresses its late proof", async () => {
    const port = new FakeUtilityPort();
    const started = Promise.withResolvers<AbortSignal>();
    const result = Promise.withResolvers<typeof probeResult>();
    const runtime = createUtilityRuntime(port, clock, { providerHost: probeHost(async (_profileId, _modelId, signal) => {
      started.resolve(signal); return result.promise;
    }) });
    await settleBackground();
    port.emit(probeCommand);
    const signal = await started.promise;
    port.emit({ request_id: "provider_request_01j00000000000000000000001", schema_version: 1, timestamp: probeCommand.timestamp, type: "provider.model-capability-probe-cancel" });
    expect(signal.aborted).toBe(false);
    port.emit({ request_id: probeCommand.request_id, schema_version: 1, timestamp: probeCommand.timestamp, type: "provider.model-capability-probe-cancel" });
    expect(signal.aborted).toBe(true);
    result.resolve(probeResult);
    await settleBackground();
    expect(port.posted.filter((event) => event.type === "provider.model-capabilities-probed")).toEqual([]);
    expect(port.posted.at(-1)).toMatchObject({ request_id: probeCommand.request_id, type: "provider.failed", error: { code: "CANCELLED" } });
    runtime.dispose();
  });

  it("routes Provider controls, ignores completed duplicate IDs, and emits sanitized strict events", async () => {
    const port = new FakeUtilityPort();
    const calls: string[] = [];
    createUtilityRuntime(port, clock, {
      providerHost: {
        activatePrepared: async (preparedId) => {
          calls.push(`activate:${preparedId}`);
          return { snapshot_id: providerSnapshot.snapshot_id };
        },
        applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        discardPrepared: async (preparedId) => {
          calls.push(`discard:${preparedId}`);
        },
        listConnectionCapabilities: async () => [{
          mode: "local-validation" as const,
          profile_id: "provider_profile_01j00000000000000000000000" as ProviderProfileId,
        }],
        listActionTransferCapabilities: async () => [{
          display_name: "wan2.7-videoedit (DashScope)",
          selection: {
            model_id: "wan2.7-videoedit",
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "dashscope",
          },
          source: "direct" as const,
        }],
        listImageToVideoCapabilities: async () => [{
          display_name: "wan2.7-i2v (DashScope)",
          selection: {
            model_id: "wan2.7-i2v",
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "dashscope",
          },
          source: "direct" as const,
        }],
        listWorkflowCatalog: async () => [{
          availability: "ready" as const,
          descriptor: {
            adapter: { id: "comfyui", version: "1.0.0" },
            capabilities: ["image" as const],
            digest: "f".repeat(64),
            display_name: "Flux image",
            model_id: "workflow-runtime",
            parameter_schema: {},
            provider_id: "comfyui.local",
            supports_cancel: true,
            version: "1.0.0",
            workflow_id: "image-flux",
          },
        }],
        refreshModels: async (profileId) => ({
          models: [{
            adapter: { id: "openai-compatible", version: "1.0.0" },
            capabilities: ["text"],
            input_modalities: ["text"],
            model_id: "gpt-4.1-mini",
            output_modalities: ["text", "json"],
            parameter_schema: {},
            provider_id: "openai",
            verified: true,
            version: "provider-managed",
          }],
          profile_id: profileId,
          stale: false,
        }),
        listVoices: async () => ({
          catalog: null,
          custom_voice_id_allowed: false,
        }),
        refreshVoices: async (profileId, modelId) => ({
          catalog: {
            model_id: modelId,
            profile_id: profileId,
            provider_id: "elevenlabs",
            revision: 1,
            schema_version: 1,
            stale: false,
            voices: [],
          },
          custom_voice_id_allowed: false,
        }),
        prepareWorkflowRefresh: unusedWorkflowRefresh,
        prepareSnapshot: async (snapshot) => {
          calls.push(`prepare:${snapshot.snapshot_id}`);
          return {
            prepared_id: "provider_prepared_01j00000000000000000000000",
            snapshot_id: snapshot.snapshot_id,
          };
        },
        testConnection: async () => {
          throw Object.assign(
            new Error("secret body at /private/provider https://fixture.example/v1/models"),
            { code: "AUTHENTICATION_FAILED" },
          );
        },
      },
    });
    await settleBackground();
    port.emit({
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      snapshot: providerSnapshot,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepare",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      prepared_id: "provider_prepared_01j00000000000000000000000",
      snapshot_id: providerSnapshot.snapshot_id,
      type: "provider.prepared",
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000004",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-catalog",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      type: "provider.workflow-cataloged",
      workflows: [{
        availability: "ready",
        descriptor: {
          model_id: "workflow-runtime",
          provider_id: "comfyui.local",
          workflow_id: "image-flux",
        },
      }],
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000006",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.i2v-catalog",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toEqual({
      capabilities: [{
        display_name: "wan2.7-i2v (DashScope)",
        selection: {
          model_id: "wan2.7-i2v",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "dashscope",
        },
        source: "direct",
      }],
      request_id: "provider_request_01j00000000000000000000006",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "provider.i2v-cataloged",
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000007",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.action-transfer-catalog",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toEqual({
      capabilities: [{
        display_name: "wan2.7-videoedit (DashScope)",
        selection: {
          model_id: "wan2.7-videoedit",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "dashscope",
        },
        source: "direct",
      }],
      request_id: "provider_request_01j00000000000000000000007",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "provider.action-transfer-cataloged",
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000005",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.connection-capabilities",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      capabilities: [{
        mode: "local-validation",
        profile_id: "provider_profile_01j00000000000000000000000",
      }],
      type: "provider.connection-capabilities-listed",
    });

    port.emit({
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000001",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.test",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      error: { code: "AUTHENTICATION_FAILED", message: "Provider operation failed" },
      type: "provider.failed",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toMatch(
      /secret body|private\/provider|fixture\.example/iu,
    );

    port.emit({
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000008",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.model-refresh",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      models: [{ model_id: "gpt-4.1-mini", provider_id: "openai" }],
      profile_id: "provider_profile_01j00000000000000000000000",
      stale: false,
      type: "provider.models-refreshed",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toMatch(
      /credential|endpoint|path|proxy|secret|snapshot|https?:/iu,
    );

    port.emit({
      model_id: "eleven_multilingual_v2",
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000011",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.voice-list",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      catalog: null,
      custom_voice_id_allowed: false,
      model_id: "eleven_multilingual_v2",
      profile_id: "provider_profile_01j00000000000000000000000",
      type: "provider.voices-listed",
    });

    port.emit({
      model_id: "eleven_multilingual_v2",
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000012",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.voice-refresh",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      catalog: {
        model_id: "eleven_multilingual_v2",
        profile_id: "provider_profile_01j00000000000000000000000",
      },
      custom_voice_id_allowed: false,
      model_id: "eleven_multilingual_v2",
      profile_id: "provider_profile_01j00000000000000000000000",
      type: "provider.voices-refreshed",
    });

    const postedBeforeDuplicate = port.posted.length;
    port.emit({
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      snapshot: providerSnapshot,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepare",
    });
    await settleBackground();
    expect(port.posted).toHaveLength(postedBeforeDuplicate);
    expect(calls).toHaveLength(1);
    expect(port.posted.every((event) => utilityEventSchema.safeParse(event).success)).toBe(true);
  });

  it("reports active and retained references with a boolean-only payload", async () => {
    const port = new FakeUtilityPort();
    const calls: Array<{ active: readonly TaskId[]; value: string }> = [];
    const coordinator = new FakeCoordinator();
    let releaseTask!: () => void;
    coordinator.startOperation = () => new Promise<void>((resolve) => {
      releaseTask = resolve;
    });
    createUtilityRuntime(port, clock, {
      coordinator,
      providerReferences: {
        async hasCredentialReferences(value, active) {
          calls.push({ active, value });
          return true;
        },
        async hasProfileReferences(value, active) {
          calls.push({ active, value });
          return true;
        },
      },
    });
    await settleBackground();
    port.emit({
      input: PIPELINE_REQUEST,
      request_id: "request_active_reference",
      schema_version: 1,
      task_id: "task_active_reference",
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "task.start",
    });
    await Promise.resolve();
    await Promise.resolve();
    port.emit({
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000010",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.profile-references",
    });
    port.emit({
      credential_ref: "credential_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000011",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.credential-references",
    });
    await settleBackground();

    const posted = port.posted.filter((event) =>
      event.type === "provider.profile-referenced" ||
      event.type === "provider.credential-referenced"
    );
    expect(posted).toEqual([
      expect.objectContaining({ referenced: true, type: "provider.profile-referenced" }),
      expect.objectContaining({ referenced: true, type: "provider.credential-referenced" }),
    ]);
    for (const event of posted) {
      expect(event).not.toHaveProperty("task_ids");
      expect(event).not.toHaveProperty("path");
      expect(event).not.toHaveProperty("snapshot");
      expect(event).not.toHaveProperty("credential_ref");
      expect(event).not.toHaveProperty("profile_id");
    }
    expect(calls).toEqual([
      {
        active: ["task_active_reference"],
        value: "provider_profile_01j00000000000000000000000",
      },
      {
        active: ["task_active_reference"],
        value: "credential_01j00000000000000000000000",
      },
    ]);
    releaseTask();
  });

  it("holds an opaque removal reservation across Utility control commands", async () => {
    const port = new FakeUtilityPort();
    const calls: unknown[] = [];
    createUtilityRuntime(port, clock, {
      providerRemovals: {
        assertProtected(reservationId) {
          calls.push(["assert-protected", reservationId]);
        },
        dispose() {},
        protect(reservationId) {
          calls.push(["protect", reservationId]);
        },
        release(reservationId) {
          calls.push(["release", reservationId]);
        },
        renew(reservationId) {
          calls.push(["renew", reservationId]);
        },
        async reserveCredential() {
          throw new Error("credential reservation is not used");
        },
        async reserveProfile(profileId, activeTaskIds) {
          calls.push(["reserve", profileId, activeTaskIds]);
          return {
            referenced: false,
            reservation_id:
              "provider_removal_01j00000000000000000000000",
          };
        },
      },
    });
    await settleBackground();

    port.emit({
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000020",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.profile-removal-reserve",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-reserved",
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000021",
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-renew",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-renewed",
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000022",
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-protect",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-protected",
    });

    port.emit({
      request_id: "provider_request_01j00000000000000000000023",
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-release",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      reservation_id: "provider_removal_01j00000000000000000000000",
      type: "provider.removal-released",
    });
    expect(calls).toEqual([
      ["reserve", "provider_profile_01j00000000000000000000000", []],
      ["renew", "provider_removal_01j00000000000000000000000"],
      ["protect", "provider_removal_01j00000000000000000000000"],
      ["release", "provider_removal_01j00000000000000000000000"],
    ]);
    expect(JSON.stringify(port.posted.slice(-4))).not.toMatch(
      /task_ids|snapshot|path|credential_ref|profile_id/u,
    );
  });

  it("rejects removal activation when its exact reservation fence is lost", async () => {
    const port = new FakeUtilityPort();
    let activations = 0;
    createUtilityRuntime(port, clock, {
      providerHost: {
        activatePrepared: async () => {
          activations += 1;
          return { snapshot_id: providerSnapshot.snapshot_id };
        },
        applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        discardPrepared: async () => undefined,
        listActionTransferCapabilities: async () => [],
        listConnectionCapabilities: async () => [],
        listImageToVideoCapabilities: async () => [],
        listWorkflowCatalog: async () => [],
        refreshModels: unusedModelRefresh,
        listVoices: unusedVoiceCatalog,
        refreshVoices: unusedVoiceCatalog,
        prepareWorkflowRefresh: unusedWorkflowRefresh,
        prepareSnapshot: async () => ({
          prepared_id: "provider_prepared_01j00000000000000000000000",
          snapshot_id: providerSnapshot.snapshot_id,
        }),
        testConnection: async () => ({
          mode: "local-validation",
          model_id: "unused",
          provider_id: "unused",
        }),
      },
      providerRemovals: {
        assertProtected() {
          throw { code: "PROVIDER_REMOVAL_RESERVATION_INVALID" };
        },
        dispose() {},
        protect() {},
        release() {},
        renew() {},
        async reserveCredential() {
          return { referenced: true };
        },
        async reserveProfile() {
          return { referenced: true };
        },
      },
    });
    await settleBackground();
    port.emit({
      prepared_id: "provider_prepared_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000024",
      reservation_id: "provider_removal_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.removal-activate",
    });
    await settleBackground();

    expect(activations).toBe(0);
    expect(port.posted.at(-1)).toMatchObject({
      error: { code: "PROVIDER_REMOVAL_RESERVATION_INVALID" },
      type: "provider.failed",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toMatch(
      /task_ids|snapshot|path|secret/u,
    );
  });

  it("emits exactly one sanitized terminal event for an in-flight duplicate Provider request", async () => {
    const port = new FakeUtilityPort();
    let rejectPrepare!: (error: unknown) => void;
    createUtilityRuntime(port, clock, {
      providerHost: {
        activatePrepared: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        discardPrepared: async () => undefined,
        listActionTransferCapabilities: async () => [],
        listConnectionCapabilities: async () => [],
        listImageToVideoCapabilities: async () => [],
        listWorkflowCatalog: async () => [],
        refreshModels: unusedModelRefresh,
        listVoices: unusedVoiceCatalog,
        refreshVoices: unusedVoiceCatalog,
        prepareWorkflowRefresh: unusedWorkflowRefresh,
        prepareSnapshot: () => new Promise((_resolve, reject) => {
          rejectPrepare = reject;
        }),
        testConnection: async () => ({
          mode: "local-validation",
          model_id: "unused",
          provider_id: "unused",
        }),
      },
    });
    const command = {
      request_id: "provider_request_01j00000000000000000000003",
      schema_version: 1 as const,
      snapshot: providerSnapshot,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepare" as const,
    };
    port.emit(command);
    await settleBackground();
    port.emit(command);
    await settleBackground();
    rejectPrepare(new Error("private/provider https://fixture.example/v1/models"));
    await settleBackground();

    const terminal = port.posted.filter((event) =>
      event.request_id === command.request_id && event.type.startsWith("provider."),
    );
    expect(terminal).toEqual([
      expect.objectContaining({
        error: { code: "DUPLICATE_REQUEST", message: "Provider operation failed" },
        type: "provider.failed",
      }),
    ]);
    expect(JSON.stringify(terminal)).not.toMatch(/private\/provider|fixture\.example/iu);
  });

  it("aborts a pending Provider connection test without a terminal event after disposal", async () => {
    const port = new FakeUtilityPort();
    let hostDisposed = 0;
    let testSignal: AbortSignal | undefined;
    const runtime = createUtilityRuntime(port, clock, {
      providerHost: {
        activatePrepared: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        discardPrepared: async () => undefined,
        dispose: () => { hostDisposed += 1; },
        listActionTransferCapabilities: async () => [],
        listConnectionCapabilities: async () => [],
        listImageToVideoCapabilities: async () => [],
        listWorkflowCatalog: async () => [],
        refreshModels: unusedModelRefresh,
        listVoices: unusedVoiceCatalog,
        refreshVoices: unusedVoiceCatalog,
        prepareWorkflowRefresh: unusedWorkflowRefresh,
        prepareSnapshot: async () => ({
          prepared_id: "provider_prepared_01j00000000000000000000000",
          snapshot_id: providerSnapshot.snapshot_id,
        }),
        testConnection: (_profileId, signal) => {
          testSignal = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              reject(new Error("private/provider https://fixture.example/v1/models"));
            }, { once: true });
          });
        },
      },
    });
    const requestId = "provider_request_01j00000000000000000000004";
    port.emit({
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: requestId,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.test",
    });
    await settleBackground();
    expect(testSignal?.aborted).toBe(false);

    runtime.dispose();
    await settleBackground();

    expect(testSignal?.aborted).toBe(true);
    expect(hostDisposed).toBe(1);
    expect(port.listenerCount()).toBe(0);
    expect(port.posted.filter((event) => event.request_id === requestId)).toEqual([]);
    expect(JSON.stringify(port.posted)).not.toMatch(/private\/provider|fixture\.example/iu);
  });

  it("aborts an in-flight workflow refresh when Utility shuts down", async () => {
    const port = new FakeUtilityPort();
    let hostDisposed = 0;
    let refreshSignal: AbortSignal | undefined;
    createUtilityRuntime(port, clock, {
      providerHost: {
        activatePrepared: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        discardPrepared: async () => undefined,
        dispose: () => { hostDisposed += 1; },
        listActionTransferCapabilities: async () => [],
        listConnectionCapabilities: async () => [],
        listImageToVideoCapabilities: async () => [],
        listWorkflowCatalog: async () => [],
        prepareSnapshot: async () => ({
          prepared_id: "provider_prepared_01j00000000000000000000000",
          snapshot_id: providerSnapshot.snapshot_id,
        }),
        refreshModels: unusedModelRefresh,
        listVoices: unusedVoiceCatalog,
        refreshVoices: unusedVoiceCatalog,
        prepareWorkflowRefresh: (_profileId, _snapshot, signal, onStarted) => {
          refreshSignal = signal;
          onStarted?.({ source_count: 21, concurrency: 4 });
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        },
        testConnection: async () => ({
          mode: "local-validation",
          model_id: "unused",
          provider_id: "unused",
        }),
      },
    });
    const requestId = "provider_request_01j00000000000000000000005";
    port.emit({
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: requestId,
      schema_version: 1,
      snapshot: providerSnapshot,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.workflow-refresh",
    });
    await settleBackground();
    expect(refreshSignal?.aborted).toBe(false);
    expect(port.posted.filter(event => event.request_id === requestId)).toEqual([expect.objectContaining({
      type: "provider.workflow-refresh-started", profile_id: "provider_profile_01j00000000000000000000000", snapshot_id: providerSnapshot.snapshot_id, workload: { source_count: 21, concurrency: 4 },
    })]);

    port.emit(shutdownCommand);
    await settleBackground();

    expect(refreshSignal?.aborted).toBe(true);
    expect(hostDisposed).toBe(1);
    expect(port.listenerCount()).toBe(0);
    expect(port.posted.filter((event) => event.request_id === requestId && event.type !== "provider.workflow-refresh-started")).toEqual([]);
  });

  it("turns a digest-mismatched safe snapshot into a sanitized Provider failure", async () => {
    const port = new FakeUtilityPort();
    createUtilityRuntime(port, clock, {
      providerHost: {
        activatePrepared: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        applyStartupSnapshot: async () => ({ snapshot_id: providerSnapshot.snapshot_id }),
        discardPrepared: async () => undefined,
        listActionTransferCapabilities: async () => [],
        listConnectionCapabilities: async () => [],
        listImageToVideoCapabilities: async () => [],
        listWorkflowCatalog: async () => [],
        refreshModels: unusedModelRefresh,
        listVoices: unusedVoiceCatalog,
        refreshVoices: unusedVoiceCatalog,
        prepareWorkflowRefresh: unusedWorkflowRefresh,
        prepareSnapshot: async () => {
          throw Object.assign(new Error("digest mismatch /private/path"), {
            code: "CONFIG_INVALID",
          });
        },
        testConnection: async () => ({
          mode: "local-validation",
          model_id: "unused",
          provider_id: "unused",
        }),
      },
    });
    port.emit({
      request_id: "provider_request_01j00000000000000000000002",
      schema_version: 1,
      snapshot: { ...providerSnapshot, snapshot_id: `provider_snapshot_${"f".repeat(64)}` },
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "provider.prepare",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      error: { code: "CONFIG_INVALID", message: "Provider operation failed" },
      type: "provider.failed",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toContain("/private/path");
  });

  it("attaches exactly one credential bridge port and disposes its client with runtime ownership", () => {
    const port = new FakeUtilityPort();
    const attached: Array<{ command: unknown; port: UtilityBridgeMessagePort }> = [];
    let disposed = 0;
    const runtime = createUtilityRuntime(port, clock, {
      credentialBridge: {
        attach(command, bridgePort) {
          attached.push({ command, port: bridgePort });
        },
        dispose() {
          disposed += 1;
        },
      },
    });
    const credentialPort: UtilityBridgeMessagePort = {
      close() {},
      off() {},
      on() {},
      start() {},
    };
    port.emit({
      request_id: "credential_bridge_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "credential.bridge",
    }, [credentialPort]);

    expect(attached).toEqual([{
      command: expect.objectContaining({
        request_id: "credential_bridge_01j00000000000000000000000",
        type: "credential.bridge",
      }),
      port: credentialPort,
    }]);
    expect(port.posted).toHaveLength(1);
    runtime.dispose();
    runtime.dispose();
    expect(disposed).toBe(1);
  });

  it("attaches exactly one workspace port and disposes its client with runtime ownership", () => {
    const port = new FakeUtilityPort();
    const attached: Array<{ command: unknown; port: UtilityBridgeMessagePort }> = [];
    let disposed = 0;
    const runtime = createUtilityRuntime(port, clock, {
      workspace: {
        attach(command, bridgePort) {
          attached.push({ command, port: bridgePort });
        },
        dispose() {
          disposed += 1;
        },
      },
    });
    const browserPort: UtilityBridgeMessagePort = {
      close() {},
      off() {},
      on() {},
      start() {},
    };
    port.emit({
      request_id: `workspace_bridge_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "workspace.bridge",
    }, [browserPort]);
    expect(attached).toEqual([{
      command: expect.objectContaining({ type: "workspace.bridge" }),
      port: browserPort,
    }]);
    runtime.dispose();
    runtime.dispose();
    expect(disposed).toBe(1);
  });

  it("attaches exactly one browser research port and disposes its client with runtime ownership", () => {
    const port = new FakeUtilityPort();
    const attached: Array<{ command: unknown; port: UtilityBridgeMessagePort }> = [];
    let disposed = 0;
    const runtime = createUtilityRuntime(port, clock, {
      browserResearch: {
        attach(command, bridgePort) {
          attached.push({ command, port: bridgePort });
        },
        dispose() {
          disposed += 1;
        },
      },
    });
    const browserPort: UtilityBridgeMessagePort = {
      close() {},
      off() {},
      on() {},
      start() {},
    };
    port.emit({
      request_id: `browser_bridge_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "browser.research.bridge",
    }, [browserPort]);
    expect(attached).toEqual([{
      command: expect.objectContaining({ type: "browser.research.bridge" }),
      port: browserPort,
    }]);
    runtime.dispose();
    runtime.dispose();
    expect(disposed).toBe(1);
  });

  it("closes duplicate or unavailable credential bridge attachments", () => {
    const port = new FakeUtilityPort();
    let closes = 0;
    const credentialPort: UtilityBridgeMessagePort = {
      close() {
        closes += 1;
      },
      off() {},
      on() {},
      start() {},
    };
    createUtilityRuntime(port, clock);
    port.emit({
      request_id: "credential_bridge_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "credential.bridge",
    }, [credentialPort]);
    expect(closes).toBe(1);
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "invalid_command",
      type: "utility.error",
    });
  });

  it("routes one render.bridge port and completes one preview.create request", async () => {
    const port = new FakeUtilityPort();
    const bridgePorts: UtilityBridgeMessagePort[] = [];
    const bridgeCommands: unknown[] = [];
    const preview = previewRefSchema.parse({
      digest: "a".repeat(64),
      expires_at: "2026-07-18T00:05:00.000Z",
      id: "preview_01j00000000000000000000000",
      schema_version: 1,
      task_id: "task_preview",
    });
    createUtilityRuntime(port, clock, {
      previewService: {
        render: async () => preview,
      },
      renderBridge: {
        attach(command, bridgePort) {
          bridgeCommands.push(command);
          bridgePorts.push(bridgePort);
        },
        dispose() {},
      },
    });
    const renderPort = {
      close() {},
      off() {},
      on() {},
      start() {},
    };
    port.emit(
      {
        correlation_id: "correlation_01j00000000000000000000000",
        request_id: "render_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_preview",
        timestamp: "2026-07-18T00:00:00.000Z",
        type: "render.bridge",
      },
      [renderPort],
    );
    port.emit({
      bundle: {
        digest: "b".repeat(64),
        id: "onepix.320x180.test-card",
        version: "1.0.0",
      },
      expected_canvas: { height: 180, width: 320 },
      parameters: { title: "Preview" },
      request_id: "request_preview",
      resource_grants: {},
      schema_version: 1,
      task_id: "task_preview",
      timestamp: "2026-07-18T00:00:00.000Z",
      type: "preview.create",
    });
    await settleBackground();

    expect(bridgeCommands).toHaveLength(1);
    expect(bridgePorts).toEqual([renderPort]);
    expect(port.posted.at(-1)).toEqual({
      preview,
      request_id: "request_preview",
      schema_version: 1,
      task_id: "task_preview",
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "preview.completed",
    });
  });

  it("aborts active previews on cancellation and closes invalid transferred ports", async () => {
    const port = new FakeUtilityPort();
    let previewSignal: AbortSignal | undefined;
    let bridgeDisposed = 0;
    createUtilityRuntime(port, clock, {
      previewService: {
        render: async (_input, signal) => {
          previewSignal = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        },
      },
      renderBridge: {
        attach() {},
        dispose() {
          bridgeDisposed += 1;
        },
      },
    });
    port.emit({
      bundle: {
        digest: "b".repeat(64),
        id: "onepix.320x180.test-card",
        version: "1.0.0",
      },
      expected_canvas: { height: 180, width: 320 },
      parameters: {},
      request_id: "request_preview_cancel",
      resource_grants: {},
      schema_version: 1,
      task_id: "task_preview",
      timestamp: "2026-07-18T00:00:00.000Z",
      type: "preview.create",
    });
    await Promise.resolve();
    port.emit({
      request_id: "request_cancel_preview",
      schema_version: 1,
      task_id: "task_preview",
      timestamp: "2026-07-18T00:00:00.000Z",
      type: "task.cancel",
    });
    await settleBackground();
    expect(previewSignal?.aborted).toBe(true);
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "request_preview_cancel",
      type: "preview.failed",
    });

    let closes = 0;
    const unexpectedPort = {
      close() {
        closes += 1;
      },
      off() {},
      on() {},
      start() {},
    };
    port.emit(
      {
        request_id: "request_health_with_port",
        schema_version: 1,
        timestamp: "2026-07-18T00:00:00.000Z",
        type: "health.check",
      },
      [unexpectedPort],
    );
    expect(closes).toBe(1);
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "invalid_command",
      type: "utility.error",
    });

    const runtime = createUtilityRuntime(new FakeUtilityPort(), clock, {
      renderBridge: {
        attach() {},
        dispose() {
          bridgeDisposed += 1;
        },
      },
    });
    runtime.dispose();
    expect(bridgeDisposed).toBe(1);
  });

  it("announces readiness and answers health.check with a strict health.pong", () => {
    const port = new FakeUtilityPort();
    createUtilityRuntime(port, clock);

    expect(port.posted[0]).toMatchObject({
      request_id: "utility_startup",
      type: "health.ready",
    });

    port.emit({
      request_id: "request_health",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "health.check",
    });

    expect(port.posted[1]).toEqual({
      request_id: "request_health",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.pong",
    });
    expect(port.posted.every((event) => utilityEventSchema.safeParse(event).success)).toBe(
      true,
    );
  });

  it("hydrates readiness without reconciling history and routes strict list/get responses", async () => {
    const port = new FakeUtilityPort();
    const calls: string[] = [];
    createUtilityRuntime(port, clock, {
      historyService: {
        async get(taskId, signal) {
          signal.throwIfAborted();
          calls.push(`get:${taskId}`);
          return HISTORY_DETAIL;
        },
        async list(query, signal) {
          signal.throwIfAborted();
          calls.push(`list:${query.sort}`);
          return HISTORY_PAGE;
        },
        async reconcile(signal) {
          calls.push("reconcile:start");
          signal.throwIfAborted();
          calls.push("reconcile:done");
          return {
            indexed: 1,
            legacy_derived: 0,
            repaired_index: false,
            schema_version: 1,
            skipped_invalid: 0,
          };
        },
      },
    });

    port.emit({
      query: HISTORY_QUERY,
      request_id: "history_before_ready",
      schema_version: 1,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.list",
    });
    expect(port.posted.at(-1)).toMatchObject({
      error: { code: "TASK_INTERRUPTED", retryable: true },
      operation: "list",
      request_id: "history_before_ready",
      type: "history.failed",
    });
    expect(port.posted.some(({ type }) => type === "health.ready")).toBe(false);

    await settleBackground();
    expect(calls).toEqual([]);
    expect(port.posted.at(-1)).toMatchObject({ type: "health.ready" });

    port.emit({
      query: HISTORY_QUERY,
      request_id: "history_list_runtime",
      schema_version: 1,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.list",
    });
    port.emit({
      request_id: "history_get_runtime",
      schema_version: 1,
      task_id: HISTORY_TASK_ID,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.get",
    });
    await settleBackground();

    expect(calls).toEqual([
      "list:created_desc",
      `get:${HISTORY_TASK_ID}`,
    ]);
    expect(port.posted).toEqual(expect.arrayContaining([
      expect.objectContaining({
        page: HISTORY_PAGE,
        request_id: "history_list_runtime",
        type: "history.listed",
      }),
      expect.objectContaining({
        detail: HISTORY_DETAIL,
        request_id: "history_get_runtime",
        type: "history.got",
      }),
    ]));
    expect(port.posted.every((event) => utilityEventSchema.safeParse(event).success)).toBe(
      true,
    );
  });

  it("cancels duplicate history requests and sanitizes service failures", async () => {
    const port = new FakeUtilityPort();
    let listAborted = false;
    const runtime = createUtilityRuntime(port, clock, {
      historyService: {
        async get() {
          throw {
            code: "STORAGE_FAILED",
            message: "Read failed at /Users/example/private-task",
            retryable: false,
          };
        },
        list(_query, signal) {
          return new Promise((_, reject) => {
            signal.addEventListener("abort", () => {
              listAborted = true;
              reject({
                code: "TASK_CANCELLED",
                message: "Caller cancelled history read",
                retryable: true,
              });
            }, { once: true });
          });
        },
        async reconcile() {
          return {
            indexed: 0,
            legacy_derived: 0,
            repaired_index: false,
            schema_version: 1,
            skipped_invalid: 0,
          };
        },
      },
    });
    await settleBackground();
    const duplicateCommand = {
      query: HISTORY_QUERY,
      request_id: "history_duplicate_runtime",
      schema_version: 1 as const,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.list" as const,
    };
    port.emit(duplicateCommand);
    port.emit(duplicateCommand);
    await settleBackground();
    expect(listAborted).toBe(true);
    expect(port.posted.filter(({ request_id }) =>
      request_id === duplicateCommand.request_id)).toEqual([
      expect.objectContaining({
        error: {
          code: "TASK_CANCELLED",
          message: "History operation cancelled",
          retryable: true,
        },
        operation: "list",
        type: "history.failed",
      }),
    ]);

    port.emit({
      request_id: "history_failure_runtime",
      schema_version: 1,
      task_id: HISTORY_TASK_ID,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.get",
    });
    await settleBackground();
    const failure = port.posted.at(-1);
    expect(failure).toMatchObject({
      error: {
        code: "STORAGE_FAILED",
        message: "History operation failed",
        retryable: false,
      },
      operation: "get",
      type: "history.failed",
    });
    expect(JSON.stringify(failure)).not.toContain("/Users/example");

    runtime.dispose();
  });

  it("exports through an unexpired one-use grant and rejects expired or reused grants", async () => {
    const port = new FakeUtilityPort();
    const grants: unknown[] = [];
    createUtilityRuntime(port, clock, {
      historyService: {
        async exportTask(grant, signal) {
          signal.throwIfAborted();
          grants.push(grant);
          return HISTORY_EXPORT_RESULT;
        },
        async get() {
          return HISTORY_DETAIL;
        },
        async list() {
          return HISTORY_PAGE;
        },
        async reconcile() {
          return {};
        },
      },
    });
    await settleBackground();
    const grant = {
      destination_path: "/Users/example/history.zip",
      expires_at: "2026-07-11T12:39:56.000Z",
      grant_id: `history_grant_${"c".repeat(32)}`,
      replace: false,
      schema_version: 1 as const,
      task_id: HISTORY_TASK_ID,
    };

    port.emit({
      grant,
      request_id: "history_export_runtime",
      schema_version: 1,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.export",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "history_export_runtime",
      result: HISTORY_EXPORT_RESULT,
      type: "history.exported",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toContain(grant.destination_path);

    port.emit({
      grant,
      request_id: "history_export_reused",
      schema_version: 1,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.export",
    });
    port.emit({
      grant: {
        ...grant,
        expires_at: "2026-07-11T12:34:30.000Z",
        grant_id: `history_grant_${"d".repeat(32)}`,
      },
      request_id: "history_export_expired",
      schema_version: 1,
      timestamp: "2026-07-11T12:30:00.000Z",
      type: "history.export",
    });
    await settleBackground();
    for (const requestId of ["history_export_reused", "history_export_expired"]) {
      expect(port.posted).toContainEqual(expect.objectContaining({
        error: expect.objectContaining({ code: "INPUT_INVALID", retryable: false }),
        operation: "export",
        request_id: requestId,
        type: "history.failed",
      }));
    }
    expect(grants).toEqual([grant]);
  });

  it("routes a cloud task download directly to history without starting a run", async () => {
    const port = new FakeUtilityPort();
    const { input, result } = cloudFixture(HISTORY_TASK_ID);
    createUtilityRuntime(port, clock, {
      historyService: {
        async get() { return HISTORY_DETAIL; },
        async list() { return HISTORY_PAGE; },
        async reconcile() { return {}; },
        async recoverDownload(request, signal) {
          signal.throwIfAborted();
          expect(request).toEqual(input);
          return result;
        },
      },
    });
    await settleBackground();
    port.emit({
      type: "history.recover-download", request_id: "history_cloud_task",
      schema_version: 1, timestamp: HISTORY_TIMESTAMP, input,
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      type: "history.download-recovered", request_id: "history_cloud_task", result,
    });
  });

  it("saves video through an unexpired one-use grant and rejects reuse", async () => {
    const port = new FakeUtilityPort();
    const grants: unknown[] = [];
    createUtilityRuntime(port, clock, {
      historyService: {
        async get() {
          return HISTORY_DETAIL;
        },
        async list() {
          return HISTORY_PAGE;
        },
        async reconcile() {
          return {};
        },
        async saveVideo(grant, signal) {
          signal.throwIfAborted();
          grants.push(grant);
          return HISTORY_VIDEO_SAVE_RESULT;
        },
      },
    });
    await settleBackground();
    const grant = {
      destination_path: "/Users/example/history.mp4",
      expires_at: "2026-07-11T12:39:56.000Z",
      grant_id: `history_grant_${"e".repeat(32)}`,
      replace: false,
      schema_version: 1 as const,
      task_id: HISTORY_TASK_ID,
    };

    port.emit({
      grant,
      request_id: "history_save_video_runtime",
      schema_version: 1,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.save-video",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "history_save_video_runtime",
      result: HISTORY_VIDEO_SAVE_RESULT,
      type: "history.video-saved",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toContain(
      grant.destination_path,
    );

    port.emit({
      grant,
      request_id: "history_save_video_reused",
      schema_version: 1,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.save-video",
    });
    await settleBackground();
    expect(port.posted.at(-1)).toMatchObject({
      error: { code: "INPUT_INVALID", retryable: false },
      operation: "save-video",
      request_id: "history_save_video_reused",
      type: "history.failed",
    });
    expect(grants).toEqual([grant]);
  });

  it("routes deletion and emits only the strict path-free result", async () => {
    const port = new FakeUtilityPort();
    const deleted: TaskId[] = [];
    createUtilityRuntime(port, clock, {
      historyService: {
        async deleteTask(taskId, signal) {
          signal.throwIfAborted();
          deleted.push(taskId);
          return HISTORY_DELETE_RESULT;
        },
        async get() {
          return HISTORY_DETAIL;
        },
        async list() {
          return HISTORY_PAGE;
        },
        async reconcile() {
          return {};
        },
      },
    });
    await settleBackground();

    port.emit({
      request_id: "history_delete_runtime",
      schema_version: 1,
      task_id: HISTORY_TASK_ID,
      timestamp: HISTORY_TIMESTAMP,
      type: "history.delete",
    });
    await settleBackground();

    expect(deleted).toEqual([HISTORY_TASK_ID]);
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "history_delete_runtime",
      result: HISTORY_DELETE_RESULT,
      type: "history.deleted",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toMatch(/path|\/Users/iu);
  });

  it("fails closed without readiness when current task-session hydration fails", async () => {
    const port = new FakeUtilityPort();
    let reconciliationCalls = 0;
    createUtilityRuntime(port, clock, {
      taskSessionService: {
        dispose() {}, async handle() {},
        async initialize() { throw new Error("/Users/example/private hydration failed"); },
      },
      historyService: {
        async get() {
          return HISTORY_DETAIL;
        },
        async list() {
          return HISTORY_PAGE;
        },
        async reconcile() {
          reconciliationCalls += 1;
          throw new Error("unused history reconciliation");
        },
      },
    });

    await settleBackground();

    expect(port.posted).toEqual([
      expect.objectContaining({
        error: {
          code: "UTILITY_INITIALIZATION_FAILED",
          message: "Utility initialization failed",
        },
        type: "utility.error",
      }),
    ]);
    expect(port.listenerCount()).toBe(0);
    expect(reconciliationCalls).toBe(0);
    expect(JSON.stringify(port.posted)).not.toContain("/Users/example");
  });

  it("turns malformed unknown messages into a strict utility.error", () => {
    const port = new FakeUtilityPort();
    createUtilityRuntime(port, clock);
    const attackerRequestId =
      "credential_01j00000000000000000000000 /private/credentials https://provider.example provider-secret";

    port.emit({
      request_id: attackerRequestId,
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "credential.bridge",
      unexpected: "provider-secret",
    });

    const error = port.posted.at(-1);
    expect(error).toEqual({
      error: {
        code: "INVALID_COMMAND",
        message: "Malformed utility command",
      },
      request_id: "invalid_command",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "utility.error",
    });
    expect(utilityEventSchema.safeParse(error).success).toBe(true);
    expect(JSON.stringify(error)).not.toContain("provider-secret");
    expect(JSON.stringify(error)).not.toContain("credential_01j");
    expect(JSON.stringify(error)).not.toContain("/private/credentials");
    expect(JSON.stringify(error)).not.toContain("provider.example");
  });

  it("uses a valid fallback request ID and removes its listener on dispose", () => {
    const port = new FakeUtilityPort();
    const runtime = createUtilityRuntime(port, clock);

    port.emit({ type: "health.check" });
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "invalid_command",
      type: "utility.error",
    });
    expect(utilityEventSchema.safeParse(port.posted.at(-1)).success).toBe(true);

    runtime.dispose();
    runtime.dispose();
    expect(port.listenerCount()).toBe(0);
  });

  it("joins original task-session handles with live adapters after closing ingress", async () => {
    const port = new FakeUtilityPort();
    const pending: Array<{ resolve(): void; reject(error: Error): void }> = [];
    const outcomes: string[] = [];
    let disposed = 0;
    let exitReady = false;
    let drainedOutcomes: unknown;
    let callbacks = 0;
    createUtilityRuntime(port, clock, {
      taskSessionService: {
        initialize: async () => undefined,
        dispose() { disposed += 1; },
        handle() {
          const original = new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
          void original.then(() => outcomes.push("fulfilled"), () => outcomes.push("rejected"));
          return original;
        },
      },
      onShutdown: (...args: unknown[]) => {
        callbacks += 1;
        expect(disposed).toBe(0);
        expect(port.listenerCount()).toBe(1);
        void Promise.resolve(args[0]).then(outcomes => { drainedOutcomes = outcomes; exitReady = true; });
      },
    });
    await settleBackground();
    const get = { schema_version: 1, timestamp: clock.now().toISOString(), type: "task-session.get", request: { schema_version: 1, task_session_id: `task_session_${"a".repeat(26)}` } };
    port.emit({ ...get, request_id: "shutdown_get_1" });
    port.emit({ ...get, request_id: "shutdown_get_2" });
    await settleBackground();
    expect(pending).toHaveLength(2);
    port.emit(shutdownCommand);
    port.emit({ ...get, request_id: "refused_after_shutdown" });
    port.emit(shutdownCommand);
    await settleBackground();
    try {
      expect(callbacks).toBe(1);
      expect(exitReady).toBe(false);
      expect(disposed).toBe(0);
      pending[0]!.resolve();
      await settleBackground();
      expect(exitReady).toBe(false);
      pending[1]!.reject(new Error("literal original service rejection"));
      await settleBackground();
      expect(outcomes).toEqual(["fulfilled", "rejected"]);
      expect(drainedOutcomes).toEqual([{ status: "fulfilled", value: undefined }, { status: "rejected", reason: new Error("literal original service rejection") }]);
      expect(exitReady).toBe(true);
      expect(disposed).toBe(1);
      expect(port.listenerCount()).toBe(0);
      expect(pending).toHaveLength(2);
    } finally {
      for (const original of pending) original.resolve();
      await settleBackground();
    }
  });

  it("disposes transport ownership before invoking shutdown exactly once", () => {
    const port = new FakeUtilityPort();
    const observations: number[] = [];
    createUtilityRuntime(port, clock, {
      onShutdown: () => observations.push(port.listenerCount()),
    });

    port.emit(shutdownCommand);
    port.emit(shutdownCommand);

    expect(observations).toEqual([0]);
    expect(port.listenerCount()).toBe(0);
  });

  it("disposes once and skips readiness when shutdown arrives during registration", () => {
    const posted: UtilityEvent[] = [];
    let disposerCalls = 0;
    const port: UtilityPort = {
      onMessage(listener) {
        listener(shutdownCommand);
        return () => {
          disposerCalls += 1;
        };
      },
      postMessage(message) {
        posted.push(message);
      },
    };

    const runtime = createUtilityRuntime(port, clock);
    runtime.dispose();
    runtime.dispose();

    expect(disposerCalls).toBe(1);
    expect(posted).toEqual([]);
  });

  it("detaches its listener before propagating an initial readiness failure", () => {
    let listenerAttached = false;
    let disposerCalls = 0;
    const port: UtilityPort = {
      onMessage() {
        listenerAttached = true;
        return () => {
          disposerCalls += 1;
          listenerAttached = false;
        };
      },
      postMessage() {
        throw new Error("ready transport failed");
      },
    };

    expect(() => createUtilityRuntime(port, clock)).toThrow("ready transport failed");
    expect(listenerAttached).toBe(false);
    expect(disposerCalls).toBe(1);
  });

  it("detaches its listener when recovered readiness publication fails", async () => {
    const coordinator = new FakeCoordinator();
    let listenerAttached = false;
    let disposerCalls = 0;
    const port: UtilityPort = {
      onMessage() {
        listenerAttached = true;
        return () => {
          disposerCalls += 1;
          listenerAttached = false;
        };
      },
      postMessage() {
        throw new Error("ready transport failed");
      },
    };

    createUtilityRuntime(port, clock, { coordinator });
    await settleBackground();
    expect(listenerAttached).toBe(false);
    expect(disposerCalls).toBe(1);
  });

  it("never posts after disposal even when an adapter retains the listener", () => {
    const posted: UtilityEvent[] = [];
    let retainedListener: ((value: unknown) => void) | undefined;
    const port: UtilityPort = {
      onMessage(listener) {
        retainedListener = listener;
        return () => undefined;
      },
      postMessage(message) {
        posted.push(message);
      },
    };
    const runtime = createUtilityRuntime(port, clock);

    runtime.dispose();
    retainedListener?.({
      request_id: "request_health_after_dispose",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "health.check",
    });

    expect(posted.map(({ type }) => type)).toEqual(["health.ready"]);
  });

  it("hydrates readiness without global interruption or Batch recovery and dispatches exact typed task commands", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    let batchRecoveryCalls = 0;
    coordinator.interrupted = ["task_orphan"];
    createUtilityRuntime(port, clock, {
      agentBatches: {
        cancel: () => false,
        async initialize() {
          batchRecoveryCalls += 1;
          return ["task_recovered_agent_batch"];
        },
      },
      coordinator,
    });

    port.emit({
      request_id: "health_before_recovery",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "health.check",
    });
    expect(port.posted).toEqual([]);
    await settleBackground();
    expect(coordinator.calls).toEqual([]);
    expect(batchRecoveryCalls).toBe(0);
    expect(port.posted.map(({ type }) => type)).toEqual(["health.ready"]);
    expect(port.posted.at(-1)).not.toHaveProperty("recovered_batch_ids");

    port.emit({
      input: PIPELINE_REQUEST,
      request_id: "request_start",
      schema_version: 1,
      task_id: "task_one",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.start",
    });
    port.emit({
      request_id: "request_cancel",
      schema_version: 1,
      task_id: "task_one",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.cancel",
    });
    port.emit({
      request_id: "request_resume",
      schema_version: 1,
      task_id: "task_two",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.resume",
    });
    await settleBackground();
    expect(coordinator.calls).toEqual([
      "start:task_one:asset-based@1.0.0",
      "cancel:task_one",
      "resume:task_two",
    ]);
  });

  it("queues resume behind the active task operation that persists its terminal run", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    let settleStart: (() => void) | undefined;
    coordinator.startOperation = () => new Promise<void>((resolve) => {
      settleStart = resolve;
    });
    createUtilityRuntime(port, clock, { coordinator });
    await settleBackground();

    port.emit({
      input: PIPELINE_REQUEST,
      request_id: "request_start",
      schema_version: 1,
      task_id: "task_resume_race",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.start",
    });
    await settleBackground();
    port.emit({
      request_id: "request_resume",
      schema_version: 1,
      task_id: "task_resume_race",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.resume",
    });
    await settleBackground();

    expect(coordinator.calls).toEqual([
      "start:task_resume_race:asset-based@1.0.0",
    ]);

    settleStart?.();
    await settleBackground();
    expect(coordinator.calls).toEqual([
      "start:task_resume_race:asset-based@1.0.0",
      "resume:task_resume_race",
    ]);
  });

  it("hydrates task sessions without starting media recovery or global interruption", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    const order: string[] = [];
    createUtilityRuntime(port, clock, {
      coordinator,
      mediaRecovery: {
        async recover() {
          order.push("media");
          return {
            interrupted_task_ids: ["task_media"],
            recovered_workspace_count: 1,
            removed_checkpoint_task_ids: [],
            schema_version: 1,
          };
        },
      },
      taskSessionService: {
        dispose() {},
        async handle() {},
        async initialize() {
          order.push("task-session");
        },
      },
    });

    await settleBackground();
    expect(order).toEqual(["task-session"]);
    expect(coordinator.calls).toEqual([]);
    expect(port.posted).toMatchObject([
      { type: "health.ready" },
    ]);
  });

  it("does not invoke startup media recovery even when that operation would fail", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    let recoveryCalls = 0;
    createUtilityRuntime(port, clock, {
      coordinator,
      mediaRecovery: {
        async recover() {
          recoveryCalls += 1;
          throw new Error("raw media recovery secret");
        },
      },
    });

    await settleBackground();
    expect(coordinator.calls).toEqual([]);
    expect(recoveryCalls).toBe(0);
    expect(port.posted).toMatchObject([{ type: "health.ready" }]);
    expect(JSON.stringify(port.posted)).not.toContain("raw media recovery secret");
    expect(port.listenerCount()).toBe(1);
  });

  it("never calls the coordinator for malformed or nested task requests", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    createUtilityRuntime(port, clock, { coordinator });
    await settleBackground();

    port.emit({
      input: { input: PIPELINE_REQUEST, schema_version: 1 },
      request_id: "request_nested",
      schema_version: 1,
      task_id: "task_one",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.start",
    });
    await settleBackground();
    expect(coordinator.calls).toEqual([]);
    expect(port.posted.at(-1)).toMatchObject({
      request_id: "invalid_command",
      type: "utility.error",
    });
  });

  it("turns asynchronous coordinator failures into sanitized task.failed events", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    coordinator.startOperation = async () => {
      throw new Error("raw provider response: secret-upstream-body");
    };
    createUtilityRuntime(port, clock, { coordinator });
    await settleBackground();

    port.emit({
      input: PIPELINE_REQUEST,
      request_id: "request_failed",
      schema_version: 1,
      task_id: "task_failed",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.start",
    });
    await settleBackground();

    expect(port.posted.at(-1)).toMatchObject({
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
      request_id: "request_failed",
      task_id: "task_failed",
      type: "task.failed",
    });
    expect(JSON.stringify(port.posted.at(-1))).not.toContain("secret-upstream-body");
  });

  it("joins accepted active work and releases its listener on shutdown without cancelling", async () => {
    const port = new FakeUtilityPort();
    const coordinator = new FakeCoordinator();
    let settleStart!: () => void;
    coordinator.startOperation = () => new Promise<void>((resolve) => {
      settleStart = resolve;
    });
    let drain: Promise<PromiseSettledResult<void>[]> | undefined;
    let settled = false, shutdownBegun=0;
    const runtime = createUtilityRuntime(port, clock, { coordinator, beginShutdown(){shutdownBegun++;}, onShutdown(original) {
      expect(shutdownBegun).toBe(1);
      drain = original; void original?.then(() => { settled = true; });
    } });
    await settleBackground();
    port.emit({
      input: PIPELINE_REQUEST,
      request_id: "request_active",
      schema_version: 1,
      task_id: "task_active",
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "task.start",
    });
    await Promise.resolve();

    port.emit({ schema_version: 1, request_id: "shutdown_owned", timestamp: HISTORY_TIMESTAMP, type: "utility.shutdown" });
    runtime.dispose();
    await settleBackground();
    expect(port.listenerCount()).toBe(1);
    expect(coordinator.calls).toEqual(["start:task_active:asset-based@1.0.0"]);
    expect(settled).toBe(false);
    expect(shutdownBegun).toBe(1);
    expect(drain).toBeDefined();
    settleStart();
    expect(await drain).toEqual([{ status: "fulfilled", value: undefined }]);
    expect(settled).toBe(true);
    expect(port.listenerCount()).toBe(0);
  });

  it.each(["ok", "sync-throw", "async-reject"] as const)("publishes ordered path-free Batch snapshots with activity projection %s and completes after an item failure", async projection => {
    const port = new FakeUtilityPort();
    const batchService = new FakeBatchService();
    const observedOutcomes: string[] = [];
    const observedActivities: unknown[] = [];
    const result = batchResult(["succeeded", "failed", "succeeded"]);
    batchService.executeOperation = async (_signal, observer) => {
      for (const item of result.items) {
        if (item.task_id === null) continue;
        observer.itemStarted(item.index, item.task_id);
        observer.itemSettled(item);
      }
      observer.summaryReady(result);
      return result;
    };
    createUtilityRuntime(port, clock, {
      batchService,
      taskSessionService: {
        dispose() {},
        async handle() {},
        async initialize() {},
        observeBatchActivity(activity) {
          expect(port.posted.at(-1)).toMatchObject({ activity });
          observedActivities.push(activity);
          if (projection === "sync-throw") throw Error("Projection unavailable");
          return projection === "async-reject" ? Promise.reject(Error("Projection unavailable")) : Promise.resolve();
        },
        async observeRunOutcome(taskId, outcome) {
          observedOutcomes.push(`${taskId}:${outcome}`);
        },
      },
    });
    await settleBackground();
    port.posted.length = 0;

    port.emit({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0", "task_child_1", "task_child_2"],
      input: BATCH_INPUT,
      request_id: "request_batch_start",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.start",
    });
    await settleBackground();

    expect(batchService.calls).toEqual([
      "execute:task_batch:task_child_0,task_child_1,task_child_2",
    ]);
    const events = port.posted.filter((event) => event.type === "batch.event");
    expect(observedActivities).toEqual(events.map(event => event.activity));
    expect(events.map((event) => event.activity.phase)).toEqual([
      "running",
      "running",
      "running",
      "running",
      "running",
      "running",
      "running",
      "completed",
    ]);
    expect(events.at(-1)?.activity).toMatchObject({
      active_index: null,
      completed: 3,
      items: [
        { index: 0, status: "succeeded", task_id: "task_child_0" },
        { error: { code: "WORKFLOW_FAILED" }, index: 1, status: "failed", task_id: "task_child_1" },
        { index: 2, status: "succeeded", task_id: "task_child_2" },
      ],
      phase: "completed",
      total: 3,
    });
    expect(JSON.stringify(events)).not.toMatch(/output|topic|private|path/iu);
    expect(observedOutcomes).toEqual(["task_batch:completed"]);
  });

  it("rejects a concurrent Batch without invoking a second execution", async () => {
    const port = new FakeUtilityPort();
    const batchService = new FakeBatchService();
    const pending = Promise.withResolvers<BatchCreateOutputV1>();
    const observedActivities: unknown[] = [];
    batchService.executeOperation = () => pending.promise;
    const runtime = createUtilityRuntime(port, clock, { batchService, taskSessionService: {
      dispose() {}, async handle() {}, async initialize() {},
      async observeBatchActivity(activity) { observedActivities.push(activity); },
    } });
    await settleBackground();
    port.posted.length = 0;

    port.emit({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0", "task_child_1", "task_child_2"],
      input: BATCH_INPUT,
      request_id: "request_batch_first",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.start",
    });
    port.emit({
      batch_id: "task_other_batch",
      child_task_ids: ["task_other_0", "task_other_1", "task_other_2"],
      input: BATCH_INPUT,
      request_id: "request_batch_second",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.start",
    });
    await settleBackground();

    expect(batchService.calls).toHaveLength(1);
    expect(observedActivities).toEqual(port.posted.flatMap(event => event.type === "batch.event" || event.type === "batch.failed" ? [event.activity] : []));
    expect(port.posted.at(-1)).toMatchObject({
      activity: {
        batch_id: "task_other_batch",
        completed: 0,
        error: { code: "INPUT_INVALID", retryable: false },
        phase: "failed",
      },
      batch_id: "task_other_batch",
      type: "batch.failed",
    });
    runtime.dispose();
    pending.resolve(batchResult(["succeeded", "succeeded", "succeeded"]));
  });

  it("keeps explicit Batch cancellation idempotent and joins Batch work on shutdown", async () => {
    const port = new FakeUtilityPort();
    const batchService = new FakeBatchService();
    const observedActivities: unknown[] = [];
    let disposedSignal: AbortSignal | undefined;
    batchService.executeOperation = (signal, observer) =>
      new Promise<BatchCreateOutputV1>((resolve) => {
        disposedSignal = signal;
        observer.itemStarted(0, "task_child_0");
        signal.addEventListener("abort", () => {
          const result = batchResult(["cancelled", "not_started", "not_started"]);
          observer.itemSettled(result.items[0]!);
          observer.summaryReady(result);
          resolve(result);
        }, { once: true });
      });
    const runtime = createUtilityRuntime(port, clock, { batchService, taskSessionService: {
      dispose() {}, async handle() {}, async initialize() {},
      async observeBatchActivity(activity) { observedActivities.push(activity); },
    } });
    await settleBackground();
    port.posted.length = 0;
    port.emit({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0", "task_child_1", "task_child_2"],
      input: BATCH_INPUT,
      request_id: "request_batch_start",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.start",
    });
    await Promise.resolve();
    for (const requestId of ["request_batch_cancel", "request_batch_cancel_again"]) {
      port.emit({
        batch_id: "task_batch",
        request_id: requestId,
        schema_version: 1,
        timestamp: "2026-07-11T12:00:00.000Z",
        type: "batch.cancel",
      });
    }
    await settleBackground();

    const cancelling = port.posted.flatMap((event) =>
      event.type === "batch.event" && event.activity.phase === "cancelling"
        ? [event.activity]
        : []
    );
    expect(cancelling.map((activity) => activity.active_index)).toEqual([0, null]);
    expect(observedActivities).toEqual(port.posted.flatMap(event => event.type === "batch.event" || event.type === "batch.failed" ? [event.activity] : []));
    expect(port.posted.at(-1)).toMatchObject({
      activity: {
        items: [
          { status: "cancelled" },
          { status: "not_started" },
          { status: "not_started" },
        ],
        phase: "cancelled",
      },
      type: "batch.event",
    });

    const second = new FakeBatchService();
    let secondSignal: AbortSignal | undefined;
    const originalBatch = Promise.withResolvers<BatchCreateOutputV1>();
    second.executeOperation = async (signal) => {
      secondSignal = signal;
      return originalBatch.promise;
    };
    const secondPort = new FakeUtilityPort();
    let batchDrain: Promise<PromiseSettledResult<void>[]> | undefined;
    let drained = false;
    const secondRuntime = createUtilityRuntime(secondPort, clock, {
      batchService: second,
      onShutdown(original) { batchDrain = original; void original?.then(() => { drained = true; }); },
    });
    await settleBackground();
    secondPort.emit({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0", "task_child_1", "task_child_2"],
      input: BATCH_INPUT,
      request_id: "request_batch_dispose",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.start",
    });
    await Promise.resolve();
    secondPort.emit({ schema_version: 1, request_id: "shutdown_batch", timestamp: HISTORY_TIMESTAMP, type: "utility.shutdown" });
    secondRuntime.dispose();
    expect(disposedSignal?.aborted).toBe(true);
    expect(secondSignal?.aborted).toBe(false);
    expect(drained).toBe(false);
    expect(batchDrain).toBeDefined();
    originalBatch.resolve(batchResult(["succeeded", "succeeded", "succeeded"]));
    expect(await batchDrain).toEqual([{ status: "fulfilled", value: undefined }]);
    expect(drained).toBe(true);
    runtime.dispose();
  });

  it("forwards cancellation for an Agent-owned Batch outside the direct Batch slot", async () => {
    const port = new FakeUtilityPort();
    const cancelled: string[] = [];
    createUtilityRuntime(port, clock, {
      agentBatches: {
        cancel(batchId) {
          cancelled.push(batchId);
          return true;
        },
      },
    });
    await settleBackground();

    port.emit({
      batch_id: "task_agent_batch",
      request_id: "request_agent_batch_cancel",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.cancel",
    });
    await settleBackground();

    expect(cancelled).toEqual(["task_agent_batch"]);
  });

  it("emits one sanitized failed terminal snapshot after summary storage failure", async () => {
    const port = new FakeUtilityPort();
    const batchService = new FakeBatchService();
    const result = batchResult(["succeeded", "failed", "succeeded"]);
    batchService.executeOperation = async (_signal, observer) => {
      for (const item of result.items) {
        if (item.task_id === null) continue;
        observer.itemStarted(item.index, item.task_id);
        observer.itemSettled(item);
      }
      observer.summaryReady(result);
      throw {
        code: "STORAGE_FAILED",
        message: "/private/batches/task_batch provider-secret",
        retryable: false,
      };
    };
    createUtilityRuntime(port, clock, { batchService });
    await settleBackground();
    port.posted.length = 0;
    port.emit({
      batch_id: "task_batch",
      child_task_ids: ["task_child_0", "task_child_1", "task_child_2"],
      input: BATCH_INPUT,
      request_id: "request_batch_storage",
      schema_version: 1,
      timestamp: "2026-07-11T12:00:00.000Z",
      type: "batch.start",
    });
    await settleBackground();

    const terminal = port.posted.filter((event) => event.type === "batch.failed");
    expect(terminal).toHaveLength(1);
    expect(batchActivitySchema.parse(terminal[0]?.activity)).toMatchObject({
      completed: 3,
      error: {
        code: "STORAGE_FAILED",
        message: "Batch summary storage failed",
        retryable: false,
      },
      phase: "failed",
    });
    expect(JSON.stringify(terminal)).not.toMatch(/provider-secret|\/private|output|topic/iu);
  });

  it("publishes only strict persisted TaskEvent records", async () => {
    const port = new FakeUtilityPort();
    const publisher = createUtilityTaskEventPublisher(port, clock);
    const record: TaskEventRecordV1 = {
      event: {
        pipeline_id: "asset-based",
        pipeline_version: "1.0.0",
        schema_version: 1,
        sequence: 0,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "pipeline.started",
      },
      journal_sequence: 0,
      kind: "pipeline",
      schema_version: 1,
      task_id: "task_publish",
    };

    await publisher.publish(record);
    expect(port.posted).toEqual([{
      event: record,
      request_id: "task_event_task_publish_0",
      schema_version: 1,
      task_id: "task_publish",
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "task.event",
    }]);
  });
});

describe("UtilityPipelineExecutionAdapter", () => {
  it("joins a targeted interrupted original without releasing unknown bindings, snapshots or terminal resource usage", async()=>{
    const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),aborted=Promise.withResolvers<void>();
    const clock={now:()=>new Date("2026-10-04T00:00:00.000Z")};
    const lifecycle:string[]=[],events:unknown[]=[];const snapshot=providerTaskSnapshot(88),lease=providerTaskLease(snapshot,lifecycle);
    const adapter=new UtilityPipelineExecutionAdapter({clock,services:{},registry:{get:()=>undefined},taskRuns:{loadRun:async()=>undefined},
      resourceUsage:{observePipelineEvent:async()=>{lifecycle.push("usage");}},
      providerTasks:{providers:{retainCurrent:()=>lease,restore:async()=>lease},bindings:{completeTask:async()=>{lifecycle.push("complete-bindings");}},snapshots:{loadForTask:async()=>snapshot,saveForTask:async()=>{lifecycle.push("save-pin");},removeForTask:async()=>{lifecycle.push("remove-pin");}},standardTaskServices:{create:candidate=>({definition:{},lease:candidate,snapshot:candidate.snapshot,services:{}} as never)}},
      createRunner:observer=>({resume:async()=>{throw Error("unexpected resume");},run:async request=>{started.resolve();request.signal.addEventListener("abort",()=>aborted.resolve(),{once:true});await aborted.promise;await release.promise;await observer.onEvent({kind:"pipeline",event:{schema_version:1,sequence:0,timestamp:clock.now().toISOString(),type:"pipeline.cancelled",error:{code:"TASK_CANCELLED",message:"Runner aborted",retryable:false}}});throw Error("aborted worker");}})});
    const original=adapter.start("task_interruption",STANDARD_REQUEST,{onEvent:async event=>{events.push(event);}});await started.promise;
    let drained=false;const stop=adapter.interrupt("task_interruption").then(()=>{drained=true;});await aborted.promise;expect(drained).toBe(false);
    release.resolve();await stop;expect(await original).toMatchObject({status:"interrupted",error:{code:"TASK_INTERRUPTED"}});
    expect(events).toEqual([]);expect(lifecycle).toEqual(["save-pin","release"]);
  });
  const failedRun: TaskRunV1 = {
    created_at: "2026-07-11T12:00:00.000Z",
    error: { code: "WORKFLOW_FAILED", message: "Pipeline execution failed", retryable: false },
    pipeline_id: "asset-based",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status: "failed",
    task_id: "task_resume",
    updated_at: "2026-07-11T12:10:00.000Z",
  };

  function createExecutionHarness(definition: object | false = {}) {
    const lookups: Array<[string, string]> = [];
    const runCalls: unknown[] = [];
    const resumeCalls: unknown[] = [];
    const payloads: TaskEventPayloadV1[] = [];
    const runs = new Map<TaskId, TaskRunV1>([[failedRun.task_id, failedRun]]);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: (_observer) => ({
        run: async (request) => {
          runCalls.push(request);
          return { output: { artifact: "done" } };
        },
        resume: async (request) => {
          resumeCalls.push(request);
          return { output: { artifact: "resumed" } };
        },
      }),
      registry: {
        get: (id, version) => {
          lookups.push([id, version]);
          return definition === false ? undefined : definition;
        },
      },
      services: Object.freeze({}),
      taskRuns: { loadRun: async (taskId) => runs.get(taskId) },
    });
    const observer = {
      onEvent: async (payload: TaskEventPayloadV1) => {
        payloads.push(payload);
      },
    };
    return { adapter, lookups, observer, payloads, resumeCalls, runCalls };
  }

  it("looks up an exact pipeline identity and passes only request.input to the Runner", async () => {
    const harness = createExecutionHarness();
    await expect(harness.adapter.start("task_start", PIPELINE_REQUEST, harness.observer)).resolves.toEqual({
      output: { artifact: "done" },
      status: "completed",
    });
    expect(harness.lookups).toEqual([["asset-based", "1.0.0"]]);
    expect(harness.runCalls).toEqual([expect.objectContaining({
      input: PIPELINE_REQUEST.input,
      taskId: "task_start",
    })]);
  });

  it("records pipeline active lifecycle before publishing each observed event", async () => {
    const ordering: string[] = [];
    const scopes: unknown[] = [];
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: (observer) => ({
        run: async () => {
          await observer.onEvent({
            event: {
              pipeline_id: "asset-based",
              pipeline_version: "1.0.0",
              schema_version: 1,
              sequence: 0,
              timestamp: "2026-07-11T12:34:56.000Z",
              type: "pipeline.started",
            },
            kind: "pipeline",
          });
          await observer.onEvent({
            event: {
              output: null,
              schema_version: 1,
              sequence: 1,
              timestamp: "2026-07-11T12:34:57.000Z",
              type: "pipeline.completed",
            },
            kind: "pipeline",
          });
          return { output: null };
        },
        resume: async () => ({ output: null }),
      }),
      registry: { get: () => ({}) },
      resourceUsage: {
        async observePipelineEvent(taskId, event, scope) {
          ordering.push(`usage:${taskId}:${event.type}`);
          scopes.push(scope);
        },
      },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start("task_active_usage", PIPELINE_REQUEST, {
      async onEvent(payload) {
        if (payload.kind === "pipeline") {
          ordering.push(`publish:${payload.event.type}`);
        }
      },
    })).resolves.toMatchObject({ status: "completed" });
    expect(ordering).toEqual([
      "usage:task_active_usage:pipeline.started",
      "publish:pipeline.started",
      "usage:task_active_usage:pipeline.completed",
      "publish:pipeline.completed",
    ]);
    expect(scopes).toEqual([
      { id: expect.any(String), resume: false },
      scopes[0],
    ]);
  });

  it.each(["pipeline.resumed", "pipeline.completed"] as const)("preserves a usage-recording failure at %s", async (failureAt) => {
    const clock = { now: () => new Date("2026-11-26T00:00:00.000Z") };
    const observed: string[] = [];
    const published: TaskEventPayloadV1[] = [];
    const resumed: TaskEventPayloadV1 = { kind: "pipeline", event: {
      type: "pipeline.resumed", sequence: 0, schema_version: 1,
      pipeline_id: failedRun.pipeline_id, pipeline_version: failedRun.pipeline_version,
      timestamp: clock.now().toISOString(),
    } };
    const adapter = new UtilityPipelineExecutionAdapter({
      clock,
      createRunner: observer => ({
        async run() { throw Error("expected resume"); },
        async resume() {
          await observer.onEvent(resumed);
          await observer.onEvent({ kind: "pipeline", event: {
            type: "pipeline.completed", sequence: 1, schema_version: 1,
            timestamp: clock.now().toISOString(), output: null,
          } });
          return { output: null };
        },
      }),
      registry: { get: () => ({}) },
      resourceUsage: { async observePipelineEvent(_taskId, event) {
        observed.push(event.type);
        if (event.type === failureAt || event.type === "pipeline.failed") throw Error("private usage-store details");
      } },
      services: {},
      taskRuns: { loadRun: async () => failedRun },
    });

    const error = { code: "WORKFLOW_FAILED", message: "Pipeline resource usage could not be recorded", retryable: false };
    await expect(adapter.resume(failedRun.task_id, { onEvent: async event => { published.push(event); } }))
      .resolves.toEqual({ status: "failed", error });
    const started = failureAt === "pipeline.completed";
    expect(observed).toEqual(started ? ["pipeline.resumed", "pipeline.completed"] : ["pipeline.resumed"]);
    expect(published).toEqual([...(started ? [resumed] : []), { kind: "pipeline", event: {
      type: "pipeline.failed", sequence: started ? 1 : 0, schema_version: 1,
      timestamp: clock.now().toISOString(), error,
    } }]);
  });

  it("pairs exact local definitions and services with configured providers without accessing any provider dependency", async () => {
    const definition = Object.freeze({ pipeline: "asset fixture" });
    const services = Object.freeze({ services: "asset fixture" });
    const localLookups: Array<[string, string]> = [];
    const runCalls: Array<{ definition: unknown; services: object }> = [];
    const resumeCalls: Array<{ definition: unknown; services: object }> = [];
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          runCalls.push(request);
          return { output: null };
        },
        resume: async (request) => {
          resumeCalls.push(request);
          return { output: null };
        },
      }),
      localTasks: {
        create(id, version) {
          localLookups.push([id, version]);
          return id === "asset-based" && version === "1.0.0"
            ? { definition, services }
            : undefined;
        },
      },
      providerTasks: new Proxy({} as NonNullable<ConstructorParameters<typeof UtilityPipelineExecutionAdapter>[0]["providerTasks"]>, { get() { throw new Error("local accessed provider dependency"); } }),
      registry: { get: () => undefined },
      services: Object.freeze({ services: "fallback" }),
      taskRuns: { loadRun: async () => failedRun },
    });
    const observer = { onEvent: async () => undefined };

    await expect(adapter.start("task_start", PIPELINE_REQUEST, observer))
      .resolves.toMatchObject({ status: "completed" });
    await expect(adapter.resume("task_resume", observer))
      .resolves.toMatchObject({ status: "completed" });

    expect(localLookups).toEqual([
      ["asset-based", "1.0.0"],
      ["asset-based", "1.0.0"],
    ]);
    expect(runCalls).toEqual([expect.objectContaining({ definition, services })]);
    expect(resumeCalls).toEqual([expect.objectContaining({ definition, services })]);
  });

  it("reuses one exact local Digital Human definition and services after interruption", async () => {
    const definition = Object.freeze({ id: "digital-human", version: "1.0.0" });
    const services = Object.freeze({ assets: "digital-human-fixture" });
    const calls: Array<{ definition: unknown; services: object }> = [];
    const run = {
      ...failedRun,
      pipeline_id: "digital-human",
      pipeline_version: "1.0.0",
    } as TaskRunV1;
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          calls.push(request);
          return { output: null };
        },
        resume: async (request) => {
          calls.push(request);
          return { output: null };
        },
      }),
      localTasks: {
        create(id, version) {
          return id === "digital-human" && version === "1.0.0"
            ? { definition, services }
            : undefined;
        },
      },
      registry: { get: () => undefined },
      services: Object.freeze({}),
      taskRuns: { loadRun: async () => run },
    });
    const observer = { onEvent: async () => undefined };

    await expect(adapter.start("task_start", DIGITAL_HUMAN_REQUEST, observer))
      .resolves.toMatchObject({ status: "completed" });
    await expect(adapter.resume("task_resume", observer))
      .resolves.toMatchObject({ status: "completed" });
    expect(calls).toEqual([
      expect.objectContaining({ definition, services }),
      expect.objectContaining({ definition, services }),
    ]);
    expect(calls[0]?.definition).toBe(calls[1]?.definition);
    expect(calls[0]?.services).toBe(calls[1]?.services);
  });

  it("reuses one exact local Image-to-Video definition and services after interruption", async () => {
    const definition = Object.freeze({ id: "image-to-video", version: "1.0.0" });
    const services = Object.freeze({ generation: "image-to-video-fixture" });
    const calls: Array<{ definition: unknown; services: object }> = [];
    const run = {
      ...failedRun,
      pipeline_id: "image-to-video",
      pipeline_version: "1.0.0",
    } as TaskRunV1;
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          calls.push(request);
          return { output: null };
        },
        resume: async (request) => {
          calls.push(request);
          return { output: null };
        },
      }),
      localTasks: {
        create(id, version) {
          return id === "image-to-video" && version === "1.0.0"
            ? { definition, services }
            : undefined;
        },
      },
      registry: { get: () => undefined },
      services: Object.freeze({}),
      taskRuns: { loadRun: async () => run },
    });
    const observer = { onEvent: async () => undefined };

    await expect(adapter.start("task_start", IMAGE_TO_VIDEO_REQUEST, observer))
      .resolves.toMatchObject({ status: "completed" });
    await expect(adapter.resume("task_resume", observer))
      .resolves.toMatchObject({ status: "completed" });
    expect(calls).toEqual([
      expect.objectContaining({ definition, services }),
      expect.objectContaining({ definition, services }),
    ]);
    expect(calls[0]?.definition).toBe(calls[1]?.definition);
    expect(calls[0]?.services).toBe(calls[1]?.services);
  });

  it("reuses one exact local Action Transfer definition and services after interruption", async () => {
    const definition = Object.freeze({ id: "action-transfer", version: "1.0.0" });
    const services = Object.freeze({ generation: "action-transfer-fixture" });
    const calls: Array<{ definition: unknown; services: object }> = [];
    const run = {
      ...failedRun,
      pipeline_id: "action-transfer",
      pipeline_version: "1.0.0",
    } as TaskRunV1;
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          calls.push(request);
          return { output: null };
        },
        resume: async (request) => {
          calls.push(request);
          return { output: null };
        },
      }),
      localTasks: {
        create(id, version) {
          return id === "action-transfer" && version === "1.0.0"
            ? { definition, services }
            : undefined;
        },
      },
      registry: { get: () => undefined },
      services: Object.freeze({}),
      taskRuns: { loadRun: async () => run },
    });
    const observer = { onEvent: async () => undefined };

    await expect(adapter.start("task_start", ACTION_TRANSFER_REQUEST, observer))
      .resolves.toMatchObject({ status: "completed" });
    await expect(adapter.resume("task_resume", observer))
      .resolves.toMatchObject({ status: "completed" });
    expect(calls).toEqual([
      expect.objectContaining({ definition, services }),
      expect.objectContaining({ definition, services }),
    ]);
    expect(calls[0]?.definition).toBe(calls[1]?.definition);
    expect(calls[0]?.services).toBe(calls[1]?.services);
  });

  it("returns and emits a sanitized PIPELINE_NOT_FOUND failure", async () => {
    const harness = createExecutionHarness(false);
    await expect(harness.adapter.start("task_missing", PIPELINE_REQUEST, harness.observer)).resolves.toMatchObject({
      error: { code: "PIPELINE_NOT_FOUND", retryable: false },
      status: "failed",
    });
    expect(harness.payloads).toEqual([
      expect.objectContaining({
        event: expect.objectContaining({
          error: expect.objectContaining({ code: "PIPELINE_NOT_FOUND" }),
          type: "pipeline.failed",
        }),
        kind: "pipeline",
      }),
    ]);
    expect(harness.runCalls).toEqual([]);
  });

  it("aborts only the requested active task", async () => {
    const signals = new Map<TaskId, AbortSignal>();
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          signals.set(request.taskId, request.signal);
          await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
          throw { code: "TASK_CANCELLED", message: "Task cancelled", retryable: false };
        },
        resume: async () => ({ output: null }),
      }),
      registry: { get: () => ({}) },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });
    const observer = { onEvent: async () => undefined };
    const first = adapter.start("task_alpha", PIPELINE_REQUEST, observer);
    const second = adapter.start("task_beta", PIPELINE_REQUEST, observer);
    await Promise.resolve();
    await adapter.cancel("task_alpha");
    expect(signals.get("task_alpha")?.aborted).toBe(true);
    expect(signals.get("task_beta")?.aborted).toBe(false);
    await adapter.cancel("task_beta");
    await Promise.all([first, second]);
  });

  it("loads persisted pipeline identity for resume and sanitizes Runner failures", async () => {
    const harness = createExecutionHarness();
    await expect(harness.adapter.resume("task_resume", harness.observer)).resolves.toEqual({
      output: { artifact: "resumed" },
      status: "completed",
    });
    expect(harness.lookups).toEqual([["asset-based", "1.0.0"]]);
    expect(harness.resumeCalls).toEqual([expect.objectContaining({ taskId: "task_resume" })]);

    const failing = createExecutionHarness();
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async () => ({ output: null }),
        resume: async () => {
          throw new Error("raw provider response: secret-checkpoint-body");
        },
      }),
      registry: { get: () => ({}) },
      services: {},
      taskRuns: { loadRun: async () => failedRun },
    });
    await expect(adapter.resume("task_resume", failing.observer)).resolves.toMatchObject({
      error: { code: "WORKFLOW_FAILED", message: "Pipeline execution failed" },
      status: "failed",
    });
    expect(JSON.stringify(failing.payloads)).not.toContain("secret-checkpoint-body");
  });

  it("emits a fallback failure when terminal observer publication rejects", async () => {
    let deliveries = 0;
    const payloads: TaskEventPayloadV1[] = [];
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: (observer) => ({
        run: async () => {
          await observer.onEvent({
            event: {
              output: null,
              schema_version: 1,
              sequence: 4,
              timestamp: "2026-07-11T12:34:56.000Z",
              type: "pipeline.completed",
            },
            kind: "pipeline",
          });
          return { output: null };
        },
        resume: async () => ({ output: null }),
      }),
      registry: { get: () => ({}) },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });
    const observer = {
      onEvent: async (payload: TaskEventPayloadV1) => {
        payloads.push(payload);
        deliveries += 1;
        if (deliveries === 1) {
          throw new Error("task event transport failed");
        }
      },
    };

    await expect(adapter.start("task_publish_failure", PIPELINE_REQUEST, observer)).resolves.toMatchObject({
      error: { code: "WORKFLOW_FAILED" },
      status: "failed",
    });
    expect(payloads.map((payload) =>
      payload.kind === "pipeline" ? payload.event.type : "trace"
    )).toEqual([
      "pipeline.completed",
      "pipeline.failed",
    ]);
    expect(payloads[1]).toMatchObject({ event: { sequence: 5 } });
  });

  it("saves the retained snapshot before task construction and removes it after completion", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(11);
    const speechSelection = {
      model_id: "speech-snapshot-11",
      profile_id: "provider_profile_01j00000000000000000000011",
      provider_id: "speech-provider-11",
    };
    const lease = providerTaskLease(snapshot, lifecycle, {
      speech: speechSelection,
    });
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          lifecycle.push(`run:${String((request.definition as { id: string }).id)}`);
          return { output: { artifact: "provider-bound" } };
        },
        resume: async () => {
          throw new TypeError("Unexpected resume");
        },
      }),
      providerTasks: {
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => {
            throw new TypeError("Unexpected restore");
          },
          retainCurrent: () => {
            lifecycle.push("retain");
            return lease;
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => {
            lifecycle.push("remove");
          },
          saveForTask: async (_taskId, saved) => {
            lifecycle.push(`save:${saved.snapshot_id}`);
          },
        },
        standardTaskServices: {
          create(candidate) {
            expect(candidate.defaults.speech).toEqual(speechSelection);
            lifecycle.push(`factory:${candidate.snapshot_id}`);
            return {
              definition: { id: "provider-standard" },
              lease: candidate,
              services: { content: "provider-bound" },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
      },
      registry: { get: () => ({ id: "shared-standard" }) },
      services: { content: "shared" },
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start(
      "task_provider_start",
      STANDARD_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toEqual({
      output: { artifact: "provider-bound" },
      status: "completed",
    });
    expect(lifecycle).toEqual([
      "retain",
      `save:${snapshot.snapshot_id}`,
      `factory:${snapshot.snapshot_id}`,
      "run:provider-standard",
      "release",
      "remove",
    ]);
  });

  it("runs every pinned Batch child against one retained snapshot after active settings change", async () => {
    const firstSnapshot = providerTaskSnapshot(31);
    const secondSnapshot = providerTaskSnapshot(32);
    const factorySnapshots: string[] = [];
    const savedSnapshots: string[] = [];
    const retainSnapshots: string[] = [];
    let activeSnapshot = firstSnapshot;
    const leaseFor = (snapshot: ProviderConfigSnapshot): ProviderRegistryLease => {
      let released = false;
      return {
        catalog: [],
        defaults: {},
        release() {
          if (released) throw new Error("Lease released more than once");
          released = true;
        },
        resolveImage() { throw new TypeError("Unexpected image resolution"); },
        resolveSpeech() { throw new TypeError("Unexpected speech resolution"); },
        resolveTranscription() { throw new TypeError("Unexpected transcription resolution"); },
        resolveText() { throw new TypeError("Unexpected text resolution"); },
        resolveVideo() { throw new TypeError("Unexpected video resolution"); },
        resolveVision() { throw new TypeError("Unexpected vision resolution"); },
        resolveWorkflow() { throw new TypeError("Unexpected workflow resolution"); },
        retain: () => leaseFor(snapshot),
        snapshot,
        snapshot_id: snapshot.snapshot_id,
        videoInputRoles() { throw new TypeError("Unexpected video role resolution"); },
        workflow_catalog: [],
      } as ProviderRegistryLease;
    };
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async () => ({ output: null }),
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => {
            throw new TypeError("Unexpected restore");
          },
          retainCurrent: () => {
            retainSnapshots.push(activeSnapshot.snapshot_id);
            return leaseFor(activeSnapshot);
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => undefined,
          saveForTask: async (_taskId, snapshot) => {
            savedSnapshots.push(snapshot.snapshot_id);
          },
        },
        standardTaskServices: {
          create(lease) {
            factorySnapshots.push(lease.snapshot_id);
            return {
              definition: { id: "provider-standard" },
              lease,
              services: {},
              snapshot: lease.snapshot,
            } as never;
          },
        },
      },
      registry: { get: () => ({ id: "shared-standard" }) },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });
    const retained = await adapter.retainForTasks([
      "task_batch_first",
      "task_batch_second",
    ]);
    await retained.activate();
    activeSnapshot = secondSnapshot;

    try {
      await adapter.start(
        "task_batch_first",
        STANDARD_REQUEST,
        { onEvent: async () => undefined },
      );
      await adapter.start(
        "task_batch_second",
        STANDARD_REQUEST,
        { onEvent: async () => undefined },
      );
    } finally {
      await retained.release();
    }

    expect(retainSnapshots).toEqual([firstSnapshot.snapshot_id]);
    expect(savedSnapshots).toEqual([
      firstSnapshot.snapshot_id,
      firstSnapshot.snapshot_id,
    ]);
    expect(factorySnapshots).toEqual([
      firstSnapshot.snapshot_id,
      firstSnapshot.snapshot_id,
    ]);
  });

  it("uses an idempotent no-op Batch retention in deterministic local fixture execution", async () => {
    const harness = createExecutionHarness();

    await expect(harness.adapter.retainForTasks([
      "task_fixture_duplicate",
      "task_fixture_duplicate",
    ])).rejects.toBeDefined();
    const retained = await harness.adapter.retainForTasks([
      "task_fixture_first",
      "task_fixture_second",
    ]);
    await retained.release();
    await retained.release();

    await expect(harness.adapter.start(
      "task_fixture_first",
      STANDARD_REQUEST,
      harness.observer,
    )).resolves.toMatchObject({ status: "completed" });
    await expect(harness.adapter.start(
      "task_fixture_second",
      STANDARD_REQUEST,
      harness.observer,
    )).resolves.toMatchObject({ status: "completed" });
  });

  it("pins Agent Batch children with the Agent provider snapshot scope", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(33);
    const leaseFor = (): ProviderRegistryLease => {
      let released = false;
      const unsupported = () => { throw new TypeError("Unexpected resolution"); };
      return {
        catalog: [],
        defaults: {},
        release() {
          if (released) throw new Error("Lease released more than once");
          released = true;
          lifecycle.push("release");
        },
        resolveImage: unsupported,
        resolveSpeech: unsupported,
        resolveTranscription: unsupported,
        resolveText: unsupported,
        resolveVideo: unsupported,
        resolveVision: unsupported,
        resolveWorkflow: unsupported,
        retain: leaseFor,
        snapshot,
        snapshot_id: snapshot.snapshot_id,
        videoInputRoles: unsupported,
        workflow_catalog: [],
      } as ProviderRegistryLease;
    };
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-08-25T00:00:00.000Z") },
      createRunner: () => ({
        run: async () => ({ output: { artifact: "agent-provider-bound" } }),
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainAgentCurrent: () => {
            lifecycle.push("retain-agent");
            return leaseFor();
          },
          retainCurrent: () => { throw new TypeError("Direct lease used"); },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => { lifecycle.push("remove"); },
          saveForTask: async () => { lifecycle.push("save"); },
        },
        standardTaskServices: {
          create(lease) {
            lifecycle.push(`factory:${lease.snapshot_id}`);
            return { definition: {}, lease, services: {}, snapshot: lease.snapshot } as never;
          },
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });
    const retained = await adapter.retainForTasks(
      ["task_agent_batch_child"],
      "agent-interactive",
    );
    await retained.activate();

    try {
      await expect(adapter.start(
        "task_agent_batch_child",
        STANDARD_REQUEST,
        "agent-interactive",
        { onEvent: async () => undefined },
      )).resolves.toEqual({ output: { artifact: "agent-provider-bound" }, status: "completed" });
    } finally {
      await retained.release();
    }

    expect(lifecycle).toEqual([
      "retain-agent",
      "save",
      `factory:${snapshot.snapshot_id}`,
      "release",
      "remove",
      "release",
    ]);
  });

  it("restores a crashed Agent Batch from its exact persisted snapshot", async () => {
    const oldSnapshot = providerTaskSnapshot(34);
    const currentSnapshot = providerTaskSnapshot(35);
    const stored = new Map<TaskId, ProviderConfigSnapshot>();
    const lifecycle: string[] = [];
    const leaseFor = (snapshot: ProviderConfigSnapshot): ProviderRegistryLease => {
      const unsupported = () => { throw new TypeError("Unexpected resolution"); };
      let released = false;
      return {
        catalog: [],
        defaults: {},
        release() {
          if (released) throw new Error("Lease released more than once");
          released = true;
          lifecycle.push(`release:${snapshot.snapshot_id}`);
        },
        resolveImage: unsupported,
        resolveSpeech: unsupported,
        resolveTranscription: unsupported,
        resolveText: unsupported,
        resolveVideo: unsupported,
        resolveVision: unsupported,
        resolveWorkflow: unsupported,
        retain: () => leaseFor(snapshot),
        snapshot,
        snapshot_id: snapshot.snapshot_id,
        videoInputRoles: unsupported,
        workflow_catalog: [],
      } as ProviderRegistryLease;
    };
    const dependencies = {
      bindings: new WorkflowTaskBindingStore(),
      providers: {
        restore: async (snapshot: ProviderConfigSnapshot) => {
          lifecycle.push(`restore:${snapshot.snapshot_id}`);
          return leaseFor(snapshot);
        },
        retainAgentCurrent: () => {
          lifecycle.push(`current:${currentSnapshot.snapshot_id}`);
          return leaseFor(currentSnapshot);
        },
        retainCurrent: () => { throw new TypeError("Direct lease used"); },
      },
      snapshots: {
        loadForTask: async (taskId: TaskId) => stored.get(taskId),
        removeForTask: async (taskId: TaskId) => { stored.delete(taskId); },
        saveForTask: async (taskId: TaskId, snapshot: ProviderConfigSnapshot) => {
          stored.set(taskId, snapshot);
        },
      },
      standardTaskServices: {
        create(lease: ProviderRegistryLease) {
          lifecycle.push(`factory:${lease.snapshot_id}`);
          return { definition: {}, lease, services: {}, snapshot: lease.snapshot } as never;
        },
      },
    };
    stored.set("task_recovered_child", oldSnapshot);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-08-25T00:00:00.000Z") },
      createRunner: () => ({
        run: async () => ({ output: { artifact: "recovered" } }),
        resume: async () => ({ output: null }),
      }),
      providerTasks: dependencies,
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });
    const retained = await adapter.retainForTasks(
      ["task_recovered_child"],
      "agent-interactive",
      { recoverySnapshot: oldSnapshot },
    );

    try {
      await expect(adapter.start(
        "task_recovered_child",
        STANDARD_REQUEST,
        "agent-interactive",
        { onEvent: async () => undefined },
      )).resolves.toEqual({ output: { artifact: "recovered" }, status: "completed" });
    } finally {
      await retained.release();
    }

    expect(lifecycle).toContain(`restore:${oldSnapshot.snapshot_id}`);
    expect(lifecycle).toContain(`factory:${oldSnapshot.snapshot_id}`);
    expect(lifecycle).not.toContain(`current:${currentSnapshot.snapshot_id}`);
    expect(stored.size).toBe(0);
  });

  it("removes recovered Batch snapshots only after every stored identity matches", async () => {
    const expected = providerTaskSnapshot(36);
    const foreign = providerTaskSnapshot(37);
    const stored = new Map<TaskId, ProviderConfigSnapshot>([
      ["task_cleanup_first", expected],
      ["task_cleanup_second", foreign],
    ]);
    const unsupported = () => { throw new TypeError("Unexpected provider call"); };
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-08-25T00:00:00.000Z") },
      createRunner: () => ({
        run: async () => ({ output: null }),
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainCurrent: unsupported,
        },
        snapshots: {
          loadForTask: async (taskId) => stored.get(taskId),
          removeForTask: async (taskId) => { stored.delete(taskId); },
          saveForTask: async () => { throw new TypeError("Unexpected save"); },
        },
        standardTaskServices: {
          create: unsupported,
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.removeForTasks(
      ["task_cleanup_first", "task_cleanup_second"],
      expected.snapshot_id,
    )).rejects.toBeDefined();
    expect([...stored.keys()]).toEqual([
      "task_cleanup_first",
      "task_cleanup_second",
    ]);

    stored.set("task_cleanup_second", expected);
    await expect(adapter.removeForTasks(
      ["task_cleanup_first", "task_cleanup_second"],
      expected.snapshot_id,
    )).resolves.toBeUndefined();
    expect(stored.size).toBe(0);
  });

  it("routes asset-based tasks through their snapshot-bound service factory", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(18);
    const lease = providerTaskLease(snapshot, lifecycle);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          lifecycle.push(`run:${String((request.definition as { id: string }).id)}`);
          return { output: { artifact: "asset-based" } };
        },
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        assetBasedTaskServices: {
          create(candidate) {
            lifecycle.push(`asset-factory:${candidate.snapshot_id}`);
            return {
              definition: { id: "provider-asset-based" },
              lease: candidate,
              services: { assets: "provider-bound" },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainCurrent: () => {
            lifecycle.push("retain");
            return lease;
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => { lifecycle.push("remove"); },
          saveForTask: async () => { lifecycle.push("save"); },
        },
        standardTaskServices: {
          create() {
            throw new TypeError("Standard factory must not receive AssetBased tasks");
          },
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start(
      "task_provider_asset_based",
      PIPELINE_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toEqual({
      output: { artifact: "asset-based" },
      status: "completed",
    });
    expect(lifecycle).toEqual([
      "retain",
      "save",
      `asset-factory:${snapshot.snapshot_id}`,
      "run:provider-asset-based",
      "release",
      "remove",
    ]);
  });

  it("routes only digital-human@1.0.0 through its snapshot-bound service factory", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(19);
    const lease = providerTaskLease(snapshot, lifecycle);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          lifecycle.push(`run:${String((request.definition as { id: string }).id)}`);
          return { output: { artifact: "digital-human" } };
        },
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        bindings: new WorkflowTaskBindingStore(),
        digitalHumanTaskServices: {
          create(candidate) {
            lifecycle.push(`digital-human-factory:${candidate.snapshot_id}`);
            return {
              definition: { id: "provider-digital-human" },
              lease: candidate,
              services: { assets: "provider-bound" },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainCurrent: () => {
            lifecycle.push("retain");
            return lease;
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => { lifecycle.push("remove"); },
          saveForTask: async () => { lifecycle.push("save"); },
        },
        standardTaskServices: {
          create() {
            throw new TypeError("Standard factory must not receive Digital Human tasks");
          },
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start(
      "task_provider_digital_human",
      DIGITAL_HUMAN_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toEqual({
      output: { artifact: "digital-human" },
      status: "completed",
    });
    await expect(adapter.start(
      "task_provider_digital_human_wrong_version",
      { ...DIGITAL_HUMAN_REQUEST, pipeline_version: "1.0.1" },
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({
      error: { code: "PIPELINE_NOT_FOUND" },
      status: "failed",
    });
    expect(lifecycle).toEqual([
      "retain",
      "save",
      `digital-human-factory:${snapshot.snapshot_id}`,
      "run:provider-digital-human",
      "release",
      "remove",
    ]);
  });

  it("routes only image-to-video@1.0.0 through its snapshot-bound service factory", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(20);
    const lease = providerTaskLease(snapshot, lifecycle);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          lifecycle.push(`run:${String((request.definition as { id: string }).id)}`);
          return { output: { artifact: "image-to-video" } };
        },
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        bindings: new WorkflowTaskBindingStore(),
        imageToVideoTaskServices: {
          create(candidate) {
            lifecycle.push(`image-to-video-factory:${candidate.snapshot_id}`);
            return {
              definition: { id: "provider-image-to-video" },
              lease: candidate,
              services: { generation: "provider-bound" },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainCurrent: () => {
            lifecycle.push("retain");
            return lease;
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => { lifecycle.push("remove"); },
          saveForTask: async () => { lifecycle.push("save"); },
        },
        standardTaskServices: {
          create() {
            throw new TypeError("Standard factory must not receive Image-to-Video tasks");
          },
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start(
      "task_provider_image_to_video",
      IMAGE_TO_VIDEO_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toEqual({
      output: { artifact: "image-to-video" },
      status: "completed",
    });
    await expect(adapter.start(
      "task_provider_image_to_video_wrong_version",
      { ...IMAGE_TO_VIDEO_REQUEST, pipeline_version: "1.0.1" },
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({
      error: { code: "PIPELINE_NOT_FOUND" },
      status: "failed",
    });
    expect(lifecycle).toEqual([
      "retain",
      "save",
      `image-to-video-factory:${snapshot.snapshot_id}`,
      "run:provider-image-to-video",
      "release",
      "remove",
    ]);
  });

  it("routes audio-transcription@1.0.0 through an Agent-scoped snapshot factory", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(22);
    const lease = providerTaskLease(snapshot, lifecycle);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-08-23T06:00:00.000Z") },
      createRunner: () => ({
        run: async (request) => {
          lifecycle.push(`run:${String((request.definition as { id: string }).id)}`);
          return { output: { transcript: "onePix" } };
        },
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        audioTranscriptionTaskServices: {
          create(candidate) {
            lifecycle.push(`transcription-factory:${candidate.snapshot_id}`);
            return {
              definition: { id: "provider-audio-transcription" },
              lease: candidate,
              services: { transcription: "provider-bound" },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainAgentCurrent: () => {
            lifecycle.push("retain-agent");
            return lease;
          },
          retainCurrent: () => {
            throw new TypeError("Direct lease must not receive transcription");
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => { lifecycle.push("remove"); },
          saveForTask: async () => { lifecycle.push("save"); },
        },
        standardTaskServices: {
          create() {
            throw new TypeError("Standard factory must not receive transcription");
          },
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start(
      "task_provider_audio_transcription",
      AUDIO_TRANSCRIPTION_REQUEST,
      "agent-interactive",
      { onEvent: async () => undefined },
    )).resolves.toEqual({
      output: { transcript: "onePix" },
      status: "completed",
    });
    expect(lifecycle).toEqual([
      "retain-agent",
      "save",
      `transcription-factory:${snapshot.snapshot_id}`,
      "run:provider-audio-transcription",
      "release",
      "remove",
    ]);
  });

  it("routes only action-transfer@1.0.0 through its snapshot-bound service factory", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(21);
    const lease = providerTaskLease(snapshot, lifecycle);
    const adapter = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createRunner: () => ({
        run: async (request) => {
          lifecycle.push(`run:${String((request.definition as { id: string }).id)}`);
          return { output: { artifact: "action-transfer" } };
        },
        resume: async () => ({ output: null }),
      }),
      providerTasks: {
        actionTransferTaskServices: {
          create(candidate) {
            lifecycle.push(`action-transfer-factory:${candidate.snapshot_id}`);
            return {
              definition: { id: "provider-action-transfer" },
              lease: candidate,
              services: { generation: "provider-bound" },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
        bindings: new WorkflowTaskBindingStore(),
        providers: {
          restore: async () => { throw new TypeError("Unexpected restore"); },
          retainCurrent: () => {
            lifecycle.push("retain");
            return lease;
          },
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async () => { lifecycle.push("remove"); },
          saveForTask: async () => { lifecycle.push("save"); },
        },
        standardTaskServices: {
          create() {
            throw new TypeError("Standard factory must not receive Action Transfer tasks");
          },
        },
      },
      registry: { get: () => undefined },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });

    await expect(adapter.start(
      "task_provider_action_transfer",
      ACTION_TRANSFER_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toEqual({
      output: { artifact: "action-transfer" },
      status: "completed",
    });
    await expect(adapter.start(
      "task_provider_action_transfer_wrong_version",
      { ...ACTION_TRANSFER_REQUEST, pipeline_version: "1.0.1" },
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({
      error: { code: "PIPELINE_NOT_FOUND" },
      status: "failed",
    });
    expect(lifecycle).toEqual([
      "retain",
      "save",
      `action-transfer-factory:${snapshot.snapshot_id}`,
      "run:provider-action-transfer",
      "release",
      "remove",
    ]);
  });

  it("preserves the provider snapshot while a direct-media recovery remains durable", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(16);
    const adapter = providerExecutionAdapter({
      hasRecoverableTask: async (taskId, leasedSnapshot) => {
        expect(leasedSnapshot).toEqual(snapshot);
        lifecycle.push(`recoverable:${taskId}:${leasedSnapshot.snapshot_id}`);
        return true;
      },
      lease: providerTaskLease(snapshot, lifecycle),
      lifecycle,
    });

    await expect(adapter.start(
      "task_provider_direct_recovery",
      STANDARD_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "completed" });

    expect(lifecycle).toEqual([
      "retain",
      "save",
      `factory:${snapshot.snapshot_id}`,
      `run:${snapshot.snapshot_id}`,
      "release",
      `recoverable:task_provider_direct_recovery:${snapshot.snapshot_id}`,
    ]);
  });

  it("fails closed by preserving the snapshot when recovery discovery is unreadable", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(17);
    const adapter = providerExecutionAdapter({
      hasRecoverableTask: async () => {
        lifecycle.push("recoverable:error");
        throw new Error("binding persistence unavailable");
      },
      lease: providerTaskLease(snapshot, lifecycle),
      lifecycle,
    });

    await expect(adapter.start(
      "task_provider_direct_recovery_error",
      STANDARD_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "completed" });
    expect(lifecycle.at(-1)).toBe("recoverable:error");
    expect(lifecycle).not.toContain("remove");
  });

  it("retains the Agent Registry projection only for Agent-scoped starts", async () => {
    const lifecycle: string[] = [];
    const adapter = providerExecutionAdapter({ lifecycle });

    await expect(adapter.start(
      "task_provider_agent_scope",
      STANDARD_REQUEST,
      "agent-interactive",
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "completed" });
    expect(lifecycle[0]).toBe("retain-agent");
    expect(lifecycle).not.toContain("retain");

    const rejectedLifecycle: string[] = [];
    const rejected = providerExecutionAdapter({ lifecycle: rejectedLifecycle });
    await expect(rejected.start(
      "task_provider_forged_scope",
      STANDARD_REQUEST,
      "batch" as never,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "failed" });
    expect(rejectedLifecycle).toEqual([]);
  });

  it("restores the persisted Agent scope and rejects missing scope before restore", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(18);
    const lease = providerTaskLease(snapshot, lifecycle);
    const run = {
      ...failedRun,
      pipeline_id: "standard",
      provider_invocation_scope: "agent-interactive",
      task_id: "task_provider_agent_resume",
    } as TaskRunV1;
    const adapter = providerExecutionAdapter({
      lifecycle,
      load: async () => snapshot,
      restore: async (_snapshot, _taskId, scope) => {
        lifecycle.push(`restore-scope:${String(scope)}`);
        return lease;
      },
      run,
    });
    await expect(adapter.resume(
      run.task_id,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "completed" });
    expect(lifecycle).toContain("restore-scope:agent-interactive");

    const rejectedLifecycle: string[] = [];
    const missing = {
      ...run,
      provider_invocation_scope: undefined,
    } as unknown as TaskRunV1;
    const rejected = providerExecutionAdapter({
      lifecycle: rejectedLifecycle,
      load: async () => snapshot,
      restore: async () => {
        rejectedLifecycle.push("unexpected-restore");
        return lease;
      },
      run: missing,
    });
    await expect(rejected.resume(
      missing.task_id,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "failed" });
    expect(rejectedLifecycle).not.toContain("unexpected-restore");
  });

  it("resumes only the exact persisted snapshot and never falls back to current", async () => {
    const lifecycle: string[] = [];
    const oldSnapshot = providerTaskSnapshot(12);
    const oldLease = providerTaskLease(oldSnapshot, lifecycle);
    const run = {
      ...failedRun,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      task_id: "task_provider_resume",
    } as TaskRunV1;
    const adapter = providerExecutionAdapter({
      lifecycle,
      load: async () => oldSnapshot,
      restore: async (snapshot) => {
        lifecycle.push(`restore:${snapshot.snapshot_id}`);
        return oldLease;
      },
      run,
    });

    await expect(adapter.resume(
      run.task_id,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "completed" });
    expect(lifecycle).toEqual([
      `load:${run.task_id}`,
      `restore:${oldSnapshot.snapshot_id}`,
      `factory:${oldSnapshot.snapshot_id}`,
      `resume:${oldSnapshot.snapshot_id}`,
      "release",
      "remove",
    ]);
  });

  it.each([
    ["Registry restore", "restore", "task_provider_restore_retry"],
    ["service creation", "service", "task_provider_service_retry"],
    ["Runner creation", "runner", "task_provider_runner_retry"],
  ] as const)("retains durable recovery when %s fails before Runner and recovers on retry", async (
    _label,
    failureAt,
    taskId,
  ) => {
    const lifecycle: string[] = [];
    const oldSnapshot = providerTaskSnapshot(15);
    const provisionalMapping = runningHubWorkflowBundleSchema.parse({
      descriptor: {
        adapter: { id: "runninghub", version: "1.0.0" },
        capabilities: ["image"],
        digest: "0".repeat(64),
        display_name: "Recovery Fixture",
        model_id: "workflow-runtime",
        parameter_schema: { properties: {}, type: "object" },
        provider_id: "runninghub",
        supports_cancel: false,
        version: "1.0.0",
        workflow_id: "image-flux",
      },
      inputs: [],
      kind: "runninghub",
      outputs: [{ media_kind: "image", node_id: "1", output: "images" }],
      provider_digest: "b".repeat(64),
      remote_workflow_ref: "1983427617984585729",
      source_sha256: "c".repeat(64),
      source_workflow_digest: "d".repeat(64),
    });
    const mapping = runningHubWorkflowBundleSchema.parse({
      ...provisionalMapping,
      descriptor: {
        ...provisionalMapping.descriptor,
        digest: runningHubMappingDigest(provisionalMapping),
      },
    });
    const binding = {
      ...providerTaskBinding(taskId, "123456789"),
      adapter: { id: "runninghub", version: "1.0.0" },
      snapshot_id: oldSnapshot.snapshot_id,
      workflow_digest: mapping.descriptor.digest,
    } as const;
    let bindingDocument: unknown;
    const bindingPersistence = {
      async load(): Promise<unknown> {
        return structuredClone(bindingDocument);
      },
      async update(transform: (current: unknown) => unknown): Promise<void> {
        bindingDocument = structuredClone(
          transform(structuredClone(bindingDocument)),
        );
      },
    };
    await new WorkflowTaskBindingStore(bindingPersistence).bind(
      binding,
      { kind: "runninghub", mapping },
    );
    let storedSnapshot: ProviderConfigSnapshot | undefined = oldSnapshot;
    let restoreAttempts = 0;
    const run = {
      ...failedRun,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      task_id: taskId,
    } as TaskRunV1;
    const adapter = providerExecutionAdapter({
      bindings: {
        async completeTask(completedTaskId) {
          lifecycle.push(`complete:${completedTaskId}`);
          await new WorkflowTaskBindingStore(bindingPersistence)
            .completeTask(completedTaskId);
        },
      },
      lease: providerTaskLease(oldSnapshot, lifecycle),
      lifecycle,
      load: async () => storedSnapshot,
      ...(failureAt === "restore" ? {} : { preRunnerFailure: failureAt }),
      remove: async (removedTaskId) => {
        lifecycle.push(`remove:${removedTaskId}`);
        storedSnapshot = undefined;
      },
      restore: async (snapshot) => {
        restoreAttempts += 1;
        lifecycle.push(`restore:${snapshot.snapshot_id}:${restoreAttempts}`);
        if (failureAt === "restore" && restoreAttempts === 1) {
          throw {
            code: "PROVIDER_TRANSIENT",
            message: "Provider restore temporarily unavailable",
            retryable: true,
          };
        }
        return providerTaskLease(oldSnapshot, lifecycle);
      },
      run,
    });

    await expect(adapter.resume(
      run.task_id,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({
      error: { code: "PROVIDER_TRANSIENT", retryable: true },
      status: "failed",
    });
    expect(lifecycle.filter((entry) => entry.startsWith("resume:"))).toEqual([]);
    await expect(new WorkflowTaskBindingStore(bindingPersistence).require(
      providerTaskOwnership(binding),
    )).resolves.toEqual(binding);
    expect(storedSnapshot).toEqual(oldSnapshot);

    await expect(adapter.resume(
      run.task_id,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ status: "completed" });
    expect(lifecycle.filter((entry) => entry.startsWith("resume:")))
      .toEqual([`resume:${oldSnapshot.snapshot_id}`]);
    await expect(new WorkflowTaskBindingStore(bindingPersistence).require(
      providerTaskOwnership(binding),
    )).rejects.toBeInstanceOf(ProviderOperationError);
    expect(storedSnapshot).toBeUndefined();
    expect(lifecycle.slice(-3)).toEqual([
      "release",
      `complete:${taskId}`,
      `remove:${taskId}`,
    ]);
  });

  it("fails closed on a missing resume snapshot and still applies terminal cleanup", async () => {
    const lifecycle: string[] = [];
    const run = {
      ...failedRun,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      task_id: "task_provider_missing",
    } as TaskRunV1;
    const adapter = providerExecutionAdapter({
      lifecycle,
      load: async () => undefined,
      restore: async () => {
        lifecycle.push("unexpected-restore");
        throw new TypeError("Unexpected restore");
      },
      run,
    });

    await expect(adapter.resume(
      run.task_id,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({
      error: { code: "WORKFLOW_FAILED" },
      status: "failed",
    });
    expect(lifecycle).toEqual([
      `load:${run.task_id}`,
      "remove",
    ]);
  });

  it("releases once and removes the snapshot when cancellation wins during save", async () => {
    const lifecycle: string[] = [];
    const snapshot = providerTaskSnapshot(13);
    const lease = providerTaskLease(snapshot, lifecycle);
    let finishSave!: () => void;
    const saveBlocked = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    const adapter = providerExecutionAdapter({
      lifecycle,
      lease,
      save: async () => {
        lifecycle.push("save-started");
        await saveBlocked;
        lifecycle.push("save-finished");
      },
    });
    const observer = { onEvent: async () => undefined };
    const pending = adapter.start(
      "task_provider_cancel_acquire",
      STANDARD_REQUEST,
      observer,
    );
    await Promise.resolve();
    await adapter.cancel("task_provider_cancel_acquire");
    finishSave();

    await expect(pending).resolves.toMatchObject({
      error: { code: "TASK_CANCELLED" },
      status: "cancelled",
    });
    expect(lifecycle).toEqual([
      "retain",
      "save-started",
      "save-finished",
      "release",
      "remove",
    ]);
  });

  it("releases once and removes snapshots for save, factory, and Runner failures", async () => {
    for (const failureAt of ["save", "factory", "runner"] as const) {
      const lifecycle: string[] = [];
      const adapter = providerExecutionAdapter({ failureAt, lifecycle });

      await expect(adapter.start(
        `task_provider_${failureAt}`,
        STANDARD_REQUEST,
        { onEvent: async () => undefined },
      )).resolves.toMatchObject({ status: "failed" });
      expect(lifecycle.filter((entry) => entry === "release")).toHaveLength(1);
      expect(lifecycle.at(-1)).toBe("remove");
    }
  });

  it("keeps bindings while Runner retry work is active and removes only the exhausted task", async () => {
    const lifecycle: string[] = [];
    const bindings = new WorkflowTaskBindingStore();
    const failed = providerTaskBinding("task_provider_retry_exhausted", "shared-remote");
    const concurrent = {
      ...providerTaskBinding("task_provider_concurrent", "shared-remote"),
      adapter: { id: "runninghub", version: "1.0.0" },
    } as const;
    await bindings.bind(failed);
    await bindings.bind(concurrent);
    let rejectRunner!: (error: unknown) => void;
    let runnerStarted!: () => void;
    const started = new Promise<void>((resolve) => { runnerStarted = resolve; });
    const adapter = providerExecutionAdapter({
      bindings,
      execute: () => new Promise((_resolve, reject) => {
        rejectRunner = reject;
        runnerStarted();
      }),
      lifecycle,
    });

    const pending = adapter.start(
      failed.task_id,
      STANDARD_REQUEST,
      { onEvent: async () => undefined },
    );
    await started;
    await expect(bindings.require(providerTaskOwnership(failed))).resolves.toEqual(failed);
    await expect(bindings.require(providerTaskOwnership(concurrent))).resolves.toEqual(concurrent);

    rejectRunner(new Error("retry budget exhausted"));
    await expect(pending).resolves.toMatchObject({ status: "failed" });
    await expect(bindings.require(providerTaskOwnership(failed)))
      .rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.require(providerTaskOwnership(concurrent))).resolves.toEqual(concurrent);
  });

  it("removes only the cancelled task binding after cancellation becomes terminal", async () => {
    const lifecycle: string[] = [];
    const bindings = new WorkflowTaskBindingStore();
    const cancelled = providerTaskBinding("task_provider_cancel_terminal", "shared-cancel");
    const concurrent = {
      ...providerTaskBinding("task_provider_cancel_concurrent", "shared-cancel"),
      adapter: { id: "runninghub", version: "1.0.0" },
    } as const;
    await bindings.bind(cancelled);
    await bindings.bind(concurrent);
    let finishSave!: () => void;
    const saveBlocked = new Promise<void>((resolve) => { finishSave = resolve; });
    const adapter = providerExecutionAdapter({
      bindings,
      lifecycle,
      save: async () => { await saveBlocked; },
    });

    const pending = adapter.start(
      cancelled.task_id,
      STANDARD_REQUEST,
      { onEvent: async () => undefined },
    );
    await Promise.resolve();
    await adapter.cancel(cancelled.task_id);
    await expect(bindings.require(providerTaskOwnership(cancelled))).resolves.toEqual(cancelled);
    finishSave();

    await expect(pending).resolves.toMatchObject({ status: "cancelled" });
    await expect(bindings.require(providerTaskOwnership(cancelled)))
      .rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.require(providerTaskOwnership(concurrent))).resolves.toEqual(concurrent);
  });

  it.each([
    ["timeout", "PROVIDER_TRANSIENT"],
    ["rate-limit", "PROVIDER_RATE_LIMITED"],
    ["upstream", "PROVIDER_TRANSIENT"],
  ] as const)("removes bindings after exhausted %s failure", async (label, code) => {
    const taskId = `task_provider_terminal_${label.replace("-", "_")}`;
    const binding = providerTaskBinding(taskId, `remote-${label}`);
    const bindings = new WorkflowTaskBindingStore();
    await bindings.bind(binding);
    const adapter = providerExecutionAdapter({
      bindings,
      execute: async () => {
        throw { code, message: "Provider retry budget exhausted", retryable: true };
      },
      lifecycle: [],
    });

    await expect(adapter.start(
      binding.task_id,
      STANDARD_REQUEST,
      { onEvent: async () => undefined },
    )).resolves.toMatchObject({ error: { code }, status: "failed" });
    await expect(bindings.require(providerTaskOwnership(binding)))
      .rejects.toBeInstanceOf(ProviderOperationError);
  });
});

function providerTaskSnapshot(revision: number): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: [],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

function providerTaskBinding(
  taskId: string,
  externalTaskRef: string,
): WorkflowTaskBinding {
  return {
    adapter: { id: "comfyui", version: "1.0.0" },
    external_task_ref: externalTaskRef,
    profile_id: "provider_profile_01j00000000000000000000000",
    snapshot_id: providerTaskSnapshot(14).snapshot_id,
    submitted_at: "2026-08-01T00:00:00.000Z",
    task_id: taskId,
    workflow_digest: "a".repeat(64),
  } as WorkflowTaskBinding;
}

function providerTaskOwnership(binding: WorkflowTaskBinding): WorkflowTaskOwnership {
  return {
    adapter: binding.adapter,
    external_task_ref: binding.external_task_ref,
    profile_id: binding.profile_id,
    snapshot_id: binding.snapshot_id,
    task_id: binding.task_id,
    workflow_digest: binding.workflow_digest,
  };
}

function providerTaskLease(
  snapshot: ProviderConfigSnapshot,
  lifecycle: string[],
  defaults: ProviderRegistryLease["defaults"] = {},
): ProviderRegistryLease {
  const unsupported = () => {
    throw new TypeError("Capability resolution is not part of this test");
  };
  let released = false;
  const lease = {
    catalog: [],
    defaults,
    release() {
      if (released) throw new Error("Lease released more than once");
      released = true;
      lifecycle.push("release");
    },
    resolveImage: unsupported,
    resolveSpeech: unsupported,
    resolveTranscription: unsupported,
    resolveText: unsupported,
    videoInputRoles: unsupported,
    resolveVideo: unsupported,
    resolveVision: unsupported,
    resolveWorkflow: unsupported,
    retain() {
      return lease;
    },
    snapshot,
    snapshot_id: snapshot.snapshot_id,
    workflow_catalog: [],
  } as ProviderRegistryLease;
  return lease;
}

function providerExecutionAdapter(options: {
  readonly checkpoints?:Pick<CheckpointStore,"load">;
  readonly bindings?: {
    completeTask(taskId: TaskId): Promise<void>;
  };
  readonly execute?: () => Promise<import("../src/utility/runtime.js").UtilityPipelineRunnerResult>;
  readonly failureAt?: "factory" | "runner" | "save";
  readonly hasRecoverableTask?: (
    taskId: TaskId,
    snapshot: ProviderConfigSnapshot,
  ) => Promise<boolean>;
  readonly lease?: ProviderRegistryLease;
  readonly lifecycle: string[];
  readonly load?: (
    taskId: TaskId,
  ) => Promise<ProviderConfigSnapshot | undefined>;
  readonly preRunnerFailure?: "runner" | "service";
  readonly remove?: (taskId: TaskId) => Promise<void>;
  readonly restore?: (
    snapshot: ProviderConfigSnapshot,
    taskId: TaskId,
    scope?: "agent-interactive" | "direct",
  ) => Promise<ProviderRegistryLease>;
  readonly run?: TaskRunV1;
  readonly save?: (
    taskId: TaskId,
    snapshot: ProviderConfigSnapshot,
  ) => Promise<void>;
}): UtilityPipelineExecutionAdapter {
  const snapshot = options.lease?.snapshot ?? providerTaskSnapshot(14);
  const lease = options.lease ?? providerTaskLease(snapshot, options.lifecycle);
  const bindings = options.bindings ?? new WorkflowTaskBindingStore();
  let taskSnapshotId = snapshot.snapshot_id;
  let preRunnerFailureThrown = false;
  const throwPreRunnerFailure = (phase: "runner" | "service") => {
    if (options.preRunnerFailure !== phase || preRunnerFailureThrown) return;
    preRunnerFailureThrown = true;
    throw {
      code: "PROVIDER_TRANSIENT",
      message: "Provider setup temporarily unavailable",
      retryable: true,
    };
  };
  return new UtilityPipelineExecutionAdapter({
    clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
    createRunner: () => {
      throwPreRunnerFailure("runner");
      return {
        run: async () => {
          options.lifecycle.push(`run:${taskSnapshotId}`);
          if (options.execute !== undefined) return options.execute();
          if (options.failureAt === "runner") {
            throw new Error("raw Runner failure");
          }
          return { output: null };
        },
        resume: async () => {
          options.lifecycle.push(`resume:${taskSnapshotId}`);
          return { output: null };
        },
      };
    },
    providerTasks: {
      bindings: {
        completeTask: bindings.completeTask.bind(bindings),
        ...(options.hasRecoverableTask === undefined
          ? {}
          : { hasRecoverableTask: options.hasRecoverableTask }),
      },
      providers: {
        restore: options.restore ?? (async () => lease),
        retainAgentCurrent: () => {
          options.lifecycle.push("retain-agent");
          return lease;
        },
        retainCurrent: () => {
          options.lifecycle.push("retain");
          return lease;
        },
      },
      snapshots: {
        loadForTask: async (taskId: TaskId) => {
          options.lifecycle.push(`load:${taskId}`);
          return options.load?.(taskId);
        },
        removeForTask: options.remove ?? (async () => {
          options.lifecycle.push("remove");
        }),
        saveForTask: options.save ?? (async () => {
          options.lifecycle.push("save");
          if (options.failureAt === "save") {
            throw new Error("raw snapshot save failure");
          }
        }),
      },
      standardTaskServices: {
        create(candidate: ProviderRegistryLease) {
          taskSnapshotId = candidate.snapshot_id;
          options.lifecycle.push(`factory:${candidate.snapshot_id}`);
          throwPreRunnerFailure("service");
          if (options.failureAt === "factory") {
            throw new Error("raw factory failure");
          }
          return {
            definition: { id: "provider-standard" },
            lease: candidate,
            services: {},
            snapshot: candidate.snapshot,
          } as never;
        },
      },
    },
    registry: { get: () => ({ id: "shared-standard" }) },
    services: {},
    ...(options.checkpoints?{checkpoints:options.checkpoints}:{}),
    taskRuns: { loadRun: async () => options.run },
  });
}
it("routes task.start and its explicit session binding through the trusted creation entry", async () => {
  const port=new FakeUtilityPort(); const coordinator=new FakeCoordinator();
  const calls:unknown[]=[];
  const clock={now:()=>new Date("2026-09-07T00:00:00Z")};
  createUtilityRuntime(port,clock,{coordinator,creation:{async start(...args){calls.push(args);}}});
  await settleBackground();
  port.emit({input:PIPELINE_REQUEST,request_id:"entry_start",schema_version:1,task_id:"task_entry",task_session_id:`task_session_${"a".repeat(26)}`,timestamp:clock.now().toISOString(),type:"task.start"});
  await settleBackground();
  expect(calls).toEqual([["task_entry",PIPELINE_REQUEST,`task_session_${"a".repeat(26)}`]]);
  expect(coordinator.calls.some(call=>call.startsWith("start:"))).toBe(false);
});
it("forwards the explicit manual generation authorization into the trusted direct entry",async()=>{
 const port=new FakeUtilityPort(),calls:unknown[][]=[];
 const clock={now:()=>new Date("2026-09-08T00:00:00Z")};
 const coordinator=new FakeCoordinator();
 createUtilityRuntime(port,clock,{coordinator,creation:{async start(...args){calls.push(args);}}});
 await settleBackground();
 const creation_authorization={schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard"],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed"}}};
 port.emit({input:PIPELINE_REQUEST,creation_authorization,request_id:"entry_budget",schema_version:1,task_id:"task_budget",task_session_id:`task_session_${"a".repeat(26)}`,timestamp:clock.now().toISOString(),type:"task.start"});await settleBackground();
 expect(calls).toEqual([["task_budget",PIPELINE_REQUEST,`task_session_${"a".repeat(26)}`,{creation_authorization}]]);
});
it("routes direct cancellation and restart recovery through creation ownership",async()=>{
 const port=new FakeUtilityPort();const coordinator=new FakeCoordinator();const calls:string[]=[];
 const clock={now:()=>new Date("2026-09-07T00:00:00Z")};
 createUtilityRuntime(port,clock,{coordinator,creation:{async start(){},async cancel(id:string){calls.push(`cancel:${id}`);},async resume(id:string){calls.push(`recover:${id}`);}}});
 await settleBackground();
 for(const type of ["task.cancel","task.resume"])port.emit({type,request_id:type,schema_version:1,task_id:"task_entry",timestamp:clock.now().toISOString()});
 await settleBackground();expect(calls).toEqual(["cancel:task_entry","recover:task_entry"]);expect(coordinator.calls.filter(call=>call.includes("task_entry"))).toEqual([]);
});
it("keeps local failures and cancellation isolated from configured provider recovery state",async()=>{
 for(const mode of ["failure","cancel"] as const){let runnerCount=0;const started=Promise.withResolvers<void>();
 const adapter=new UtilityPipelineExecutionAdapter({clock:{now:()=>new Date("2026-09-08T00:00:00Z")},services:{},taskRuns:{loadRun:async()=>undefined},registry:{get:()=>undefined},localTasks:{create:(id,version)=>id==="creation.compose"&&version==="1.0.0"?{definition:{id,version},services:{local:true}}:undefined},providerTasks:new Proxy({} as NonNullable<ConstructorParameters<typeof UtilityPipelineExecutionAdapter>[0]["providerTasks"]>,{get(){throw Error("local touched provider cleanup");}}),createRunner:()=>{runnerCount++;return{run:async request=>{started.resolve();if(mode==="failure")throw Error("local original failure");await new Promise((_resolve,reject)=>request.signal.addEventListener("abort",()=>reject(request.signal.reason),{once:true}));return{output:null};},resume:async()=>{throw Error("unexpected");}};}});
 const observer={onEvent:async()=>{}},request={schema_version:1 as const,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{}};
 const execution=adapter.start("task_local_failure",request,observer);await started.promise;if(mode==="cancel")await adapter.cancel("task_local_failure");expect((await execution).status).toBe(mode==="cancel"?"cancelled":"failed");expect(runnerCount).toBe(1);
 expect((await adapter.start("task_wrong_version",{...request,pipeline_version:"2.0.0"},observer)).status).toBe("failed");expect(runnerCount).toBe(1);
 }
});


it("dispatches creation commands through the production Utility entry", async () => {
  const clock = { now: () => new Date("2026-09-19T00:00:00Z") };
  const port = new FakeUtilityPort();
  const received: unknown[] = [];
  const runtime = createUtilityRuntime(port, clock, {
    taskSessionService: {
      dispose() {},
      async initialize() {},
      async handle(command) { received.push(command); },
    },
  });
  await settleBackground();
  const base = { schema_version: 1, task_session_id: `task_session_${"a".repeat(26)}`, operation_id: `task_session_operation_${"b".repeat(26)}`, expected_revision: 0 };
  const document = { ...base, document_revision: 0 };
  const commands = [
    { type: "task-session.creation-policy", request: { ...base, requested_policy: { mode: "interactive" } } },
    { type: "task-session.creation-continue", request: document },
    { type: "task-session.creation-edit", request: { ...document, edit: { type: "set_caption", expected_revision: 0, shot_id: "shot_1", caption: "Edited" } } },
    { type: "task-session.creation-undo", request: document },
    { type: "task-session.creation-redo", request: document },
    { type: "task-session.creation-confirm-review", request: { ...document, review_id: "review_1", stage: "brief" } },
    { type: "task-session.creation-assessment", request: { ...document, report_id: "quality_1", subject_digest: "a".repeat(64), verdict: "pass" } },
    { type: "task-session.creation-series-adoption", request: { ...document, action: "confirm", proposal_id: "series_adoption_candidate" } },
    { type: "task-session.creation-new-intent", request: { ...document, expected_metadata_revision: 0, message: "Continue the completed work", agent_composition: { schema_version: 3, source_selections: { knowledge: [], skills: [] } }, creation_authorization: { schema_version: 1, execution_policy: { mode: "interactive" }, capabilities: ["creation.compose"], budget: { max_calls: 8, cost_policy: { kind: "bounded", max_cost_microunits: 0 } } } } },
  ].map((command, index) => ({ ...command, schema_version: 1, request_id: `request_creation_${index}`, timestamp: clock.now().toISOString() }));
  for (const command of commands) port.emit(utilityCommandSchema.parse(command));
  await settleBackground();
  expect(received).toEqual(commands);
  runtime.dispose();
});


it("keeps original provider snapshot and bindings while a pipeline waits for review", async () => {
  const lifecycle: string[] = [];
  const review = { schema_version: 1 as const, phase_id: "phase_original", stage: "rough_cut" as const, work: { id: "work_original", revision: 1 }, request_digest: "a".repeat(64), checkpoint_digest: "b".repeat(64), artifacts: [] };
  const adapter = providerExecutionAdapter({ lifecycle,
    execute: async () => ({ status: "awaiting_review", review }),
    bindings: { completeTask: async () => { lifecycle.push("complete-bindings"); } },
  });
  expect(await adapter.start("task_phase_wait", STANDARD_REQUEST, { onEvent: async () => undefined })).toEqual({ status: "awaiting_review", review });
  expect(lifecycle).toContain("release");
  expect(lifecycle).not.toContain("complete-bindings");
  expect(lifecycle).not.toContain("remove");
});

function retainedCreationCheckpoint(){
 const taskId="task_original_local_remainder",snapshot=providerTaskSnapshot(14),request=STANDARD_REQUEST,at="2026-10-19T00:00:00.000Z";
 const run:TaskRunV1={schema_version:1,task_id:taskId,pipeline_id:"standard",pipeline_version:"1.0.0",status:"failed",created_at:at,updated_at:at,provider_invocation_scope:"direct",origin:{kind:"creation",operation_id:"original",task_session_id:`task_session_${"a".repeat(26)}`}};
 const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:taskId,pipeline_id:"standard",pipeline_version:"1.0.0",original_request:request,request_sha256:createHash("sha256").update(canonicalCreationValue(request)).digest("hex"),context:{task_id:taskId,input:request.input,provider_snapshot:{provider_snapshot_id:snapshot.snapshot_id,provider_snapshot_sha256:snapshot.snapshot_id.slice("provider_snapshot_".length)}},external_task_refs:{},completed_stage:"produce_assets",next_stage:"post_production",updated_at:at});
 return {taskId,snapshot,request,run,checkpoint};
}
it("keeps the exact creation snapshot after all providers complete but local post-production fails, then resumes it",async()=>{
 const f=retainedCreationCheckpoint(),lifecycle:string[]=[];let saved:ProviderConfigSnapshot|undefined;
 const adapter=providerExecutionAdapter({lifecycle,run:f.run,checkpoints:{load:async()=>f.checkpoint},failureAt:"runner",save:async(_id,value)=>{saved=value;},load:async()=>saved,remove:async()=>{lifecycle.push("remove");saved=undefined;},restore:async(value)=>{lifecycle.push(`restore-original:${value.snapshot_id}`);return providerTaskLease(value,lifecycle);}});
 expect((await adapter.start(f.taskId,f.request,{onEvent:async()=>{}})).status).toBe("failed");expect(saved).toEqual(f.snapshot);expect(lifecycle).not.toContain("remove");
 expect((await adapter.resume(f.taskId,{onEvent:async()=>{}},f.request)).status).toBe("completed");expect(lifecycle).toContain(`restore-original:${f.snapshot.snapshot_id}`);expect(saved).toBeUndefined();expect(lifecycle.at(-1)).toBe("remove");
});
it.each(["absent","foreign-task","foreign-pipeline","foreign-snapshot","invalid-request","terminal","standalone","cancelled","completed"] as const)("cleans provider snapshots for %s without granting creation checkpoint retention",async defect=>{
 const f=retainedCreationCheckpoint(),lifecycle:string[]=[];
 if(defect==="foreign-task")f.checkpoint.task_id="task_another";
 if(defect==="foreign-pipeline")f.checkpoint.pipeline_id="asset-based";
 if(defect==="foreign-snapshot")(f.checkpoint.context.provider_snapshot as Record<string,unknown>).provider_snapshot_id=`provider_snapshot_${"a".repeat(64)}`;
 if(defect==="invalid-request")f.checkpoint.request_sha256="b".repeat(64);
 if(defect==="terminal")f.checkpoint.next_stage=null;
 if(defect==="standalone")delete f.run.origin;
 const adapter=providerExecutionAdapter({lifecycle,run:f.run,checkpoints:{load:async()=>defect==="absent"?undefined:f.checkpoint},failureAt:"runner",...(defect==="completed"?{execute:async()=>({output:null})}:defect==="cancelled"?{execute:async()=>{throw {code:"TASK_CANCELLED",message:"Cancelled",retryable:false};}}:{})});
 await adapter.start(f.taskId,f.request,{onEvent:async()=>{}});expect(lifecycle.at(-1)).toBe("remove");
});
it("preserves a failed creation snapshot when its original checkpoint cannot be read",async()=>{const f=retainedCreationCheckpoint(),lifecycle:string[]=[];const adapter=providerExecutionAdapter({lifecycle,run:f.run,checkpoints:{load:async()=>{throw Error("unreadable checkpoint");}},failureAt:"runner"});expect((await adapter.start(f.taskId,f.request,{onEvent:async()=>{}})).status).toBe("failed");expect(lifecycle).not.toContain("remove");});

it("retains the original snapshot for a final reviewed checkpoint after a failed local resume", async () => {
 const f=retainedCreationCheckpoint(),lifecycle:string[]=[];
 f.checkpoint.completed_stage="finalize";f.checkpoint.next_stage=null;
 const adapter=providerExecutionAdapter({lifecycle,run:f.run,checkpoints:{load:async()=>f.checkpoint},failureAt:"runner"});
 expect((await adapter.start(f.taskId,f.request,{onEvent:async()=>{}})).status).toBe("failed");expect(lifecycle).not.toContain("remove");
});
