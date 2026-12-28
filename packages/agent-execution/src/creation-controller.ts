import { creationAdmissionAuthorization, creationAdmissionIdentity, creationApprovalContinueHandoffEvent, creationApprovalHandoffEvent, matchesCreationAdmissionJournal, settledUnsentCreationRequest } from "@onepix/agent-contracts";
import type { CreationRunner, CreationRunInput } from "./creation-runner.js";
import { creationPlanInputSchema, type CreationPlanInput, creationInitializationSchema, creationInitializationInputSchema, type CreationInitializationInput, type CreationInitializationStore, agentPlanBundleSchema, creationJournalEventSchema, creationAdmissionSchema, creationDirectInputSchema, type CreationAdmissionStore, type CreationAdmissionV2, type CreationDirectInput, type CreationJournalStore, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { CreationModelNotDispatchedError, checkCreationCommitAdmission, type CreationCommitAdmission, CreationOperationService, type CreationSessionService, type CreationOperationLookup, type CreationOperationV1, type CreationStateV2, type ProductionPlan } from "@onepix/application";
import type { CreationDocumentV2, CreationStage, TaskSessionId, ExecutionPolicyV1 } from "@onepix/domain";
export interface CreationPlanApprovalIntent {
  task_session_id: TaskSessionId;
  operation_id: string;
  expected_revision: number;
  plan_id: string;
  plan_revision: number;
  approval_id: string;
}
export interface CreationControllerDependencies {
  initializations?: CreationInitializationStore;
  sessions: CreationSessionService;
  admissions: CreationAdmissionStore;
  journal: CreationJournalStore;
  clock: {
    now(): Date;
  };
  interactiveOperations?: CreationOperationService;
  runners?: {
    executionInterruption?(reason:unknown): import("@onepix/domain").CreationExecutionInterruption | undefined;
    open(state: CreationStateV2, signal: AbortSignal, originalRun: Readonly<Pick<CreationRunInput, "continuation_id" | "model_call_limit" | "tool_call_limit">>): Promise<{
      runner: CreationRunner;
      release(): void;
    }>;
  };
  plans?: {
    resolve(input: CreationPlanApprovalIntent): Promise<{
      plan_revision: number;
      planning_origin?: "standalone" | "task_bound";
      input: CreationPlanInput;
      bundle: unknown;
    }>;
  };
  preparation?: {prepare(admission:CreationAdmissionV2):Promise<()=>Promise<void>>};
  adoption?: {
    /** Original host decides whether the exact final output needs its already admitted bounded analysis. */
    requiresContinuityAnalysis?(admission:CreationAdmissionV2,document:CreationDocumentV2):Promise<boolean>;
    /** Idempotent local publication after the authentic adoption CAS, including recovery. */
    published?(admission:CreationAdmissionV2):Promise<void>;
    resolve(admission: CreationAdmissionV2, operation: CreationOperationV1, phase?: ProductionPlan): Promise<CreationDocumentV2 | undefined>;
    /** Host verifies the exact original export owner and committed receipt. */
    isFinalOutput?(admission: CreationAdmissionV2, operation: CreationOperationV1): Promise<boolean>;
    verifyPhase?(admission: CreationAdmissionV2, operation: CreationOperationV1, state: CreationStateV2): Promise<ProductionPlan>;
  };
  kernel: {
    readonly id: string;
    submit(admission: CreationAdmissionV2): Promise<unknown>;
    lookup(admission: CreationAdmissionV2, key: CreationOperationLookup): Promise<unknown>;
    cancel?(admission: CreationAdmissionV2, key: CreationOperationLookup): Promise<unknown>;
  };
}
function canonicalCreationValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalCreationValue).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonicalCreationValue(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
async function digest(value: unknown) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalCreationValue(value))))).map(b => b.toString(16).padStart(2, "0")).join("");
}
/** Trusted workflow entry; inputs must already be resolved by a host resource/workspace owner. */
export class CreationController {
  readonly dependencies: CreationControllerDependencies;
  constructor(dependencies: CreationControllerDependencies) {
    this.dependencies = dependencies;
  }
  async create(raw: CreationInitializationInput) {
    const input = creationInitializationInputSchema.parse(raw);
    if (!this.dependencies.initializations) throw Error("initialization_store_unavailable");
    const identity_digest = await digest(input);
    const previous = await this.dependencies.initializations.get(input.task_session_id);
    if (previous && previous.identity_digest !== identity_digest) throw Error("initialization_identity_conflict");
    const evidence = previous ?? (await this.dependencies.initializations.save(creationInitializationSchema.parse({
      ...input,
      schema_version: 2,
      identity_digest,
      created_at: this.dependencies.clock.now().toISOString()
    })));
    const existing = await this.dependencies.sessions.get(input.task_session_id);
    if (existing) {
      if (existing.session.scope !== evidence.scope || existing.session.project_id !== evidence.project_id || existing.document.id !== evidence.document.id) throw Error("initialization_owner_mismatch");
      return existing;
    }
    try {
      return await this.dependencies.sessions.create({
        task_session_id: evidence.task_session_id,
        scope: evidence.scope,
        ...(evidence.project_id ? {
          project_id: evidence.project_id
        } : {}),
        document: evidence.document,
        ...(evidence.kind==="agent"&&evidence.document.work_kind==="video"&&!evidence.document.shots.length&&!evidence.document.artifacts.length?{initial_work_kinds:["video" as const,...(!evidence.creation_authorization||evidence.creation_authorization.capabilities.includes("asset-preparation")?["asset_preparation" as const]:[]),...(!evidence.creation_authorization||evidence.creation_authorization.capabilities.includes("series-production")?["series" as const]:[])]}:{}),
        execution_policy: evidence.execution_policy,
        resource_catalog_revision: evidence.resource_catalog_revision
      });
    } catch (error) {
      const current = await this.dependencies.sessions.get(input.task_session_id);
      if (!current) throw error;
      if (current.session.scope !== evidence.scope || current.session.project_id !== evidence.project_id || current.document.id !== evidence.document.id) throw Error("initialization_owner_mismatch");
      return current;
    }
  }
  private operations(admission: CreationAdmissionV2, recovery?: CreationCommitAdmission) {
    const d = this.dependencies;
    return new CreationOperationService({
      admission: recovery,
      store: d.sessions.store,
      clock: d.clock,
      authorization: {
        resolve: async () => ({
          scope: admission.scope,
          ...(admission.project_id ? {
            project_id: admission.project_id
          } : {}),
          capabilities: ["kind" in admission.request ? admission.request.kind : admission.request.pipeline_id],
          ...creationAdmissionAuthorization(admission)
        })
      },
      port: {
        id: d.kernel.id,
        supports_idempotency_lookup: true,
        submit: async ({
          task_session_id,
          operation
        }) => {
          const pinned = await d.admissions.get(operation.id);
          const document = await d.sessions.store.getDocument(task_session_id, operation.document_revision);
          if (!pinned || pinned.task_session_id !== task_session_id || pinned.input_digest !== (await digest(pinned.request)) || pinned.identity_digest !== await digest(creationAdmissionIdentity(pinned)) || pinned.identity_digest !== admission.identity_digest || operation.input_digest !== pinned.input_digest || pinned.source.kind === "stage" && operation.admission_digest !== pinned.identity_digest || !document || canonicalCreationValue(document) !== canonicalCreationValue(pinned.document) || canonicalCreationValue(operation.resource_versions) !== canonicalCreationValue(document.resource_bindings)) throw Error("admission_payload_mismatch");
          await checkCreationCommitAdmission(recovery);
          return d.kernel.submit(pinned);
        },
        lookup: async key => {await checkCreationCommitAdmission(recovery);const result=await d.kernel.lookup(admission,key);await checkCreationCommitAdmission(recovery);return result;},
        ...(d.kernel.cancel ? {
          cancel: (key: CreationOperationLookup) => d.kernel.cancel!(admission, key)
        } : {})
      }
    });
  }
  private async state(id: TaskSessionId) {
    const state = await this.dependencies.sessions.get(id);
    if (!state) throw Error("creation_session_missing");
    return state;
  }
  async startDirect(raw: CreationDirectInput, recovery?: CreationCommitAdmission, originalIntentJournalRevision?: number | null, seriesPolicy?:ExecutionPolicyV1) {
    await checkCreationCommitAdmission(recovery);
    const input = creationDirectInputSchema.parse(raw);
    if(Boolean(input.series_parent)!==Boolean(seriesPolicy))throw Error("series_child_native_policy_required");
    const source=seriesPolicy?{kind:"series_child" as const,execution_policy:seriesPolicy}:{kind:"direct" as const};
    const policy=seriesPolicy??{schema_version:1 as const,mode:"direct" as const,submitted_input_revision:input.input_revision};
    if (input.batch_parent) {
      const parent = await this.dependencies.admissions.get(input.batch_parent.operation_id);
      if (!parent || parent.source.kind !== "approved_plan" || !("kind" in parent.request) || parent.source.bundle.bundle_digest !== input.batch_parent.bundle_digest || parent.task_id !== input.batch_parent.task_id || parent.scope !== input.scope || parent.project_id !== input.project_id) throw Error("batch_parent_admission_mismatch");
    }
    const identity_digest = await digest(seriesPolicy?{...input,source}:{kind:"direct",...input});
    const previous = await this.dependencies.admissions.get(input.operation_id);
    if (previous && previous.identity_digest !== identity_digest) throw Error("admission_identity_conflict");
    const admission = previous ?? (await this.dependencies.admissions.save(creationAdmissionSchema.parse({
      ...input,
      schema_version: 2,
      identity_digest,
      input_digest: await digest(input.request),
      intent_journal_revision: originalIntentJournalRevision === undefined ? (await this.dependencies.journal.readHead(input.task_session_id))?.revision ?? null : originalIntentJournalRevision,
      admitted_at: this.dependencies.clock.now().toISOString(),
      source
    })));
    let state = await this.dependencies.sessions.get(input.task_session_id);
    if (!state) {
      try {
        state = await this.dependencies.sessions.create({
          task_session_id: input.task_session_id,
          scope: input.scope,
          ...(input.project_id ? {
            project_id: input.project_id
          } : {}),
          document: input.document,
          execution_policy:policy,
          resource_catalog_revision: input.resource_catalog_revision
        }, recovery);
      } catch (error) {
        state = await this.dependencies.sessions.get(input.task_session_id);
        if (!state) throw error;
      }
    }
    if (state.session.scope !== input.scope || state.session.project_id !== input.project_id || state.document.id !== input.document.id) throw Error("admission_owner_mismatch");
    if (!state.operations.some(op => op.id === input.operation_id) && canonicalCreationValue(state.session.execution_policy)!==canonicalCreationValue(policy)) {
      await this.dependencies.sessions.setPolicy({
        task_session_id: input.task_session_id,
        expected_revision: state.revision,
        operation_id: `direct_policy_${await digest(input.operation_id)}`,
        execution_policy:policy
      }, recovery);
      state = await this.state(input.task_session_id);
    }
    return this.dispatch(admission, state, recovery);
  }
  async approvePlan(intent: CreationPlanApprovalIntent) {
    const previous = await this.dependencies.admissions.get(intent.operation_id);
    if (previous) {
      if (previous.task_session_id !== intent.task_session_id || previous.source.kind !== "approved_plan" || previous.source.plan_revision !== intent.plan_revision || previous.source.bundle.plan_id !== intent.plan_id || previous.source.approval_id !== intent.approval_id) throw Error("admission_identity_conflict");
      let state = await this.state(intent.task_session_id);
      await this.yieldBlockedContinue(previous, state);
      if (!state.operations.some(op => op.id === intent.operation_id) && canonicalCreationValue(state.document) === canonicalCreationValue(previous.document) && await matchesCreationAdmissionJournal(this.dependencies.journal, previous, await this.dependencies.journal.readHead(intent.task_session_id))) {
        await this.dependencies.sessions.setPolicy({
          task_session_id: intent.task_session_id,
          expected_revision: state.revision,
          operation_id: `approve_${await digest(intent.operation_id)}`,
          execution_policy: {
            schema_version: 1,
            mode: "plan_review",
            approved_plan_revision: intent.plan_revision
          }
        });
        state = await this.state(intent.task_session_id);
      }
      return this.dispatch(previous, state);
    }
    const before = await this.state(intent.task_session_id);
    if (before.revision !== intent.expected_revision || !this.dependencies.plans) throw Error("plan_approval_unavailable");
    const head = await this.dependencies.journal.readHead(intent.task_session_id);
    const resolved = await this.dependencies.plans.resolve(intent);
    const input = creationPlanInputSchema.parse(resolved.input);
    const bundle = agentPlanBundleSchema.parse(resolved.bundle);
    if (resolved.plan_revision !== intent.plan_revision || input.task_session_id !== intent.task_session_id || input.operation_id !== intent.operation_id || bundle.plan_id !== intent.plan_id || bundle.execution_request.kind !== ("kind" in input.request ? input.request.kind : input.request.pipeline_id) || canonicalCreationValue(bundle.execution_request.input) !== canonicalCreationValue(input.request.input) || input.budget.max_calls !== null && input.budget.max_calls > bundle.plan.budget.max_tool_calls || (await this.state(intent.task_session_id)).revision !== before.revision || (await this.dependencies.journal.readHead(intent.task_session_id))?.revision !== head?.revision) throw Error("plan_approval_mismatch");
    const source = {
      kind: "approved_plan" as const,
      ...(resolved.planning_origin?{planning_origin:resolved.planning_origin}:{}),
      plan_revision: intent.plan_revision,
      bundle,
      approval_id: intent.approval_id,
      approved_at: this.dependencies.clock.now().toISOString()
    };
    const admission = await this.dependencies.admissions.save(creationAdmissionSchema.parse({
      ...input,
      source,
      schema_version: 2,
      identity_digest: await digest({
        ...input,
        source
      }),
      input_digest: await digest(input.request),
      intent_journal_revision: head?.revision ?? null,
      admitted_at: source.approved_at
    }));
    await this.dependencies.sessions.setPolicy({
      task_session_id: intent.task_session_id,
      expected_revision: before.revision,
      operation_id: `approve_${await digest(intent.operation_id)}`,
      execution_policy: {
        schema_version: 1,
        mode: "plan_review",
        approved_plan_revision: intent.plan_revision
      }
    });
    return this.dispatch(admission, await this.state(intent.task_session_id));
  }
  private canHandoffApproval(admission: CreationAdmissionV2, state: CreationStateV2) {
    if (admission.source.kind !== "approved_plan" || state.session.execution_policy.mode !== "plan_review" ||
        state.session.execution_policy.approved_plan_revision !== admission.source.plan_revision || state.session.phase !== "working" ||
        state.session.pending_review || state.pending_continuity_analysis || state.pipeline_stage_review || state.production_phase ||
        canonicalCreationValue(state.document) !== canonicalCreationValue(admission.document)) return false;
    return !state.operations.some(operation => {
      const outcome = operation.late_outcome ?? operation.outcome;
      return ["prepared","dispatched","running","unknown"].includes(operation.status) ||
        operation.status === "cancelled" && operation.dispatched_at !== undefined && !["succeeded","failed","cancelled"].includes(outcome?.status ?? "") ||
        operation.provider_calls?.some(call => call.status === "dispatched" || call.status === "unknown");
    });
  }
  private async yieldBlockedContinue(admission: CreationAdmissionV2, state: CreationStateV2) {
    if (!this.canHandoffApproval(admission, state) || state.operations.some(operation => operation.id === admission.operation_id) ||
        state.session.scope !== admission.scope || state.session.project_id !== admission.project_id ||
        await digest(creationAdmissionIdentity(admission)) !== admission.identity_digest || await digest(admission.request) !== admission.input_digest) return;
    const approvalId = `approve_${await digest(admission.operation_id)}`;
    const receipt = state.receipts.find(row => row.operation_id === approvalId);
    if (!receipt || receipt.revision !== state.revision || receipt.document_revision !== state.document.revision ||
        receipt.current_stage !== state.session.current_stage || receipt.command_identity !== await digest({
          kind: "set_policy", task_session_id: admission.task_session_id, operation_id: approvalId, execution_policy: state.session.execution_policy,
        })) return;
    const journal = this.dependencies.journal;
    const head = await journal.readHead(admission.task_session_id);
    if (!head) return;
    const marker = await creationApprovalContinueHandoffEvent(journal, admission, head, receipt.revision, receipt.current_stage);
    if (!marker) return;
    if ((await this.state(admission.task_session_id)).revision !== state.revision) throw Error("admission_preparation_owner_changed");
    await journal.append(marker, head.revision);
  }
  private async yieldUnsentCreator(admission: CreationAdmissionV2, state: CreationStateV2) {
    if (!this.canHandoffApproval(admission, state)) return;
    const journal = this.dependencies.journal;
    const head = await journal.readHead(admission.task_session_id);
    if (head?.continuation?.status !== "active" || !await matchesCreationAdmissionJournal(journal, admission, head)) return;
    const failure = await settledUnsentCreationRequest(journal, head);
    if (!failure || failure.document_revision !== admission.document.revision || failure.stage !== state.session.current_stage) return;
    if ((await this.state(admission.task_session_id)).revision !== state.revision) throw Error("admission_preparation_owner_changed");
    await journal.append(creationApprovalHandoffEvent(admission, failure, head.event_count), head.revision);
  }
  private async dispatch(admission: CreationAdmissionV2, state: CreationStateV2, recovery?: CreationCommitAdmission) {
    await checkCreationCommitAdmission(recovery);
    const operations = this.operations(admission, recovery);
    const task_session_id = admission.task_session_id;
    const existing = state.operations.find(o => o.id === admission.operation_id);
    if (!existing) await this.yieldUnsentCreator(admission, state);
    let preparationCheck:(()=>Promise<void>)|undefined;
    if(!existing&&admission.resource_selection_intent){
      if(!this.dependencies.preparation)throw Error("admission_preparation_unavailable");
      const revision=state.revision;preparationCheck=await this.dependencies.preparation.prepare(admission);state=await this.state(task_session_id);
      if(state.revision!==revision)throw Error("admission_preparation_owner_changed");
    }
    if (existing && existing.status !== "prepared") return this.adopt(admission, await operations.recover({
      task_session_id,
      operation_id: existing.id,
      expected_revision: state.revision
    }), recovery);
    if (canonicalCreationValue(state.document) !== canonicalCreationValue(admission.document)) throw Error("admission_document_changed");
    const head = await this.dependencies.journal.readHead(task_session_id);
    if (!await matchesCreationAdmissionJournal(this.dependencies.journal, admission, head)) throw Error("admission_intent_changed");
    if (head?.continuation?.status === "active") throw Error("creation_continuation_active");
    if(!existing&&(state.session.phase==="completed"||state.production_phase&&state.production_phase.proof.pipeline_operation_id!==admission.operation_id||state.pipeline_stage_review&&state.pipeline_stage_review.operation_id!==admission.operation_id)&&["direct","approved_plan"].includes(admission.source.kind)){
      await this.dependencies.sessions.beginExecution({task_session_id,expected_revision:state.revision,operation_id:`execution_start_${await digest(admission.operation_id)}`,document_revision:admission.document.revision,pipeline_operation_id:admission.operation_id},recovery);
      state=await this.state(task_session_id);
    }
    const fresh = async () => {
      await checkCreationCommitAdmission(recovery);
      if ((await this.dependencies.journal.readHead(task_session_id))?.revision !== head?.revision) throw Error("admission_intent_changed");
      await preparationCheck?.();
      await checkCreationCommitAdmission(recovery);
    };
    if (!existing) await operations.prepare({
      task_session_id,
      operation_id: admission.operation_id,
      expected_revision: state.revision,
      stage: state.session.current_stage,
      document_revision: admission.document.revision,
      input_revision: admission.input_revision,
      input_digest: admission.input_digest,
      ...(admission.source.kind === "stage" ? { command_input_digest: admission.source.command_input_digest, admission_digest: admission.identity_digest } : {}),
      capability: "kind" in admission.request ? admission.request.kind : admission.request.pipeline_id,
      resource_versions: admission.document.resource_bindings,
      estimated_cost: admission.estimated_cost
    }, fresh);
    return this.adopt(admission, await operations.execute({
      task_session_id,
      operation_id: admission.operation_id,
      expected_revision: (await this.state(task_session_id)).revision
    }, fresh), recovery);
  }
  private async adoptionIntentCurrent(admission: CreationAdmissionV2) {
    const head=await this.dependencies.journal.readHead(admission.task_session_id);
    if(admission.source.kind!=="stage")return matchesCreationAdmissionJournal(this.dependencies.journal,admission,head);
    let actionSequence=-1,latestIntent=-1;
    const source=admission.source;
    const visit=(event: import("@onepix/agent-contracts").CreationJournalEventV2)=>{if(event.event_id===source.action_event_id)actionSequence=event.sequence;if(event.payload.type==="user.message"||event.payload.type==="control.notice")latestIntent=event.sequence;};
    if(this.dependencies.journal.visit)await this.dependencies.journal.visit(admission.task_session_id,visit);
    else {let cursor:number|undefined;do{const page=await this.dependencies.journal.page(admission.task_session_id,{...(cursor===undefined?{}:{after_sequence:cursor}),limit:100});page.items.forEach(visit);cursor=page.next_cursor;}while(cursor!==undefined);}
    return actionSequence>=0&&latestIntent<actionSequence;
  }
  private async adopt(admission: CreationAdmissionV2, operation: CreationOperationV1, recovery?: CreationCommitAdmission) {
    await checkCreationCommitAdmission(recovery);
    if ("kind" in admission.request || operation.status !== "succeeded" || !this.dependencies.adoption) return operation;
    const before = await this.state(admission.task_session_id);
    const receiptId = `adopt_${await digest(operation.id)}`;
    if (before.receipts.some(receipt => receipt.operation_id === receiptId)) {await checkCreationCommitAdmission(recovery);await this.dependencies.adoption.published?.(admission);return operation;}
    const phase = before.production_phase?.proof.pipeline_operation_id === operation.id ? before.production_phase : undefined;
    if (!phase && before.document.revision !== operation.document_revision) return operation;
    const verifyPhase = phase ? this.dependencies.adoption.verifyPhase : undefined;
    if (phase && !verifyPhase) throw Error("adoption_phase_authority_unavailable");
    const plan = verifyPhase ? await verifyPhase(admission, operation, before) : undefined;
    const head = await this.dependencies.journal.readHead(admission.task_session_id);
    if (!plan && !await this.adoptionIntentCurrent(admission)) return operation;
    const document = await this.dependencies.adoption.resolve(admission, operation, plan);
    if (document === undefined) return operation;
    const beforeCommit = async () => {
      await checkCreationCommitAdmission(recovery);
      if (plan && verifyPhase) {
        const current = await this.state(admission.task_session_id);
        if (current.revision !== before.revision || canonicalCreationValue(await verifyPhase(admission, operation, current)) !== canonicalCreationValue(plan)) throw Error("adoption_phase_changed");
      } else if (!await this.adoptionIntentCurrent(admission)) throw Error("adoption_intent_changed");
      if ((await this.dependencies.journal.readHead(admission.task_session_id))?.revision !== head?.revision) throw Error("adoption_intent_changed");
    };
    const command={task_session_id:admission.task_session_id,operation_id:receiptId,expected_revision:before.revision,document};
    const finalComposition = admission.source.kind === "stage" && !plan &&
      admission.request.pipeline_id === "creation.compose" && admission.request.pipeline_version === "1.0.0" &&
      await this.dependencies.adoption.isFinalOutput?.(admission, operation) === true;
    const replacesSeriesDelivery = admission.request.pipeline_id === "series-production" &&
      admission.document.work_kind === "series" && admission.document.series.delivery !== undefined;
    if(admission.source.kind==="stage" && !plan && !finalComposition && !replacesSeriesDelivery) await this.dependencies.sessions.reviseDocument(command,beforeCommit,recovery);
    else {
      const defer=operation.authorization.preplan_composition!==true&&await this.dependencies.adoption.requiresContinuityAnalysis?.(admission,document)===true;
      await this.dependencies.sessions.adoptCompletedDocument({...command,pipeline_operation_id:operation.id,...(defer?{defer_completion:true,adoption_journal_revision:head?.revision??null}:{})},beforeCommit, verifyPhase ? (state, original) => verifyPhase(admission, original, state) : undefined, recovery);
    }
    await checkCreationCommitAdmission(recovery);
    await this.dependencies.adoption.published?.(admission);
    return operation;
  }
  private async notice(task_session_id: TaskSessionId, operation_id: string, text: string, restart_recovery?:true) {
    const event_id = `control_${await digest(operation_id)}`;
    let existing: import("@onepix/agent-contracts").CreationJournalEventV2 | undefined;
    if (this.dependencies.journal.visit) await this.dependencies.journal.visit(task_session_id, event => {
      if (event.event_id === event_id) existing = event;
    });else {
      let after_sequence: number | undefined;
      do {
        const page = await this.dependencies.journal.page(task_session_id, {
          ...(after_sequence === undefined ? {} : {
            after_sequence
          }),
          limit: 100
        });
        existing ??= page.items.find(event => event.event_id === event_id);
        after_sequence = page.next_cursor;
      } while (after_sequence !== undefined);
    }
    if (existing) {
      if (existing.payload.type !== "control.notice" || existing.payload.text !== text || existing.payload.restart_recovery !== restart_recovery) throw Error("journal_id_conflict");
      return;
    }
    const state = await this.state(task_session_id);
    const head = await this.dependencies.journal.readHead(task_session_id);
    await this.dependencies.journal.append(creationJournalEventSchema.parse({
      schema_version: 2,
      task_session_id,
      event_id,
      sequence: head?.event_count ?? 0,
      timestamp: this.dependencies.clock.now().toISOString(),
      stage: state.session.current_stage,
      document_revision: state.document.revision,
      payload: {
        type: "control.notice",
        text,
        ...(restart_recovery?{restart_recovery}:{}),
      }
    }), head?.revision ?? null);
  }
  recordIntent(input: {
    task_session_id: TaskSessionId;
    operation_id: string;
    text: string;
    restart_recovery?: true;
  }) {
    return this.notice(input.task_session_id, input.operation_id, input.text, input.restart_recovery);
  }
  async cancel(input: {
    task_session_id: TaskSessionId;
    operation_id: string;
  }) {
    await this.notice(input.task_session_id, input.operation_id, "The user cancelled future progression.");
    const state = await this.state(input.task_session_id);
    const head = await this.dependencies.journal.readHead(input.task_session_id);
    if (head?.continuation && (head.continuation.status === "active" || head.continuation.conversation)) await this.dependencies.journal.append(creationJournalEventSchema.parse({
      schema_version: 2,
      task_session_id: input.task_session_id,
      event_id: `cancel_${await digest(input.operation_id)}`,
      sequence: head.event_count,
      timestamp: this.dependencies.clock.now().toISOString(),
      stage: state.session.current_stage,
      document_revision: state.document.revision,
      payload: {
        type: "continuation.cancel",
        continuation_id: head.continuation.continuation_id,
        reason: "user_cancelled"
      }
    }), head.revision);
    for (const operation of state.operations) {
      if (!["prepared", "dispatched", "running", "unknown"].includes(operation.status)) continue;
      const admission = await this.dependencies.admissions.get(operation.id);
      const service = admission ? this.operations(admission) : this.dependencies.interactiveOperations;
      if (!service) throw Error("operation_owner_unavailable");
      await service.cancel({
        task_session_id: input.task_session_id,
        operation_id: operation.id,
        expected_revision: (await this.state(input.task_session_id)).revision
      });
    }
    return this.state(input.task_session_id);
  }
  async continue(input: CreationRunInput) {
    const run: CreationRunInput = {
      task_session_id: input.task_session_id,
      continuation_id: input.continuation_id,
      model_call_limit: input.model_call_limit,
      tool_call_limit: input.tool_call_limit,
      signal: input.signal,
      ...(input.context_retry ? { context_retry: input.context_retry } : {}),
      ...(input.on_continuation_resumed ? { on_continuation_resumed: input.on_continuation_resumed } : {}),
    };
    const originalRun=Object.freeze({continuation_id:run.continuation_id,model_call_limit:run.model_call_limit,tool_call_limit:run.tool_call_limit});
    const state = await this.state(run.task_session_id);
    if (!this.dependencies.runners) return {
      status: "blocked" as const,
      reason: "creator_model_unavailable"
    };
    let attempt: Awaited<ReturnType<NonNullable<CreationControllerDependencies["runners"]>["open"]>>;
    try {
      attempt = await this.dependencies.runners.open(state, run.signal, originalRun);
    } catch (error) {
      const interruption = run.signal.aborted && this.dependencies.runners.executionInterruption?.(run.signal.reason);
      if (interruption && interruption.request_status === "not_dispatched") {
        const head = await this.dependencies.journal.readHead(run.task_session_id);
        const cursor = head?.continuation;
        // The host may have committed a successor before opening its runner. Only
        // yield that exact idle owner. In-flight turns still require reconciliation.
        if (head && cursor?.continuation_id === run.continuation_id && cursor.status === "active" &&
            !cursor.active_request && !cursor.active_action && !cursor.active_decision && !cursor.conversation &&
            !cursor.phase_feedback && !cursor.active_compaction && !cursor.unknown_compaction &&
            !cursor.execution_time?.reservations.some(r => r.retained || r.elapsed_ms === undefined)) {
          const tail = (await this.dependencies.journal.page(run.task_session_id,{after_sequence:head.event_count-2,limit:1})).items.at(-1);
          if (tail?.sequence === head.event_count - 1 && tail.payload.type === "continuation.start" &&
              tail.payload.continuation_id === run.continuation_id) {
            await this.dependencies.journal.append(creationJournalEventSchema.parse({
              schema_version:2, task_session_id:run.task_session_id, event_id:crypto.randomUUID(),
              sequence:head.event_count, timestamp:this.dependencies.clock.now().toISOString(),
              document_revision:state.document.revision, stage:state.session.current_stage,
              payload:{type:"continuation.yield",continuation_id:run.continuation_id,reason:interruption.reason,interruption},
            }),head.revision);
            return {status:"blocked" as const,reason:interruption.reason,cause:new CreationModelNotDispatchedError()};
          }
        }
      }
      return {
        status: "blocked" as const,
        reason: error instanceof Error ? error.message : "creator_unavailable"
      };
    }
    try {
      return await attempt.runner.run(run);
    } finally {
      attempt.release();
    }
  }
  async switchPolicy(input: {
    task_session_id: TaskSessionId;
    operation_id: string;
    expected_revision: number;
    mode: "direct" | "plan_review" | "interactive";
    auto_advance_through?: CreationStage;
  }) {
    const state = await this.state(input.task_session_id);
    const admissions = await Promise.all(state.operations.map(operation => this.dependencies.admissions.get(operation.id)));
    const direct = admissions.findLast(admission => admission?.source.kind === "direct");
    const plan = admissions.findLast(admission => admission?.source.kind === "approved_plan");
    if (input.mode === "direct" && !direct) throw Error("submitted_input_required");
    const execution_policy = input.mode === "direct" ? {
      schema_version: 1 as const,
      mode: "direct" as const,
      submitted_input_revision: direct!.input_revision
    } : input.mode === "plan_review" ? {
      schema_version: 1 as const,
      mode: "plan_review" as const,
      approved_plan_revision: plan?.source.kind === "approved_plan" ? plan.source.plan_revision : null
    } : {
      schema_version: 1 as const,
      mode: "interactive" as const,
      ...(input.auto_advance_through ? {
        auto_advance_through: input.auto_advance_through
      } : {})
    };
    return this.dependencies.sessions.setPolicy({
      task_session_id: input.task_session_id,
      operation_id: input.operation_id,
      expected_revision: input.expected_revision,
      execution_policy
    });
  }
  async send(input: {
    task_session_id: TaskSessionId;
    event_id: string;
    text: string;
    history_quotes?: readonly import("@onepix/domain").TaskHistoryQuote[];
    images?: readonly import("@onepix/domain").TaskMessageImage[];
  }) {
    let previous: import("@onepix/agent-contracts").CreationJournalEventV2 | undefined;
    let cursor: number | undefined;
    do {
      const page = await this.dependencies.journal.page(input.task_session_id, {
        ...(cursor === undefined ? {} : {
          after_sequence: cursor
        }),
        limit: 100
      });
      previous ??= page.items.find(event => event.event_id === input.event_id);
      cursor = page.next_cursor;
    } while (cursor !== undefined);
    const state = await this.state(input.task_session_id);
    if (previous && (previous.payload.type !== "user.message" || previous.payload.text !== input.text || canonicalCreationValue(previous.payload.history_quotes ?? []) !== canonicalCreationValue(input.history_quotes ?? []) || canonicalCreationValue(previous.payload.images ?? []) !== canonicalCreationValue(input.images ?? []))) throw Error("journal_id_conflict");
    if (!previous) {
      const head = await this.dependencies.journal.readHead(input.task_session_id);
      await this.dependencies.journal.append(creationJournalEventSchema.parse({
        schema_version: 2,
        task_session_id: input.task_session_id,
        event_id: input.event_id,
        sequence: head?.event_count ?? 0,
        timestamp: this.dependencies.clock.now().toISOString(),
        document_revision: state.document.revision,
        stage: state.session.current_stage,
        payload: {
          type: "user.message",
          text: input.text,
          ...(input.history_quotes?.length ? {history_quotes:[...input.history_quotes]} : {}),
          ...(input.images?.length ? {images:input.images} : {}),
        }
      }), head?.revision ?? null);
    }
    // A message is conversational intent, not a document revision or review rejection.
    // The admitted model revision owns any later invalidation.
    return this.state(input.task_session_id);
  }
  edit(input: Parameters<CreationSessionService["edit"]>[0]) {
    return this.dependencies.sessions.edit(input);
  }
  undo(input: Parameters<CreationSessionService["undo"]>[0]) {
    return this.dependencies.sessions.undo(input);
  }
  redo(input: Parameters<CreationSessionService["redo"]>[0]) {
    return this.dependencies.sessions.redo(input);
  }
  async confirm(input: {
    task_session_id: TaskSessionId;
    operation_id: string;
    expected_revision: number;
    review_id: string;
    document_revision: number;
    stage: CreationStage;
  }) {
    const state = await this.state(input.task_session_id);
    const receipt = state.receipts.find(value => value.operation_id === input.operation_id);
    const head=await this.dependencies.journal.readHead(input.task_session_id),c=head?.continuation;
    if(!receipt&&c?.conversation)throw Error("review_conflict");
    if(state.production_phase&&!receipt){
      if(c?.phase_feedback)throw Error("review_conflict");
      let originalSequence=Infinity,unconsumed=false;
      const inspect=(event:CreationJournalEventV2)=>{if(event.event_id===c?.active_action?.event_id)originalSequence=event.sequence;if(event.payload.type==="user.message"&&event.sequence>originalSequence&&!c?.consumed_phase_feedback?.includes(event.event_id)&&!c?.consumed_conversations.includes(event.event_id))unconsumed=true;};
      if(this.dependencies.journal.visit)await this.dependencies.journal.visit(input.task_session_id,inspect);
      else{let cursor:number|undefined;do{const page=await this.dependencies.journal.page(input.task_session_id,{...(cursor===undefined?{}:{after_sequence:cursor}),limit:100});page.items.forEach(inspect);cursor=page.next_cursor;}while(cursor!==undefined);}
      if(unconsumed)throw Error("review_conflict");
    }
    if (receipt ? !state.session.confirmations.some(review => review.id === input.review_id && review.stage === input.stage && review.document_revision === input.document_revision) : state.session.pending_review?.id !== input.review_id) throw Error("review_conflict");
    const {
      review_id: _review,
      ...command
    } = input;
    return this.dependencies.sessions.confirmReview(command);
  }
  /** Reconcile an already submitted receipt without resuming execution or adopting a document. */
  async reconcileSubmitted(task_session_id: TaskSessionId, operation_id: string, recovery?: CreationCommitAdmission) {
    await checkCreationCommitAdmission(recovery);
    const admission = await this.dependencies.admissions.get(operation_id);
    if (!admission || admission.task_session_id !== task_session_id) throw Error("admission_owner_mismatch");
    const state = await this.state(task_session_id);
    return this.operations(admission, recovery).reconcile({task_session_id, operation_id, expected_revision: state.revision});
  }
  async recover(task_session_id: TaskSessionId, operation_id: string, recovery?: CreationCommitAdmission) {
    await checkCreationCommitAdmission(recovery);
    const admission = await this.dependencies.admissions.get(operation_id);
    if (!admission || admission.task_session_id !== task_session_id) throw Error("admission_owner_mismatch");
    const state = await this.dependencies.sessions.get(task_session_id);
    if (!state && (admission.source.kind === "direct"||admission.source.kind==="series_child")) {
      // The immutable request can outlive interrupted first-owner publication.
      const {
        schema_version: _schema,
        source: _source,
        input_digest: _inputDigest,
        identity_digest: _identityDigest,
        admitted_at: _admittedAt,
        intent_journal_revision: _intentRevision,
        ...input
      } = admission;
      return this.startDirect(creationDirectInputSchema.parse(input), recovery,undefined,admission.source.kind==="series_child"?admission.source.execution_policy:undefined);
    }
    const operation = state?.operations.find(item => item.id === operation_id);
    if (admission.source.kind === "stage" && (!operation || operation.status === "prepared")) {
      // A stage is owned by its original action, never by the direct-entry path.
      // Submitted/unknown operations still use receipt recovery below.
      const head = await this.dependencies.journal.readHead(task_session_id);
      const cursor = head?.continuation;
      const source = admission.source;
      if (cursor?.status !== "active" || cursor.continuation_id !== source.continuation_id ||
          cursor.active_action?.event_id !== source.action_event_id || cursor.active_action.operation_id !== operation_id ||
          cursor.active_decision?.event_id !== source.decision_event_id || state?.session.phase !== "working" || state.session.pending_review) throw Error("admission_intent_changed");
      let actionSequence = -1, latestIntent = -1;
      const inspect = (event: Readonly<CreationJournalEventV2>) => {
        if (event.event_id === source.action_event_id) actionSequence = event.sequence;
        if (event.payload.type === "user.message" || event.payload.type === "control.notice") latestIntent = event.sequence;
      };
      if (this.dependencies.journal.visit) await this.dependencies.journal.visit(task_session_id, inspect);
      else {
        let after: number | undefined;
        do {
          const page = await this.dependencies.journal.page(task_session_id, {limit:100, ...(after === undefined ? {} : {after_sequence:after})});
          page.items.forEach(inspect); after = page.next_cursor;
        } while (after !== undefined);
      }
      if (actionSequence < 0 || latestIntent > actionSequence) throw Error("admission_intent_changed");
      // The runner restores the original model pin and enforces fresh action CAS;
      // its stage adapter restores the exact saved request/resources/budget.
      await checkCreationCommitAdmission(recovery);
      await this.continue({task_session_id, continuation_id: cursor.continuation_id,
        model_call_limit: cursor.model_call_limit, tool_call_limit: cursor.tool_call_limit,
        signal: recovery?.signal ?? new AbortController().signal});
      const recovered = (await this.state(task_session_id)).operations.find(item => item.id === operation_id);
      if (!recovered) throw Error("creation_original_operation_unavailable");
      return this.adopt(admission, recovered, recovery);
    }
    return this.dispatch(admission, state ?? (await this.state(task_session_id)), recovery);
  }
}
