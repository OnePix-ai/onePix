import { createHash } from "node:crypto";
import { canonicalCreationValue, resourceOwnerResult, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { isoDateTimeSchema, sameResourceScope } from "@onepix/domain";
import { skillEvaluationTaskRequestSchema, type SkillEvaluationPort } from "@onepix/library-management";
import { FileSkillEvaluationAttemptStore, FileSkillEvaluationTaskOwner, type ProjectRepository, type TaskResourceStore } from "@onepix/persistence";
import type { AgentRuntimeFactory } from "../agent/runtime-factory.js";
import { skillEvaluationModelIdentitySchema } from "../agent/runtime-factory.js";
import { DesktopSkillEvaluationCalls, type SkillEvaluationDemand } from "./skill-evaluation-calls.js";
import { FileSettingsEffectControl, settingsEffectAdmissionDigest, type SettingsEffectRecord } from "./settings-effect-control.js";
import { verifySkillEvaluationSource } from "./skill-evaluation-source.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
import { DesktopTextSkillEvaluator, textSkillEvaluationPolicyDigest } from "./text-skill-evaluator.js";

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

/** One immutable human operation: exactly two calls per verified case, five minutes from original admission. */
export function settingsTextEvaluationBudget(createdAt: string, caseCount: number) {
  const created_at = isoDateTimeSchema.parse(createdAt);
  if (!Number.isInteger(caseCount) || caseCount < 1 || caseCount > 16) throw Error("Settings text evaluation requires 1–16 exact cases");
  const max_calls = caseCount * 2;
  return Object.freeze({ created_at, deadline_at: new Date(Date.parse(created_at) + 300_000).toISOString(), max_calls, max_input_tokens: max_calls * 65_536, max_output_tokens: max_calls * 4_096 });
}

export interface SettingsSkillEvaluationOptions {
  readonly context: ResourceMutationContext;
  readonly signal: AbortSignal;
  readonly check: () => Promise<void>;
  readonly sources: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  readonly control: FileSettingsEffectControl;
  readonly root: string;
  readonly tasksRoot: string;
  readonly projects: Pick<ProjectRepository, "get">;
  readonly ids: { nextTaskId(): string };
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  readonly runtime: Pick<AgentRuntimeFactory, "beginSkillEvaluation" | "restoreSkillEvaluation">;
  readonly clock: { now(): Date };
  readonly publicationSignal: AbortSignal;
}

/** Human settings evaluation has its own genuine parent and original allowance. */
export function createSettingsSkillEvaluation(options: SettingsSkillEvaluationOptions): SkillEvaluationPort {
  const original = structuredClone(options.context);
  const store = new FileSkillEvaluationAttemptStore(options.root, () => options.clock.now().toISOString());
  return { reconcile(rawContext, rawRequest) {
    return resourceOwnerResult(async () => {
      const context = structuredClone(rawContext), request = structuredClone(rawRequest);
      if (!same(context, original) || context.actor !== "user") throw Error("Settings evaluation original user operation differs");
      const live = async () => {
        options.signal.throwIfAborted();
        options.publicationSignal.throwIfAborted();
        await options.check();
        options.signal.throwIfAborted();
      };
      const source = async () => verifySkillEvaluationSource({ context, request, sources: options.sources, check: live });
      let authorize: (candidate: SkillEvaluationDemand, signal: AbortSignal) => Promise<void> = async () => { throw Error("Settings evaluation has no original demand"); };
      let unavailableIssue: string | undefined;
      const calls = new DesktopSkillEvaluationCalls({ resources: options.resources, store, runtime: options.runtime, clock: options.clock, publicationSignal: options.publicationSignal, authorize: (candidate, signal) => authorize(candidate, signal), call_allowance: { kind: "standalone" } });
      const evaluator = new DesktopTextSkillEvaluator({ calls, signal: options.signal, resolveDemand: async (checkedContext, checkedRequest) => {
        if (!same(checkedContext, context) || !same(checkedRequest, request)) throw Error("Settings evaluation request changed");
        // The evaluator checks the exact bundle, execution markers, grants and prompt bounds
        // before entering this effect-bearing original-operation admission.
      const originalAdmission = await source();
      const priorAttempt = await store.findAdmission(context.operation_id);
      const before = await options.control.read(context.operation_id);
      if (!before && priorAttempt) throw Error("Settings evaluation control is missing for an admitted attempt");
      const origin = { kind: "skill" as const, operation_id: context.operation_id, intent_digest: originalAdmission.intent_digest, admission_digest: settingsEffectAdmissionDigest(originalAdmission) };
      const admitted = await options.control.establish(origin);
      if (admitted.cancelled || admitted.phase === "incomplete") {
        unavailableIssue = admitted.cancelled ? "Original validation was cancelled; start a new validation." : "Original model capture is incomplete; start a new validation.";
        return undefined;
      }
      const budget = settingsTextEvaluationBudget(originalAdmission.admitted_at, request.examples.length);
      const policy = { policy_digest: textSkillEvaluationPolicyDigest, ...budget };
      await options.control.prepareSkill(context.operation_id, policy);
      const parent = { kind: "settings" as const, effect_operation_id: context.operation_id, intent_digest: origin.intent_digest, admission_digest: origin.admission_digest, policy_digest: textSkillEvaluationPolicyDigest };
      const authorization_digest = digest({ version: "settings-text-evaluation-v1", parent, context, binding: request.binding, policy });
      const taskRequest = skillEvaluationTaskRequestSchema.parse({ schema_version: 1, ...request.binding, scope: context.task_scope, policy_digest: textSkillEvaluationPolicyDigest, authorization_digest, parent });
      const verifyControl = async (candidate: SettingsEffectRecord) => {
        const actual = await options.control.requireRunnable(context.operation_id);
        if (!same({ kind: actual.kind, operation_id: actual.operation_id, intent_digest: actual.intent_digest, admission_digest: actual.admission_digest }, origin) || !actual.skill || !same({ policy_digest: actual.skill.policy_digest, created_at: actual.skill.created_at, deadline_at: actual.skill.deadline_at, max_calls: actual.skill.max_calls, max_input_tokens: actual.skill.max_input_tokens, max_output_tokens: actual.skill.max_output_tokens }, policy) || !same({ kind: candidate.kind, operation_id: candidate.operation_id, intent_digest: candidate.intent_digest, admission_digest: candidate.admission_digest }, origin)) throw Error("Settings evaluation original effect control differs");
        return actual;
      };
      const owner = new FileSkillEvaluationTaskOwner({ root: options.root, tasksRoot: options.tasksRoot, projects: options.projects, ids: options.ids, parent: { verify: async (ownerContext, candidate, signal) => {
        signal.throwIfAborted();
        if (!same(ownerContext, context) || !same(candidate, taskRequest) || !("kind" in candidate.parent) || candidate.parent.kind !== "settings" || !same(candidate.parent, parent)) throw Error("Settings evaluation task parent differs");
        await source();
        await verifyControl(admitted);
        signal.throwIfAborted();
      } } });
      const retained = await verifyControl(admitted);
      const originalTaskId = priorAttempt?.task_id ?? retained.skill?.task_id;
      const task = unwrapResource(await (originalTaskId
        ? owner.verify(context, taskRequest, originalTaskId, options.signal)
        : owner.ensure(context, taskRequest, options.signal)));
      await options.control.bindTask(context.operation_id, task.task_id);
      let control = await verifyControl(admitted);
      if (!control.skill?.model_identity) {
        if (control.phase === "capturing_model") { await options.control.markIncomplete(context.operation_id); unavailableIssue = "Original model capture is incomplete; start a new validation."; return undefined; }
        await options.control.beginModelCapture(context.operation_id);
        try {
          const lease = await options.runtime.beginSkillEvaluation(task.task_id);
          if (!lease) {
            await options.control.markIncomplete(context.operation_id);
            unavailableIssue = "No verified direct text model was available for this original validation.";
            return undefined;
          }
          try { await options.control.bindModel(context.operation_id, lease.identity); }
          finally { lease.release(); }
        } catch {
          await options.control.markIncomplete(context.operation_id);
          unavailableIssue = "Original model capture failed; start a new validation.";
          return undefined;
        }
      }
      control = await verifyControl(admitted);
      if (!control.skill?.model_identity || control.phase !== "model_bound") throw Error("Settings evaluation original model is incomplete");
      const { parent: _parent, ...binding } = taskRequest;
      const demand: SkillEvaluationDemand = { binding: { ...binding, task_id: task.task_id }, identity: skillEvaluationModelIdentitySchema.parse(control.skill.model_identity), budget };
      authorize = async (candidate: SkillEvaluationDemand, signal: AbortSignal) => {
        signal.throwIfAborted();
        if (!same(candidate, demand) || !sameResourceScope(candidate.binding.scope, context.task_scope)) throw Error("Settings evaluation original demand differs");
        await source();
        const actual = await verifyControl(admitted);
        if (actual.skill?.task_id !== task.task_id || !same(actual.skill?.model_identity, demand.identity)) throw Error("Settings evaluation task/model binding changed");
        unwrapResource(await owner.verify(context, taskRequest, task.task_id, signal));
        signal.throwIfAborted();
      };
        await authorize(demand, options.signal);
        return demand;
      } });
      const outcome = unwrapResource(await evaluator.reconcile(context, request));
      return outcome.state === "unavailable" && unavailableIssue ? { ...outcome, issues: [unavailableIssue] } : outcome;
    });
  } };
}
