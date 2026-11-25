import {beginCreationExecution} from "./execution-lifecycle.js";
import {creationApplicableStages,lockedNarrationShotIds} from "@onepix/domain";
import type { ProductionPlan } from "./production-plan.js";
import type { CreationOperationV1 } from "./contracts.js";
import { z } from "zod";
import {
  applyCreationEdit,
  CreationEditError,
  creationAudioLockConflicts,
  creationVisualLockConflicts,
  canAdvanceCreationStage,
  creationDocumentSchema,
  resourceRefSchema,
  styleComponentSelection,
  styleFontOverrides,
  taskSessionIdSchema,
  type CreationDocumentV2,
  type AssetPreparationPlanV1,
  type AssetSourceBindingV1,
  type TaskSessionId,
} from "@onepix/domain";
import {
  canonicalCreationValue, expandCreationAllowanceSchema,
  checkCreationCommitAdmission,
  type CreationCommitAdmission,
  CreationSessionError,
  creationStateSchema,
  createCreationSessionInputSchema,
  creationEditInputSchema,
  reviseCreationDocumentInputSchema,
  submitCreationReviewInputSchema,
  confirmCreationReviewInputSchema,
  setCreationPolicyInputSchema,
  creationHistoryInputSchema,
  beginDirectGenerationInputSchema,
  type CreationStateV2,
  type CreationSessionStore,
  type CreationMutationReceiptV2,
  type CreateCreationSessionInput,
  type CreationEditInput,
  type ReviseCreationDocumentInput,
  type SubmitCreationReviewInput,
  type ConfirmCreationReviewInput,
  type SetCreationPolicyInput,
  type CreationHistoryInput,
  type BeginDirectGenerationInput,
} from "./contracts.js";
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new CreationSessionError("INVALID_STATE");
  }
  return result.data;
}
function assertIdle(state: CreationStateV2): void {
  if (state.operations.some(o => ["prepared", "dispatched", "running", "unknown"].includes(o.status))) {
    throw new CreationSessionError("ACTIVE_OPERATION");
  }
}
function advance(state: CreationStateV2): void {
  const stages = creationApplicableStages(state.document.work_kind);
  state.session.phase = state.session.current_stage === "final" ? "completed" : "working";
  state.session.current_stage = stages[Math.min(stages.indexOf(state.session.current_stage) + 1, stages.length - 1)]!;
  delete state.session.pending_review;
}
function replaceDocument(state: CreationStateV2, document: CreationDocumentV2): void {
  if (document.revision === state.document.revision) {
    return;
  }
  state.undo_stack.push(state.document.revision);
  state.redo_stack = [];
  state.document = document;
  delete state.pipeline_stage_review;
  delete state.pending_continuity_analysis;
  state.session.phase = "working";
  delete state.session.pending_review;
}
const unpreparedAssetSourceConditioning=Symbol("unprepared_asset_source_conditioning");
type PreparationAsset=AssetPreparationPlanV1["assets"][number];
function conditionsOriginalSource(previous:PreparationAsset,next:PreparationAsset,source:AssetSourceBindingV1):boolean{
  if(source.subject.kind!=="single"||source.normalized_source||source.transformation_receipt||source.image.exif_orientation!==1||next.sources.length||next.definition.source_binding_ids.length||previous.recipe.required_views.some(angle=>!next.recipe.required_views.includes(angle)))return false;
  const nodes=new Map(next.nodes.map(node=>[node.id,node])),checked=new Map<string,boolean>(),visiting=new Set<string>();
  const conditioned=(id:string):boolean=>{
    if(checked.has(id))return checked.get(id)!;
    if(visiting.has(id))return false;
    visiting.add(id);const node=nodes.get(id);
    const result=!!node&&node.kind==="generate"&&(node.reference_artifact?canonicalCreationValue(node.reference_artifact)===canonicalCreationValue(source.source):node.depends_on.length>0&&node.depends_on.every(conditioned));
    visiting.delete(id);checked.set(id,result);return result;
  };
  return next.nodes.every(node=>conditioned(node.id))&&next.recipe.required_views.every(angle=>next.nodes.some(node=>node.angle===angle&&conditioned(node.id)));
}
export function assertCreationProposal(before: CreationDocumentV2, after: CreationDocumentV2, draftProof?:typeof unpreparedAssetSourceConditioning): void {
  if (after.work_kind!==before.work_kind || after.id !== before.id || after.revision !== before.revision + 1) {
    throw new CreationSessionError("INVALID_STATE");
  }
  if(before.work_kind==="series"&&after.work_kind==="series"&&before.series.delivery&&canonicalCreationValue(before.series.delivery)!==canonicalCreationValue(after.series.delivery??null))throw new CreationSessionError("INVALID_STATE");
  if(before.work_kind==="video"&&after.work_kind==="video"&&before.production?.screenplay&&canonicalCreationValue(before.production.screenplay)!==canonicalCreationValue(after.production?.screenplay??null))throw new CreationSessionError("INVALID_STATE");
  for (const artifact of before.artifacts) {
    if (!after.artifacts.some(a => a.id === artifact.id && a.revision === artifact.revision && canonicalCreationValue(a) === canonicalCreationValue(artifact))) {
      throw new CreationSessionError("INVALID_STATE");
    }
  }
  if(before.work_kind!=="video"||after.work_kind!=="video"){
    if(before.work_kind==="asset_preparation"&&after.work_kind==="asset_preparation")for(const previous of before.preparation?.assets??[]){
      const next=after.preparation?.assets.find(asset=>asset.definition.asset_id===previous.definition.asset_id);
      for(const source of previous.sources)if(!next?.sources.some(candidate=>candidate.id===source.id&&canonicalCreationValue(candidate)===canonicalCreationValue(source))&&!(draftProof===unpreparedAssetSourceConditioning&&!before.packages.length&&!after.packages.length&&next&&conditionsOriginalSource(previous,next,source)))throw new CreationSessionError("INVALID_STATE",[previous.definition.asset_id,source.id],"locked_asset_source");
      for(const invariant of previous.definition.invariants.filter(item=>item.locked))if(!next||!next.definition.invariants.some(item=>item.id===invariant.id&&item.value===invariant.value&&item.kind===invariant.kind&&item.locked))throw new CreationSessionError("INVALID_STATE",[previous.definition.asset_id,invariant.id],"locked_asset_invariant");
    }
    return;
  }
  for(const requirement of before.continuity?.requirements??[]){
    const next=after.continuity?.requirements?.find(value=>value.id===requirement.id);
    const realized=requirement.visual_inputs.filter(input=>{
      const pin=before.continuity?.visual_pins.find(value=>value.id===input.pin_id),artifact=pin&&before.artifacts.find(value=>value.id===pin.artifact.id&&value.revision===pin.artifact.revision);
      return artifact?.kind==="image"&&!artifact.placeholder&&requirement.shot_ids.some(id=>before.shots.find(shot=>shot.id===id)?.continuity?.visuals.some(value=>value.pin_id===input.pin_id&&value.role===input.role));
    });
    const nativeRealized=Boolean(requirement.preparation&&before.production?.snapshot),scoped=realized.length>0||nativeRealized||requirement.kind==="style"&&Boolean(before.style_selection);
    // Invariant prose is authoring intent, like shot.intent. Exact realized scope and inputs remain pins.
    if(!next||next.kind!==requirement.kind)throw new CreationSessionError("INVALID_STATE",[requirement.id]);
    if(scoped&&canonicalCreationValue([...requirement.shot_ids].sort())!==canonicalCreationValue([...next.shot_ids].sort()))throw new CreationSessionError("INVALID_STATE",[requirement.id],"locked_continuity_scope");
    if(nativeRealized&&canonicalCreationValue(requirement.preparation)!==canonicalCreationValue(next.preparation??null)||realized.some(input=>!next.visual_inputs.some(value=>canonicalCreationValue(value)===canonicalCreationValue(input))))throw new CreationSessionError("INVALID_STATE",[requirement.id]);
    if(requirement.kind==="style"&&before.style_selection){
      const previousPins=styleComponentSelection(before.style_selection);
      const currentPins=styleComponentSelection(after.style_selection);
      if(canonicalCreationValue(previousPins)!==canonicalCreationValue(currentPins))throw new CreationSessionError("INVALID_STATE",[requirement.id]);
    }
    for(const shotId of scoped?requirement.shot_ids:[]){
      const previous=before.shots.find(shot=>shot.id===shotId),current=after.shots.find(shot=>shot.id===shotId);
      if(previous&&!current)throw new CreationSessionError("INVALID_STATE",[requirement.id,shotId],"locked_continuity_scope");
      for(const input of realized)if(previous?.continuity?.visuals.some(value=>value.pin_id===input.pin_id&&value.role===input.role)&&!current?.continuity?.visuals.some(value=>value.pin_id===input.pin_id&&value.role===input.role))throw new CreationSessionError("INVALID_STATE",[requirement.id,shotId,input.pin_id]);
    }
  }
  const pinValue=({locked:_locked,...value}:{locked:boolean;[key:string]:unknown})=>value;
  for(const kind of ["visual_pins","voice_pins"] as const)for(const pin of before.continuity?.[kind]??[]){
    if(!pin.locked)continue;
    const next=after.continuity?.[kind].find(value=>value.id===pin.id);
    if(!next||!next.locked||canonicalCreationValue(pinValue(pin))!==canonicalCreationValue(pinValue(next)))throw new CreationSessionError("INVALID_STATE",[pin.id]);
    for(const shot of before.shots){
      const current=after.shots.find(value=>value.id===shot.id);
      if(kind==="visual_pins"){
        const refs=shot.continuity?.visuals.filter(value=>value.pin_id===pin.id)??[],actual=current?.continuity?.visuals.filter(value=>value.pin_id===pin.id)??[];
        if(refs.length&&canonicalCreationValue(refs)!==canonicalCreationValue(actual))throw new CreationSessionError("INVALID_STATE",[pin.id,shot.id]);
      }else if(shot.continuity?.voice_pin_id===pin.id&&current?.continuity?.voice_pin_id!==pin.id)throw new CreationSessionError("INVALID_STATE",[pin.id,shot.id]);
    }
  }
  for(const id of lockedNarrationShotIds(before))if(canonicalCreationValue(before.shots.find(shot=>shot.id===id)?.narration)!==canonicalCreationValue(after.shots.find(shot=>shot.id===id)?.narration))throw new CreationSessionError("INVALID_STATE",[id,"locked narration"]);
  const compositionConflicts = [...creationAudioLockConflicts(before, after), ...creationVisualLockConflicts(before, after)];
  if (compositionConflicts.length) throw new CreationSessionError("INVALID_STATE", compositionConflicts);
  if (before.audio_tracks.some(track => track.locked)) {
    const previousFps = before.brief.output.fps;
    const nextFps = after.brief.output.fps;
    // Track times use the work's frame clock, so changing it also changes locked sound.
    if (BigInt(previousFps.numerator) * BigInt(nextFps.denominator) !==
        BigInt(nextFps.numerator) * BigInt(previousFps.denominator)) {
      throw new CreationSessionError("INVALID_STATE");
    }
    for (const track of before.audio_tracks.filter(track => track.locked)) {
      const next = after.audio_tracks.find(value => value.id === track.id);
      if (canonicalCreationValue(track) !== canonicalCreationValue(next)) {
        throw new CreationSessionError("INVALID_STATE");
      }
    }
    const positions = new Map(before.audio_tracks.map((track, index) => [track.id, index]));
    let previousPosition = -1;
    for (const track of after.audio_tracks) {
      const position = positions.get(track.id);
      if (position === undefined) continue;
      if (position < previousPosition) throw new CreationSessionError("INVALID_STATE");
      previousPosition = position;
    }
  }
  for (const shot of before.shots) {
    const next = after.shots.find(s => s.id === shot.id);
    if (Object.values(shot.locked).some(Boolean) && !next) {
      throw new CreationSessionError("INVALID_STATE", [shot.id], "locked_shot_identity");
    }
    if (!next) {
      continue;
    }
    if (shot.locked.visual && shot.candidates.some(ref => !next.candidates.some(candidate => candidate.id === ref.id && candidate.revision === ref.revision))) {
      throw new CreationSessionError("INVALID_STATE", [shot.id], "locked_shot_visual");
    }
    for (const field of ["visual", "duration", "caption"] as const) {
      const key = field === "visual" ? "selected_visual" : field === "duration" ? "duration_frames" : "caption";
      if (shot.locked[field] && (!next.locked[field] || canonicalCreationValue(shot[key]) !== canonicalCreationValue(next[key]))) {
        throw new CreationSessionError("INVALID_STATE", [shot.id], `locked_shot_${field}`);
      }
    }
  }
}
export class CreationSessionService {
  readonly store: CreationSessionStore;
  readonly clock: {
    now(): Date;
  };
  constructor(dependencies: {
    store: CreationSessionStore;
    clock: {
      now(): Date;
    };
  }) {
    this.store = dependencies.store;
    this.clock = dependencies.clock;
  }
  async create(raw: CreateCreationSessionInput, admission?: CreationCommitAdmission): Promise<CreationStateV2> {
    const input = parse(createCreationSessionInputSchema, raw);
    if (input.document.revision !== 0) {
      throw new CreationSessionError("INVALID_STATE");
    }
    if(input.initial_work_kinds&&(input.document.work_kind!=="video"||input.document.shots.length||input.document.artifacts.length||input.document.audio_tracks.length||input.document.timeline.clips.length))throw new CreationSessionError("INVALID_STATE");
    const now = this.clock.now().toISOString();
    const state = parse(creationStateSchema, {
      schema_version: 2,
      revision: 0,
      document: input.document,
      ...(input.initial_work_kinds?{initial_work_kinds:input.initial_work_kinds}:{}),
      session: {
        task_session_id: input.task_session_id,
        scope: input.scope,
        ...(input.project_id === undefined ? {} : {
          project_id: input.project_id
        }),
        execution_policy: input.execution_policy,
        current_stage: "brief",
        phase: "working",
        confirmations: [],
        resource_catalog_revision: input.resource_catalog_revision,
        created_at: now,
        updated_at: now
      },
      undo_stack: [],
      redo_stack: [],
      receipts: [],
      operations: []
    });
    await checkCreationCommitAdmission(admission);
    if (!await this.store.save(state, null, admission)) {
      throw new CreationSessionError("REVISION_CONFLICT");
    }
    return state;
  }
  /** Host-only typed budget control; never exposed through the creator tool registry. */
  async expandAllowance(raw:z.infer<typeof expandCreationAllowanceSchema>,beforeCommit?:()=>Promise<void>):Promise<CreationStateV2>{
    const input=parse(expandCreationAllowanceSchema,raw),state=await this.get(input.task_session_id);
    if(!state||!state.parent_allowance)throw new CreationSessionError("NOT_FOUND");
    const request_digest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(input))))).map(byte=>byte.toString(16).padStart(2,"0")).join("");
    const previous=state.allowance_changes?.find(change=>change.operation_id===input.operation_id);
    if(previous){if(previous.request_digest!==request_digest)throw new CreationSessionError("OPERATION_ID_REUSED");return state;}
    if(state.operations.some(operation=>operation.id===input.operation_id)||state.receipts.some(receipt=>receipt.operation_id===input.operation_id))throw new CreationSessionError("OPERATION_ID_REUSED");
    const before=state.parent_allowance;
    if(state.revision!==input.expected_revision||before.version!==input.expected_allowance_version)throw new CreationSessionError("REVISION_CONFLICT");
    const oldTools=before.max_tool_calls??null,newTools=input.max_tool_calls===undefined?oldTools:input.max_tool_calls;
    if(newTools!==null&&(oldTools===null||newTools<oldTools))throw new CreationSessionError("AUTHORIZATION_DENIED");
    const oldCost=before.cost_policy??{kind:"bounded" as const,max_cost_microunits:before.max_cost_microunits};
    if(input.max_calls!==null&&(before.max_calls===null||input.max_calls<before.max_calls)||oldCost.kind==="unknown_allowed"&&input.cost_policy.kind!=="unknown_allowed"||oldCost.kind==="bounded"&&input.cost_policy.kind==="bounded"&&input.cost_policy.max_cost_microunits<oldCost.max_cost_microunits||input.max_calls===before.max_calls&&newTools===oldTools&&canonicalCreationValue(oldCost)===canonicalCreationValue(input.cost_policy))throw new CreationSessionError("AUTHORIZATION_DENIED");
    const after={...before,version:before.version+1,max_calls:input.max_calls,...(input.max_tool_calls!==undefined?{max_tool_calls:newTools}:{}),cost_policy:input.cost_policy,max_cost_microunits:input.cost_policy.kind==="bounded"?input.cost_policy.max_cost_microunits:before.max_cost_microunits};
    state.parent_allowance=after;state.allowance_changes=[...(state.allowance_changes??[]),{schema_version:1,operation_id:input.operation_id,request:input,request_digest,at:this.clock.now().toISOString(),before,after}];
    state.revision++;state.session.updated_at=this.clock.now().toISOString();const next=parse(creationStateSchema,state);
    await beforeCommit?.();if(!await this.store.save(next,input.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");return next;
  }
  get(id: TaskSessionId): Promise<CreationStateV2 | undefined> {
    return this.store.get(parse(taskSessionIdSchema, id));
  }
  private async mutate<T extends CreationHistoryInput>(kind: string, input: T, change: (state: CreationStateV2) => void | Promise<void>, beforeCommit?: () => Promise<void>, admission?: CreationCommitAdmission): Promise<CreationMutationReceiptV2> {
    const { expected_revision: _expected, ...payload } = input;
    const identity = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalCreationValue({
      kind,
      ...payload
    }))))).map(byte => byte.toString(16).padStart(2, "0")).join("");
    const state = await this.get(input.task_session_id);
    if (!state) {
      throw new CreationSessionError("NOT_FOUND");
    }
    const previous = state.receipts.find(r => r.operation_id === input.operation_id);
    if (previous) {
      if (previous.command_identity !== identity) {
        throw new CreationSessionError("OPERATION_ID_REUSED");
      }
      return previous;
    }
    if (state.operations.some(o => o.id === input.operation_id)) {
      throw new CreationSessionError("OPERATION_ID_REUSED");
    }
    if (state.revision !== input.expected_revision) {
      throw new CreationSessionError("REVISION_CONFLICT");
    }
    const phase=state.production_phase;
    const confirmingOriginalPhase=kind==="confirm_review"&&phase&&state.session.pending_review?.id===phase.review.id&&state.document.revision===phase.review.document_revision&&state.operations.filter(operation=>["prepared","dispatched","running","unknown"].includes(operation.status)).every(operation=>operation.id===phase.proof.pipeline_operation_id&&["dispatched","running"].includes(operation.status)&&!operation.cancel_requested_at);
    const stageProof=state.pipeline_stage_review,stageOperation=stageProof&&state.operations.find(row=>row.id===stageProof.operation_id),confirmingProducerStage=kind==="confirm_review"&&stageProof&&state.session.pending_review?.id===stageProof.phase_id&&state.session.pending_review.stage===stageProof.stage&&state.document.id===stageProof.work.id&&state.document.revision===stageProof.work.revision&&stageOperation?.capability===stageProof.pipeline_id&&stageOperation.input_digest===stageProof.request_digest&&["dispatched","running"].includes(stageOperation.status)&&!stageOperation.cancel_requested_at&&state.operations.filter(row=>["prepared","dispatched","running","unknown"].includes(row.status)).every(row=>row.id===stageOperation.id);
    if(!confirmingOriginalPhase&&!confirmingProducerStage)assertIdle(state);
    await change(state);
    state.revision++;
    state.session.updated_at = this.clock.now().toISOString();
    const receipt: CreationMutationReceiptV2 = {
      schema_version: 2,
      operation_id: input.operation_id,
      command_identity: identity,
      revision: state.revision,
      document_revision: state.document.revision,
      current_stage: state.session.current_stage,
      phase: state.session.phase,
      ...(state.session.pending_review ? {
        pending_review: state.session.pending_review
      } : {})
    };
    state.receipts.push(receipt);
    const next = parse(creationStateSchema, state);
    // This is the owning commit admission boundary; no awaited preparation follows it.
    if (beforeCommit) await beforeCommit();
    await checkCreationCommitAdmission(admission);
    if (!await this.store.save(next, input.expected_revision, admission)) {
      const winner = (await this.get(input.task_session_id))?.receipts.find(r => r.operation_id === input.operation_id);
      if (winner) {
        if (winner.command_identity !== identity) {
          throw new CreationSessionError("OPERATION_ID_REUSED");
        }
        return winner;
      }
      throw new CreationSessionError("REVISION_CONFLICT");
    }
    return receipt;
  }
  async edit(raw: CreationEditInput) {
    const input = parse(creationEditInputSchema, raw);
    return this.mutate("edit", input, state => {
      if (input.edit.expected_revision !== state.document.revision) {
        throw new CreationSessionError("REVISION_CONFLICT");
      }
      try {
        replaceDocument(state, applyCreationEdit(state.document, input.edit));
      }
      catch (error) {
        if (error instanceof CreationSessionError) {
          throw error;
        }
        throw new CreationSessionError("INVALID_STATE", error instanceof CreationEditError ? error.affected_ids : []);
      }
    });
  }
  private async assetSourcesStillUnprepared(state:CreationStateV2):Promise<boolean>{
    if(state.operations.length)return false;
    const revisions=new Set([0,...state.undo_stack,...state.redo_stack,...state.receipts.map(receipt=>receipt.document_revision)]);
    try{for(const revision of revisions){
      const document=await this.store.getDocument(state.session.task_session_id,revision);
      if(!document||document.id!==state.document.id||document.work_kind==="asset_preparation"&&document.packages.length)return false;
    }}catch{return false;}
    return true;
  }
  async reviseDocument(raw: ReviseCreationDocumentInput, beforeCommit?: () => Promise<void>, admission?: CreationCommitAdmission) {
    const input = parse(reviseCreationDocumentInputSchema, raw);
    return this.mutate("revise_document", input, async state => {
      const before=state.document,declaring=before.work_kind!==input.document.work_kind;
      if(declaring){
        if(!state.initial_work_kinds?.includes(input.document.work_kind)||before.work_kind!=="video"||before.shots.length||before.artifacts.length||before.audio_tracks.length||before.timeline.clips.length||state.operations.length||state.production_phase||state.pipeline_stage_review||input.document.id!==before.id||input.document.revision!==before.revision+1||canonicalCreationValue(input.document.resource_bindings)!==canonicalCreationValue(before.resource_bindings)||canonicalCreationValue(input.document.style_selection??null)!==canonicalCreationValue(before.style_selection??null))throw new CreationSessionError("INVALID_STATE");
      }else{
        const next=input.document;
        const conditioning=before.work_kind==="asset_preparation"&&next.work_kind==="asset_preparation"&&!before.packages.length&&!next.packages.length&&before.preparation?.assets.some(previous=>{
          const asset=next.preparation?.assets.find(asset=>asset.definition.asset_id===previous.definition.asset_id);
          return asset&&previous.sources.some(source=>!asset.sources.some(candidate=>canonicalCreationValue(candidate)===canonicalCreationValue(source))&&conditionsOriginalSource(previous,asset,source));
        });
        const proof=conditioning&&await this.assetSourcesStillUnprepared(state)?unpreparedAssetSourceConditioning:undefined;
        assertCreationProposal(before,next,proof);
      }
      replaceDocument(state, input.document);
      if(declaring){delete state.initial_work_kinds;state.undo_stack=[];state.redo_stack=[];}
      else if(input.document.work_kind!=="video"||input.document.shots.length||input.document.artifacts.length||input.document.production)delete state.initial_work_kinds;
    }, beforeCommit, admission);
  }
  /** Native-only canonical revision. Generic Agent proposals cannot replace a sealed screenplay. */
  async reviseCanonicalScreenplay(raw:ReviseCreationDocumentInput&{source_snapshot:unknown},verify:(state:CreationStateV2)=>Promise<void>){
    const input=parse(reviseCreationDocumentInputSchema.extend({source_snapshot:resourceRefSchema}).strict(),raw);
    return this.mutate("revise_screenplay",input,async state=>{const before=state.document,after=input.document;if(before.work_kind!=="video"||after.work_kind!=="video"||!before.production?.screenplay||!before.production.snapshot||!after.production?.screenplay_revision||canonicalCreationValue(before.production.snapshot)!==canonicalCreationValue(input.source_snapshot))throw new CreationSessionError("INVALID_STATE");
      const masked={...after,production:{...after.production,screenplay:before.production.screenplay,...(before.production.screenplay_revision?{screenplay_revision:before.production.screenplay_revision}:{})}};if(!before.production.screenplay_revision)delete masked.production.screenplay_revision;
      assertCreationProposal(before,masked);const comparison={...masked,shots:masked.shots.map(shot=>{
        const previous=before.shots.find(row=>row.id===shot.id),{caption:_caption,...body}=shot;
        const ordinary=previous?.caption===undefined?body:{...body,caption:previous.caption};
        if(!shot.dialogue_captions||!previous?.dialogue_captions)return ordinary;
        return {...ordinary,dialogue_captions:{...shot.dialogue_captions,cues:shot.dialogue_captions.cues.map(cue=>{
          const original=previous.dialogue_captions!.cues.find(row=>row.utterance_id===cue.utterance_id);
          return original?.text_source==="screenplay"&&cue.text_source==="screenplay"?{...cue,text:original.text}:cue;
        })}};
      })};if(canonicalCreationValue({...comparison,revision:before.revision})!==canonicalCreationValue(before))throw new CreationSessionError("INVALID_STATE");await verify(state);replaceDocument(state,after);
    },async()=>{const current=await this.get(input.task_session_id);if(!current)throw new CreationSessionError("NOT_FOUND");await verify(current);});
  }
  /** A trusted manual submission starts a new version; Agent revisions still enforce every existing lock. */
  async beginDirectGeneration(raw: BeginDirectGenerationInput, beforeCommit?: () => Promise<void>) {
    const input = parse(beginDirectGenerationInputSchema, raw);
    return this.mutate("begin_direct_generation", input, state => {
      if (state.session.execution_policy.mode !== "direct") throw new CreationSessionError("AUTHORIZATION_DENIED");
      if (state.document.revision !== input.document_revision) throw new CreationSessionError("REVISION_CONFLICT");
      if(state.document.work_kind!=="video")throw new CreationSessionError("INVALID_STATE");
      const { continuity: _continuity, production: _production, style_selection: previousSelection, ...original } = state.document;
      const selected = input.style ? input.style.selection : previousSelection;
      const font = styleFontOverrides(previousSelection, input.style?.selection);
      // The next generation creates a new shot graph; old per-shot pins have no owner in it.
      const selection = selected || Object.keys(font).length ? { ...styleComponentSelection(selected), ...font } : undefined;
      if (selection) delete selection.shots;
      const bindings = original.resource_bindings.filter(binding => binding.target_shot_id === undefined &&
        (input.style === undefined || binding.ref.kind !== "style"));
      replaceDocument(state, creationDocumentSchema.parse({
        ...original, revision: original.revision + 1, shots: [], timeline: { clips: [] }, audio_tracks: [],
        ...(input.native_form?{continuity:{schema_version:1,requirements:[],visual_pins:[],voice_pins:[]}}:{}),
        resource_bindings: [...bindings, ...(input.style?.bindings ?? [])],
        ...(selection ? { style_selection: selection } : {}),
      }));
      state.session.current_stage = "brief";
      state.session.execution_policy = { schema_version: 1, mode: "direct", submitted_input_revision: state.document.revision };
      delete state.production_phase;
      delete state.current_quality;
    }, beforeCommit);
  }
  /** Trusted terminal kernel adoption, with the same immutable revision and lock checks as edits. */
  async adoptCompletedDocument(raw: ReviseCreationDocumentInput & { pipeline_operation_id: string;defer_completion?:boolean;adoption_journal_revision?:number|null }, beforeCommit?: () => Promise<void>, verifyPhase?: (state: CreationStateV2, operation: CreationOperationV1) => Promise<ProductionPlan>, admission?: CreationCommitAdmission) {
    const input = parse(reviseCreationDocumentInputSchema.extend({ pipeline_operation_id: z.string().min(1).max(128),defer_completion:z.boolean().optional(),adoption_journal_revision:z.number().int().safe().nonnegative().nullable().optional() }).strict(), raw);
    return this.mutate("adopt_completed_document", input, async state => {
      const operation = state.operations.find(value => value.id === input.pipeline_operation_id);
      if (!operation || operation.status !== "succeeded" || operation.outcome?.status !== "succeeded" || operation.cancel_requested_at) throw new CreationSessionError("INVALID_STATE");
      let proposalBase = state.document;
      if (proposalBase.work_kind === "series" && input.document.work_kind === "series") {
        const delivery = input.document.series.delivery, receipt = operation.provider_receipt;
        if (operation.provider_id !== "desktop_pipeline" || operation.capability !== "series-production" || !receipt ||
            operation.outcome.provider_receipt !== receipt || !delivery || delivery.task_id !== receipt ||
            !operation.outcome.results?.some(ref => canonicalCreationValue(ref) === canonicalCreationValue(delivery))) throw new CreationSessionError("INVALID_STATE");
        // The native terminal result authorizes only the delivery replacement.
        proposalBase = { ...proposalBase, series: { ...proposalBase.series, delivery } };
      }
      else if(!operation.outcome.artifacts.length)throw new CreationSessionError("INVALID_STATE");
      const phase = state.production_phase;
      if (operation.document_revision !== state.document.revision || phase?.proof.pipeline_operation_id === operation.id) {
        if (!phase?.production || !verifyPhase || phase.proof.pipeline_operation_id !== operation.id || phase.proof.original_document_revision !== operation.document_revision || state.session.pending_review) throw new CreationSessionError("INVALID_STATE");
        const plan = await verifyPhase(state, operation);
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalCreationValue(state.document))))).map(byte => byte.toString(16).padStart(2, "0")).join("");
        if (canonicalCreationValue(plan) !== canonicalCreationValue(phase.production) || canonicalCreationValue(plan.document) !== canonicalCreationValue(state.document) || plan.work.id !== state.document.id || plan.work.revision !== state.document.revision || plan.work.digest !== digest || plan.phase_id !== phase.proof.phase_id || plan.request_digest !== phase.proof.request_digest || plan.checkpoint_digest !== phase.proof.checkpoint_digest) throw new CreationSessionError("INVALID_STATE");
      }
      const completedArtifacts = operation.outcome.artifacts;
      if (completedArtifacts.some(ref => !input.document.artifacts.some(artifact => typeof artifact.content === "object" && canonicalCreationValue(artifact.content) === canonicalCreationValue(ref) && artifact.digest === ref.digest))) throw new CreationSessionError("INVALID_STATE");
      assertCreationProposal(proposalBase, input.document);
      replaceDocument(state, input.document);
      state.session.current_stage = "final";
      if(input.defer_completion){
        if(input.document.work_kind!=="video")throw new CreationSessionError("INVALID_STATE");
        state.session.phase="working";delete state.session.pending_review;
        state.pending_continuity_analysis={pipeline_operation_id:operation.id,document_revision:input.document.revision,...(input.adoption_journal_revision!==undefined?{adoption_journal_revision:input.adoption_journal_revision}:{})};
      }else if (operation.capability === "creation.compose" && operation.authorization.preplan_composition === true ||
          canAdvanceCreationStage(state.session.execution_policy, "final", input.document.revision)) {
        state.session.phase = "completed";
        delete state.session.pending_review;
      } else {
        state.session.phase = "awaiting_review";
        state.session.pending_review = {id: input.operation_id, stage: "final", document_revision: input.document.revision, artifacts: input.document.artifacts.filter(artifact => completedArtifacts.some(ref => canonicalCreationValue(artifact.content) === canonicalCreationValue(ref))).map(({id, revision}) => ({id, revision})), summary: "Final output ready for review"};
      }
    }, beforeCommit, admission);
  }
  async submitReview(raw: SubmitCreationReviewInput, beforeCommit?: () => Promise<void>) {
    const input = parse(submitCreationReviewInputSchema, raw);
    return this.mutate("submit_review", input, state => {
      if (state.session.phase === "completed") {
        throw new CreationSessionError("REVIEW_CONFLICT");
      }
      if (input.stage !== state.session.current_stage || input.document_revision !== state.document.revision || state.session.pending_review || input.artifacts.some(ref => !state.document.artifacts.some(a => a.id === ref.id && a.revision === ref.revision))) {
        throw new CreationSessionError("REVIEW_CONFLICT");
      }
      const policy = state.session.execution_policy;
      if (policy.mode === "plan_review" && policy.approved_plan_revision === null) {
        throw new CreationSessionError("REVIEW_CONFLICT");
      }
      if (canAdvanceCreationStage(policy, input.stage, input.document_revision)) {
        advance(state);
      }
      else {
        state.session.phase = "awaiting_review";
        state.session.pending_review = {
          id: input.operation_id,
          stage: input.stage,
          document_revision: input.document_revision,
          artifacts: input.artifacts,
          summary: input.summary
        };
      }
      delete state.pending_continuity_analysis;
    }, beforeCommit);
  }
  async confirmReview(raw: ConfirmCreationReviewInput) {
    const input = parse(confirmCreationReviewInputSchema, raw);
    return this.mutate("confirm_review", input, state => {
      const review = state.session.pending_review;
      const phase=state.production_phase,original=phase&&state.operations.find(value=>value.id===phase.proof.pipeline_operation_id);
      if(phase&&review?.id===phase.review.id&&(!original||!["dispatched","running"].includes(original.status)||original.cancel_requested_at))throw new CreationSessionError("REVIEW_CONFLICT");
      if (!review || review.stage !== input.stage || review.document_revision !== input.document_revision || state.document.revision !== input.document_revision) {
        throw new CreationSessionError("REVIEW_CONFLICT");
      }
      if (!canAdvanceCreationStage(state.session.execution_policy, input.stage, input.document_revision, {
        stage: input.stage,
        revision: input.document_revision
      }))
        throw new CreationSessionError("REVIEW_CONFLICT");
      state.session.confirmations.push({
        ...review,
        confirmed_at: this.clock.now().toISOString()
      });
      advance(state);
    });
  }
  /** Host-only start of a distinct authorized operation. Existing results, policy and allowance remain intact. */
  async beginExecution(raw:CreationHistoryInput&{document_revision:number;pipeline_operation_id:string},admission?:CreationCommitAdmission){
    const input=parse(creationHistoryInputSchema.extend({document_revision:z.number().int().safe().nonnegative(),pipeline_operation_id:z.string().min(1).max(128)}),raw);
    return this.mutate("begin_execution",input,state=>beginCreationExecution(state,input),undefined,admission);
  }
  async setPolicy(raw: SetCreationPolicyInput, admission?: CreationCommitAdmission) {
    const input = parse(setCreationPolicyInputSchema, raw);
    return this.mutate("set_policy", input, state => {
      state.session.execution_policy = input.execution_policy;
      const review = state.session.pending_review;
      if (review && canAdvanceCreationStage(input.execution_policy, review.stage, review.document_revision))
        advance(state);
    }, undefined, admission);
  }
  async undo(raw: CreationHistoryInput) {
    return this.history("undo", parse(creationHistoryInputSchema, raw));
  }
  async redo(raw: CreationHistoryInput) {
    return this.history("redo", parse(creationHistoryInputSchema, raw));
  }
  private history(kind: "undo" | "redo", input: CreationHistoryInput) {
    return this.mutate(kind, input, async (state) => {
      if (input.document_revision !== undefined && input.document_revision !== state.document.revision) throw new CreationSessionError("REVISION_CONFLICT");
      const source = kind === "undo" ? state.undo_stack : state.redo_stack;
      const target = kind === "undo" ? state.redo_stack : state.undo_stack;
      const revision = source.pop();
      if (revision === undefined) {
        throw new CreationSessionError("INVALID_STATE");
      }
      const doc = await this.store.getDocument(input.task_session_id, revision);
      if (!doc || doc.id !== state.document.id) {
        throw new CreationSessionError("INVALID_STATE");
      }
      target.push(state.document.revision);
      state.document = parse(creationDocumentSchema, {
        ...doc,
        revision: state.document.revision + 1
      });
      state.session.phase = "working";
      delete state.session.pending_review;
      delete state.pending_continuity_analysis;
    });
  }
}
