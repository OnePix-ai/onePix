import {taskOwnershipScope} from "@onepix/domain";
import { createHash } from "node:crypto";
import { canonicalCreationValue, checkCreationCommitAdmission, compileStylePrompt, CreationOperationService, CreationSessionError, standardInputSchema, type CreationStateV2 } from "@onepix/application";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { videoGenerationRequestSchema, type ProviderConfigSnapshot, type VideoGenerationRequest } from "@onepix/model-ports";
import { standardContextSchema } from "@onepix/pipelines";
import type { AcceptedVideoRecovery, UtilityProviderHost } from "../provider/host.js";
import type { DesktopCreationEntry } from "./creation-entry.js";
import { assertCreationAdmissionNotCancelled } from "./creation-cancellation.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const fail = (): never => { throw Error("creation_accepted_video_recovery_denied"); };
export interface AcceptedVideoCallInput { snapshot: ProviderConfigSnapshot; request: unknown; task_session_id: string; operation_id: string; }
export interface DramaAcceptedVideoRequestOwner {request(admission:CreationAdmissionV2,state:CreationStateV2,mode:"live"|"recovery",active:VideoGenerationRequest|undefined,signal:AbortSignal):Promise<VideoGenerationRequest>;}
export interface CreationProviderRecovery {
  acknowledgeResult?(input: { snapshot: ProviderConfigSnapshot; request: unknown; output: unknown }): Promise<void>;
  prepareCall(input: AcceptedVideoCallInput, signal: AbortSignal): Promise<AcceptedVideoRecovery>;
  resumeOwner(admission: CreationAdmissionV2, signal: AbortSignal): Promise<void>;
}

/** Reconstruct only the one direct Standard video shape whose accepted job can be unambiguously associated. */
export function reconstructAcceptedStandardVideoRequest(state: CreationStateV2, taskId: string): VideoGenerationRequest {
  const phase = state.production_phase, plan = phase?.production;
  if (!phase?.checkpoint || !plan || plan.effective.pipeline_id !== "standard" || plan.effective.task_id !== taskId || plan.effective.shots.length !== 1 ||
    plan.document.shots.length !== 1 || plan.document.continuity?.requirements?.length || plan.document.continuity?.visual_pins.length || plan.document.continuity?.voice_pins.length || plan.source_overrides.length) return fail();
  const context = standardContextSchema.parse(phase.checkpoint.context), input = standardInputSchema.parse(context.input), shot = plan.effective.shots[0]!;
  if (input.mode !== "generate" || input.n_scenes !== 1 || input.authoring?.visual_kind !== "video" ||
    context.storyboard?.frames.length !== 1 || !shot.visual_prompt) return fail();
  const authored = input.authoring.shots?.[0];
  if (input.authoring.shots && (input.authoring.shots.length !== 1 || !authored?.video_size ||
    authored.id !== shot.id || authored.visual_kind !== "video" || authored.source || authored.source_artifact || authored.source_work)) return fail();
  const size = authored?.video_size ?? plan.effective.output;
  const selection = authored?.selection ?? input.visual;
  if ("mode" in selection || selection.workflow_id) return fail();
  return videoGenerationRequestSchema.parse({ task_id: taskId, correlation_id: `correlation_${"0".repeat(24)}vi`,
    height: size.height, width: size.width, inputs: [], parameters: {},
    ...(input.authoring.output || authored?.duration_frames !== undefined || shot.source_in_frame ? {minimum_duration_seconds: ((shot.source_in_frame ?? 0) + shot.duration_frames) *
      plan.effective.output.fps.denominator / plan.effective.output.fps.numerator} : {}),
    prompt: compileStylePrompt(shot.visual_prompt, context.resolved_style_plan, shot.id),
    selection: { provider_id: selection.provider_id, profile_id: selection.profile_id, model_id: selection.model_id } });
}

/** No new generation, budget grant, or binding mutation is available through this owner. */
export function createCreationProviderRecovery(options: { entry: () => DesktopCreationEntry; providers: Pick<UtilityProviderHost, "prepareAcceptedVideoRecovery"> & Partial<Pick<UtilityProviderHost,"acknowledgeDirectMediaResult">>;drama?:DramaAcceptedVideoRequestOwner;series?:Pick<import("./creation-series-proof.js").NativeSeriesChildAuthority,"resolve"> }): CreationProviderRecovery {
  const native = async (signal: AbortSignal) => { signal.throwIfAborted(); await checkCreationCommitAdmission(options.entry().recoveryAdmission()); signal.throwIfAborted(); };
  const read = async (taskId: string, expectedSession: string, expectedOperation: string, signal: AbortSignal, activeRequest?: VideoGenerationRequest) => {
    await native(signal);
    const entry = options.entry(), admission = await entry.originalAdmission(taskId), run = await entry.dependencies.tasks.loadRun(taskId);
    const isDrama=admission!==undefined&&!("kind"in admission.request)&&admission.request.pipeline_id==="short-drama"&&options.drama!==undefined;
    if(!admission)return fail();
    const parent=admission.series_parent?await options.series?.resolve(admission,signal):undefined;
    if(admission.series_parent&&(!parent||parent.task_id!==admission.series_parent.task_id||parent.operation_id!==admission.series_parent.operation_id||parent.identity_digest!==admission.series_parent.identity_digest||parent.scope!==admission.scope||parent.project_id!==admission.project_id||!same(parent.provider_snapshot,admission.provider_snapshot)||parent.series_parent||"kind"in parent.request||parent.request.pipeline_id!=="series-production"||!same(await entry.originalAdmission(parent.task_id),parent)))return fail();
    const billingOwner=parent??admission;
    if(![[admission.task_session_id,admission.operation_id],[billingOwner.task_session_id,billingOwner.operation_id]].some(([session,operation])=>session===expectedSession&&operation===expectedOperation))return fail();
    expectedSession=admission.task_session_id;expectedOperation=admission.operation_id;
    if (!run || admission.task_id !== taskId ||
      !["direct","stage",...(isDrama?["series_child","approved_plan"]:[])].includes(admission.source.kind) || admission.batch_parent || admission.batch_budget_owner || "kind" in admission.request || !(["standard","asset-based"].includes(admission.request.pipeline_id)||isDrama) ||
      admission.identity_digest !== hash(creationAdmissionIdentity(admission)) || admission.input_digest !== hash(admission.request) || run.origin?.kind !== "creation" ||
      run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id || run.pipeline_id !== admission.request.pipeline_id || run.pipeline_version !== admission.request.pipeline_version) return fail();
    const [state, metadata, workspace, initial, taskMetadata, snapshot, head] = await Promise.all([
      entry.sessions.get(expectedSession), entry.dependencies.metadata.get(expectedSession), entry.dependencies.workspaces.load(taskId),
      entry.sessions.store.getDocument(expectedSession, admission.document.revision), entry.dependencies.tasks.loadMetadata(taskId),
      entry.dependencies.savedSnapshots?.loadForTask(taskId), entry.journal.readHead(expectedSession),
    ]);
    const operation = state?.operations.find(value => value.id === expectedOperation);
    const stopped = run.status === "failed" || run.status === "interrupted";
    if (!state || !metadata || !workspace || !same(initial, admission.document) || !operation?.dispatched_at || operation.cancel_requested_at ||
      operation.provider_id !== "desktop_pipeline" || operation.input_digest !== admission.input_digest || !same(operation.authorization, creationAdmissionAuthorization(admission)) ||
      state.session.scope !== admission.scope || state.session.project_id !== admission.project_id || state.session.phase !== "working" || state.session.pending_review ||
      metadata.output_policy !== workspace.output_policy || metadata.project_id !== workspace.project_id || taskOwnershipScope(workspace).kind !== admission.scope || workspace.project_id !== admission.project_id ||
      !taskMetadata || taskMetadata.created_at !== run.created_at || !same(taskMetadata.input, admission.request.input) || !snapshot || !admission.provider_snapshot ||
      snapshot.snapshot_id !== admission.provider_snapshot.id || hash(snapshot) !== admission.provider_snapshot.digest ||
      stopped && !isDrama && (metadata.kind !== "manual" || admission.source.kind !== "direct" || admission.request.pipeline_id !== "standard" || head?.continuation ||
        state.session.execution_policy.mode !== "direct" || state.session.execution_policy.submitted_input_revision !== operation.document_revision)) return fail();
    await assertCreationAdmissionNotCancelled(admission, entry.journal);
    const cancellation = `control_${hash(`cancel_${hash(taskId).slice(0, 40)}`)}`;
    await entry.journal.visit(expectedSession, event => { if (event.event_id === cancellation && event.payload.type === "control.notice") fail(); });
    const mode = stopped ? "recovery" : "live";
    if (stopped ? !["failed", "unknown", "running", "dispatched"].includes(operation.status) : run.status !== "running" || !["running", "dispatched"].includes(operation.status)) return fail();
    if (!entry.dependencies.productionPhase) return fail();
    const plan = await entry.dependencies.productionPhase.verify(admission, state, mode, signal);
    if (!same(plan, state.production_phase?.production)||plan.effective.pipeline_id!==admission.request.pipeline_id) return fail();
    let request = isDrama?videoGenerationRequestSchema.parse(await options.drama!.request(admission,state,mode,activeRequest,signal)):stopped ? reconstructAcceptedStandardVideoRequest(state, taskId) : activeRequest;
    if(!request||request.task_id!==taskId)return fail();
    const billingState=parent?await entry.sessions.get(parent.task_session_id):state,billingOperation=billingState?.operations.find(value=>value.id===billingOwner.operation_id),billingRun=parent?await entry.dependencies.tasks.loadRun(parent.task_id):run;
    if(!billingState||!billingOperation?.dispatched_at||billingOperation.cancel_requested_at||parent&&!["running","dispatched"].includes(billingOperation.status)||!same(billingOperation.authorization,creationAdmissionAuthorization(billingOwner))||billingState.session.phase!=="working"||billingState.session.pending_review||!billingRun||parent&&billingRun.status!=="running"||billingRun.origin?.kind!=="creation"||billingRun.origin.operation_id!==billingOwner.operation_id||billingRun.origin.task_session_id!==billingOwner.task_session_id||billingState.document.id!==billingOwner.document.id||parent&&billingState.parent_allowance?.owner_id!==creationAdmissionAuthorization(billingOwner).parent_allowance.owner_id)return fail();
    if(parent){await assertCreationAdmissionNotCancelled(parent,entry.journal);const initialRoot=await entry.sessions.store.getDocument(parent.task_session_id,parent.document.revision);if(!same(initialRoot,parent.document)||!same(billingState.document,parent.document)||billingRun.pipeline_id!=="series-production")return fail();}
    const calls = billingState.operations.flatMap(value => value.provider_calls ?? []).filter(call => call.provider_task_id === taskId && call.capability === "video");
    const callId = `provider_${hash({ task_id: taskId, capability: "video", correlation_id: request.correlation_id }).slice(0, 48)}`;
    let pending = calls;
    if (isDrama) {
      pending = calls.filter(call => call.status !== "succeeded" && call.status !== "failed");
    } else if (!stopped && activeRequest && admission.request.pipeline_id === "standard" && calls.length > 1) {
      // A live Standard stage supplies the exact request for the current shot.
      // Only settled earlier shots owned by this dispatch may precede it.
      const snapshotDigest = hash(snapshot);
      if (!calls.slice(0, -1).every(prior => billingOperation.provider_calls?.includes(prior) &&
          prior.id !== callId && prior.status === "succeeded" && prior.result_ref?.task_id === taskId &&
          prior.provider_snapshot_digest === snapshotDigest)) return fail();
      pending = calls.slice(-1);
    }
    const call = pending[0];
    if (stopped && !isDrama && request.minimum_duration_seconds !== undefined && call?.request_digest !== hash(request)) {
      // Older accepted Standard jobs predate the duration hint. Only recover the exact persisted request.
      const {minimum_duration_seconds: _duration, ...prior} = request;
      if (call?.request_digest === hash(prior)) request = prior;
    }
    if (pending.length !== 1 || !call || !billingOperation.provider_calls?.some(value => same(value, call)) || call.id !== callId || call.status !== "unknown" ||
      call.request_digest !== hash(request) || call.provider_snapshot_digest !== hash(snapshot) ||
      billingState.operations.flatMap(value => value.provider_calls ?? []).some(value => value.provider_task_id === taskId && value.id !== callId && value.status !== "succeeded" && (!isDrama || value.status !== "failed"))) return fail();
    await native(signal);
    return { entry, admission, run, state, operation, snapshot, request, call, plan, mode, head, metadata, workspace,billingOwner,billingState,billingOperation,billingRun };
  };
  const callInput = (owner: Awaited<ReturnType<typeof read>>) => {
    const { id: call_id, status: _status, created_at: _created, updated_at: _updated, result_ref: _result, actual_cost_microunits: _cost, ...identity } = owner.call;
    return { task_session_id: owner.billingOwner.task_session_id, operation_id: owner.billingOwner.operation_id, call_id, ...identity };
  };
  const prepareCall = async (input: AcceptedVideoCallInput, signal: AbortSignal) => {
    const request = videoGenerationRequestSchema.parse(input.request), owner = await read(request.task_id, input.task_session_id, input.operation_id, signal, request);
    if (!same(request, owner.request) || !same(input.snapshot, owner.snapshot)) return fail();
    const prepared = await options.providers.prepareAcceptedVideoRecovery({ snapshot: owner.snapshot, request: owner.request, scope: owner.run.provider_invocation_scope ?? "direct" }, signal);
    try {
      await native(signal);
      if (!same(await owner.entry.sessions.get(owner.admission.task_session_id), owner.state) || !same(await owner.entry.dependencies.tasks.loadRun(request.task_id), owner.run) || !same(await owner.entry.sessions.get(owner.billingOwner.task_session_id),owner.billingState)) return fail();
      return prepared;
    } catch (error) { prepared.close(); throw error; }
  };
  return { prepareCall, acknowledgeResult: input => options.providers.acknowledgeDirectMediaResult?.(input) ?? Promise.resolve(), async resumeOwner(admission, signal) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const owner = await read(admission.task_id, admission.task_session_id, admission.operation_id, signal);
      if (!same(owner.admission, admission) || owner.mode !== "recovery") return fail();
      const reopen = owner.operation.status === "failed" || owner.operation.status === "unknown";
      const service = new CreationOperationService({ admission: owner.entry.recoveryAdmission(), store: owner.entry.sessions.store, clock: owner.entry.dependencies.clock,
        port: { id: "desktop_pipeline", supports_idempotency_lookup: false, submit: async () => fail(), lookup: async () => ({ status: "unknown" }) },
        authorization: { resolve: async () => ({ scope: admission.scope, ...(admission.project_id ? { project_id: admission.project_id } : {}), capabilities: [owner.billingOperation.capability], ...creationAdmissionAuthorization(owner.billingOwner) }) },
        verifyProviderPhase: async (state) => owner.entry.dependencies.productionPhase!.verify(admission, state, "recovery", signal) });
      try {
        const verify = async () => {
          const prepared = await prepareCall({ snapshot: owner.snapshot, request: owner.request, task_session_id: owner.billingOwner.task_session_id, operation_id: owner.billingOwner.operation_id }, signal);
          prepared.close(); await native(signal);
        };
        if(owner.billingOwner.task_id!==admission.task_id){
          await service.authorizeProviderCallRecovery(callInput(owner),verify);
          if(reopen){const childService=new CreationOperationService({admission:owner.entry.recoveryAdmission(),store:owner.entry.sessions.store,clock:owner.entry.dependencies.clock,port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>fail(),lookup:async()=>({status:"unknown"})},authorization:{resolve:async()=>({scope:admission.scope,...(admission.project_id?{project_id:admission.project_id}:{}),capabilities:[owner.operation.capability],...creationAdmissionAuthorization(admission)})},verifyProviderPhase:state=>owner.entry.dependencies.productionPhase!.verify(admission,state,"recovery",signal)});await childService.beginNativePipelineRecovery({task_session_id:admission.task_session_id,operation_id:admission.operation_id,provider_task_id:admission.task_id},verify);}
        }else if (reopen) await service.beginAcceptedProviderRecovery(callInput(owner), verify);
        else await service.authorizeProviderCallRecovery(callInput(owner), verify);
        await native(signal);
        const [state,run,currentAdmission,metadata,workspace,snapshot,head]=await Promise.all([owner.entry.sessions.get(admission.task_session_id),owner.entry.dependencies.tasks.loadRun(admission.task_id),owner.entry.originalAdmission(admission.task_id),owner.entry.dependencies.metadata.get(admission.task_session_id),owner.entry.dependencies.workspaces.load(admission.task_id),owner.entry.dependencies.savedSnapshots?.loadForTask(admission.task_id),owner.entry.journal.readHead(admission.task_session_id)]);
        const current=state?.operations.find(value=>value.id===admission.operation_id);
        if(!state||state.revision!==owner.state.revision+(reopen?1:0)||!current||current.status!==(reopen?"running":owner.operation.status)||current.status==="running"&&current.outcome?.status!=="running"||current.cancel_requested_at||!same(current.provider_calls,owner.operation.provider_calls)||!same(state.document,owner.state.document)||!same(state.parent_allowance,owner.state.parent_allowance)||!same(run,owner.run)||!same(currentAdmission,admission)||!same(metadata,owner.metadata)||!same(workspace,owner.workspace)||!same(snapshot,owner.snapshot)||!same(head,owner.head))return fail();
        if(owner.billingOwner.task_id!==admission.task_id&&!same(await owner.entry.sessions.get(owner.billingOwner.task_session_id),owner.billingState))return fail();
        await assertCreationAdmissionNotCancelled(admission,owner.entry.journal);
        const retained=await options.providers.prepareAcceptedVideoRecovery({snapshot:owner.snapshot,request:owner.request,scope:owner.run.provider_invocation_scope??"direct"},signal);retained.close();
        await native(signal);return;
      } catch (error) {
        if (!(error instanceof CreationSessionError) || error.code !== "REVISION_CONFLICT" || attempt === 7) throw error;
      }
    }
  } };
}
