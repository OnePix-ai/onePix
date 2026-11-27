import {originalCreationAnalysisScope} from "./creation-analysis-authority.js";
import { z } from "zod";
import { createHash } from "node:crypto";
import { agentApprovalDecisionV1Schema, type AgentApprovalDecisionV1, type AgentSessionV1, type AgentPlanBundleV1, type CreationPlanInput, type CreationPlanningAttemptV2, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { MissingPlanningLockedSourceEvidence, canonicalJson, parseAgentExecutionRequest, reduceAgentSession } from "@onepix/agent-planning";
import { pipelineRequestSchema, taskSessionSchema, type TaskId, type TaskSessionId } from "@onepix/domain";
import type { AgentUtilitySessionRepository } from "../agent/service.js";
import type { DesktopAgentExecutionStartPort } from "../agent/execution-start-port.js";
import type { DesktopCreationEntry } from "./creation-entry.js";
import { currentCreationIntent } from "./creation-intent.js";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const approvedTaskId = (bundleDigest: string): TaskId => `task_${createHash("sha256").update(`${bundleDigest}:root`).digest("hex").slice(0, 26)}`;
/** New approvals use the currently activated original user grant; replay uses its saved admission. */
export async function resolveCreationPlanBudget(entry:DesktopCreationEntry,binding:string) {
  const intent=await currentCreationIntent(entry,binding);
  return intent?.grant.budget??(await entry.initializations.get(binding))?.budget;
}
export interface DesktopCreationPlanEntryDependencies {
  entry: DesktopCreationEntry;
  sessions: AgentUtilitySessionRepository;
  revalidate(session: AgentSessionV1): Promise<AgentPlanBundleV1>;
  restore?(session:AgentSessionV1,signal:AbortSignal):Promise<void>;
  workspace: {
    bindBeforeStart(bundleDigest: string, taskId: TaskId): Promise<void>;
  };
  delegate: Pick<DesktopAgentExecutionStartPort, "start">;
  batch: {
    lookup(admission: CreationAdmissionV2): Promise<unknown>;
    cancel(admission: CreationAdmissionV2): Promise<unknown>;
  };
}
/** Existing planning metadata remains inspectable; only the shared operation owner may start media. */
export class DesktopCreationPlanEntry {
  readonly dependencies: DesktopCreationPlanEntryDependencies;
  readonly #prepared = new Map<string, {
    input: CreationPlanInput;
    session: AgentSessionV1;
    planning_origin: "standalone" | "task_bound";
    origin?: CreationPlanningAttemptV2;
  }>();
  constructor(dependencies: DesktopCreationPlanEntryDependencies) {
    this.dependencies = dependencies;
    const {
      entry
    } = dependencies;
    entry.controller.dependencies.plans = {
      resolve: async intent => {
        const prepared = this.#prepared.get(intent.operation_id);
        if (!prepared) throw Error("creation_plan_preparation_missing");
        const current = await dependencies.sessions.get(prepared.session.agent_session_id);
        if (!current || current.revision !== intent.plan_revision || current.status !== "awaiting_approval" || !current.bundle || current.bundle.plan_id !== intent.plan_id) throw Error("creation_plan_changed");
        // Full batch and specialized pipeline schemas are validated at this trusted typed host boundary.
        parseAgentExecutionRequest(current.bundle.execution_request);
        const bundle = await dependencies.revalidate(current);
        if (canonicalJson(bundle) !== canonicalJson(current.bundle)) throw Error("creation_plan_stale");
        if (prepared.origin && !(await entry.planningOriginCurrent(prepared.origin))) throw Error("creation_plan_origin_stale");
        return {
          plan_revision: current.revision,
          planning_origin: prepared.planning_origin,
          input: prepared.input,
          bundle
        };
      }
    };
    const verifyResume = async (admission: CreationAdmissionV2) => { await this.originalStartedSession(admission); };
    entry.dependencies.approved = {
      submit: async admission => {
        if (admission.source.kind !== "approved_plan") throw Error("creation_plan_evidence_required");
        if (!("kind" in admission.request) && (await entry.dependencies.tasks.loadRun(admission.task_id))) return entry.lookup(admission);
        const bundle = admission.source.bundle;
        const result = await dependencies.delegate.start(parseAgentExecutionRequest(bundle.execution_request), {
          idempotency_key: bundle.bundle_digest,
          provider_invocation_scope: "agent-interactive",
          approval: {
            agent_session_id: bundle.agent_session_id,
            approval_id: admission.source.approval_id,
            budget: bundle.plan.budget,
            bundle_digest: bundle.bundle_digest,
            context_digest: bundle.context_digest,
            plan_id: bundle.plan_id
          }
        });
        if (result.pipeline_task_id !== admission.task_id) throw Error("creation_plan_receipt_mismatch");
        return {
          status: "running",
          provider_receipt: result.pipeline_task_id
        };
      },
      lookup: admission => "kind" in admission.request ? dependencies.batch.lookup(admission) : entry.lookup(admission),
      isPreparingApproval: taskSessionId => Array.from(this.#prepared.values()).some(prepared => prepared.input.task_session_id === taskSessionId),
      verifyResume,
      replayUnsubmitted: (admission, signal) => this.replayUnsubmitted(admission, signal),
      revalidateUnstarted: (admission,signal) => this.restoreUnstarted(admission,signal),
      resume: async admission => {
        await verifyResume(admission);
        await entry.resumeApprovedKernel(admission,()=>verifyResume(admission));
      },
      cancel: async admission => {
        if ("kind" in admission.request) return dependencies.batch.cancel(admission);
        await entry.dependencies.kernel.cancel(admission.task_id);
        return entry.lookup(admission);
      }
    };
  }
  private async originalStartedSession(admission: CreationAdmissionV2) {
    if(admission.source.kind!=="approved_plan")throw Error("creation_approved_recovery_binding_mismatch");
    const original=admission.source,current=await this.dependencies.sessions.get(original.bundle.agent_session_id);
    if(!current||current.status!=="started"||current.pipeline_task_id!==admission.task_id||current.approval_id!==original.approval_id||canonicalJson(current.bundle)!==canonicalJson(original.bundle)||approvedTaskId(original.bundle.bundle_digest)!==admission.task_id)throw Error("creation_approved_recovery_binding_mismatch");
    const request=parseAgentExecutionRequest(original.bundle.execution_request);
    if(request.kind==="batch")throw Error("creation_approved_batch_resume_unavailable");
    const pipeline=pipelineRequestSchema.parse({schema_version:1,pipeline_id:request.kind,pipeline_version:"1.0.0",input:request.input});
    if(canonicalJson(pipeline)!==canonicalJson(admission.request))throw Error("creation_approved_recovery_binding_mismatch");
    return current;
  }
  private async restoreUnstarted(admission: CreationAdmissionV2, signal: AbortSignal) {
    const current=await this.originalStartedSession(admission);
    await this.dependencies.restore?.(current,signal);
    signal.throwIfAborted();
  }
  private async replayUnsubmitted(admission: CreationAdmissionV2, signal: AbortSignal): Promise<boolean> {
    const source = admission.source;
    if (source.kind !== "approved_plan" || approvedTaskId(source.bundle.bundle_digest) !== admission.task_id ||
        `plan_${hash(admission.task_id).slice(0, 40)}` !== admission.operation_id) return false;
    const current = await this.dependencies.sessions.get(source.bundle.agent_session_id);
    if (current?.status !== "awaiting_approval" || current.revision !== source.plan_revision ||
        canonicalJson(current.bundle) !== canonicalJson(source.bundle)) return false;
    const decision = agentApprovalDecisionV1Schema.parse({
      schema_version: 1, decision: "approved", agent_session_id: current.agent_session_id,
      plan_id: source.bundle.plan_id, bundle_digest: source.bundle.bundle_digest, context_digest: source.bundle.context_digest,
      budget: source.bundle.plan.budget, approval_id: source.approval_id,
    });
    try {
      const result = await this.approveOwned(decision, admission.task_session_id, signal);
      if (result.status !== "started" || result.pipeline_task_id !== admission.task_id) throw Error("creation_approval_binding_mismatch");
      return true;
    } finally {
      await this.dependencies.entry.releaseUnusedApprovalPin(admission.task_id);
    }
  }
  async hasApproval(agentSessionId: string) {
    const session = await this.dependencies.sessions.get(agentSessionId);
    if (!session?.bundle) return false;
    const admission = await this.dependencies.entry.admissions.get(`plan_${hash(approvedTaskId(session.bundle.bundle_digest)).slice(0, 40)}`);
    return admission?.source.kind === "approved_plan" && admission.source.bundle.agent_session_id === agentSessionId;
  }
  async approve(raw: AgentApprovalDecisionV1): Promise<AgentSessionV1> {
    const decision=agentApprovalDecisionV1Schema.parse(raw);
    const original=await this.dependencies.sessions.get(decision.agent_session_id);
    const bundle=original?.bundle;
    if(!original || !bundle || bundle.plan_id!==decision.plan_id || bundle.bundle_digest!==decision.bundle_digest || bundle.context_digest!==decision.context_digest)throw Error("creation_approval_binding_mismatch");
    const taskId=approvedTaskId(bundle.bundle_digest);
    const admission=await this.dependencies.entry.admissions.get(`plan_${hash(taskId).slice(0,40)}`);
    const binding=await this.dependencies.entry.planning.getBinding(original.agent_session_id);
    const sessionId=admission?.task_session_id??binding?.attempt.task_session_id??`task_session_${hash(taskId).slice(0,26)}`;
    const owner=this.dependencies.entry.dependencies.ownership;
    const run=async(signal:AbortSignal)=>{
      const current=await this.dependencies.sessions.get(original.agent_session_id);
      if(canonicalJson(current)!==canonicalJson(original))throw Error("creation_plan_changed");
      signal.throwIfAborted();
      try { return await this.approveOwned(decision,sessionId,signal); }
      finally { await this.dependencies.entry.releaseUnusedApprovalPin(taskId); }
    };
    if(!owner)return run(new AbortController().signal);
    const {withSeriesIteration} = this.dependencies.entry.dependencies;
    return owner.untilAccepted<AgentSessionV1>(accept=>{
      const signal = new AbortController().signal;
      const approve = (active:AbortSignal)=>owner.withTask(taskId,active,async owned=>{
        const result=await run(owned);
        owned.throwIfAborted();
        accept(result);
      });
      return withSeriesIteration ? withSeriesIteration(sessionId,signal,approve) : owner.withSession(sessionId,signal,approve);
    });
  }
  private async approveOwned(raw: AgentApprovalDecisionV1, ownedSessionId:string, signal:AbortSignal): Promise<AgentSessionV1> {
    const decision = agentApprovalDecisionV1Schema.parse(raw);
    if (decision.decision !== "approved") throw Error("creation_approval_required");
    const session = await this.dependencies.sessions.get(decision.agent_session_id);
    const bundle = session?.bundle;
    if (!session || !bundle || bundle.plan_id !== decision.plan_id || bundle.bundle_digest !== decision.bundle_digest || bundle.context_digest !== decision.context_digest || canonicalJson(bundle.plan.budget) !== canonicalJson(decision.budget)) throw Error("creation_approval_binding_mismatch");
    const task_id = approvedTaskId(bundle.bundle_digest);
    const operation_id = `plan_${hash(task_id).slice(0, 40)}`;
    const previous = await this.dependencies.entry.admissions.get(operation_id);
    let task_session_id: TaskSessionId;
    let expected_revision: number;
    let plan_revision: number;
    if (previous) {
      if (previous.source.kind !== "approved_plan" || previous.source.approval_id !== decision.approval_id || canonicalJson(previous.source.bundle) !== canonicalJson(bundle)) throw Error("creation_approval_identity_conflict");
      task_session_id = previous.task_session_id;
      if(task_session_id!==ownedSessionId)throw Error("creation_plan_identity_conflict");
      const state=await this.dependencies.entry.sessions.get(task_session_id);
      if(!state)throw Error("creation_session_missing");
      const operation=state.operations.find(item=>item.id===operation_id);
      if(!operation || operation.status==="prepared"){
        // The immutable approval survives restart; the delegate's verified workspace and usage bindings are process-local.
        await this.dependencies.restore?.(session,signal);
        signal.throwIfAborted();
      } else if(session.status==="started" && (operation.status==="unknown" || operation.status==="dispatched") &&
          !("kind" in previous.request) && previous.request.pipeline_id==="standard"){
        await this.dependencies.entry.resumeUnstartedApprovedStandard(previous,signal,()=>this.restoreUnstarted(previous,signal));
      }
      expected_revision = state.revision;
      plan_revision = previous.source.plan_revision;
    } else {
      if (session.status !== "awaiting_approval") throw Error("creation_plan_not_reviewable");
      const execution = parseAgentExecutionRequest(bundle.execution_request);
      const bound = await this.dependencies.entry.planning.getBinding(session.agent_session_id);
      let binding: TaskSessionId | undefined;
      if (bound) {
        if (bound.plan_id !== bundle.plan_id || bound.bundle_digest !== bundle.bundle_digest || bound.context_digest !== bundle.context_digest) throw Error("creation_plan_identity_conflict");
        if (!(await this.dependencies.entry.planningOriginCurrent(bound.attempt))) throw Error("creation_plan_origin_stale");
        binding = bound.attempt.task_session_id;
      } else {
        let cursor: TaskSessionId | undefined;
        do {
          const page = await this.dependencies.entry.dependencies.metadata.list({
            limit: 100,
            ...(cursor ? {
              cursor
            } : {})
          });
          // A cleared current pointer does not turn a historical task plan into a standalone plan.
          if (page.items.some(item => item.agent_session_ids.includes(session.agent_session_id) || item.current_agent_session_id === session.agent_session_id)) throw Error("creation_plan_origin_missing");
          cursor = page.next_cursor;
        } while (cursor);
      }
      if((binding??`task_session_${hash(task_id).slice(0,26)}`)!==ownedSessionId)throw Error("creation_plan_identity_conflict");
      await this.dependencies.restore?.(session,signal);
      signal.throwIfAborted();
      const analysisScope=binding?await originalCreationAnalysisScope(this.dependencies.entry,binding):undefined;
      if(canonicalJson(bundle.analysis_scope??null)!==canonicalJson(analysisScope??null))throw Error("creation_plan_analysis_scope_mismatch");
      const originalBudget=binding?await resolveCreationPlanBudget(this.dependencies.entry,binding):undefined;
      if(binding&&!originalBudget)throw Error("creation_plan_authorization_missing");
      await this.dependencies.workspace.bindBeforeStart(bundle.bundle_digest, task_id);
      signal.throwIfAborted();
      const input = await this.dependencies.entry.prepareApproved({
        task_id,
        operation_id,
        ...(analysisScope?{analysis_scope:analysisScope}:{}),
        ...(binding ? {
          task_session_id: binding
        } : {}),
        request: execution.kind === "batch" ? {
          kind: "batch",
          input: z.record(z.string(), z.json()).parse(execution.input)
        } : pipelineRequestSchema.parse({
          schema_version: 1,
          pipeline_id: execution.kind,
          pipeline_version: "1.0.0",
          input: execution.input
        }),
        budget: {
          max_calls: originalBudget?.max_calls === null ? null : Math.min(originalBudget?.max_calls??bundle.plan.budget.max_tool_calls,bundle.plan.budget.max_tool_calls),
          max_cost_microunits:0,
        },
        estimated_cost: {kind:"unknown"}
      });
      task_session_id = input.task_session_id;
      expected_revision = (await this.dependencies.entry.sessions.get(task_session_id))!.revision;
      plan_revision = session.revision;
      this.#prepared.set(operation_id, {
        input,
        session,
        planning_origin: bound ? "task_bound" : "standalone",
        ...(bound ? {
          origin: bound.attempt
        } : {})
      });
    }
    try {
      signal.throwIfAborted();
      try {
        await this.dependencies.entry.controller.approvePlan({
          task_session_id, operation_id, expected_revision,
          plan_id: bundle.plan_id, plan_revision, approval_id: decision.approval_id
        });
      } catch (error) {
        if (!(error instanceof MissingPlanningLockedSourceEvidence) || previous || session.status !== "awaiting_approval" ||
            await this.dependencies.entry.admissions.get(operation_id) || await this.dependencies.entry.dependencies.tasks.loadRun(task_id)) throw error;
        const failed = reduceAgentSession(session, {
          type:"session.failed", timestamp:this.dependencies.entry.dependencies.clock.now().toISOString(),
          error:{code:"stale_context",retryable:false,diagnostic:{schema_version:1,reason:"stale_context",stage:"plan_validation"}},
        });
        if (!await this.dependencies.sessions.save(failed,session.revision)) throw Error("creation_plan_changed");
        return failed;
      } finally {
        // A submission can fail after dispatch. The durable admission still
        // owns that run and must remain discoverable for its original replay.
        const admission = await this.dependencies.entry.admissions.get(operation_id);
        if (admission?.source.kind === "approved_plan" && admission.task_id === task_id &&
            admission.task_session_id === task_session_id && admission.source.approval_id === decision.approval_id &&
            admission.source.bundle.bundle_digest === bundle.bundle_digest) {
          const workspace = await this.dependencies.entry.dependencies.workspaces.load(task_id);
          if (!workspace) throw Error("creation_workspace_missing");
          await this.dependencies.entry.bind(task_id, workspace, task_session_id);
        }
      }
      let current = await this.dependencies.sessions.get(session.agent_session_id);
      if (!current) throw Error("creation_plan_missing");
      if (current.status === "awaiting_approval") {
        const starting = reduceAgentSession(current, {
          type: "execution.starting",
          approval_id: decision.approval_id,
          timestamp: this.dependencies.entry.dependencies.clock.now().toISOString()
        });
        if (!(await this.dependencies.sessions.save(starting, current.revision))) throw Error("creation_plan_metadata_conflict");
        current = starting;
      }
      if (current.status === "starting") {
        if (current.approval_id !== decision.approval_id) throw Error("creation_plan_metadata_conflict");
        const started = reduceAgentSession(current, {
          type: "execution.started",
          pipeline_task_id: task_id,
          timestamp: this.dependencies.entry.dependencies.clock.now().toISOString()
        });
        if (!(await this.dependencies.sessions.save(started, current.revision))) throw Error("creation_plan_metadata_conflict");
        current = started;
      }
      const metadata = await this.dependencies.entry.dependencies.metadata.get(task_session_id);
      if (metadata && !metadata.agent_session_ids.includes(session.agent_session_id)) await this.dependencies.entry.dependencies.metadata.save(taskSessionSchema.parse({
        ...metadata,
        kind: "agent",
        agent_session_ids: [...metadata.agent_session_ids, session.agent_session_id],
        current_agent_session_id: session.agent_session_id,
        revision: metadata.revision + 1,
        updated_at: this.dependencies.entry.dependencies.clock.now().toISOString()
      }), metadata.revision);
      return current;
    } finally {
      this.#prepared.delete(operation_id);
    }
  }
}
