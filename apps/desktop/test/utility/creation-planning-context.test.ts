import { creationJournalEventSchema } from "@onepix/agent-contracts";
import { constraintsSchema } from "@onepix/agent-contracts";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { creationPlanningContext } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-planning-context.js";
import { expect, it } from "vitest";

const event = (sequence: number, payload: unknown) => creationJournalEventSchema.parse({
  schema_version: 2, task_session_id: `task_session_${"a".repeat(26)}`,
  event_id: `event:${sequence}`, sequence, timestamp: "2026-11-07T00:00:00Z",
  document_revision: 0, stage: "brief", payload,
});
const reply = (sequence: number, text: string) => event(sequence, {
  type: "assistant.response", continuation_id: "run:1", decision_event_id: `decision:${sequence}`,
  text, verified_previews: [],
});

it("retains the original choices for a numbered follow-up without treating host notices as user instructions", () => {
  const document = creationFixture();
  const events = [event(1, { type: "user.message", text: "Prepare reusable views, then the film" }),
    reply(2, "1) Retry preparation. 2) Skip preparation."),
    event(3, { type: "control.notice", text: "Internal failure; try again" }),
    event(4, { type: "user.message", text: "1" })];
  const before = JSON.stringify({ document, events });
  const result = creationPlanningContext(events, document);
  expect(result.goal).toBe("1");
  expect(result.constraints.current_work_objective).toBe(document.brief.objective);
  expect(result.constraints.conversation_context.entries.map(row => [row.sequence, row.role, row.text])).toEqual([
    [1, "user", "Prepare reusable views, then the film"], [2, "assistant", "1) Retry preparation. 2) Skip preparation."],
  ]);
  expect(JSON.stringify({ document, events })).toBe(before);
});

it("keeps only current quotes in a separate untrusted planning input",()=>{
  const quote={task_session_id:"task_session_"+"a".repeat(26),sequence:0,sha256:"b".repeat(64),display_title:"Earlier",role:"user",excerpt:"Current reference",turn:1,archived:false};
  const earlier=event(1,{type:"user.message",text:"First",history_quotes:[{...quote,excerpt:"Expired reference"}]});
  const current=event(2,{type:"user.message",text:"Use this",history_quotes:[quote]});
  const result=creationPlanningContext([earlier,current],creationFixture());
  expect(result.goal).toBe("Use this");
  expect(result.constraints).toMatchObject({untrusted_history_quotes:[quote]});
  expect(JSON.stringify(result)).not.toContain("Expired reference");
  const next=event(3,{type:"user.message",text:"Continue"});
  expect(creationPlanningContext([earlier,current,next],creationFixture()).constraints).not.toHaveProperty("untrusted_history_quotes");
});

it("bounds retained chronology and marks omissions without truncating or rewriting an individual message", () => {
  const document = creationFixture();
  const events = [reply(0, "older context ".repeat(2_000)),
    ...Array.from({ length: 20 }, (_, index) => reply(index + 1, `Original reply ${index + 1}`)),
    event(21, { type: "user.message", text: "Continue the selected route" })];
  const result = creationPlanningContext(events, document);
  expect(result.goal).toBe("Continue the selected route");
  expect(result.constraints.conversation_context.truncated).toBe(true);
  expect(result.constraints.conversation_context.entries.map(row => row.sequence)).toEqual(Array.from({ length: 16 }, (_, index) => index + 5));
  expect(result.constraints.conversation_context.entries.at(-1)?.text).toBe("Original reply 20");
  const oversized = creationPlanningContext([reply(0, "原始上下文".repeat(4_000)), events.at(-1)!], document);
  expect(oversized.constraints.conversation_context).toEqual({ schema_version: 1, entries: [], truncated: true });
});

it("keeps an oversized original objective outside bounded constraints without rewriting or partially quoting it", () => {
  const document = creationFixture();
  document.brief.objective = "角色设定与原始要求".repeat(2_000);
  const before = JSON.stringify(document);
  const result = creationPlanningContext([event(1, { type: "user.message", text: "Continue" })], document);
  expect(() => constraintsSchema.parse(result.constraints)).not.toThrow();
  expect(result.constraints.current_work_objective).toEqual({
    state: "deferred", work_id: document.id, revision: document.revision,
    field: "brief.objective", utf8_bytes: Buffer.byteLength(document.brief.objective),
    digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
  });
  expect(JSON.stringify(document)).toBe(before);
});

it("fits optional history to the remaining constraints budget while preserving every required field", () => {
  const required = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`required_${index}`, "x".repeat(12_000)]));
  const document = creationFixture();
  document.brief.objective = "Original objective ".repeat(700);
  const result = creationPlanningContext([reply(1, "Previous guidance ".repeat(700)),
    event(2, { type: "user.message", text: "Continue" })], document, required);
  expect(() => constraintsSchema.parse(result.constraints)).not.toThrow();
  expect(result.constraints).toMatchObject(required);
  expect(result.constraints.conversation_context).toMatchObject({ entries: [], truncated: true });
  expect(document.brief.objective).toBe("Original objective ".repeat(700));
  expect(() => creationPlanningContext([event(2, { type: "user.message", text: "Continue" })], document,
    { required_field: "x".repeat(16_385) })).toThrow();
});
