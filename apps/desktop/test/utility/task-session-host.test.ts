import {
  taskSessionDetailViewSchema,
  utilityCommandSchema,
  type TaskSessionSubscriptionEventV1,
  type UtilityEvent,
} from "@onepix/contracts";
import { describe, expect, it, vi } from "vitest";

import { UtilityTaskSessionHost } from "../../src/utility/task-session/host.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;
const detail = taskSessionDetailViewSchema.parse({
  agent_attempt_ids: [],
  conversation: [],
  created_at: "2026-09-02T00:00:00.000Z",
  display_title: "兔子短片",
  kind: "agent",
  output_policy: "global",
  phase: "conversing",
  revision: 0,
  runs: [],
  schema_version: 1,
  task_session_id: taskSessionId,
  updated_at: "2026-09-02T00:00:00.000Z",
});

describe("UtilityTaskSessionHost", () => {
  it("forwards original Batch activity through the real desktop host", async () => {
    const observeBatchActivity = vi.fn(async () => undefined);
    const host = new UtilityTaskSessionHost({ clock: { now: () => new Date("2026-09-02T00:00:00.000Z") }, post: () => undefined,
      service: { observeBatchActivity } as never });
    const activity = { schema_version: 1 as const, batch_id: "task_batch", total: 1, completed: 0, active_index: 0,
      phase: "running" as const, items: [{ index: 0, task_id: "task_child", status: "running" as const }] };
    await host.observeBatchActivity(activity);
    expect(observeBatchActivity).toHaveBeenCalledExactlyOnceWith(activity);
  });
  it("correlates commands and forwards task-scoped subscription events", async () => {
    const posted: UtilityEvent[] = [];
    let listener: ((event: TaskSessionSubscriptionEventV1) => void) | undefined;
    const service = {
      get: vi.fn(async () => detail),
      initialize: vi.fn(async () => undefined),
      subscribe(callback: (event: TaskSessionSubscriptionEventV1) => void) {
        listener = callback;
        return () => { listener = undefined; };
      },
    };
    const host = new UtilityTaskSessionHost({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      post: (event) => posted.push(event),
      service: service as never,
    });
    await host.initialize();
    await host.handle(utilityCommandSchema.parse({
      request: { schema_version: 1, task_session_id: taskSessionId },
      request_id: "task_session_request_0001",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.get",
    }));
    expect(posted.at(-1)).toMatchObject({
      detail,
      request_id: "task_session_request_0001",
      type: "task-session.detail",
    });

    listener?.({
      detail,
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:01.000Z",
    });
    expect(posted.at(-1)).toMatchObject({ type: "task-session.changed" });
  });

  it("handles cancellation while a send command is still awaiting its provider", async () => {
    const posted: UtilityEvent[] = [];
    let resolveSend!: (value: typeof detail) => void;
    const pendingSend = new Promise<typeof detail>((resolve) => { resolveSend = resolve; });
    const service = {
      cancel: vi.fn(async () => detail),
      initialize: vi.fn(async () => undefined),
      send: vi.fn(async () => pendingSend),
      subscribe: vi.fn(() => () => undefined),
    };
    const host = new UtilityTaskSessionHost({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      post: (event) => posted.push(event),
      service: service as never,
    });
    await host.initialize();
    const sending = host.handle(utilityCommandSchema.parse({
      request: {
        expected_revision: 0,
        idempotency_key: `task_session_operation_${"b".repeat(26)}`,
        message: "开始生成",
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      request_id: "task_session_request_send_0001",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.send",
    }));
    await Promise.resolve();

    await host.handle(utilityCommandSchema.parse({
      request: {
        expected_revision: 0,
        idempotency_key: `task_session_operation_${"c".repeat(26)}`,
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      request_id: "task_session_request_cancel_0001",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.cancel",
    }));

    expect(service.cancel).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)).toMatchObject({
      request_id: "task_session_request_cancel_0001",
      type: "task-session.detail",
    });
    resolveSend(detail);
    await sending;
  });

  it("normalizes an aborted send response as cancelled", async () => {
    const posted: UtilityEvent[] = [];
    const service = {
      initialize: vi.fn(async () => undefined),
      send: vi.fn(async () => {
        throw Object.assign(new Error("task_cancelled"), { code: "TASK_CANCELLED" });
      }),
      subscribe: vi.fn(() => () => undefined),
    };
    const host = new UtilityTaskSessionHost({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      post: (event) => posted.push(event),
      service: service as never,
    });
    await host.initialize();
    await host.handle(utilityCommandSchema.parse({
      request: {
        expected_revision: 0,
        idempotency_key: `task_session_operation_${"b".repeat(26)}`,
        message: "开始生成",
        schema_version: 1,
        task_session_id: taskSessionId,
      },
      request_id: "task_session_request_send_0002",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.send",
    }));
    expect(posted.at(-1)).toMatchObject({
      error: { code: "cancelled", retryable: true },
      type: "task-session.failed",
    });
  });
});

it.each(["EXECUTION_BUSY","UNRECOGNIZED_EXECUTION_BUSY"] as const)("maps only the exact documented ownership busy code to finite conflict: %s",async code=>{
 const posted:UtilityEvent[]=[];const host=new UtilityTaskSessionHost({clock:{now:()=>new Date("2026-09-02T00:00:00Z")},post:event=>posted.push(event),service:{list:async()=>{throw Object.assign(Error("do not expose diagnostic content"),{code});}} as never});
 await host.handle(utilityCommandSchema.parse({schema_version:1,request_id:"task_session_request_busy",timestamp:"2026-09-02T00:00:00Z",type:"task-session.list",request:{schema_version:1,page_size:100,project_id:null}}));
 expect(posted.at(-1)).toMatchObject({type:"task-session.failed",error:{code:code==="EXECUTION_BUSY"?"conflict":"internal_error",retryable:true}});
 expect(JSON.stringify(posted)).not.toContain("do not expose diagnostic content");
});
it.each([["quality_view_publication_mismatch","quality_snapshot_changed"],["Bearer synthetic-read-private-content","unknown"]] as const)("records finite read-failure diagnostics without raw data: %s",async(message,reason)=>{
 const records:unknown[]=[],posted:UtilityEvent[]=[];
 const host=new UtilityTaskSessionHost({clock:{now:()=>new Date("2026-09-02T00:00:00Z")},post:(event:UtilityEvent)=>posted.push(event),recordReadFailure:(record:unknown)=>records.push(record),service:{get:async()=>{throw Error(message);}}} as never);
 await host.handle(utilityCommandSchema.parse({schema_version:1,request_id:"task_session_request_diagnostic",timestamp:"2026-09-02T00:00:00Z",type:"task-session.get",request:{schema_version:1,task_session_id:taskSessionId}}));
 expect(records).toEqual([{schema_version:1,operation:"get",code:"internal_error",retryable:true,reason}]);expect(JSON.stringify(records)).not.toContain(message);expect(posted.at(-1)).toMatchObject({error:{code:"internal_error"}});
});
it.each(["__proto__","constructor"])("keeps inherited diagnostic keys finite and unknown: %s",async message=>{
 const records:unknown[]=[],posted:UtilityEvent[]=[];const host=new UtilityTaskSessionHost({clock:{now:()=>new Date("2026-09-02T00:00:00Z")},post:(event:UtilityEvent)=>posted.push(event),recordReadFailure:(record:unknown)=>records.push(record),service:{get:async()=>{throw Error(message);}}} as never);
 await host.handle(utilityCommandSchema.parse({schema_version:1,request_id:"task_session_request_proto",timestamp:"2026-09-02T00:00:00Z",type:"task-session.get",request:{schema_version:1,task_session_id:taskSessionId}}));expect(records).toMatchObject([{reason:"unknown"}]);expect(posted.at(-1)).toMatchObject({error:{code:"internal_error"}});
});
it.each([false,true])("isolates diagnostic message getters and does not read them without an observer: %s",async observer=>{
 let reads=0;const error=Error();Object.defineProperty(error,"message",{get(){reads++;throw Error("private getter failure");}});const posted:UtilityEvent[]=[];
 const host=new UtilityTaskSessionHost({clock:{now:()=>new Date("2026-09-02T00:00:00Z")},post:(event:UtilityEvent)=>posted.push(event),...(observer?{recordReadFailure:()=>{}}:{}),service:{get:async()=>{throw error;}}} as never);
 await expect(host.handle(utilityCommandSchema.parse({schema_version:1,request_id:"task_session_request_getter",timestamp:"2026-09-02T00:00:00Z",type:"task-session.get",request:{schema_version:1,task_session_id:taskSessionId}}))).resolves.toBeUndefined();expect(posted.at(-1)).toMatchObject({type:"task-session.failed",error:{code:"internal_error"}});expect(reads).toBe(observer?1:0);
});
