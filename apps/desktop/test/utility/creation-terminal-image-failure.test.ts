import { expect, it } from "vitest";
import { taskRunSchema, taskEventRecordSchema } from "@onepix/domain";
import { isTerminalArkImageFailure } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-terminal-image-failure.js";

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
