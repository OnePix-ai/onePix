import { createHash } from "node:crypto";
import { planningAttachmentSelectionSchema, planningOriginalHostRequestSchema, type PlanningOriginalHostRequestV1 } from "@onepix/agent-contracts";
import { agentPlanRequestHostSchema, type AgentPlanRequestIpcV1 } from "@onepix/contracts";
import { canonicalAgentJson } from "../../packages/persistence/src/agent-record-file.js";

/** Pure protocol fixture only. No host owner, persisted admission or runtime permission is claimed. */
export function schemaPlanningSelectionFixture(raw: PlanningOriginalHostRequestV1) {
  const original = planningOriginalHostRequestSchema.parse(raw);
  const taskId = original.kind === "agent_plan" ? original.task_session_id : original.generate.task_session_id;
  const operation = original.kind === "agent_plan" ? original.plan_operation_id : original.generate.idempotency_key;
  const scope = original.workspace.project_id
    ? { kind: "project" as const, project_id: original.workspace.project_id }
    : { kind: "global" as const };
  const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
  const plain = {
    schema_version: 1 as const, owner_id: "controlled_schema_owner", plan_operation_id: operation,
    original_request_digest: digest({ original_request: original, host_scope: scope, host_workspace_digest: "c".repeat(64), ...(taskId ? { host_task_session_id: taskId } : {}) }),
    scope, ...(taskId ? { task_session_id: taskId } : {}), receipts: [], host_request: original,
  };
  return planningAttachmentSelectionSchema.parse({ ...plain, selection_digest: digest(plain) });
}

export function schemaHostPlanFixture(raw: AgentPlanRequestIpcV1) {
  const { planning, ...original } = raw;
  const hostRequest = planningOriginalHostRequestSchema.parse({
    ...original, kind: "agent_plan", schema_version: 1,
    plan_operation_id: planning?.plan_operation_id ?? "controlled_schema_plan",
  });
  return agentPlanRequestHostSchema.parse({ ...original, host_selection: schemaPlanningSelectionFixture(hostRequest) });
}

export const unavailablePlanningInputFixture = {
  async beginDraft(): Promise<never> { throw Error("No host owner configured in this unrelated fixture"); },
  async admitPlanningRequest(): Promise<never> { throw Error("No host admission configured in this unrelated fixture"); },
  async recoverPlanningControls(): Promise<never> { throw Error("No host recovery configured in this unrelated fixture"); },
  async importProjectDocument(): Promise<never> { throw Error("No project source configured in this unrelated fixture"); },
  async importSelectedDocument() { return undefined; },
};
