import { skillEvaluationBindingSchema } from "@onepix/library-management";
export { skillEvaluationBindingSchema, type SkillEvaluationJournalBinding } from "@onepix/library-management";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceRefSchema, resourceRevisionRefSchema, resourceScopeSchema, sameResourceRevision, sameResourceScope, sha256Schema, taskSessionIdSchema } from "@onepix/domain";
import { capabilitySelectionSchema, snapshotResourceOwnerInput } from "@onepix/application";
import { textTokenUsageSchema } from "@onepix/model-ports";
import { agentRecordNamespaceReference, canonicalAgentJson, listAgentRecords, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "skill-evaluation-attempts-v1";
const count = z.number().int().safe().positive();
const same = (a: unknown, b: unknown) => canonicalAgentJson(a) === canonicalAgentJson(b);

export const skillEvaluationAdmissionSchema = skillEvaluationBindingSchema.extend({
  provider_snapshot: resourceRefSchema, model_digest: sha256Schema,
  selection: capabilitySelectionSchema.refine(value => value.profile_id !== undefined && value.workflow_id === undefined),
  created_at: isoDateTimeSchema, deadline_at: isoDateTimeSchema,
  max_calls: count.max(32), max_input_tokens: count.max(4_194_304), max_output_tokens: count.max(1_048_576),
}).strict().superRefine((value, ctx) => {
  if (value.provider_snapshot.task_id !== value.task_id) ctx.addIssue({ code: "custom", message: "Provider snapshot belongs to another task" });
  if (value.resource_ref.scope.kind !== "global" && !sameResourceScope(value.scope, value.resource_ref.scope)) ctx.addIssue({ code: "custom", message: "Skill evaluation scope mismatch" });
  if (Date.parse(value.deadline_at) <= Date.parse(value.created_at)) ctx.addIssue({ code: "custom", message: "Skill evaluation deadline must follow admission" });
});
export const skillEvaluationCallSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/u), request: resourceRefSchema, prompt_digest: sha256Schema,
  correlation_id: z.string().regex(/^correlation_[a-z0-9]{26}$/u),
  input_token_reservation: count.max(4_194_304), max_output_tokens: count.max(32_768),
}).strict();
const terminalSchema = z.object({ response: resourceRefSchema, usage: textTokenUsageSchema.optional() }).strict();
const attemptSchema = z.object({ call: skillEvaluationCallSchema, state: z.enum(["reserved", "dispatched", "completed"]), terminal: terminalSchema.optional() }).strict().refine(value => (value.state === "completed") === (value.terminal !== undefined), "Only completed attempts have terminal evidence");
export type SkillEvaluationAdmission = z.infer<typeof skillEvaluationAdmissionSchema>;
export type SkillEvaluationCall = z.infer<typeof skillEvaluationCallSchema>;
export type SkillEvaluationAttempt = z.infer<typeof attemptSchema>;
const journalSchema = z.object({ schema_version: z.literal(1), admission: skillEvaluationAdmissionSchema, attempts: z.array(attemptSchema).max(32) }).strict().superRefine((value, ctx) => {
  const ids = new Set<string>(), correlations = new Set<string>();
  let input = 0, output = 0;
  for (const attempt of value.attempts) {
    const call = attempt.call;
    if (ids.has(call.id) || correlations.has(call.correlation_id) || call.request.task_id !== value.admission.task_id || (attempt.terminal && attempt.terminal.response.task_id !== value.admission.task_id)) ctx.addIssue({ code: "custom", message: "Evaluation call identity or task conflict" });
    ids.add(call.id); correlations.add(call.correlation_id);
    input += call.input_token_reservation; output += call.max_output_tokens;
  }
  if (value.attempts.length > value.admission.max_calls || input > value.admission.max_input_tokens || output > value.admission.max_output_tokens) ctx.addIssue({ code: "custom", message: "Evaluation reservation budget exceeded" });
});
type Journal = z.infer<typeof journalSchema>;

/** Small protected journal; original requests and raw responses are exact task JSON resources. */
export class FileSkillEvaluationAttemptStore {
  readonly #root: string;
  readonly #clock: () => string;
  constructor(root: string, clock: () => string) { this.#root = root; this.#clock = clock; }

  /** Recover the actual original task identity before ownership verification; grants no dispatch. */
  async findAdmission(rawOperationId: string): Promise<SkillEvaluationAdmission | undefined> {
    const operationId = skillEvaluationBindingSchema.shape.operation_id.parse(rawOperationId);
    return (await this.#readRecord(operationId))?.admission;
  }

  async read(rawBinding: unknown): Promise<SkillEvaluationAdmission | undefined> {
    const binding = snapshotResourceOwnerInput(rawBinding, skillEvaluationBindingSchema);
    const journal = await this.#readRecord(binding.operation_id);
    if (journal && !same(skillEvaluationBindingSchema.parse(Object.fromEntries(Object.keys(binding).map(key => [key, journal.admission[key as keyof SkillEvaluationAdmission]]))), binding)) throw new Error("Skill evaluation binding conflict");
    return journal?.admission;
  }

  async admit(rawAdmission: unknown): Promise<SkillEvaluationAdmission> {
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema);
    return withAgentRecordLease(this.#root, namespace, admission.operation_id, async () => {
      const previous = await this.#read(admission);
      if (previous) return previous.admission;
      await writeAgentRecord(this.#root, namespace, admission.operation_id, { schema_version: 1, admission, attempts: [] });
      return admission;
    });
  }
  async lookup(rawAdmission: unknown, rawCall: unknown): Promise<SkillEvaluationAttempt> {
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema), call = snapshotResourceOwnerInput(rawCall, skillEvaluationCallSchema);
    return this.#attempt(await this.#required(admission), call);
  }
  /** Recover the original reference before reading request bytes; never republish a missing request. */
  async findCall(rawAdmission: unknown, rawId: string): Promise<SkillEvaluationAttempt | undefined> {
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema);
    const id = skillEvaluationCallSchema.shape.id.parse(rawId);
    return (await this.#required(admission)).attempts.find(value => value.call.id === id);
  }
  async reserve(rawAdmission: unknown, rawCall: unknown): Promise<SkillEvaluationAttempt> {
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema), call = snapshotResourceOwnerInput(rawCall, skillEvaluationCallSchema);
    return withAgentRecordLease(this.#root, namespace, admission.operation_id, async () => {
      const journal = await this.#required(admission);
      if (journal.attempts.some(value => value.call.id === call.id)) return this.#attempt(journal, call);
      this.#allowDispatch(journal);
      const attempt = attemptSchema.parse({ call, state: "reserved" });
      await this.#write({ ...journal, attempts: [...journal.attempts, attempt] });
      return attempt;
    });
  }
  async dispatch(rawAdmission: unknown, rawCall: unknown): Promise<{ dispatch: boolean; attempt: SkillEvaluationAttempt }> {
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema), call = snapshotResourceOwnerInput(rawCall, skillEvaluationCallSchema);
    return withAgentRecordLease(this.#root, namespace, admission.operation_id, async () => {
      const journal = await this.#required(admission), original = this.#attempt(journal, call);
      if (original.state !== "reserved") return { dispatch: false, attempt: original };
      this.#allowDispatch(journal);
      const attempt = attemptSchema.parse({ ...original, state: "dispatched" });
      await this.#replace(journal, attempt);
      return { dispatch: true, attempt };
    });
  }
  async complete(rawAdmission: unknown, rawCall: unknown, rawTerminal: unknown): Promise<SkillEvaluationAttempt> {
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema), call = snapshotResourceOwnerInput(rawCall, skillEvaluationCallSchema), terminal = snapshotResourceOwnerInput(rawTerminal, terminalSchema);
    return withAgentRecordLease(this.#root, namespace, admission.operation_id, async () => {
      const journal = await this.#required(admission), original = this.#attempt(journal, call);
      if (original.terminal) {
        if (!same(original.terminal, terminal)) throw new Error("Skill evaluation terminal conflict");
        return original;
      }
      if (original.state !== "dispatched") throw new Error("Skill evaluation has no dispatched call");
      const attempt = attemptSchema.parse({ ...original, state: "completed", terminal });
      await this.#replace(journal, attempt);
      return attempt;
    });
  }
  #allowDispatch(journal: Journal): void {
    const now = Date.parse(isoDateTimeSchema.parse(this.#clock()));
    if (now < Date.parse(journal.admission.created_at) || now >= Date.parse(journal.admission.deadline_at)) throw new Error("Skill evaluation deadline exceeded");
    if (journal.attempts.some(({ call, terminal }) => terminal?.usage && (terminal.usage.input_tokens > call.input_token_reservation || terminal.usage.output_tokens > call.max_output_tokens))) throw new Error("Skill evaluation actual usage exceeded budget");
  }
  #attempt(journal: Journal, call: SkillEvaluationCall): SkillEvaluationAttempt {
    const attempt = journal.attempts.find(value => value.call.id === call.id);
    if (!attempt) throw new Error("Skill evaluation call admission missing");
    if (!same(attempt.call, call)) throw new Error("Skill evaluation call conflict");
    return attempt;
  }
  async #replace(journal: Journal, attempt: SkillEvaluationAttempt): Promise<void> {
    await this.#write({ ...journal, attempts: journal.attempts.map(value => value.call.id === attempt.call.id ? attempt : value) });
  }
  async #write(journal: Journal): Promise<void> {
    await writeAgentRecord(this.#root, namespace, journal.admission.operation_id, journalSchema.parse(journal));
  }
  async #required(admission: SkillEvaluationAdmission): Promise<Journal> {
    const journal = await this.#read(admission);
    if (!journal) throw new Error("Skill evaluation original admission missing");
    return journal;
  }
  async #read(admission: SkillEvaluationAdmission): Promise<Journal | undefined> {
    const journal = await this.#readRecord(admission.operation_id);
    if (journal && !same(journal.admission, admission)) throw new Error("Skill evaluation admission conflict");
    return journal;
  }
  async #readRecord(operationId: string): Promise<Journal | undefined> {
    const directory = await agentRecordNamespaceReference(this.#root, namespace), name = recordFileName(operationId);
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new Error("Skill evaluation has quarantined evidence");
    return readAgentRecord(this.#root, namespace, operationId, value => journalSchema.parse(value), value => value.admission.operation_id, directory.identity);
  }
}

export const skillEvaluationTrialCaseSchema=z.object({
  example_id:z.string().min(1).max(128),check_id:z.string().min(1).max(128),command:z.object({id:z.string().min(1).max(128),version:z.literal("1.0.0")}).strict(),
  input:z.json(),normalized_input:z.json(),raw_input_digest:sha256Schema,input_digest:sha256Schema,
}).strict().refine(value=>new TextEncoder().encode(JSON.stringify(value)).byteLength<=131072);
const semanticReferenceSchema=z.object({
 schema_version:z.literal(1),record_kind:z.literal("skill-semantic-reference"),record_id:z.string().regex(/^semantic_trial_[a-zA-Z0-9_-]+$/u).max(160),original_trial_id:z.string().regex(/^trial_[a-zA-Z0-9_-]+$/u).max(128),
 evaluation_operation_id:resourceOperationIdSchema,admission_digest:sha256Schema,
 validation_action_event_id:z.string().min(1).max(128),validation_action_operation_id:z.string().min(1).max(128),
 source_pin_digest:sha256Schema,input_digest:sha256Schema,deterministic_digest:sha256Schema,outputs_digest:sha256Schema,prompts_digest:sha256Schema,model_digest:sha256Schema,policy_digest:sha256Schema,
}).strict().refine(value=>value.record_id===`semantic_${value.original_trial_id}`);
const trialNamespace = "skill-evaluation-attempts-v1";
export const skillEvaluationTrialAdmissionSchema = z.object({
  schema_version: z.literal(1), trial_id: z.string().min(1).max(128).regex(/^trial_[a-zA-Z0-9_-]+$/u),
  admission_operation_id: resourceOperationIdSchema, task_session_id: taskSessionIdSchema, original_owner_digest: sha256Schema,
  continuation_id: z.string().min(1).max(128), action_event_id: z.string().min(1).max(128), action_operation_id: z.string().min(1).max(128),
  document_revision: z.number().int().nonnegative(), candidate_state_revision: z.number().int().nonnegative(), scope: resourceScopeSchema,
  candidate_ref: resourceRevisionRefSchema.refine(ref => ref.kind === "skill"),
  bundle_digest: sha256Schema, examples_digest: sha256Schema, dependency_digest: sha256Schema,
  policy_digest: sha256Schema, model_digest: sha256Schema, availability_digest: sha256Schema, page_digest: sha256Schema,
  cases:z.array(skillEvaluationTrialCaseSchema).max(32).default([]),
  admitted_at: isoDateTimeSchema, deadline_at: isoDateTimeSchema,
}).strict().superRefine((trial, ctx) => {
  if(new Set(trial.cases.map(item=>`${item.example_id}:${item.check_id}`)).size!==trial.cases.length)ctx.addIssue({code:"custom",message:"Duplicate controlled trial cases"});
  if (trial.candidate_ref.scope.kind !== "global" && !sameResourceScope(trial.scope, trial.candidate_ref.scope)) ctx.addIssue({ code: "custom", message: "Trial candidate belongs to another scope" });
  if (Date.parse(trial.deadline_at) <= Date.parse(trial.admitted_at)) ctx.addIssue({ code: "custom", message: "Trial deadline must follow admission" });
});
export type SkillEvaluationTrialAdmission = z.infer<typeof skillEvaluationTrialAdmissionSchema>;

/** The trial stores immutable pins only. Original action outcomes remain in their owners. */
export class FileSkillEvaluationTrialStore {
  private readonly root: string;
  constructor(root: string) { this.root = root; }
  async read(rawId: string): Promise<SkillEvaluationTrialAdmission | undefined> {
    const id = skillEvaluationTrialAdmissionSchema.shape.trial_id.parse(rawId);
    const directory = await agentRecordNamespaceReference(this.root, trialNamespace), name = recordFileName(id);
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new Error("Skill trial has quarantined evidence");
    return readAgentRecord(this.root, trialNamespace, id, value => skillEvaluationTrialAdmissionSchema.parse(value), value => value.trial_id, directory.identity);
  }
  /** Exact candidate and original task scope only; this read never admits work. */
  async listForCandidate(rawRef: unknown, rawScope: unknown): Promise<readonly SkillEvaluationTrialAdmission[]> {
    const ref = resourceRevisionRefSchema.parse(rawRef), scope = resourceScopeSchema.parse(rawScope);
    const records = await listAgentRecords(this.root, trialNamespace,
      value => z.union([skillEvaluationTrialAdmissionSchema, journalSchema,semanticReferenceSchema]).parse(value),
      value => "record_id" in value?value.record_id:"trial_id" in value ? value.trial_id : value.admission.operation_id);
    return records.filter((value): value is SkillEvaluationTrialAdmission => "trial_id" in value && sameResourceRevision(value.candidate_ref, ref) && sameResourceScope(value.scope, scope))
      .sort((a,b) => b.admitted_at.localeCompare(a.admitted_at) || a.trial_id.localeCompare(b.trial_id)).slice(0,16);
  }
  async readSemanticReference(trialId:string):Promise<z.infer<typeof semanticReferenceSchema>|undefined>{
    const id=`semantic_${skillEvaluationTrialAdmissionSchema.shape.trial_id.parse(trialId)}`;
    const directory=await agentRecordNamespaceReference(this.root,trialNamespace),name=recordFileName(id);
    if((await readdir(directory.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("Skill semantic reference has quarantined evidence");
    return readAgentRecord(this.root,trialNamespace,id,value=>semanticReferenceSchema.parse(value),value=>value.record_id,directory.identity);
  }
  async bindSemanticReference(raw:unknown){
    const reference=snapshotResourceOwnerInput(raw,semanticReferenceSchema);
    return withAgentRecordLease(this.root,trialNamespace,reference.record_id,async()=>{
      const previous=await this.readSemanticReference(reference.original_trial_id);
      if(previous){if(!same(previous,reference))throw Error("Skill original semantic reference conflict");return previous;}
      const trial=await this.read(reference.original_trial_id);if(!trial)throw Error("Skill original semantic trial missing");
      await writeAgentRecord(this.root,trialNamespace,reference.record_id,reference);return reference;
    });
  }
  async admit(rawTrial: unknown): Promise<SkillEvaluationTrialAdmission> {
    const trial = snapshotResourceOwnerInput(rawTrial, skillEvaluationTrialAdmissionSchema);
    return withAgentRecordLease(this.root, trialNamespace, trial.trial_id, async () => {
      const previous = await this.read(trial.trial_id);
      if (previous) {
        if (!same(previous, trial)) throw new Error("Skill trial admission conflict");
        return previous;
      }
      await writeAgentRecord(this.root, trialNamespace, trial.trial_id, trial);
      return trial;
    });
  }
}
