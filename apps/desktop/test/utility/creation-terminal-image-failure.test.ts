import { expect, it } from "vitest";
import { taskRunSchema, taskEventRecordSchema } from "@onepix/domain";
import { isTerminalArkImageFailure, terminalArkImageSelection } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-terminal-image-failure.js";

const task_id = "task_accepted_recovery";
const timestamp = "2026-11-06T04:23:46.403Z";
const error = { code: "PROVIDER_REJECTED", message: "Vision provider returned invalid output (phase: decode)", retryable: false } as const;
const run = taskRunSchema.parse({ schema_version: 1, task_id, pipeline_id: "short-drama", pipeline_version: "1.0.0", status: "failed", created_at: timestamp, updated_at: timestamp, provider_invocation_scope: "agent-interactive", error });
const events = [
  { type: "stage.started", stage: "prepare_assets" },
  { type: "pipeline.failed", error },
].map((event, journal_sequence) => taskEventRecordSchema.parse({ schema_version: 1, task_id, journal_sequence, kind: "pipeline", event: { schema_version: 1, sequence: journal_sequence, timestamp, ...event } }));

it("recognizes the durable decode failure of a stopped synchronous image stage", () => {
  expect(isTerminalArkImageFailure(run, events)).toBe(true);
});

it("keeps an interruption, an unmatched journal or a running task unresolved", () => {
  expect(isTerminalArkImageFailure({ ...run, status: "interrupted" }, events)).toBe(false);
  expect(isTerminalArkImageFailure(run, events.slice(0, 1))).toBe(false);
  expect(isTerminalArkImageFailure({ ...run, status: "running" }, events)).toBe(false);
  expect(isTerminalArkImageFailure({ ...run, error: { ...error, message: "Vision provider connection failed" } }, events)).toBe(false);
});

it("binds standalone role-image decode failures to the original preparation selection and stage", async () => {
  const { assetHostFixture } = await import("./asset-preparation-host-fixture.js");
  const { input } = await assetHostFixture();
  const selection = { ...input.image!.selection, provider_id: "volcengine-agent-plan" };
  const original = { ...input, image: { ...input.image!, selection } };
  const assetRun = { ...run, pipeline_id: "asset-preparation" };
  expect(terminalArkImageSelection(assetRun, events, original)).toEqual(selection);
  expect(terminalArkImageSelection(assetRun, events, input)).toBeUndefined();
  expect(terminalArkImageSelection(assetRun, events.slice(0, 1), original)).toBeUndefined();
  const wrongStage = events.map(record => record.kind === "pipeline" && record.event.type === "stage.started"
    ? { ...record, event: { ...record.event, stage: "plan_storyboards" as const } } : record);
  expect(terminalArkImageSelection(assetRun, wrongStage, original)).toBeUndefined();
});
