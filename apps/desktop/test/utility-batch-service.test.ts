import {
  batchCreateInputSchema,
  type BatchCreateInputV2,
  type BatchCreateOutputV1,
  type BatchItemV1,
  type BatchSummaryStore,
} from "@onepix/application/batch";
import {
  pipelineRequestSchema,
  taskRunSchema,
  templateBundleRefSchema,
  type PipelineRequestV1,
  type TaskId,
  type TaskRunV1,
  type TemplateBundleRef,
} from "@onepix/domain";
import { describe, expect, it } from "vitest";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters";

import {
  createUtilityBatchFixturePolicy,
  createUtilityBatchService,
  type UtilityBatchProgressObserver,
} from "../src/utility/batch/service.js";

const defaultTemplate: TemplateBundleRef = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-editorial",
  version: "1.0.0",
});

const noOpProviderSnapshots = Object.freeze({
  retainForTasks: () => Object.freeze({ release() {} }),
});

function input(topics: readonly string[]): BatchCreateInputV2 {
  return batchCreateInputSchema.parse({
    configuration: {
      n_scenes: 3,
      narration_max_words: 24,
      narration_min_words: 8,
      speech: {
        mode: "direct",
        selection: {
          model_id: "speech-shared",
          profile_id: "provider_profile_01k00000000000000000000002",
          provider_id: "shared-provider",
        },
      },
      text_selection: {
        model_id: "text-shared",
        profile_id: "provider_profile_01k00000000000000000000001",
        provider_id: "shared-provider",
      },
      visual: {
        max_prompt_words: 60,
        min_prompt_words: 30,
        model_id: "visual-shared",
        profile_id: "provider_profile_01k00000000000000000000003",
        provider_id: "shared-provider",
      },
    },
    schema_version: 2,
    title_prefix: "Series",
    topics,
  });
}

function run(
  taskId: TaskId,
  status: TaskRunV1["status"],
  providerInvocationScope: TaskRunV1["provider_invocation_scope"] = "direct",
): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: "2026-08-04T00:00:00.000Z",
    ...(status === "failed" || status === "cancelled" || status === "interrupted"
      ? {
          error: {
            code: status === "cancelled" ? "TASK_CANCELLED" : "WORKFLOW_FAILED",
            message: status === "cancelled" ? "Task cancelled" : "Task failed",
            retryable: false,
          },
        }
      : {}),
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: providerInvocationScope,
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: "2026-08-04T00:00:01.000Z",
  });
}

class RecordingSummaries implements BatchSummaryStore {
  readonly values: BatchCreateOutputV1[] = [];

  async save(_batchId: TaskId, value: BatchCreateOutputV1): Promise<void> {
    this.values.push(value);
  }
}

function progressObserver(entries: unknown[]): UtilityBatchProgressObserver {
  return {
    itemSettled: (item: BatchItemV1) => entries.push(["settled", item.index, item.status]),
    itemStarted: (index: number, taskId: TaskId) => entries.push(["started", index, taskId]),
    summaryReady: (result: BatchCreateOutputV1) => entries.push(["summary", result.counts]),
  };
}

describe("Utility Batch service", () => {
  it.each(["completed", "failed", "cancelled"] as const)("retains original child snapshots after a %s batch for history and local timing verification", async status => {
    const runs = new Map<TaskId, TaskRunV1>(), releases: unknown[] = [];
    const service = createUtilityBatchService({
      defaultTemplate, coordinator: { cancel: async () => {}, start: async taskId => { runs.set(taskId, run(taskId, status)); } },
      providerSnapshots: { retainForTasks: () => ({ release: options => { releases.push(options); } }) },
      runIndex: { put: async () => {} }, summaries: new RecordingSummaries(), taskStore: { loadRun: async taskId => runs.get(taskId) },
    });
    await service.execute({ batchId: "task_batch", childTaskIds: ["task_first"], input: input(["first"]) }, new AbortController().signal, progressObserver([]));
    expect(releases).toEqual([{ preserveSnapshots: true }]);
  });

  it("pins one provider snapshot for every child before serial execution starts", async () => {
    const timeline: string[] = [];
    const runs = new Map<TaskId, TaskRunV1>();
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId) => {
          timeline.push(`start:${taskId}`);
          runs.set(taskId, run(taskId, "completed"));
        },
      },
      defaultTemplate,
      providerSnapshots: {
        retainForTasks(taskIds, scope) {
          timeline.push(`retain:${scope}:${taskIds.join(",")}`);
          return {
            release() {
              timeline.push("release");
            },
          };
        },
      },
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });

    await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second"],
      input: input(["first", "second"]),
    }, new AbortController().signal, progressObserver([]));

    expect(timeline).toEqual([
      "retain:direct:task_first,task_second",
      "start:task_first",
      "start:task_second",
      "release",
    ]);
  });

  it("forwards one exact V2 Text, Speech, and visual selection snapshot to every Standard child", async () => {
    const requests: PipelineRequestV1[] = [];
    const runs = new Map<TaskId, TaskRunV1>();
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId, request) => {
          requests.push(request);
          runs.set(taskId, run(taskId, "completed"));
        },
      },
      defaultTemplate,
      providerSnapshots: noOpProviderSnapshots,
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });
    const exact = {
      configuration: {
        speech: {
          mode: "direct" as const,
          selection: {
            model_id: "speech-shared",
            profile_id: "provider_profile_01k00000000000000000000002",
            provider_id: "shared-provider",
          },
          speed: 1,
          voice_id: "voice-a",
        },
        text_selection: {
          model_id: "text-shared",
          profile_id: "provider_profile_01k00000000000000000000001",
          provider_id: "shared-provider",
        },
        visual: {
          model_id: "visual-shared",
          profile_id: "provider_profile_01k00000000000000000000003",
          provider_id: "shared-provider",
        },
      },
      schema_version: 2 as const,
      topics: ["first", "second"],
    };

    await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second"],
      input: exact,
    }, new AbortController().signal, progressObserver([]));

    expect(requests.map(({ input }) => input)).toMatchObject([
      {
        schema_version: 2,
        speech: exact.configuration.speech,
        text_selection: exact.configuration.text_selection,
        visual: exact.configuration.visual,
      },
      {
        schema_version: 2,
        speech: exact.configuration.speech,
        text_selection: exact.configuration.text_selection,
        visual: exact.configuration.visual,
      },
    ]);
    expect(requests[0]?.input.text_selection).not.toBe(
      requests[1]?.input.text_selection,
    );
  });

  it("preserves Agent-interactive admission for every Agent Batch child", async () => {
    const scopes: unknown[] = [];
    const retainedScopes: unknown[] = [];
    const runs = new Map<TaskId, TaskRunV1>();
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId, _request, options) => {
          scopes.push(options?.provider_invocation_scope);
          runs.set(taskId, run(taskId, "completed"));
        },
      },
      defaultTemplate,
      providerSnapshots: {
        retainForTasks(_taskIds, scope) {
          retainedScopes.push(scope);
          return Object.freeze({ release() {} });
        },
      },
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });

    await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second"],
      input: input(["first", "second"]),
      providerInvocationScope: "agent-interactive",
    }, new AbortController().signal, progressObserver([]));

    expect(scopes).toEqual(["agent-interactive", "agent-interactive"]);
    expect(retainedScopes).toEqual(["agent-interactive"]);
  });

  it("reuses durable terminal Agent children when recovering a partially completed Batch", async () => {
    const started: TaskId[] = [];
    const runs = new Map<TaskId, TaskRunV1>([
      ["task_first", run("task_first", "completed", "agent-interactive")],
    ]);
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId, _request, options) => {
          started.push(taskId);
          runs.set(taskId, run(
            taskId,
            "completed",
            options?.provider_invocation_scope ?? "direct",
          ));
        },
      },
      defaultTemplate,
      providerSnapshots: noOpProviderSnapshots,
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });

    const result = await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second"],
      input: input(["first", "second"]),
      providerInvocationScope: "agent-interactive",
    }, new AbortController().signal, progressObserver([]));

    expect(started).toEqual(["task_second"]);
    expect(result.items.map((item) => item.status)).toEqual(["succeeded", "succeeded"]);
  });

  it("preserves Agent child snapshots when durable summary storage fails", async () => {
    const runs = new Map<TaskId, TaskRunV1>();
    const releases: unknown[] = [];
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId, _request, options) => {
          runs.set(taskId, run(
            taskId,
            "completed",
            options?.provider_invocation_scope ?? "direct",
          ));
        },
      },
      defaultTemplate,
      providerSnapshots: {
        async removeForTasks() {},
        retainForTasks() {
          return {
            async activate() {},
            release(options) { releases.push(options); },
          };
        },
      },
      runIndex: { put: async () => undefined },
      summaries: {
        async save() { throw new Error("summary unavailable"); },
      },
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });

    await expect(service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first"],
      input: input(["first"]),
      providerInvocationScope: "agent-interactive",
    }, new AbortController().signal, progressObserver([]))).rejects.toBeDefined();

    expect(releases).toEqual([{ preserveSnapshots: true }]);
  });

  it("forwards the admitted snapshot identity when discarding recovery state", async () => {
    const removals: unknown[] = [];
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async () => undefined,
      },
      defaultTemplate,
      providerSnapshots: {
        async removeForTasks(taskIds, expectedSnapshotId) {
          removals.push({ expectedSnapshotId, taskIds });
        },
        retainForTasks() {
          return { async release() {} };
        },
      },
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async () => undefined },
    });
    const snapshotId = `provider_snapshot_${"e".repeat(64)}`;

    await service.discardRecovery?.({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second"],
      input: input(["first", "second"]),
      providerInvocationScope: "agent-interactive",
    }, snapshotId);

    expect(removals).toEqual([{
      expectedSnapshotId: snapshotId,
      taskIds: ["task_first", "task_second"],
    }]);
  });

  it("normalizes Standard children, indexes terminal runs, and continues serially", async () => {
    const timeline: string[] = [];
    const requests: Array<{ request: PipelineRequestV1; taskId: TaskId }> = [];
    const runs = new Map<TaskId, TaskRunV1>();
    let active = 0;
    let maxActive = 0;
    const summaries = new RecordingSummaries();
    const progress: unknown[] = [];
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId, request) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          timeline.push(`start:${taskId}`);
          requests.push({ request, taskId });
          await Promise.resolve();
          runs.set(taskId, run(taskId, taskId === "task_second" ? "failed" : "completed"));
          active -= 1;
        },
      },
      defaultTemplate,
      providerSnapshots: noOpProviderSnapshots,
      runIndex: {
        put: async (value) => { timeline.push(`index:${value.task_id}`); },
      },
      summaries,
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });

    const result = await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second", "task_third"],
      input: input(["first", "second", "third"]),
    }, new AbortController().signal, progressObserver(progress));

    expect(maxActive).toBe(1);
    expect(timeline).toEqual([
      "start:task_first",
      "index:task_first",
      "start:task_second",
      "index:task_second",
      "start:task_third",
      "index:task_third",
    ]);
    expect(result.items.map((item) => item.status)).toEqual([
      "succeeded",
      "failed",
      "succeeded",
    ]);
    expect(result.items[0]).toMatchObject({
      output: { task_id: "task_first" },
      status: "succeeded",
    });
    expect(summaries.values).toEqual([result]);
    expect(progress.map((entry) => (entry as unknown[])[0])).toEqual([
      "started", "settled", "started", "settled", "started", "settled", "summary",
    ]);

    const standard = pipelineRequestSchema.parse(requests[0]?.request);
    expect(standard).toMatchObject({
      input: {
        bgm: { mode: "none", music: null, volume: 0 },
        execution: { runninghub_concurrency: 1 },
        mode: "generate",
        n_scenes: 3,
        narration_max_words: 24,
        narration_min_words: 8,
        speech: {
          mode: "direct",
          reference_audio: null,
          speed: 1.2,
          selection: {
            model_id: "speech-shared",
            profile_id: "provider_profile_01k00000000000000000000002",
            provider_id: "shared-provider",
          },
        },
        schema_version: 2,
        text_selection: {
          model_id: "text-shared",
          profile_id: "provider_profile_01k00000000000000000000001",
          provider_id: "shared-provider",
        },
        template: defaultTemplate,
        text: "first",
        title: "Series - first",
        video_fps: 30,
      },
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
  });

  it.each(["unused","admitted","existing-run","missing-method"] as const)("cancels only the active child and cleans snapshots conservatively (%s)", async sibling => {
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const cancelled: TaskId[] = [];
    const runs = new Map<TaskId, TaskRunV1>();
    if(sibling==="existing-run")runs.set("task_second",run("task_second","completed"));
    const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}}), snapshots=new Set<TaskId>(),cleaned:TaskId[]=[];
    const startChild=async(taskId:TaskId)=>{started.resolve();await released.promise;runs.set(taskId,run(taskId,"cancelled"));},cancelChild=async(taskId:TaskId)=>{cancelled.push(taskId);};
    const service = createUtilityBatchService({
      coordinator: {cancel:cancelChild,start:startChild},
      creation:{prepare:()=>({}),...(sibling==="missing-method"?{}:{hasAdmission:async(id:TaskId)=>sibling==="admitted"&&id==="task_second"}),start:startChild,cancel:cancelChild},
      defaultTemplate,
      providerSnapshots: {
        retainForTasks(taskIds) { return { snapshot, async activate(){for(const id of taskIds)snapshots.add(id);}, release(options){if(!options?.preserveSnapshots)snapshots.clear();} }; },
        async removeForTasks(taskIds,expected){expect(expected).toBe(snapshot.snapshot_id);for(const id of taskIds){expect(runs.has(id)).toBe(false);snapshots.delete(id);cleaned.push(id);}},
      },
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });
    const controller = new AbortController();
    const execution = service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second", "task_third"],
      input: input(["first", "second", "third"]),
    }, controller.signal, progressObserver([]));

    await started.promise;
    controller.abort();
    await Promise.resolve();
    released.resolve();
    const result = await execution;

    expect(cancelled).toEqual(["task_first"]);
    expect(result.items.map((item) => item.status)).toEqual([
      "cancelled",
      "not_started",
      "not_started",
    ]);
    expect([...snapshots]).toEqual(sibling==="missing-method"?["task_first","task_second","task_third"]:sibling==="unused"?["task_first"]:["task_first","task_second"]);
    expect(cleaned).toEqual(sibling==="missing-method"?[]:sibling==="unused"?["task_second","task_third"]:["task_third"]);
  });

  it("maps missing and non-terminal runs to fixed failures and continues", async () => {
    const loaded: TaskId[] = [];
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async () => undefined,
      },
      defaultTemplate,
      providerSnapshots: noOpProviderSnapshots,
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: {
        loadRun: async (taskId) => {
          loaded.push(taskId);
          return taskId === "task_second" ? run(taskId, "running") : undefined;
        },
      },
    });

    const result = await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second"],
      input: input(["first", "second"]),
    }, new AbortController().signal, progressObserver([]));

    expect(loaded).toEqual(["task_first", "task_second"]);
    expect(result.items).toMatchObject([
      { error: { code: "WORKFLOW_FAILED", message: "Batch item failed" }, status: "failed" },
      { error: { code: "WORKFLOW_FAILED", message: "Batch item failed" }, status: "failed" },
    ]);
  });

  it("contains deterministic fixture outcomes behind an optional child wrapper", async () => {
    const runs = new Map<TaskId, TaskRunV1>();
    const started: TaskId[] = [];
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId) => {
          started.push(taskId);
          runs.set(taskId, run(taskId, "completed"));
        },
      },
      defaultTemplate,
      fixturePolicy: createUtilityBatchFixturePolicy({
        failureIndex: 1,
        slowSecondBatch: false,
      }),
      providerSnapshots: noOpProviderSnapshots,
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async (taskId) => runs.get(taskId) },
    });

    const result = await service.execute({
      batchId: "task_batch",
      childTaskIds: ["task_first", "task_second", "task_third"],
      input: input(["first", "second", "third"]),
    }, new AbortController().signal, progressObserver([]));

    expect(started).toEqual(["task_first", "task_second", "task_third"]);
    expect(result.items.map((item) => item.status)).toEqual([
      "succeeded",
      "failed",
      "succeeded",
    ]);
    expect(result.items[1]).toMatchObject({
      error: { code: "WORKFLOW_FAILED", message: "Batch item failed" },
    });
  });

  it("delays only the second Batch first item until cancellation", async () => {
    const policy = createUtilityBatchFixturePolicy({
      slowSecondBatch: true,
    });
    const operation = async () => ({ output: {}, status: "succeeded" as const });
    await expect(policy.runChild({
      index: 0,
      signal: new AbortController().signal,
      taskId: "task_first",
    }, operation)).resolves.toMatchObject({ status: "succeeded" });

    const controller = new AbortController();
    let secondOperationCalled = false;
    const delayed = policy.runChild({
      index: 0,
      signal: controller.signal,
      taskId: "task_second",
    }, async () => {
      secondOperationCalled = true;
      return operation();
    });
    await Promise.resolve();
    expect(secondOperationCalled).toBe(false);
    controller.abort();
    await expect(delayed).resolves.toMatchObject({ status: "cancelled" });

    await expect(policy.runChild({
      index: 0,
      signal: new AbortController().signal,
      taskId: "task_third",
    }, operation)).resolves.toMatchObject({ status: "succeeded" });
  });

  it("rejects ID count and uniqueness violations before starting a child", async () => {
    const started: TaskId[] = [];
    const service = createUtilityBatchService({
      coordinator: {
        cancel: async () => undefined,
        start: async (taskId) => { started.push(taskId); },
      },
      defaultTemplate,
      providerSnapshots: noOpProviderSnapshots,
      runIndex: { put: async () => undefined },
      summaries: new RecordingSummaries(),
      taskStore: { loadRun: async () => undefined },
    });
    for (const childTaskIds of [
      ["task_first"],
      ["task_first", "task_first"],
      ["task_batch", "task_second"],
    ]) {
      await expect(service.execute({
        batchId: "task_batch",
        childTaskIds,
        input: input(["first", "second"]),
      }, new AbortController().signal, progressObserver([]))).rejects.toMatchObject({
        code: "INPUT_INVALID",
        retryable: false,
      });
    }
    expect(started).toEqual([]);
  });
});
it("passes the prepared batch child ownership and original task budget to the shared entry",async()=>{
 const runs=new Map<TaskId,TaskRunV1>();const events:string[]=[];const grant={};
 const taskSessionId=`task_session_${"a".repeat(26)}`,creationAuthorization={schema_version:1 as const,execution_policy:{mode:"direct" as const},capabilities:["standard" as const],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed" as const}}};
 const service=createUtilityBatchService({defaultTemplate,coordinator:{async cancel(){},async start(){throw Error("raw start bypass");}},providerSnapshots:{retainForTasks(){events.push("pin");return {release(){events.push("release");}};}},creation:{prepare(taskIds,_snapshot,_scope,batchId,budget){expect(taskIds).toEqual(["task_child"]);expect(batchId).toBe("task_batch");expect(budget).toEqual({task_session_id:taskSessionId,creation_authorization:creationAuthorization});return grant;},async start(taskId,_input,handle){expect(handle).toBe(grant);events.push("owned");runs.set(taskId,run(taskId,"completed"));}},runIndex:{async put(){}},summaries:new RecordingSummaries(),taskStore:{async loadRun(taskId){return runs.get(taskId);}}});
 await expect(service.execute({batchId:"task_batch",childTaskIds:["task_child"],input:input(["child"]),creationAuthorization},new AbortController().signal,progressObserver([]))).rejects.toMatchObject({code:"INPUT_INVALID"});
 expect(events).toEqual([]);
 const result=await service.execute({batchId:"task_batch",childTaskIds:["task_child"],input:input(["child"]),taskSessionId,creationAuthorization},new AbortController().signal,progressObserver([]));
 expect(events).toEqual(["pin","owned","release"]);expect(result.items[0]?.status).toBe("succeeded");
});
