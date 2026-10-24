import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, snapshotResourceOwnerInput } from "@onepix/application";
import { resourceRefSchema, sha256Schema, type ResourceRef } from "@onepix/domain";
import { textGenerationRequestSchema, textGenerationResultSchema, type TextGenerationRequest, type TextGenerationResult } from "@onepix/model-ports";
import { skillEvaluationAdmissionSchema, skillEvaluationBindingSchema, skillEvaluationCallSchema, type FileSkillEvaluationAttemptStore, type SkillEvaluationAdmission, type SkillEvaluationJournalBinding, type SkillEvaluationCall, type SkillEvaluationAttempt, type TaskResourceStore } from "@onepix/persistence";
import { skillEvaluationModelIdentitySchema, type AgentRuntimeFactory } from "../agent/runtime-factory.js";

const admissionFields = skillEvaluationAdmissionSchema.shape;
const budgetSchema = z.object({ created_at: admissionFields.created_at, deadline_at: admissionFields.deadline_at, max_calls: admissionFields.max_calls, max_input_tokens: admissionFields.max_input_tokens, max_output_tokens: admissionFields.max_output_tokens }).strict()
  .refine(value => Date.parse(value.deadline_at) > Date.parse(value.created_at), "Evaluation deadline must follow admission");
export const skillEvaluationDemandSchema = z.object({ binding: skillEvaluationBindingSchema, identity: skillEvaluationModelIdentitySchema, budget: budgetSchema }).strict()
  .refine(value => value.binding.task_id === value.identity.task_id, "Evaluation model belongs to another task");
export type SkillEvaluationDemand = z.infer<typeof skillEvaluationDemandSchema>;
const requestEvidenceSchema = z.object({ schema_version: z.literal(1), kind: z.literal("skill-evaluation-request"), operation_id: skillEvaluationBindingSchema.shape.operation_id, admission_digest: sha256Schema, call_id: skillEvaluationCallSchema.shape.id, input_token_reservation: skillEvaluationCallSchema.shape.input_token_reservation, request: textGenerationRequestSchema }).strict();
const responseEvidenceSchema = z.object({ schema_version: z.literal(1), kind: z.literal("skill-evaluation-response"), operation_id: skillEvaluationBindingSchema.shape.operation_id, admission_digest: sha256Schema, model_digest: sha256Schema, provider_snapshot: resourceRefSchema, call: skillEvaluationCallSchema, result: textGenerationResultSchema }).strict();
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const digest = (value: unknown) => sha(canonicalCreationValue(value));
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const bindingOf = (admission: SkillEvaluationAdmission) => skillEvaluationBindingSchema.parse(Object.fromEntries(Object.keys(skillEvaluationBindingSchema.shape).map(key => [key, admission[key as keyof SkillEvaluationAdmission]])));
const budgetOf = (admission: SkillEvaluationAdmission) => budgetSchema.parse(Object.fromEntries(Object.keys(budgetSchema.shape).map(key => [key, admission[key as keyof SkillEvaluationAdmission]])));

/** Host-owned origin: standalone actions use their own admitted task allowance;
 * nested creator evaluations must additionally claim their original shared call. */
export type SkillEvaluationCallAllowance =
  | {readonly kind:"standalone"}
  | {readonly kind:"creator";readonly claim:(demand:SkillEvaluationDemand,call:SkillEvaluationCall,phase:"new"|"existing",signal:AbortSignal)=>Promise<void>};

export interface DesktopSkillEvaluationCallsOptions {
  readonly call_allowance:SkillEvaluationCallAllowance;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  readonly store: FileSkillEvaluationAttemptStore;
  readonly runtime: Pick<AgentRuntimeFactory, "restoreSkillEvaluation">;
  /** Mandatory original host authority. No admission or model-written digest grants permission. */
  readonly authorize: (demand: SkillEvaluationDemand, signal: AbortSignal) => Promise<void>;
  readonly clock: { now(): Date };
  /** Host storage lifetime, independent of caller cancellation and the provider deadline. */
  readonly publicationSignal: AbortSignal;
}
export type SkillEvaluationCallResult =
  | { readonly status: "pending"; readonly reason: "unknown" | "publication"; readonly call: SkillEvaluationCall }
  | { readonly status: "completed"; readonly call: SkillEvaluationCall; readonly response_ref: ResourceRef; readonly result: TextGenerationResult };

/** Raw call evidence only. Completion here is not a Skill criterion or availability judgment. */
export class DesktopSkillEvaluationCalls {
  readonly #options: DesktopSkillEvaluationCallsOptions;
  constructor(options: DesktopSkillEvaluationCallsOptions) {
    if (typeof options.authorize !== "function" || !options.publicationSignal) throw Error("Skill evaluation requires original host authority and publication lifetime");
    const allowance=options.call_allowance;
    if(!allowance || (allowance.kind!=="standalone" && allowance.kind!=="creator") || (allowance.kind==="creator" && typeof allowance.claim!=="function")) throw Error("Skill evaluation requires an explicit original call allowance");
    this.#options = { ...options,call_allowance:{...allowance} };
  }
  #signal(signal: AbortSignal) { return AbortSignal.any([signal, this.#options.publicationSignal]); }
  async #authorize(demand: SkillEvaluationDemand, signal: AbortSignal) {
    signal.throwIfAborted();
    await this.#options.authorize(snapshotResourceOwnerInput(demand, skillEvaluationDemandSchema), signal);
    signal.throwIfAborted();
  }
  async #json(ref: ResourceRef, taskId: string, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted(); const original = resourceRefSchema.parse(ref);
    if (original.task_id !== taskId) throw Error("Evaluation evidence belongs to another task");
    const value = await this.#options.resources.resolve(original, signal);
    if (!same(value.reference, original) || value.mediaType !== "application/json" || value.bytes.length !== value.size || sha(value.bytes) !== original.digest) throw Error("Evaluation JSON byte identity differs");
    signal.throwIfAborted(); return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value.bytes)) as unknown;
  }
  async #publish(taskId: string, value: unknown, signal: AbortSignal) {
    const ref = await this.#options.resources.putJson(taskId, value, signal);
    if (!same(await this.#json(ref, taskId, signal), value)) throw Error("Evaluation published JSON differs");
    return ref;
  }
  async #demand(admission: SkillEvaluationAdmission, signal: AbortSignal) {
    const identity = skillEvaluationModelIdentitySchema.parse(await this.#json(admission.provider_snapshot, admission.task_id, signal));
    if (identity.task_id !== admission.task_id || identity.model_digest !== admission.model_digest || !same(identity.selection, admission.selection)) throw Error("Evaluation original model differs");
    return snapshotResourceOwnerInput({ binding: bindingOf(admission), identity, budget: budgetOf(admission) }, skillEvaluationDemandSchema);
  }
  /** Read verified original bytes only. Execution/replay authorization stays in run/readOriginalCompleted. */
  async readOriginalModelIdentity(rawAdmission: SkillEvaluationAdmission, caller: AbortSignal) {
    const signal = this.#signal(caller);
    const admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema);
    return (await this.#demand(admission, signal)).identity;
  }
  async read(rawBinding: SkillEvaluationJournalBinding, caller: AbortSignal): Promise<SkillEvaluationAdmission | undefined> {
    const signal = this.#signal(caller); signal.throwIfAborted();
    const admission = await this.#options.store.read(snapshotResourceOwnerInput(rawBinding, skillEvaluationBindingSchema));
    if (!admission) return undefined;
    await this.#authorize(await this.#demand(admission, signal), signal);
    return snapshotResourceOwnerInput(admission, skillEvaluationAdmissionSchema);
  }
  async admit(raw: SkillEvaluationDemand, caller: AbortSignal): Promise<SkillEvaluationAdmission> {
    const signal = this.#signal(caller), demand = snapshotResourceOwnerInput(raw, skillEvaluationDemandSchema);
    await this.#authorize(demand, signal);
    const previous = await this.#options.store.read(demand.binding);
    if (previous) {
      if (!same(await this.#demand(previous, signal), demand)) throw Error("Evaluation original admission differs");
      return previous;
    }
    const now = this.#options.clock.now().getTime();
    if (!Number.isFinite(now) || now < Date.parse(demand.budget.created_at) || now >= Date.parse(demand.budget.deadline_at)) throw Error("Evaluation admission deadline exceeded");
    const provider_snapshot = await this.#publish(demand.binding.task_id, demand.identity, signal);
    await this.#authorize(demand, signal);
    return this.#options.store.admit(skillEvaluationAdmissionSchema.parse({ ...demand.binding, ...demand.budget, provider_snapshot, model_digest: demand.identity.model_digest, selection: demand.identity.selection }));
  }
  async #terminal(admission: SkillEvaluationAdmission, attempt: SkillEvaluationAttempt, signal: AbortSignal): Promise<SkillEvaluationCallResult> {
    if (!attempt.terminal) return { status: "pending", reason: "unknown", call: attempt.call };
    const evidence = responseEvidenceSchema.parse(await this.#json(attempt.terminal.response, admission.task_id, signal));
    const { result, ...binding } = evidence;
    if (!same(binding, { schema_version: 1, kind: "skill-evaluation-response", operation_id: admission.operation_id, admission_digest: digest(admission), model_digest: admission.model_digest, provider_snapshot: admission.provider_snapshot, call: attempt.call }) || !same(result.usage ?? null, attempt.terminal.usage ?? null)) throw Error("Evaluation original response binding differs");
    return { status: "completed", call: attempt.call, response_ref: attempt.terminal.response, result };
  }
  /** Historical evidence only: this path has no reserve, publication or dispatch capability. */
  async readOriginalCompleted(rawAdmission:SkillEvaluationAdmission,rawId:string,rawRequest:TextGenerationRequest,reservation:number,verifyOriginal:(demand:SkillEvaluationDemand,call:SkillEvaluationCall,signal:AbortSignal)=>Promise<void>,caller:AbortSignal):Promise<SkillEvaluationCallResult|undefined>{
    if(typeof verifyOriginal!=="function")throw Error("Original historical evaluation verifier required");
    const signal=this.#signal(caller),admission=snapshotResourceOwnerInput(rawAdmission,skillEvaluationAdmissionSchema),id=skillEvaluationCallSchema.shape.id.parse(rawId),request=snapshotResourceOwnerInput(rawRequest,textGenerationRequestSchema);
    if(!same(await this.#options.store.read(bindingOf(admission)),admission))throw Error("Evaluation original admission differs");
    const attempt=await this.#options.store.findCall(admission,id);if(!attempt)return undefined;
    const demand=await this.#demand(admission,signal);
    await verifyOriginal(demand,attempt.call,signal);signal.throwIfAborted();
    const expected=requestEvidenceSchema.parse({schema_version:1,kind:"skill-evaluation-request",operation_id:admission.operation_id,admission_digest:digest(admission),call_id:id,input_token_reservation:reservation,request});
    if(request.task_id!==admission.task_id||!same(request.selection,admission.selection)||attempt.call.prompt_digest!==sha(request.prompt)||attempt.call.correlation_id!==request.correlation_id||attempt.call.input_token_reservation!==reservation||attempt.call.max_output_tokens!==request.max_output_tokens||!same(requestEvidenceSchema.parse(await this.#json(attempt.call.request,admission.task_id,signal)),expected))throw Error("Evaluation original historical request differs");
    const result=await this.#terminal(admission,attempt,signal);
    await verifyOriginal(demand,attempt.call,signal);signal.throwIfAborted();
    return result;
  }
  async run(rawAdmission: SkillEvaluationAdmission, rawId: string, rawRequest: TextGenerationRequest, inputTokenReservation: number, caller: AbortSignal): Promise<SkillEvaluationCallResult> {
    const signal = this.#signal(caller), admission = snapshotResourceOwnerInput(rawAdmission, skillEvaluationAdmissionSchema), id = skillEvaluationCallSchema.shape.id.parse(rawId), request = snapshotResourceOwnerInput(rawRequest, textGenerationRequestSchema);
    signal.throwIfAborted();
    const stored = await this.#options.store.read(bindingOf(admission));
    if (!same(stored, admission)) throw Error("Evaluation original admission differs");
    const demand = await this.#demand(admission, signal);
    await this.#authorize(demand, signal);
    if (request.task_id !== admission.task_id || !same(request.selection, admission.selection)) throw Error("Evaluation request identity differs");
    const reservation = skillEvaluationCallSchema.shape.input_token_reservation.parse(inputTokenReservation);
    // Conservative local estimate, not a tokenizer or provider-envelope upper-bound proof.
    if (reservation < new TextEncoder().encode(request.prompt).length) throw Error("Evaluation input reservation is too small");
    if (reservation > admission.max_input_tokens || request.max_output_tokens > admission.max_output_tokens) throw Error("Evaluation reservation exceeds budget");
    const requestEvidence = requestEvidenceSchema.parse({ schema_version: 1, kind: "skill-evaluation-request", operation_id: admission.operation_id, admission_digest: digest(admission), call_id: id, input_token_reservation: reservation, request });
    let attempt = await this.#options.store.findCall(admission, id);
    let requestRef: ResourceRef;
    if (attempt) {
      requestRef = attempt.call.request;
      if (!same(requestEvidenceSchema.parse(await this.#json(requestRef, admission.task_id, signal)), requestEvidence)) throw Error("Evaluation original request differs");
    } else {
      await this.#authorize(demand, signal);
      requestRef = await this.#publish(admission.task_id, requestEvidence, signal);
    }
    const call = skillEvaluationCallSchema.parse({ id, request: requestRef, prompt_digest: sha(request.prompt), correlation_id: request.correlation_id, input_token_reservation: reservation, max_output_tokens: request.max_output_tokens });
    if (attempt && !same(attempt.call, call)) throw Error("Evaluation original call differs");
    if(this.#options.call_allowance.kind==="creator") {
      signal.throwIfAborted();
      await this.#options.call_allowance.claim(snapshotResourceOwnerInput(demand,skillEvaluationDemandSchema),snapshotResourceOwnerInput(call,skillEvaluationCallSchema),attempt?"existing":"new",signal);
      signal.throwIfAborted();
    }
    if (!attempt) attempt = await this.#options.store.reserve(admission, call);
    if (attempt.state !== "reserved") return this.#terminal(admission, attempt, signal);

    const remaining = Date.parse(admission.deadline_at) - this.#options.clock.now().getTime();
    if (!Number.isFinite(remaining) || remaining <= 0) throw Error("Evaluation deadline exceeded");
    const deadline = new AbortController(), active = AbortSignal.any([signal, deadline.signal]);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (milliseconds: number) => {
      const delay = Math.min(milliseconds, 2_147_483_647);
      timer = setTimeout(() => milliseconds > delay ? schedule(milliseconds - delay) : deadline.abort(Error("Evaluation deadline exceeded")), delay);
      timer.unref();
    };
    schedule(remaining);
    let lease: Awaited<ReturnType<AgentRuntimeFactory["restoreSkillEvaluation"]>> | undefined;
    try {
      active.throwIfAborted(); lease = await this.#options.runtime.restoreSkillEvaluation(demand.identity);
      if (!same(lease.identity, demand.identity)) throw Error("Evaluation restored identity differs");
      await this.#authorize(demand, active);
      // Re-read immutable proof immediately before the atomic dispatch claim.
      if (!same(await this.#json(call.request, admission.task_id, active), requestEvidence)) throw Error("Evaluation request changed before dispatch");
      const dispatch = await this.#options.store.dispatch(admission, call);
      if (!dispatch.dispatch) return this.#terminal(admission, dispatch.attempt, active);
      let reason: "unknown" | "publication" = "unknown";
      try {
        active.throwIfAborted();
        const result = snapshotResourceOwnerInput(await lease.text_generation.generate(request, active), textGenerationResultSchema);
        reason = "publication";
        const response = await this.#publish(admission.task_id, responseEvidenceSchema.parse({ schema_version: 1, kind: "skill-evaluation-response", operation_id: admission.operation_id, admission_digest: digest(admission), model_digest: admission.model_digest, provider_snapshot: admission.provider_snapshot, call, result }), this.#options.publicationSignal);
        this.#options.publicationSignal.throwIfAborted();
        const completed = await this.#options.store.complete(admission, call, { response, ...(result.usage === undefined ? {} : { usage: result.usage }) });
        return await this.#terminal(admission, completed, this.#options.publicationSignal);
      } catch {
        // A dispatched reservation is never refunded or retried, even when publication is uncertain.
        return { status: "pending", reason, call };
      }
    } finally { clearTimeout(timer!); lease?.release(); }
  }
}
