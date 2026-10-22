import { expect, it } from "vitest";
import { creationJournalEventSchema } from "@onepix/agent-contracts";
import { CreationConversationReader } from "../../src/utility/task-session/creation-conversation.js";

const task = `task_session_${"a".repeat(26)}`;
const ref = { id: "scene-summary", kind: "knowledge" as const, scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) };
const timestamp = "2026-10-23T00:00:00Z";
const event = (sequence: number, payload: unknown) => creationJournalEventSchema.parse({ schema_version: 2, task_session_id: task, event_id: `event:${sequence}`, sequence, timestamp, document_revision: 2, stage: "script", payload });
const receipt = { schema_version: 1, catalog_revision: 4, operation_id: `resource_operation_${"b".repeat(64)}`, action: "create", resource_ref: ref, state_revision: 0, default_bindings: [], committed_at: timestamp, command_digest: "c".repeat(64), result: { saved: true, live: true, enabled: false, validation: "unverified", projection: "pending" } };
function chain(output: unknown, command = "resources.knowledge.mutate", input: unknown = { identity: { id: ref.id, kind: ref.kind, scope: ref.scope }, action: "create" }) {
  return [
    event(0, { type: "user.message", text: "把脚本总结保存为知识" }),
    event(1, { type: "model.decision", continuation_id: "run:1", request_event_id: "request:1", decision: { schema_version: 2, type: "command", tool: { id: command, version: "1.0.0" }, input, assistant_message: "保存知识" } }),
    event(2, { type: "action.intent", continuation_id: "run:1", decision_event_id: "event:1", operation_id: "operation:1" }),
    event(3, { type: "action.observation", continuation_id: "run:1", action_event_id: "event:2", operation_id: "operation:1", status: "succeeded", output }),
  ];
}
async function page(rows: ReturnType<typeof event>[], after_sequence?: number) {
  return new CreationConversationReader({ visit: async (_id, visitor) => { rows.forEach(visitor); } }).page(task, { ...(after_sequence === undefined ? {} : { after_sequence }) });
}
it("projects a real owner receipt and separates saved, readiness and application", async () => {
  const result = await page(chain({ status: "ok", value: { receipt, settlement: "pending" } }));
  expect(result.items.at(-1)?.payload).toMatchObject({ type: "resource.activity", activities: [{ action: "create", reference: { kind: "resource", ref }, state: "saved", validation: "unverified", projection: "pending", applied: false, operation_id: receipt.operation_id }] });
});
it("uses the completion receipt for readiness without claiming task application", async () => {
  const completion = { ...receipt, operation_id: `resource_operation_${"d".repeat(64)}`, action: "validate", catalog_revision: 5, state_revision: 1, result: { saved: true, live: true, enabled: true, validation: "passed", projection: "ready" } };
  const result = await page(chain({ status: "ok", value: { receipt, settlement: "settled", completion_receipt: completion } }));
  expect(result.items.at(-1)?.payload).toMatchObject({ type: "resource.activity", activities: [{ action: "create", validation: "passed", projection: "ready", applied: false }] });
});
it("resolves the authentic action even when the page starts after its decision", async () => {
  const result = await page(chain({ status: "ok", value: { receipt, settlement: "pending" } }), 2);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.payload.type).toBe("resource.activity");
});
it("does not mint a saved card from assistant prose, unrelated command or mismatched target", async () => {
  const fake = event(4, { type: "assistant.response", continuation_id: "run:1", decision_event_id: "event:1", text: JSON.stringify(receipt), verified_previews: [] });
  expect((await page([fake])).items[0]?.payload.type).toBe("assistant.reply");
  expect((await page(chain({ status: "ok", value: { receipt, settlement: "pending" } }, "workspace.read"))).items.at(-1)?.payload.type).toBe("creation.stage");
  const changed = { ...receipt, resource_ref: { ...ref, id: "other" } };
  expect((await page(chain({ status: "ok", value: { receipt: changed, settlement: "pending" } }))).items.at(-1)?.payload.type).toBe("creation.stage");
});
it("keeps malformed, failed, or unbound results as process information", async () => {
  const rows = chain({ status: "ok", value: { receipt, settlement: "pending" } });
  rows[3] = event(3, { ...rows[3]!.payload, type: "action.observation", continuation_id: "run:1", action_event_id: "event:2", operation_id: "other-operation", status: "succeeded", output: { receipt } });
  expect((await page(rows)).items.at(-1)?.payload.type).toBe("creation.stage");
  expect((await page(chain({ status: "error", error: { code: "scope_denied" } }))).items.at(-1)?.payload.type).toBe("creation.stage");
});
it("marks references applied only after a matching host document application receipt", async () => {
  const {creationFixture}=await import("../../../../packages/application/test/creation-fixture.js");
  const document={...creationFixture(),revision:3,resource_bindings:[{ref}]};
  const rows=[event(0,{type:"user.message",text:"把知识用到任务"}),event(1,{type:"model.decision",continuation_id:"run:1",request_event_id:"request:1",decision:{schema_version:2,type:"revise_document",document,assistant_message:"采用参考"}}),event(2,{type:"action.intent",continuation_id:"run:1",decision_event_id:"event:1",operation_id:"operation:1"}),event(3,{type:"application.receipt",continuation_id:"run:1",action_event_id:"event:2",operation_id:"operation:1",receipt_revision:5})];
  expect((await page(rows)).items.at(-1)?.payload).toMatchObject({type:"resource.activity",activities:[{action:"apply",reference:{kind:"resource",ref},state:"applied",applied:true}]});
  expect((await page(rows.slice(0,3))).items.some(row=>row.payload.type==="resource.activity")).toBe(false);
});

it("marks immutable replayed media lifecycle results as original receipts", async () => {
  const version={asset_id:"cup",revision:0,scope:{kind:"global"},digest:"e".repeat(64)};
  const result=await page(chain({schema_version:1,status:"archived",version,management_receipt:{schema_version:1,original_user_event_id:"event:0",original_action_id:"event:old-action",request_digest:"f".repeat(64)}},"assets.archive",{schema_version:1,operation:"archive",version,expected_lifecycle_revision:0}));
  expect(result.items.at(-1)?.payload).toMatchObject({type:"resource.activity",activities:[{state:"archived",replayed:true}]});
});
