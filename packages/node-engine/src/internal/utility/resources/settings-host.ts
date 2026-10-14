import { canonicalCreationValue, unwrapResource, type ResourceAccessContext, type ResourceMutationContext } from "@onepix/application";
import type { SkillRuntimeGrants } from "@onepix/library-management";
import { ToolRegistry } from "@onepix/tools";
import type { AgentRuntimeFactory } from "../agent/runtime-factory.js";
import { createDesktopCreationResourceHost, type DesktopCreationResourceHostOptions } from "./host.js";
import { FileSettingsEffectControl, settingsEffectAdmissionDigest } from "./settings-effect-control.js";
import { createSettingsSkillEvaluation } from "./settings-skill-evaluation.js";

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const textGrants: SkillRuntimeGrants = Object.freeze({
  tools: new ToolRegistry(), commands: Object.freeze([]), capabilities: Object.freeze(["text"]),
  permissions: Object.freeze({ browser: false, scripts: false, credential_slots: Object.freeze([]), network_hosts: Object.freeze([]), workspace_prefixes: Object.freeze([]) }),
});

export interface SettingsResourceOwnerOptions extends Omit<DesktopCreationResourceHostOptions, "resolveSkillGrants" | "resolveStyleExecution" | "skillEvaluation"> {
  readonly context: ResourceMutationContext;
  readonly signal: AbortSignal;
  readonly check: () => Promise<void>;
  readonly control: FileSettingsEffectControl;
  readonly agentRuntime: Pick<AgentRuntimeFactory, "beginSkillEvaluation" | "restoreSkillEvaluation">;
  readonly publicationSignal: AbortSignal;
}

/** Bind the shared owner family to one authenticated human settings operation. */
export async function createSettingsResourceOwners(options: SettingsResourceOwnerOptions) {
  const original = structuredClone(options.context);
  if (original.actor !== "user") throw Error("Settings owners require the original human operation");
  const live = async () => {
    options.signal.throwIfAborted();
    options.publicationSignal.throwIfAborted();
    await options.check();
    options.signal.throwIfAborted();
  };
  const verifyAccess = async (context: ResourceAccessContext) => {
    const { operation_id: _operation, timestamp: _timestamp, ...access } = original;
    if (!same(context, access)) throw Error("Settings resource access differs from the original operation");
    await live();
  };
  const host = await createDesktopCreationResourceHost({ ...options,
    resolveSkillGrants: async context => { await verifyAccess(context); return textGrants; },
    resolveStyleExecution: async context => {
      if (!same(context, original)) throw Error("Settings Style preview operation differs");
      await live();
      const { repository, admissions } = options.sources.ownerDependencies.style;
      const admission = unwrapResource(await admissions.readOriginal(context, context.operation_id));
      const primary = admission?.command.primary;
      if (!admission || admission.actor !== "user" || admission.admitted_at !== original.timestamp || !same(admission.task_scope, original.task_scope) || admission.command.action !== "rebuild_projection" || primary?.kind !== "state" || primary.state.ref.kind !== "style") throw Error("Settings Style preview original admission is missing");
      const committed = await repository.lookupOperation(context, admission.operation_id, admission.command_digest);
      if (committed.status !== "committed" || committed.receipt.operation_id !== context.operation_id || committed.receipt.command_digest !== admission.command_digest) throw Error("Settings Style preview original source commit is missing");
      const exact = unwrapResource(await repository.readRevision(context, primary.state.ref));
      if (!exact || !same(exact.metadata.ref, primary.state.ref)) throw Error("Settings Style preview exact source is missing");
      const origin = { kind: "style" as const, operation_id: context.operation_id, intent_digest: admission.intent_digest, admission_digest: settingsEffectAdmissionDigest(admission) };
      const effect = await options.control.establish(origin);
      if (effect.cancelled || effect.phase === "incomplete") throw Error("Settings Style preview original effect is unavailable");
      await live();
      return { signal: options.signal };
    },
    skillEvaluation: createSettingsSkillEvaluation({ context: original, signal: options.signal, check: options.check,
      sources: options.sources, control: options.control, root: options.root, tasksRoot: options.tasksRoot,
      projects: options.projects, ids: options.ids, resources: options.resources, runtime: options.agentRuntime,
      clock: options.clock, publicationSignal: options.publicationSignal }),
  });
  return host.owners;
}
