import {beginCreationExecution} from "./execution-lifecycle.js";
import { z } from "zod";
import {creationProviderReservedCost} from "./allowance-ledger.js";
import {creationApplicableStages,type TaskSessionId} from "@onepix/domain";
import {
  canonicalCreationValue,
  checkCreationCommitAdmission,
  type CreationCommitAdmission,
  creationProviderCallInputSchema, creationProviderCallSettlementSchema, type CreationProviderCallV1,
  creationModelCallInputSchema,
  CreationSessionError,
  creationStateSchema,
  creationOperationCommandSchema,
  prepareCreationOperationInputSchema,
  recordCreationOperationOutcomeInputSchema,
  creationOperationOutcomeSchema,
  creationOperationAuthorizationSchema,
  type CreationStateV2,
  type CreationOperationV1,
  type CreationSessionStore,
  type CreationOperationCommand,
  type PrepareCreationOperationInput,
  type RecordCreationOperationOutcomeInput,
  type CreationOperationOutcome,
  type CreationOperationAuthorization,
} from "./contracts.js";
export type { CreationOperationAuthorization, CreationOperationOutcome } from "./contracts.js";
/** Implemented by trusted application input/approval stores, never by a model tool argument. */
export interface CreationOperationAuthorizationPort {
  resolve(taskSessionId: TaskSessionId, capability?: string): Promise<CreationOperationAuthorization | undefined>;
}
/** Idempotency lookup is scoped exactly as submit: task session plus operation ID. */
export type CreationOperationLookup = {
  provider_receipt: string;
} | {
  task_session_id: TaskSessionId;
  operation_id: string;
};
/** This adapter must use the deterministic application media kernel for media work. */
export interface CreationOperationPort {
  readonly id: string;
  readonly supports_idempotency_lookup: boolean;
  submit(input: {
    task_session_id: TaskSessionId;
    operation: CreationOperationV1;
  }): Promise<unknown>;
  lookup(key: CreationOperationLookup): Promise<unknown>;
  cancel?(key: CreationOperationLookup): Promise<unknown>;
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new CreationSessionError("INVALID_STATE");
  return parsed.data;
}
function terminal(status: CreationOperationV1["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}
function finalCandidate(outcome: CreationOperationOutcome | undefined): boolean {
  return outcome?.status === "succeeded" || outcome?.status === "failed";
}
function observation(value: unknown): CreationOperationOutcome {
  const parsed = creationOperationOutcomeSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  // Validate accounting evidence independently: malformed artifacts/status must not
  // erase an incurred charge, and an invalid cost must not discard a valid receipt.
  const receipt = z.object({
    provider_receipt: z.string().min(1).max(65536)
  }).safeParse(value);
  const cost = z.object({
    actual_cost_microunits: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
  }).safeParse(value);
  const unknown: CreationOperationOutcome = { status: "unknown" };
  if (receipt.success) unknown.provider_receipt = receipt.data.provider_receipt;
  if (cost.success) unknown.actual_cost_microunits = cost.data.actual_cost_microunits;
  return unknown;
}
function preparation(operation: CreationOperationV1): Omit<PrepareCreationOperationInput, keyof CreationOperationCommand> {
  const {
    stage,
    document_revision,
    input_revision,
    input_digest,
    command_input_digest,
    admission_digest,
    capability,
    resource_versions,
    estimated_cost
  } = operation;
  return {
    stage,
    document_revision,
    input_revision,
    input_digest,
    ...(command_input_digest ? { command_input_digest } : {}),
    ...(admission_digest ? { admission_digest } : {}),
    capability,
    resource_versions,
    estimated_cost
  };
}
/** A repair actor reports the original owner's calls; its aggregate is not a second debit. */
function delegatedProductionRevision(state: CreationStateV2, operation: CreationOperationV1): boolean {
  return (state.production_revision_attempts ?? []).some(attempt => {
    const effect = attempt.scope.effect;
    if (attempt.request.kind !== "voice" || attempt.scope.paid_rounds_granted !== 1 ||
      attempt.scope.work_id !== state.document.id || attempt.scope.parent_allowance_id !== state.parent_allowance?.owner_id ||
      effect?.operation_id !== operation.id || attempt.request.operation_id !== operation.id || effect.task_id !== operation.provider_receipt) return false;
    const repair = state.production_repair_usage?.attempts.find(row => row.operation_id === operation.id);
    if (repair?.kind !== "paid" || repair.input_digest !== attempt.request_digest ||
      canonicalCreationValue(repair.media_nodes) !== canonicalCreationValue(attempt.scope.media_nodes)) return false;
    return state.operations.some(owner => owner.id !== operation.id && owner.status === "succeeded" &&
      owner.dispatched_at !== undefined && owner.provider_receipt === attempt.scope.root_task_id &&
      owner.provider_calls?.some(call => call.production_revision?.attempt_id === attempt.id &&
        call.provider_task_id === effect.task_id && attempt.scope.media_nodes.includes(call.production_revision.node_id)));
  });
}
async function assertBudget(state: CreationStateV2, grant: CreationOperationAuthorization, extra?: PrepareCreationOperationInput): Promise<void> {
  const allowance=state.parent_allowance;
  if(allowance&&grant.parent_allowance&&canonicalCreationValue(allowance)!==canonicalCreationValue(grant.parent_allowance)){
    const changes=state.allowance_changes??[],ancestor=changes.findIndex(change=>canonicalCreationValue(change.before)===canonicalCreationValue(grant.parent_allowance));
    if(ancestor<0)throw new CreationSessionError("AUTHORIZATION_DENIED");
    for(const change of changes.slice(ancestor)){
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(change.request))))).map(byte=>byte.toString(16).padStart(2,"0")).join("");
      if(digest!==change.request_digest)throw new CreationSessionError("AUTHORIZATION_DENIED");
    }
  }
  if(allowance&&grant.allowance_owner_digest&&allowance.owner_id!==grant.allowance_owner_digest)throw new CreationSessionError("AUTHORIZATION_DENIED");
  // BigInt accumulates valid safe-integer amounts without overflowing before comparison.
  let calls = BigInt(state.model_calls?.length??0);
  let cost = (state.model_calls??[]).reduce((sum,call)=>sum+BigInt(call.estimated_cost.kind==="known"?call.estimated_cost.microunits:0),0n);
  for (const op of state.operations) {
    if (op.status === "cancelled" && !op.dispatched_at) continue;
    const delegated = delegatedProductionRevision(state, op);
    calls+=BigInt(op.provider_calls?.length??(delegated||["creation.compose","asset.analysis"].includes(op.capability)?0:1));
    const latest = op.late_outcome ?? op.outcome;
    const estimate = op.estimated_cost.kind === "known" ? op.estimated_cost.microunits : 0;
    const actual = latest?.actual_cost_microunits;
    const nested=(op.provider_calls??[]).reduce((sum,call)=>sum+BigInt(creationProviderReservedCost(call)),0n);
    const reserved = Math.max(estimate, op.observed_cost_microunits ?? 0);
    const outer=delegated?0n:BigInt(latest && terminal(latest.status) && actual !== undefined ? Math.max(actual, op.observed_cost_microunits ?? 0) : reserved);
    cost+=nested>outer?nested:outer;
  }
  if (extra) {
    if(!["creation.compose","asset.analysis"].includes(extra.capability))calls++;
    if (extra.estimated_cost.kind === "known") cost += BigInt(extra.estimated_cost.microunits);
  }
  const costPolicy = grant.cost_policy;
  const unknownModels=state.model_calls?.some(call=>call.estimated_cost.kind==="unknown");
  if (costPolicy?.kind === "bounded" && (unknownModels || extra?.estimated_cost.kind === "unknown" || state.operations.some(op => op.estimated_cost.kind === "unknown" && op.status !== "cancelled"))) throw new CreationSessionError("BUDGET_EXCEEDED");
  if(allowance){
    if(allowance.max_calls!==null&&calls>BigInt(allowance.max_calls)||allowance.cost_policy?.kind!=="unknown_allowed"&&cost>BigInt(allowance.cost_policy?.kind==="bounded"?allowance.cost_policy.max_cost_microunits:allowance.max_cost_microunits))throw new CreationSessionError("BUDGET_EXCEEDED");
    if(allowance.cost_policy?.kind==="bounded"&&(unknownModels||extra?.estimated_cost.kind==="unknown"||state.operations.some(op=>op.estimated_cost.kind==="unknown"&&op.status!=="cancelled")))throw new CreationSessionError("BUDGET_EXCEEDED");
  }
  if (grant.max_calls !== null && calls > BigInt(grant.max_calls) || costPolicy?.kind !== "unknown_allowed" && cost > BigInt(costPolicy?.kind === "bounded" ? costPolicy.max_cost_microunits : grant.max_cost_microunits)) throw new CreationSessionError("BUDGET_EXCEEDED");
}
/** Finite original-host proof only; never supplied by a command/model argument. */
interface CreationExecutionRootProof {previous_operation_id:string;admission_digest:string;grant_digest?:string;kind?:"explicit_failed_continue";}
type CreationExecutionRootResolver=(state:Readonly<CreationStateV2>,input:Readonly<PrepareCreationOperationInput>)=>Promise<CreationExecutionRootProof|undefined>;
export class CreationOperationService {
  private readonly executionRoot:CreationExecutionRootResolver|undefined;
  private readonly admission: CreationCommitAdmission | undefined;
  private readonly store: CreationSessionStore;
  private readonly clock: {
    now(): Date;
  };
  private readonly port: CreationOperationPort;
  private readonly authorization: CreationOperationAuthorizationPort;
  private readonly verifyProviderPhase: ((state:CreationStateV2,operation:CreationOperationV1)=>Promise<import("./production-plan.js").ProductionPlan>)|undefined;
  constructor(dependencies: {
    admission?: CreationCommitAdmission | undefined;
    executionRoot?:CreationExecutionRootResolver;
    store: CreationSessionStore;
    clock: {
      now(): Date;
    };
    port: CreationOperationPort;
    authorization: CreationOperationAuthorizationPort;
    verifyProviderPhase?: (state:CreationStateV2,operation:CreationOperationV1)=>Promise<import("./production-plan.js").ProductionPlan>;
  }) {
    this.executionRoot=dependencies.executionRoot;
    this.store = dependencies.store;
    this.admission = dependencies.admission;
    this.clock = dependencies.clock;
    this.port = dependencies.port;
    this.authorization = dependencies.authorization;
    this.verifyProviderPhase=dependencies.verifyProviderPhase;
  }
  private async state(id: TaskSessionId): Promise<CreationStateV2> {
    const state = await this.store.get(id);
    if (!state) throw new CreationSessionError("NOT_FOUND");
    return state;
  }
  private operation(state: CreationStateV2, id: string): CreationOperationV1 {
    const operation = state.operations.find(op => op.id === id);
    if (!operation) throw new CreationSessionError("NOT_FOUND");
    if (operation.provider_id !== this.port.id) throw new CreationSessionError("INVALID_STATE");
    return operation;
  }
  private revision(state: CreationStateV2, expected: number): void {
    if (state.revision !== expected) throw new CreationSessionError("REVISION_CONFLICT");
  }
  private async commit(state: CreationStateV2, op: CreationOperationV1): Promise<CreationOperationV1> {
    const expected = state.revision;
    state.revision++;
    op.updated_at = this.clock.now().toISOString();
    state.session.updated_at = op.updated_at;
    const parsed = parse(creationStateSchema, state);
    await checkCreationCommitAdmission(this.admission);
    if (!(await this.store.save(parsed, expected, this.admission))) throw new CreationSessionError("REVISION_CONFLICT");
    return parsed.operations.find(value => value.id === op.id)!;
  }
  private async admit(state: CreationStateV2, input: Omit<PrepareCreationOperationInput, keyof CreationOperationCommand>): Promise<CreationOperationAuthorization> {
    const result = creationOperationAuthorizationSchema.safeParse(await this.authorization.resolve(state.session.task_session_id, input.capability));
    if (!result.success) throw new CreationSessionError("AUTHORIZATION_DENIED");
    const grant = result.data;
    const session = state.session;
    if (session.phase !== "working" || session.pending_review || input.stage !== session.current_stage || input.document_revision !== state.document.revision) throw new CreationSessionError("INVALID_STATE");
    if (grant.scope !== session.scope || grant.project_id !== session.project_id || !grant.capabilities.includes(input.capability) || grant.input_revision !== input.input_revision) throw new CreationSessionError("AUTHORIZATION_DENIED");
    const policy = session.execution_policy;
    if (policy.mode === "direct" && policy.submitted_input_revision !== grant.input_revision) throw new CreationSessionError("AUTHORIZATION_DENIED");
    if (policy.mode === "plan_review") {
      const localComposition = input.capability === "creation.compose" && grant.preplan_composition === true &&
        !!grant.grant_digest && this.port.id === "desktop_pipeline" && input.stage === "final" &&
        !!input.admission_digest && !!input.command_input_digest && input.estimated_cost?.kind === "known" && input.estimated_cost.microunits === 0;
      const preplan = grant.approved_plan_revision === null && (localComposition || input.capability === "asset.analysis" && grant.preplan_analysis === true);
      if (policy.approved_plan_revision === null ? !preplan : policy.approved_plan_revision !== grant.approved_plan_revision) {
        throw new CreationSessionError("AUTHORIZATION_DENIED");
      }
    }
    if (canonicalCreationValue(input.resource_versions) !== canonicalCreationValue(state.document.resource_bindings)) throw new CreationSessionError("INVALID_STATE");
    return grant;
  }
  /** Model transport and batch children reserve against the same CAS owner as actual media calls. */
  async reserveToolCall(raw:{task_session_id:TaskSessionId;call_id:string;request_digest:string}):Promise<void>{
    const input=z.object({task_session_id:z.string(),call_id:z.string().min(1).max(128),request_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(raw);
    for(let attempt=0;attempt<8;attempt++){
      const state=await this.state(input.task_session_id),grant=parse(creationOperationAuthorizationSchema,await this.authorization.resolve(input.task_session_id));
      if(grant.scope!==state.session.scope||grant.project_id!==state.session.project_id||state.parent_allowance&&grant.allowance_owner_digest&&state.parent_allowance.owner_id!==grant.allowance_owner_digest)throw new CreationSessionError("AUTHORIZATION_DENIED");
      const prior=state.tool_calls?.find(call=>call.call_id===input.call_id);
      if(prior){if(prior.request_digest!==input.request_digest)throw new CreationSessionError("OPERATION_ID_REUSED");return;}
      if(!state.parent_allowance)state.parent_allowance=grant.parent_allowance??{schema_version:1,owner_id:grant.allowance_owner_digest??state.session.task_session_id,version:0,max_calls:grant.max_calls,max_cost_microunits:grant.max_cost_microunits,...(grant.max_tool_calls!==undefined?{max_tool_calls:grant.max_tool_calls}:{}),...(grant.cost_policy?{cost_policy:grant.cost_policy}:{})};
      const limit=state.parent_allowance.max_tool_calls===undefined?grant.max_tool_calls??null:state.parent_allowance.max_tool_calls;
      if(limit!==null&&(state.tool_calls?.length??0)>=limit)throw new CreationSessionError("BUDGET_EXCEEDED");
      state.tool_calls=[...(state.tool_calls??[]),{call_id:input.call_id,request_digest:input.request_digest,created_at:this.clock.now().toISOString()}];
      const expected=state.revision;state.revision++;state.session.updated_at=this.clock.now().toISOString();
      await checkCreationCommitAdmission(this.admission);
      if(await this.store.save(parse(creationStateSchema,state),expected,this.admission))return;
    }
    throw new CreationSessionError("REVISION_CONFLICT");
  }
  async reserveModelCall(raw:z.infer<typeof creationModelCallInputSchema>):Promise<void>{
    const input=parse(creationModelCallInputSchema,raw),{task_session_id,...identity}=input;
    for(let attempt=0;attempt<8;attempt++){
      const state=await this.state(task_session_id),prior=state.model_calls?.find(call=>call.call_id===identity.call_id);
      if(prior){const {created_at:_time,...saved}=prior;if(canonicalCreationValue(saved)!==canonicalCreationValue(identity))throw new CreationSessionError("OPERATION_ID_REUSED");return;}
      const grant=parse(creationOperationAuthorizationSchema,await this.authorization.resolve(task_session_id));
      if(grant.scope!==state.session.scope||grant.project_id!==state.session.project_id)throw new CreationSessionError("AUTHORIZATION_DENIED");
      if(!state.parent_allowance)state.parent_allowance=grant.parent_allowance??{schema_version:1,owner_id:grant.allowance_owner_digest??state.session.task_session_id,version:0,max_calls:grant.max_calls,max_cost_microunits:grant.max_cost_microunits,...(grant.max_tool_calls!==undefined?{max_tool_calls:grant.max_tool_calls}:{}),...(grant.cost_policy?{cost_policy:grant.cost_policy}:{})};
      state.model_calls=[...(state.model_calls??[]),{...identity,created_at:this.clock.now().toISOString()}];
      await assertBudget(state,grant);
      const expected=state.revision;state.revision++;state.session.updated_at=this.clock.now().toISOString();
      await checkCreationCommitAdmission(this.admission);
      if(await this.store.save(parse(creationStateSchema,state),expected,this.admission))return;
    }
    throw new CreationSessionError("REVISION_CONFLICT");
  }
  /** Durable actual-call reservation. A saved unknown dispatch is never permission to replay. */
  private async confirmedProducerStage(state:CreationStateV2,operation:CreationOperationV1):Promise<boolean>{
    const proof=state.pipeline_stage_review;
    if(!proof||!["asset-preparation","short-drama"].includes(operation.capability)||proof.pipeline_id!==operation.capability||proof.operation_id!==operation.id||proof.task_id!==operation.provider_receipt||proof.request_digest!==operation.input_digest||proof.work.id!==state.document.id||proof.work.revision!==state.document.revision||operation.document_revision!==state.document.revision||canonicalCreationValue(operation.resource_versions)!==canonicalCreationValue(state.document.resource_bindings))return false;
    const stages=creationApplicableStages(state.document.work_kind),index=stages.indexOf(proof.stage);
    if(index<0||stages[Math.min(index+1,stages.length-1)]!==state.session.current_stage||!state.session.confirmations.some(review=>review.id===proof.phase_id&&review.stage===proof.stage&&review.document_revision===proof.work.revision))return false;
    const currentDigest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(state.document))))).map(value=>value.toString(16).padStart(2,"0")).join("");
    return currentDigest===proof.work.digest;
  }
  async reserveProviderCall(raw:z.infer<typeof creationProviderCallInputSchema>,verifyLocalUnsent?:(state:CreationStateV2,operation:CreationOperationV1,prior:CreationProviderCallV1)=>Promise<void>):Promise<{dispatch:boolean;call:CreationProviderCallV1}>{
    const input=parse(creationProviderCallInputSchema,raw),state=await this.state(input.task_session_id),op=this.operation(state,input.operation_id);
    if(input.production_revision||op.authorization.preplan_composition)throw new CreationSessionError("AUTHORIZATION_DENIED");
    const prior=op.provider_calls?.find(call=>call.id===input.call_id);
    const {task_session_id:_session,operation_id:_operation,call_id,...identity}=input;
    if(prior){
      const {id:_id,status:_status,created_at:_created,updated_at:_updated,result_ref:_result,actual_cost_microunits:_cost,...saved}=prior;
      if(canonicalCreationValue(saved)!==canonicalCreationValue(identity))throw new CreationSessionError("OPERATION_ID_REUSED");
      if(prior.status==="succeeded"&&prior.result_ref)return {dispatch:false,call:prior};
      if(prior.status!=="failed"||!prior.result_ref||typeof verifyLocalUnsent!=="function")throw Error("creation_provider_outcome_unknown");
    }
    if(!op.dispatched_at||op.cancel_requested_at||!["dispatched","running"].includes(op.status))throw new CreationSessionError("AUTHORIZATION_DENIED");
    let projected=preparation(op);
    if(op.document_revision!==state.document.revision||op.stage!==state.session.current_stage||canonicalCreationValue(op.resource_versions)!==canonicalCreationValue(state.document.resource_bindings)){
      const seriesStageOnly=state.document.work_kind==="series"&&op.capability==="series-production"&&op.document_revision===state.document.revision&&canonicalCreationValue(op.resource_versions)===canonicalCreationValue(state.document.resource_bindings);
      if(seriesStageOnly||await this.confirmedProducerStage(state,op))projected={...projected,stage:state.session.current_stage};
      else{
        const phase=state.production_phase;
        if(!phase?.production||!this.verifyProviderPhase||phase.proof.pipeline_operation_id!==op.id||phase.proof.original_document_revision!==op.document_revision)throw new CreationSessionError("INVALID_STATE");
        const plan=await this.verifyProviderPhase(state,op);
        const currentDigest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(state.document))))).map(value=>value.toString(16).padStart(2,"0")).join("");
        if(canonicalCreationValue(plan)!==canonicalCreationValue(phase.production)||canonicalCreationValue(plan.document)!==canonicalCreationValue(state.document)||plan.work.revision!==state.document.revision||plan.work.id!==state.document.id||plan.work.digest!==currentDigest)throw new CreationSessionError("AUTHORIZATION_DENIED");
        projected={...projected,stage:state.session.current_stage,document_revision:state.document.revision,resource_versions:plan.document.resource_bindings};
      }
    }
    const grant=await this.admit(state,projected);
    if(grant.grant_digest!==op.authorization.grant_digest||grant.allowance_owner_digest!==op.authorization.allowance_owner_digest)throw new CreationSessionError("AUTHORIZATION_DENIED");
    if(input.estimated_cost.kind==="unknown"&&(grant.cost_policy?.kind==="bounded"||state.parent_allowance?.cost_policy?.kind==="bounded"))throw new CreationSessionError("BUDGET_EXCEEDED");
    if(prior){
      await assertBudget(state,grant);
      // Verification observes a copy; it cannot mutate the reservation being committed.
      const proofState=structuredClone(state),proofOperation=this.operation(proofState,op.id);
      await verifyLocalUnsent!(proofState,proofOperation,proofOperation.provider_calls!.find(call=>call.id===prior.id)!);
      if((await this.state(input.task_session_id)).revision!==state.revision)throw new CreationSessionError("REVISION_CONFLICT");
      const retryGrant=await this.recoveryAuthority(state,op);
      if(input.estimated_cost.kind==="unknown"&&(retryGrant.cost_policy?.kind==="bounded"||state.parent_allowance?.cost_policy?.kind==="bounded"))throw new CreationSessionError("BUDGET_EXCEEDED");
      // The phase verifier authenticates the exact persisted state before the reservation changes.
      prior.status="dispatched";prior.updated_at=this.clock.now().toISOString();
      await assertBudget(state,retryGrant);
      await this.commit(state,op);return{dispatch:true,call:prior};
    }
    const now=this.clock.now().toISOString(),call:CreationProviderCallV1={id:call_id,...identity,status:"dispatched",created_at:now,updated_at:now};
    op.provider_calls=[...(op.provider_calls??[]),call];await assertBudget(state,grant);
    await this.commit(state,op);return {dispatch:true,call};
  }
  /** Host-only original repair reservation. Terminal production remains terminal; its original allowance records the new actual call. */
  async reserveProductionRevisionCall(raw:z.infer<typeof creationProviderCallInputSchema>,verify:(state:CreationStateV2,operation:CreationOperationV1,attempt:NonNullable<CreationStateV2["production_revision_attempts"]>[number],mode:"dispatch"|"recovery")=>Promise<void>):Promise<{dispatch:boolean;call:CreationProviderCallV1}>{
    const input=parse(creationProviderCallInputSchema,raw),state=await this.state(input.task_session_id),op=this.operation(state,input.operation_id),binding=input.production_revision,attempt=binding&&state.production_revision_attempts?.find(row=>row.id===binding.attempt_id),effect=attempt?.scope.effect;
    if(!binding||!attempt||!effect||effect.task_id!==input.provider_task_id||effect.operation_id!==attempt.request.operation_id||attempt.scope.root_task_id!==op.provider_receipt||attempt.scope.work_id!==state.document.id||attempt.scope.parent_allowance_id!==state.parent_allowance?.owner_id||attempt.scope.paid_rounds_granted!==1||attempt.request.kind!=="voice"||!attempt.scope.media_nodes.includes(binding.node_id)||!op.dispatched_at||op.status!=="succeeded"||op.cancel_requested_at)throw new CreationSessionError("AUTHORIZATION_DENIED");
    const reservation=state.production_repair_usage?.attempts.find(row=>row.operation_id===attempt.request.operation_id);
    if(!reservation||reservation.kind!=="paid"||reservation.input_digest!==attempt.request_digest||canonicalCreationValue(reservation.media_nodes)!==canonicalCreationValue(attempt.scope.media_nodes))throw new CreationSessionError("AUTHORIZATION_DENIED");
    const prior=op.provider_calls?.find(row=>row.id===input.call_id),{task_session_id:_session,operation_id:_operation,call_id,...identity}=input;
    await verify(state,op,attempt,prior?"recovery":"dispatch");
    if(prior){const {id:_id,status:_status,created_at:_created,updated_at:_updated,result_ref:_result,actual_cost_microunits:_cost,...saved}=prior;if(canonicalCreationValue(saved)!==canonicalCreationValue(identity))throw new CreationSessionError("OPERATION_ID_REUSED");if(prior.status==="succeeded"&&prior.result_ref)return{dispatch:false,call:prior};throw Error("creation_provider_outcome_unknown");}
    if(!["reserved","unknown"].includes(attempt.status)||state.operations.some(row=>row.provider_calls?.some(call=>call.production_revision?.attempt_id===binding.attempt_id&&call.production_revision.node_id===binding.node_id)))throw new CreationSessionError("AUTHORIZATION_DENIED");
    const grant={...op.authorization,scope:state.session.scope,...(state.session.project_id?{project_id:state.session.project_id}:{}),capabilities:[op.capability]};if(input.estimated_cost.kind==="unknown"&&(grant.cost_policy?.kind==="bounded"||state.parent_allowance?.cost_policy?.kind==="bounded"))throw new CreationSessionError("BUDGET_EXCEEDED");
    const now=this.clock.now().toISOString(),call:CreationProviderCallV1={id:call_id,...identity,status:"dispatched",created_at:now,updated_at:now};op.provider_calls=[...(op.provider_calls??[]),call];await assertBudget(state,grant);await this.commit(state,op);return{dispatch:true,call};
  }
  /** Authorizes observation of an existing accepted job, never another submit/reservation. */
  async authorizeProviderCallRecovery(raw:z.infer<typeof creationProviderCallInputSchema>, verify:(state:CreationStateV2,operation:CreationOperationV1,call:CreationProviderCallV1)=>Promise<void>):Promise<CreationProviderCallV1>{
    const checked=await this.providerRecovery(raw,verify,false);return checked.call;
  }
  /** A trusted original-job proof may reconcile a stopped worker's false terminal result. */
  async beginAcceptedProviderRecovery(raw:z.infer<typeof creationProviderCallInputSchema>, verify:(state:CreationStateV2,operation:CreationOperationV1,call:CreationProviderCallV1)=>Promise<void>):Promise<CreationOperationV1>{
    const {state,operation}=await this.providerRecovery(raw,verify,true);
    const previous=operation.outcome;
    operation.status="running";
    operation.outcome={status:"running",...(operation.provider_receipt?{provider_receipt:operation.provider_receipt}:{}),...(previous?.actual_cost_microunits===undefined?{}:{actual_cost_microunits:previous.actual_cost_microunits})};
    return this.commit(state,operation);
  }
  /** Explicit recovery of the same approved dispatch after the host proves the kernel never started. */
  async reclaimUnstartedApprovedStandard(raw: CreationOperationCommand & {provider_task_id:string}, verify: (state:CreationStateV2, operation:CreationOperationV1)=>Promise<void>): Promise<CreationOperationV1> {
    const input = parse(creationOperationCommandSchema.extend({provider_task_id:creationProviderCallInputSchema.shape.provider_task_id}), raw);
    const state = await this.state(input.task_session_id), op = this.operation(state, input.operation_id);
    this.revision(state,input.expected_revision);
    const policy = state.session.execution_policy;
    if (op.provider_id !== "desktop_pipeline" || op.capability !== "standard" || !op.dispatched_at || op.cancel_requested_at ||
        !["unknown","dispatched"].includes(op.status) || op.outcome && op.outcome.status !== "unknown" || op.late_outcome ||
        op.provider_calls?.length || op.observed_cost_microunits !== undefined || op.outcome?.actual_cost_microunits !== undefined ||
        op.provider_receipt && op.provider_receipt !== input.provider_task_id || op.outcome?.provider_receipt && op.outcome.provider_receipt !== input.provider_task_id ||
        policy.mode !== "plan_review" || policy.approved_plan_revision === null || policy.approved_plan_revision !== op.authorization.approved_plan_revision ||
        state.production_phase || state.pipeline_stage_review || state.pending_continuity_analysis ||
        state.operations.some(other=>other.id!==op.id && (["prepared","dispatched","running","unknown"].includes(other.status) ||
          other.provider_receipt===input.provider_task_id || other.provider_calls?.some(call=>call.provider_task_id===input.provider_task_id)))) {
      throw new CreationSessionError("AUTHORIZATION_DENIED");
    }
    await this.recoveryAuthority(state,op);
    await verify(state,op);
    await checkCreationCommitAdmission(this.admission);
    if (op.status==="dispatched") return op;
    op.status="dispatched";
    delete op.outcome;
    return this.commit(state,op);
  }
  /** Host-only recovery of the same stopped native pipeline, including delegated Root billing.
   * The native verifier must prove the original stopped run/child journal; this grants no submit. */
  async beginNativePipelineRecovery(raw:{task_session_id:string;operation_id:string;provider_task_id:string},verify:(state:CreationStateV2,operation:CreationOperationV1)=>Promise<void>):Promise<CreationOperationV1>{
    const input=parse(creationProviderCallInputSchema.pick({task_session_id:true,operation_id:true,provider_task_id:true}),raw),state=await this.state(input.task_session_id),operation=this.operation(state,input.operation_id);
    if(operation.provider_id!=="desktop_pipeline"||!operation.dispatched_at||operation.cancel_requested_at||operation.provider_receipt!==input.provider_task_id||!["failed","unknown","running","dispatched"].includes(operation.status))throw new CreationSessionError("AUTHORIZATION_DENIED");
    if (operation.capability === "standard") {
      const taskId = input.provider_task_id;
      const contested = state.operations.some(other => other.id !== operation.id &&
        (other.provider_receipt === taskId || other.provider_calls?.some(call => call.provider_task_id === taskId)));
      if (operation.status !== "failed" || contested) throw new CreationSessionError("AUTHORIZATION_DENIED");
      const calls = operation.provider_calls ?? [];
      if (calls.length) {
        const phase = state.production_phase;
        // A local video preflight can stop after text planning and before the first media reservation.
        const checkpoint = phase?.checkpoint;
        const beforeFirstVideo = operation.outcome?.status === "failed" && operation.outcome.error?.code === "WORKFLOW_FAILED" &&
          operation.authorization.approved_plan_revision !== null && calls.every(call => call.capability === "text" && call.status === "succeeded") &&
          checkpoint?.task_id === taskId && checkpoint.pipeline_id === "standard" && checkpoint.completed_stage === "prepare_production" &&
          checkpoint.next_stage === "produce_assets" && !Object.keys(checkpoint.external_task_refs).length &&
          phase?.proof.original_document_revision === operation.document_revision && phase.proof.prepared_document_revision > operation.document_revision &&
          phase.production?.effective.shots.some(shot => shot.visual_motion?.kind === "native_video" && !shot.source);
        if (operation.outcome?.status !== "failed" || (operation.outcome.provider_receipt !== undefined && operation.outcome.provider_receipt !== taskId) ||
            !phase?.production || phase.proof.pipeline_operation_id !== operation.id || phase.proof.task_id !== taskId ||
            phase.production.effective.task_id !== taskId || phase.production.effective.pipeline_id !== "standard" ||
            (!beforeFirstVideo && !calls.some(call => call.status === "failed")) || calls.some(call => call.provider_task_id !== taskId ||
              call.result_ref?.task_id !== taskId || (call.status !== "succeeded" && call.status !== "failed"))) {
          throw new CreationSessionError("AUTHORIZATION_DENIED");
        }
      }
    } else if (!["series-production","short-drama","asset-preparation"].includes(operation.capability)) {
      throw new CreationSessionError("AUTHORIZATION_DENIED");
    }
    await this.recoveryAuthority(state,operation);await verify(state,operation);await checkCreationCommitAdmission(this.admission);
    if((await this.state(input.task_session_id)).revision!==state.revision)throw new CreationSessionError("REVISION_CONFLICT");
    if(["running","dispatched"].includes(operation.status))return operation;
    const previous=operation.outcome;operation.status="running";operation.outcome={status:"running",provider_receipt:operation.provider_receipt,...(previous?.actual_cost_microunits===undefined?{}:{actual_cost_microunits:previous.actual_cost_microunits})};return this.commit(state,operation);
  }
  /** Reopens only local remainder work after every original provider result is durable. */
  async beginCompletedProviderRecovery(raw:{task_session_id:string;operation_id:string;provider_task_id:string},verify:(state:CreationStateV2,operation:CreationOperationV1)=>Promise<void>):Promise<CreationOperationV1>{
    const input=parse(creationProviderCallInputSchema.pick({task_session_id:true,operation_id:true,provider_task_id:true}),raw),state=await this.state(input.task_session_id),operation=this.operation(state,input.operation_id),calls=operation.provider_calls;
    if(!operation.dispatched_at||operation.cancel_requested_at||operation.provider_receipt!==input.provider_task_id||!["failed","unknown","running","dispatched"].includes(operation.status)||!calls?.length||calls.some(call=>call.provider_task_id!==input.provider_task_id||call.status!=="succeeded"||!call.result_ref)||state.operations.some(value=>value.id!==operation.id&&value.provider_calls?.some(call=>call.provider_task_id===input.provider_task_id)))throw new CreationSessionError("AUTHORIZATION_DENIED");
    await this.recoveryAuthority(state,operation);await verify(state,operation);await checkCreationCommitAdmission(this.admission);
    if((await this.state(input.task_session_id)).revision!==state.revision)throw new CreationSessionError("REVISION_CONFLICT");
    if(["running","dispatched"].includes(operation.status))return operation;
    const previous=operation.outcome;operation.status="running";
    operation.outcome={status:"running",provider_receipt:operation.provider_receipt,...(previous?.actual_cost_microunits===undefined?{}:{actual_cost_microunits:previous.actual_cost_microunits})};
    return this.commit(state,operation);
  }
  private async providerRecovery(raw:z.infer<typeof creationProviderCallInputSchema>,verify:(state:CreationStateV2,operation:CreationOperationV1,call:CreationProviderCallV1)=>Promise<void>,reopen:boolean){
    const input=parse(creationProviderCallInputSchema,raw),state=await this.state(input.task_session_id),operation=this.operation(state,input.operation_id);
    const call=operation.provider_calls?.find(value=>value.id===input.call_id);
    if(input.capability!=="video"||!call||call.status!=="unknown"||!operation.dispatched_at||operation.cancel_requested_at||!(reopen?["failed","unknown"]:["running","dispatched"]).includes(operation.status))throw new CreationSessionError("AUTHORIZATION_DENIED");
    const {task_session_id:_session,operation_id:_operation,call_id:_call,...identity}=input;
    const {id:_id,status:_status,created_at:_created,updated_at:_updated,result_ref:_result,actual_cost_microunits:_cost,...saved}=call;
    if(canonicalCreationValue(identity)!==canonicalCreationValue(saved))throw new CreationSessionError("OPERATION_ID_REUSED");
    await this.recoveryAuthority(state,operation);await verify(state,operation,call);await checkCreationCommitAdmission(this.admission);
    if((await this.state(input.task_session_id)).revision!==state.revision)throw new CreationSessionError("REVISION_CONFLICT");
    return {state,operation,call};
  }
  private async recoveryAuthority(state:CreationStateV2,operation:CreationOperationV1){
    let projected=preparation(operation);
    if(operation.document_revision!==state.document.revision||operation.stage!==state.session.current_stage||canonicalCreationValue(operation.resource_versions)!==canonicalCreationValue(state.document.resource_bindings)){
      const seriesStageOnly=state.document.work_kind==="series"&&operation.capability==="series-production"&&operation.document_revision===state.document.revision&&canonicalCreationValue(operation.resource_versions)===canonicalCreationValue(state.document.resource_bindings);
      if(seriesStageOnly||await this.confirmedProducerStage(state,operation))projected={...projected,stage:state.session.current_stage};
      else{
        if(!this.verifyProviderPhase||state.production_phase?.proof.pipeline_operation_id!==operation.id||state.production_phase.proof.original_document_revision!==operation.document_revision)throw new CreationSessionError("INVALID_STATE");
        const plan=await this.verifyProviderPhase(state,operation);
        const currentDigest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(state.document))))).map(value=>value.toString(16).padStart(2,"0")).join("");
        if(canonicalCreationValue(plan)!==canonicalCreationValue(state.production_phase.production)||canonicalCreationValue(plan.document)!==canonicalCreationValue(state.document)||plan.work.revision!==state.document.revision||plan.work.id!==state.document.id||plan.work.digest!==currentDigest)throw new CreationSessionError("AUTHORIZATION_DENIED");
        projected={...projected,stage:state.session.current_stage,document_revision:state.document.revision,resource_versions:plan.document.resource_bindings};
      }
    }
    const grant=await this.admit(state,projected);
    if(grant.grant_digest!==operation.authorization.grant_digest||grant.allowance_owner_digest!==operation.authorization.allowance_owner_digest)throw new CreationSessionError("AUTHORIZATION_DENIED");
    await assertBudget(state,grant);
    return grant;
  }
  /** Late original responses may settle after cancellation; they never authorize another call. */
  async settleProviderCall(raw:z.infer<typeof creationProviderCallSettlementSchema>):Promise<CreationProviderCallV1>{
    const input=parse(creationProviderCallSettlementSchema,raw);
    for(let attempt=0;attempt<8;attempt++){
      const state=await this.state(input.task_session_id),op=this.operation(state,input.operation_id),call=op.provider_calls?.find(value=>value.id===input.call_id);
      if(!call||call.request_digest!==input.request_digest||input.result_ref&&input.result_ref.task_id!==call.provider_task_id)throw new CreationSessionError("OPERATION_ID_REUSED");
      if(call.status==="succeeded"){
        if(input.status!=="succeeded"||canonicalCreationValue(call.result_ref)!==canonicalCreationValue(input.result_ref))throw new CreationSessionError("OPERATION_ID_REUSED");
        if(input.actual_cost_microunits===undefined||input.actual_cost_microunits<=(call.actual_cost_microunits??0))return call;
      }
      // A retry's old failure proof remains immutable, but cannot describe its new outcome.
      if(call.status==="dispatched"&&call.result_ref&&!input.result_ref)delete call.result_ref;
      call.status=input.status;call.updated_at=this.clock.now().toISOString();
      if(input.result_ref)call.result_ref=input.result_ref;
      if(input.actual_cost_microunits!==undefined)call.actual_cost_microunits=Math.max(call.actual_cost_microunits??0,input.actual_cost_microunits);
      try{await this.commit(state,op);return call;}catch(error){if(!(error instanceof CreationSessionError)||error.code!=="REVISION_CONFLICT"||attempt===7)throw error;}
    }
    throw new CreationSessionError("REVISION_CONFLICT");
  }
  async prepare(raw: PrepareCreationOperationInput, beforeCommit?: () => Promise<void>): Promise<CreationOperationV1> {
    const input = parse(prepareCreationOperationInputSchema, raw);
    const state = await this.state(input.task_session_id);
    const existing = state.operations.find(op => op.id === input.operation_id);
    const {
      task_session_id: _id,
      expected_revision: _revision,
      operation_id: _operation,
      ...pinned
    } = input;
    if (existing) {
      if (existing.provider_id !== this.port.id || canonicalCreationValue(preparation(existing)) !== canonicalCreationValue(pinned)) throw new CreationSessionError("OPERATION_ID_REUSED");
      return existing;
    }
    this.revision(state, input.expected_revision);
    const grant = await this.admit(state, input);
    if(!state.parent_allowance){
      const first=state.operations[0]?.authorization??grant;
      state.parent_allowance=grant.parent_allowance??{schema_version:1,owner_id:first.allowance_owner_digest??grant.allowance_owner_digest??state.session.task_session_id,version:0,max_calls:first.max_calls,max_cost_microunits:first.max_cost_microunits,...(first.cost_policy?{cost_policy:first.cost_policy}:{})};
    }
    await assertBudget(state, grant, input);
    const root=await this.executionRoot?.(state,input);
    if(root){
      const previousId=state.production_phase?.proof.pipeline_operation_id??state.pipeline_stage_review?.operation_id,previous=state.operations.find(row=>row.id===previousId);
      const continued=root.kind==="explicit_failed_continue";
      const authorized=continued
        ? previous?.status==="failed"&&previous.outcome?.status==="failed"&&previous.outcome.error?.retryable===false&&
          grant.grant_digest===previous.authorization.grant_digest&&root.grant_digest===grant.grant_digest
        : !!grant.grant_digest&&grant.grant_digest===root.grant_digest&&previous?.authorization.grant_digest!==root.grant_digest;
      if(this.port.id!=="desktop_pipeline"||!["standard","asset-based","short-drama"].includes(input.capability)||
         !input.command_input_digest||input.admission_digest!==root.admission_digest||!authorized||
         previousId!==root.previous_operation_id||!previous||previous.provider_id!=="desktop_pipeline"||
         !["succeeded","failed"].includes(previous.status)||previous.outcome?.status!==previous.status||previous.cancel_requested_at||
         (state.production_phase?.proof.request_digest??state.pipeline_stage_review?.request_digest)!==previous.input_digest||
         state.production_phase&&state.production_phase.proof.original_document_revision!==previous.document_revision||
         state.operations.some(row=>row.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")||
          !continued&&["standard","asset-based","short-drama"].includes(row.capability)&&row.authorization.grant_digest===root.grant_digest)) {
        throw new CreationSessionError("AUTHORIZATION_DENIED");
      }
      beginCreationExecution(state,{document_revision:input.document_revision,pipeline_operation_id:input.operation_id});
    }
    const now = this.clock.now().toISOString();
    const op: CreationOperationV1 = {
      id: input.operation_id,
      ...pinned,
      provider_id: this.port.id,
      authorization: {
        ...(grant.preplan_analysis?{preplan_analysis:true as const}:{}),
        ...(grant.preplan_composition && input.capability === "creation.compose" ? {preplan_composition:true as const} : {}),
        ...(grant.parent_allowance?{parent_allowance:grant.parent_allowance}:{}),
        ...(grant.allowance_owner_digest?{allowance_owner_digest:grant.allowance_owner_digest}:{}),
        ...(grant.grant_digest ? {grant_digest:grant.grant_digest} : {}),
        input_revision: grant.input_revision,
        approved_plan_revision: grant.approved_plan_revision,
        max_calls: grant.max_calls,
        ...(grant.max_tool_calls!==undefined?{max_tool_calls:grant.max_tool_calls}:{}),
        ...(grant.max_no_progress_retries!==undefined?{max_no_progress_retries:grant.max_no_progress_retries}:{}),
        max_cost_microunits: grant.max_cost_microunits,
        ...(grant.cost_policy ? { cost_policy: grant.cost_policy } : {})
      },
      status: "prepared",
      created_at: now,
      updated_at: now
    };
    state.operations.push(op);
    if (beforeCommit) await beforeCommit();
    try {
      return await this.commit(state, op);
    } catch (error) {
      if (!(error instanceof CreationSessionError) || error.code !== "REVISION_CONFLICT") throw error;
      const current = await this.state(input.task_session_id);
      const winner = current.operations.find(value => value.id === input.operation_id);
      if (!winner) throw error;
      if (winner.provider_id !== this.port.id || canonicalCreationValue(preparation(winner)) !== canonicalCreationValue(pinned)) throw new CreationSessionError("OPERATION_ID_REUSED");
      return winner;
    }
  }
  /** Commits intent only. The caller cannot use this method to trigger submission. */
  async markDispatched(raw: CreationOperationCommand): Promise<CreationOperationV1> {
    const input = parse(creationOperationCommandSchema, raw);
    const state = await this.state(input.task_session_id);
    const op = this.operation(state, input.operation_id);
    if (op.status !== "prepared") return op;
    this.revision(state, input.expected_revision);
    const grant = await this.admit(state, preparation(op));
    if (grant.grant_digest !== op.authorization.grant_digest) throw new CreationSessionError("AUTHORIZATION_DENIED");
    await assertBudget(state, grant);
    op.status = "dispatched";
    op.dispatched_at = this.clock.now().toISOString();
    return this.commit(state, op);
  }
  /** Admission runs after internal authorization and immediately before the owning dispatch commit.
   * A denied, still-unsubmitted reservation is cancelled; dispatched work only reconciles. */
  async execute(raw: CreationOperationCommand, beforeDispatch?: () => Promise<void>): Promise<CreationOperationV1> {
    const input = parse(creationOperationCommandSchema, raw);
    const state = await this.state(input.task_session_id);
    const op = this.operation(state, input.operation_id);
    if (terminal(op.status)) return op;
    if (op.status !== "prepared") return this.reconcile(input);
    // Only the CAS winner reaches submit. A concurrent dispatch makes this CAS fail.
    this.revision(state, input.expected_revision);
    const grant = await this.admit(state, preparation(op));
    if (grant.grant_digest !== op.authorization.grant_digest) throw new CreationSessionError("AUTHORIZATION_DENIED");
    await assertBudget(state, grant);
    try { if (beforeDispatch) await beforeDispatch(); }
    catch (error) { await checkCreationCommitAdmission(this.admission); await this.releasePrepared(input); throw error; }
    op.status = "dispatched";
    op.dispatched_at = this.clock.now().toISOString();
    const dispatched = await this.commit(state, op);
    await checkCreationCommitAdmission(this.admission);
    let result: unknown;
    try {
      result = await this.port.submit({
        task_session_id: input.task_session_id,
        operation: dispatched
      });
    } catch (error) {
      result = observation(error);
    }
    await checkCreationCommitAdmission(this.admission);
    return this.persistObservation(input, result);
  }
  private async releasePrepared(input: CreationOperationCommand): Promise<void> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await this.state(input.task_session_id);
      const operation = this.operation(current, input.operation_id);
      // Another CAS winner may already own dispatch; never cancel its in-flight request here.
      if (operation.status !== "prepared") return;
      operation.status = "cancelled";
      operation.cancel_requested_at = this.clock.now().toISOString();
      try { await this.commit(current, operation); return; }
      catch (error) {
        if (!(error instanceof CreationSessionError) || error.code !== "REVISION_CONFLICT") throw error;
      }
    }
    throw new CreationSessionError("REVISION_CONFLICT");
  }
  async recordOutcome(raw: RecordCreationOperationOutcomeInput): Promise<CreationOperationV1> {
    const input = parse(recordCreationOperationOutcomeInputSchema, raw);
    const state = await this.state(input.task_session_id);
    const op = this.operation(state, input.operation_id);
    if (op.status === "succeeded" || op.status === "failed" || op.status === "cancelled" && finalCandidate(op.late_outcome)) return op;
    this.revision(state, input.expected_revision);
    if (!op.dispatched_at) throw new CreationSessionError("INVALID_STATE");
    const previous = canonicalCreationValue(op);
    const outcome = observation(input.outcome);
    if (op.provider_receipt) {
      outcome.provider_receipt = op.provider_receipt;
    } else if (outcome.provider_receipt) {
      op.provider_receipt = outcome.provider_receipt;
    }
    if (outcome.actual_cost_microunits !== undefined) op.observed_cost_microunits = Math.max(op.observed_cost_microunits ?? 0, outcome.actual_cost_microunits);
    if (op.status === "cancelled") {
      op.late_outcome = outcome;
    } else {
      op.status = outcome.status;
      op.outcome = outcome;
    }
    // Compare after receipt pinning and monotonic cost accounting. An equivalent
    // observation must not advance aggregate revisions or rewrite timestamps.
    if (canonicalCreationValue(op) === previous) return op;
    return this.commit(state, op);
  }
  /** Refresh CAS after external observation; retries writes, never external submission. */
  private async persistObservation(input: CreationOperationCommand, outcome: unknown): Promise<CreationOperationV1> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const state = await this.state(input.task_session_id);
      try {
        return await this.recordOutcome({
          ...input,
          expected_revision: state.revision,
          outcome
        });
      } catch (error) {
        if (!(error instanceof CreationSessionError) || error.code !== "REVISION_CONFLICT") throw error;
      }
    }
    throw new CreationSessionError("REVISION_CONFLICT");
  }
  private key(op: CreationOperationV1, taskSessionId: TaskSessionId): CreationOperationLookup | undefined {
    if (op.provider_receipt) return {
      provider_receipt: op.provider_receipt
    };
    if (this.port.supports_idempotency_lookup) return {
      task_session_id: taskSessionId,
      operation_id: op.id
    };
    return undefined;
  }
  async reconcile(raw: CreationOperationCommand): Promise<CreationOperationV1> {
    await checkCreationCommitAdmission(this.admission);
    const input = parse(creationOperationCommandSchema, raw);
    const state = await this.state(input.task_session_id);
    const op = this.operation(state, input.operation_id);
    if (op.status === "prepared" || op.status === "succeeded" || op.status === "failed" || !op.dispatched_at || finalCandidate(op.late_outcome)) return op;
    this.revision(state, input.expected_revision);
    const key = this.key(op, input.task_session_id);
    let result: unknown;
    try {
      result = key ? await this.port.lookup(key) : undefined;
    } catch (error) {
      result = observation(error);
    }
    await checkCreationCommitAdmission(this.admission);
    return this.persistObservation(input, result);
  }
  async cancel(raw: CreationOperationCommand): Promise<CreationOperationV1> {
    const input = parse(creationOperationCommandSchema, raw);
    const state = await this.state(input.task_session_id);
    const op = this.operation(state, input.operation_id);
    if (terminal(op.status)) return op;
    this.revision(state, input.expected_revision);
    op.status = "cancelled";
    op.cancel_requested_at = this.clock.now().toISOString();
    const cancelled = await this.commit(state, op);
    const key = this.key(cancelled, input.task_session_id);
    if (!cancelled.dispatched_at || !key || !this.port.cancel) return cancelled;
    let result: unknown;
    try {
      result = await this.port.cancel(key);
    } catch (error) {
      result = observation(error);
    }
    // Cancellation acknowledgement is the initial cancellation outcome, not a late result.
    const observed = observation(result);
    if (observed.status === "cancelled") {
      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await this.state(input.task_session_id);
        const entry = this.operation(current, input.operation_id);
        if (entry.provider_receipt) {
          observed.provider_receipt = entry.provider_receipt;
        } else if (observed.provider_receipt) {
          entry.provider_receipt = observed.provider_receipt;
        }
        if (entry.outcome?.status !== "cancelled") entry.outcome = observed;
        if (observed.actual_cost_microunits !== undefined) entry.observed_cost_microunits = Math.max(entry.observed_cost_microunits ?? 0, observed.actual_cost_microunits);
        try {
          return await this.commit(current, entry);
        } catch (error) {
          if (!(error instanceof CreationSessionError) || error.code !== "REVISION_CONFLICT") throw error;
        }
      }
      throw new CreationSessionError("REVISION_CONFLICT");
    }
    return this.persistObservation(input, observed);
  }
  async recover(input: CreationOperationCommand): Promise<CreationOperationV1> {
    return this.reconcile(input);
  }
}
