import { z } from "zod";
import { createHash } from "node:crypto";
import { creationPlanningAttemptSchema, creationPlanningBindingSchema, type CreationPlanningAttemptV2, type CreationPlanningBindingV2, type CreationPlanningStore } from "@onepix/agent-contracts";
import { canonicalAgentJson, listAgentRecords, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "creation-planning-v2";
const key = (kind: string, id: string) => `${kind}_${createHash("sha256").update(id).digest("hex")}`;
/** Immutable pre-call origin and original result; no current-plan or conversation authority. */
export class FileCreationPlanningStore implements CreationPlanningStore {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  getAttempt(id: string) {
    return readAgentRecord(this.root, namespace, key("attempt", id), raw => creationPlanningAttemptSchema.parse(raw), value => key("attempt", value.operation_id));
  }
  private readBinding(kind: "result" | "agent", id: string) {
    return readAgentRecord(this.root, namespace, key(kind, id), raw => creationPlanningBindingSchema.parse(raw), value => key(kind, kind === "result" ? value.attempt.operation_id : value.agent_session_id));
  }
  getResult(id: string) {
    return this.resolveBinding("result", id);
  }
  getBinding(id: string) {
    return this.resolveBinding("agent", id);
  }
  private async resolveBinding(kind: "result" | "agent", id: string) {
    let binding = await this.readBinding(kind, id);
    if (!binding) {
      // Either publication may be interrupted. Absence of a derived lookup is
      // not evidence that a durably known result was planned outside a task.
      const records = await listAgentRecords(this.root, namespace,
        raw => z.union([creationPlanningAttemptSchema, creationPlanningBindingSchema]).parse(raw),
        value => "attempt" in value
          ? [key("result", value.attempt.operation_id), key("agent", value.agent_session_id)]
          : key("attempt", value.operation_id));
      for (const record of records) {
        if (!("attempt" in record) || (kind === "result" ? record.attempt.operation_id : record.agent_session_id) !== id) continue;
        if (binding && canonicalAgentJson(binding) !== canonicalAgentJson(record)) throw Error("planning_identity_conflict");
        binding = record;
      }
    }
    if (!binding) return undefined;
    const attempt = await this.getAttempt(binding.attempt.operation_id);
    if (!attempt || canonicalAgentJson(attempt) !== canonicalAgentJson(binding.attempt)) throw Error("planning_origin_mismatch");
    for (const existing of [await this.readBinding("result", attempt.operation_id), await this.readBinding("agent", binding.agent_session_id)]) {
      if (existing && canonicalAgentJson(existing) !== canonicalAgentJson(binding)) throw Error("planning_identity_conflict");
    }
    return binding;
  }
  private async save<T>(id: string, value: T, get: () => Promise<T | undefined>) {
    return withAgentRecordLease(this.root, namespace, id, async () => {
      const existing = await get();
      if (existing !== undefined) {
        if (canonicalAgentJson(existing) !== canonicalAgentJson(value)) throw Error("planning_identity_conflict");
        return existing;
      }
      await writeAgentRecord(this.root, namespace, id, value);
      return value;
    });
  }
  saveAttempt(raw: CreationPlanningAttemptV2) {
    const value = creationPlanningAttemptSchema.parse(raw);
    return this.save(key("attempt", value.operation_id), value, () => this.getAttempt(value.operation_id));
  }
  async saveBinding(raw: CreationPlanningBindingV2) {
    const value = creationPlanningBindingSchema.parse(raw);
    const attempt = await this.getAttempt(value.attempt.operation_id);
    if (!attempt || canonicalAgentJson(attempt) !== canonicalAgentJson(value.attempt)) throw Error("planning_origin_mismatch");
    // Serialize both publications by AgentSession identity. Recovery only uses
    // the immutable original binding; it never reads the new current document.
    return withAgentRecordLease(this.root, namespace, key("agent", value.agent_session_id), async () => {
      const existing = await this.getBinding(value.agent_session_id);
      if (existing && canonicalAgentJson(existing) !== canonicalAgentJson(value)) throw Error("planning_identity_conflict");
      await this.save(key("result", attempt.operation_id), value, async () => {
        // Check the recovered original under the operation lease: an absent
        // result file cannot authorize rebinding its surviving AgentSession.
        const original = await this.getResult(attempt.operation_id);
        if (original && canonicalAgentJson(original) !== canonicalAgentJson(value)) throw Error("planning_identity_conflict");
        // Return the physical copy so exact replay still repairs a missing file.
        return this.readBinding("result", attempt.operation_id);
      });
      if (!(await this.readBinding("agent", value.agent_session_id))) await writeAgentRecord(this.root, namespace, key("agent", value.agent_session_id), value);
      return value;
    });
  }
}
