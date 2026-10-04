import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, sha256Schema, taskIdSchema } from "@onepix/domain";
import { skillEvaluationModelIdentitySchema } from "../agent/runtime-factory.js";
import { agentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "../../../../../persistence/src/agent-record-file.js";

const namespace = "settings-resource-effects-v1";
const positive = z.number().int().safe().positive();
const originSchema = z.object({
  kind: z.enum(["skill", "style"]),
  operation_id: resourceOperationIdSchema,
  intent_digest: sha256Schema,
  admission_digest: sha256Schema,
}).strict();
const policySchema = z.object({
  policy_digest: sha256Schema,
  created_at: isoDateTimeSchema,
  deadline_at: isoDateTimeSchema,
  max_calls: positive.max(32),
  max_input_tokens: positive.max(4_194_304),
  max_output_tokens: positive.max(1_048_576),
}).strict().refine(value => Date.parse(value.deadline_at) > Date.parse(value.created_at));
const skillSchema = policySchema.safeExtend({
  task_id: taskIdSchema.optional(),
  model_identity: skillEvaluationModelIdentitySchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.model_identity && value.model_identity.task_id !== value.task_id) context.addIssue({ code: "custom", message: "Original model belongs to another evaluation task" });
});
const recordSchema = originSchema.safeExtend({
  schema_version: z.literal(1),
  revision: z.number().int().safe().nonnegative(),
  cancelled: z.boolean(),
  phase: z.enum(["admitted", "task_bound", "capturing_model", "model_bound", "incomplete", "completed"]),
  skill: skillSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.kind === "style" && value.skill !== undefined) context.addIssue({ code: "custom", message: "Only Skill effects may carry model allowance" });
  if (["task_bound", "capturing_model", "model_bound"].includes(value.phase) && !value.skill?.task_id) context.addIssue({ code: "custom", message: "Evaluation task binding is missing" });
  if (value.phase === "model_bound" && !value.skill?.model_identity) context.addIssue({ code: "custom", message: "Evaluation model binding is missing" });
});
export type SettingsEffectOrigin = z.infer<typeof originSchema>;
export type SettingsEffectRecord = z.infer<typeof recordSchema>;
export type SettingsSkillPolicy = z.infer<typeof policySchema>;
const same = (left: unknown, right: unknown) => left === undefined || right === undefined ? left === right : canonicalAgentJson(left) === canonicalAgentJson(right);
export const settingsEffectAdmissionDigest = (admission: unknown) => createHash("sha256").update(canonicalAgentJson(admission)).digest("hex");

/** Durable execution control only. The original resource admission/commit own content and scope. */
export class FileSettingsEffectControl {
  constructor(readonly root: string) {}
  async read(operationId: string): Promise<SettingsEffectRecord | undefined> {
    const id = resourceOperationIdSchema.parse(operationId);
    const directory = await agentRecordNamespaceReference(this.root, namespace), name = recordFileName(id);
    const fence = async () => {
      if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw Error("Settings effect original record is quarantined");
    };
    await fence();
    const record = await readAgentRecord(this.root, namespace, id, value => recordSchema.parse(value), value => value.operation_id, directory.identity);
    await fence();
    return record;
  }
  async establish(rawOrigin: SettingsEffectOrigin): Promise<SettingsEffectRecord> {
    const origin = originSchema.parse(rawOrigin);
    return this.#change(origin.operation_id, current => {
      if (current) {
        if (!same(origin, { kind: current.kind, operation_id: current.operation_id, intent_digest: current.intent_digest, admission_digest: current.admission_digest })) throw Error("Settings effect admission conflict");
        return current;
      }
      return recordSchema.parse({ ...origin, schema_version: 1, revision: 0, phase: "admitted", cancelled: false });
    });
  }
  async prepareSkill(operationId: string, rawPolicy: SettingsSkillPolicy): Promise<SettingsEffectRecord> {
    const policy = policySchema.parse(rawPolicy);
    return this.#change(operationId, current => {
      if (!current || current.kind !== "skill" || current.cancelled) throw Error("Settings Skill effect is unavailable or cancelled");
      if (current.skill) {
        const { task_id: _task, model_identity: _model, ...originalPolicy } = current.skill;
        if (!same(policy, originalPolicy)) throw Error("Settings Skill policy conflict");
        return current;
      }
      return { ...current, revision: current.revision + 1, skill: policy };
    });
  }
  async bindTask(operationId: string, rawTaskId: string): Promise<SettingsEffectRecord> {
    const task_id = taskIdSchema.parse(rawTaskId);
    return this.#change(operationId, current => {
      if (!current?.skill || current.cancelled) throw Error("Settings Skill effect is unavailable or cancelled");
      if (current.skill.task_id) {
        if (current.skill.task_id !== task_id) throw Error("Settings evaluation task conflict");
        return current;
      }
      if (current.phase !== "admitted") throw Error("Settings evaluation task phase conflict");
      return { ...current, phase: "task_bound", revision: current.revision + 1, skill: { ...current.skill, task_id } };
    });
  }
  async beginModelCapture(operationId: string): Promise<SettingsEffectRecord> {
    return this.#change(operationId, current => {
      if (!current?.skill?.task_id || current.cancelled) throw Error("Settings Skill effect is unavailable or cancelled");
      if (current.phase === "model_bound") return current;
      if (current.phase !== "task_bound") throw Error("Settings evaluation model capture is incomplete; start a new validation");
      return { ...current, phase: "capturing_model", revision: current.revision + 1 };
    });
  }
  async bindModel(operationId: string, rawIdentity: unknown): Promise<SettingsEffectRecord> {
    const model_identity = skillEvaluationModelIdentitySchema.parse(rawIdentity);
    return this.#change(operationId, current => {
      if (!current?.skill?.task_id || current.cancelled) throw Error("Settings Skill effect is unavailable or cancelled");
      if (current.skill.model_identity) {
        if (!same(current.skill.model_identity, model_identity)) throw Error("Settings evaluation model conflict");
        return current;
      }
      if (current.phase !== "capturing_model" || model_identity.task_id !== current.skill.task_id) throw Error("Settings evaluation model capture conflict");
      return { ...current, phase: "model_bound", revision: current.revision + 1, skill: { ...current.skill, model_identity } };
    });
  }
  async markIncomplete(operationId: string): Promise<SettingsEffectRecord> {
    return this.#change(operationId, current => {
      if (!current) throw Error("Settings effect admission is missing");
      return current.phase === "incomplete" || current.phase === "completed" ? current : { ...current, phase: "incomplete", revision: current.revision + 1 };
    });
  }
  async complete(operationId: string): Promise<SettingsEffectRecord> {
    return this.#change(operationId, current => {
      if (!current) throw Error("Settings effect admission is missing");
      if (current.cancelled || current.phase === "incomplete" || current.phase === "completed") return current;
      if (current.kind === "skill" && current.phase !== "model_bound") throw Error("Settings Skill model binding is incomplete");
      return { ...current, phase: "completed", revision: current.revision + 1 };
    });
  }
  async cancel(operationId: string): Promise<SettingsEffectRecord> {
    return this.#change(operationId, current => {
      if (!current) throw Error("Settings effect admission is missing");
      return current.cancelled || current.phase === "completed" ? current : { ...current, cancelled: true, revision: current.revision + 1 };
    });
  }
  async requireRunnable(operationId: string): Promise<SettingsEffectRecord> {
    const current = await this.read(operationId);
    if (!current) throw Error("Settings effect admission is missing");
    if (current.cancelled) throw Error("Settings effect is cancelled");
    if (current.phase === "incomplete") throw Error("Settings effect is incomplete");
    if (current.phase === "completed") throw Error("Settings effect is already complete");
    return current;
  }
  async #change(operationId: string, update: (current: SettingsEffectRecord | undefined) => SettingsEffectRecord): Promise<SettingsEffectRecord> {
    const id = resourceOperationIdSchema.parse(operationId);
    return withAgentRecordLease(this.root, namespace, id, async () => {
      const current = await this.read(id);
      const next = recordSchema.parse(update(current));
      if (!same(current, next)) await writeAgentRecord(this.root, namespace, id, next);
      return next;
    });
  }
}
