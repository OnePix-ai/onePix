import { expect, it } from "vitest";
import { assertWorkspaceJournalAction } from "../../src/main/workspace-authority.js";

it.each(["user.message", "control.notice"])("authenticates original action input and rejects newer %s before workspace effects", (controlType) => {
  const command = { schema_version: 1, root_id: "root_global", operation: "read", path: "brief.txt", offset: 0, length: 5 };
  const events = [
    { sequence: 0, event_id: "request", payload: { type: "model.request" } },
    { sequence: 1, event_id: "decision", payload: { type: "model.decision", request_event_id: "request", decision: { type: "command", tool: { id: "workspace.read", version: "1.0.0" }, input: command } } },
    { sequence: 2, event_id: "action", document_revision: 4, stage: "script", payload: { type: "action.intent", decision_event_id: "decision", operation_id: "original" } },
  ];
  const state = { document: { revision: 4 }, session: { current_stage: "script", phase: "working" } };
  const head = { continuation: { status: "active", active_action: { event_id: "action", operation_id: "original" }, active_decision: { event_id: "decision" } } };
  expect(assertWorkspaceJournalAction({ action_id: "action", command }, events as never, state as never, head as never, "execute").payload.operation_id).toBe("original");
  expect(() => assertWorkspaceJournalAction({ action_id: "action", command: { ...command, path: "secret.txt" } }, events as never, state as never, head as never, "execute")).toThrow("workspace_action_mismatch");
  expect(() => assertWorkspaceJournalAction({ action_id: "action", command }, [...events, { sequence: 3, event_id: "new-user", payload: { type: controlType } }] as never, state as never, head as never, "commit")).toThrow("workspace_action_stale");
});
