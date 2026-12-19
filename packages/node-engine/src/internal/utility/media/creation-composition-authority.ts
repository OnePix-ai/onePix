import type {AdoptedImageSource} from "../assets/adopted-image-sources.js";
import {resolveActivatedCreationIntent} from "../../creation-intent-authority.js";
import {shortDramaSourceInventoryItemSchema} from "@onepix/pipelines/composition-sources";
import { requireVideoCreationDocument } from "@onepix/domain";
import {assertProductionPhaseIntent} from "../composition/production-phase-intent.js";
import {observeStandardRateLimitEvidence, type StandardRateLimitEvidence} from "../task-session/creation-terminal-video-failure.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import { creationAdmissionIdentity, creationAdmissionAuthorization, type CreationJournalStore } from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import { extname } from "node:path";
import { pipelineRunCompositionIdentitySchema, creationArtifactSourceSelectionSchema, type CreationArtifactSourceSelection, canonicalCreationValue, compositionAdmissionSchema, compositionDocumentForVariant, compositionRequestSchema, selectedCompositionArtifacts, type CreationSourceAdoption, type ProducerCheckpointCaptureStore, type ArtifactStore, type CheckpointStore, type CompositionRequest, type CreationCompositionAdmission, type CreationCompositionAuthority, type CreationSessionStore, type ResourceOwnerRepository, type ResourceCatalogPort, type TaskStore } from "@onepix/application";
import { creationAdmissionSchema, type CreationAdmissionStore, type CreationAdmissionV2, type CreationResearchImportV1 } from "@onepix/agent-contracts";
import { sameResourceScope, type ArtifactRecord, type ArtifactRef, type PipelineCheckpointV1, type ResourceScope, type TaskRunV1, type VideoCreationDocumentV2 } from "@onepix/domain";
import { compositionLimits } from "@onepix/media";
import { FilePipelineRunCompositionStore, type FileCreationInitializationStore, type TaskWorkspaceStore } from "@onepix/persistence";
import { assetBasedArtifactInventoryItemSchema, standardArtifactInventoryItemSchema } from "@onepix/pipelines/composition-sources";

export const compositionDigest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const byteDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const scopeOf = (value: { scope: "global" | "project"; project_id?: string | undefined }): ResourceScope => value.scope === "global" ? { kind: "global" } : { kind: "project", project_id: value.project_id! };
const sourceScopeAllowed = (target: ResourceScope, source: ResourceScope) => source.kind === "global" || sameResourceScope(target, source);
const fail = (message: string): never => { throw Error(message); };
/** Inventory rows describe uses; repeated uses must resolve to one physical identity. */
export function assertInventoryArtifactIdentity(entries: readonly { artifact: ArtifactRef; path: string; size_bytes: number; probe?: unknown }[], taskId: string, error: string) {
  const ids = new Map<string, string>(), paths = new Map<string, string>();
  for (const item of entries) {
    const identity = canonicalCreationValue([item.artifact, item.path, item.size_bytes, item.probe ?? null]);
    if (item.artifact.task_id !== taskId || ids.has(item.artifact.id) && ids.get(item.artifact.id) !== identity || paths.has(item.path) && paths.get(item.path) !== identity) fail(error);
    ids.set(item.artifact.id, identity); paths.set(item.path, identity);
  }
}
import { resolveRecoveredCloudSource } from "../provider/cloud-source.js";
export interface DesktopCreationCompositionAuthorityOptions {
  readonly resources?: Pick<import("@onepix/persistence").TaskResourceStore,"resolve">;
  readonly retainedRateLimit?: Omit<StandardRateLimitEvidence,"checkpoints">;
  readonly retainedAudioSource?:(input:CompletedRetainedAudioRequest,signal:AbortSignal)=>Promise<ArtifactRecord>;
  readonly fileSource?:(sessionId:string,ref:ArtifactRef,signal:AbortSignal)=>Promise<import("@onepix/application").CreationFileMaterialization|undefined>;
  readonly assetSource?:(sessionId:string,ref:ArtifactRef,signal:AbortSignal)=>Promise<AdoptedImageSource|undefined>;
  readonly workspaceSource?: (sessionId: string, ref: ArtifactRef) => Promise<CreationSourceAdoption | undefined>;
  readonly researchSource?: (sessionId: string, ref: ArtifactRef) => Promise<CreationResearchImportV1 | undefined>;
  readonly admissions: CreationAdmissionStore;
  readonly journal?: CreationJournalStore;
  readonly retainedIntent?:{readonly root:string;readonly initializations:Pick<FileCreationInitializationStore,"get">};
  readonly sessions: CreationSessionStore;
  readonly tasks: Pick<TaskStore, "loadRun">;
  readonly workspaces: Pick<TaskWorkspaceStore, "load">;
  readonly checkpoints: CheckpointStore;
  readonly producerCheckpoints?: Pick<ProducerCheckpointCaptureStore, "get"> & {getFinal?(taskId:string):Promise<import("@onepix/application").ProducerCheckpointCapture|undefined>};
  readonly artifacts: ArtifactStore;
  readonly styles?: Pick<ResourceOwnerRepository<unknown>, "readRevision" | "get">;
  readonly catalog?: Pick<ResourceCatalogPort, "getDefault">;
}

/** Status gate only. A rate limit still requires the original provider and production receipts. */
export function retainedStoryboardFailure(run:TaskRunV1, operation:import("@onepix/application").CreationStateV2["operations"][number] | undefined) {
  if(run.status!=="failed" || !run.error || operation?.status!=="failed" || operation.cancel_requested_at ||
     operation.outcome?.status!=="failed" || operation.outcome.provider_receipt!==run.task_id ||
     operation.outcome.error?.code!==run.error.code || operation.outcome.error.retryable!==run.error.retryable ||
     operation.provider_calls?.some(call=>call.status!=="failed" && call.status!=="succeeded")) return undefined;
  if(!run.error.retryable) return "nonretryable";
  const calls=operation.provider_calls;
  if(run.pipeline_id==="standard" && run.error.code==="PROVIDER_RATE_LIMITED" && operation.provider_receipt===run.task_id &&
     calls?.length && calls.every(call=>call.status==="failed" && call.capability==="video" && call.provider_task_id===run.task_id &&
       call.result_ref?.task_id===run.task_id && !call.actual_cost_microunits) && !operation.outcome.actual_cost_microunits) return "rate_limit";
  return undefined;
}
export interface CompletedRetainedAudioRequest {
 readonly parent:CreationAdmissionV2;readonly producer:CreationAdmissionV2;readonly run:TaskRunV1;
 readonly checkpoint:PipelineCheckpointV1;readonly artifact:Exclude<CreationAdmissionV2["document"]["artifacts"][number],{kind:"text"}>;
 readonly document:VideoCreationDocumentV2;
}
/** Resolves original owners, not user-supplied artifact ID/digest assertions. */
export class DesktopCreationCompositionAuthority implements CreationCompositionAuthority {
  readonly options: DesktopCreationCompositionAuthorityOptions;
  constructor(options: DesktopCreationCompositionAuthorityOptions) { this.options = options; }
  async resolveProducerOwner(operationId: string, signal: AbortSignal, historicalSource = false) {
    return this.#resolveProducerOwner(operationId,signal,historicalSource,false);
  }
  /** Read existing labelled storyboard evidence under a new exact user intent; never producer authority. */
  async resolveRetainedStoryboardOwner(operationId:string,signal:AbortSignal){
    return this.#resolveProducerOwner(operationId,signal,true,true);
  }
  async #resolveProducerOwner(operationId:string,signal:AbortSignal,historicalSource:boolean,retainedRead:boolean){
    signal.throwIfAborted();
    const raw = await this.options.admissions.get(operationId); if (!raw) return fail("composition_parent_missing");
    const parent = creationAdmissionSchema.parse(raw);
    const { input_digest, identity_digest } = parent;
    if (parent.operation_id !== operationId || input_digest !== compositionDigest(parent.request) || identity_digest !== compositionDigest(creationAdmissionIdentity(parent)) || "kind" in parent.request) return fail("composition_parent_identity_mismatch");
    const [stateRead, snapshotRead, workspaceRead, runRead] = await Promise.allSettled([this.options.sessions.get(parent.task_session_id), this.options.sessions.getDocument(parent.task_session_id, parent.document.revision), this.options.workspaces.load(parent.task_id), this.options.tasks.loadRun(parent.task_id)]);
    signal.throwIfAborted();
    if (stateRead.status === "rejected") throw stateRead.reason;
    if (snapshotRead.status === "rejected") throw snapshotRead.reason;
    if (workspaceRead.status === "rejected") throw workspaceRead.reason;
    if (runRead.status === "rejected") throw runRead.reason;
    const state = stateRead.value, snapshot = snapshotRead.value, workspace = workspaceRead.value, run = runRead.value;
    const operation = state?.operations.find(operation => operation.id === operationId);
    if (!state || !snapshot || !workspace || !run || !operation?.dispatched_at || operation.status === "cancelled" || operation.cancel_requested_at || !same(snapshot, parent.document) || state.session.scope !== parent.scope || state.session.project_id !== parent.project_id || operation.input_digest !== parent.input_digest || parent.source.kind === "stage" && operation.admission_digest !== parent.identity_digest || operation.document_revision !== parent.document.revision || operation.input_revision !== parent.input_revision || operation.capability !== parent.request.pipeline_id || !same(operation.resource_versions, parent.document.resource_bindings) || !same(operation.authorization, creationAdmissionAuthorization(parent))) return fail("composition_operation_authority_mismatch");
    if (run.origin?.kind !== "creation" || run.origin.operation_id !== parent.operation_id || run.origin.task_session_id !== parent.task_session_id) return fail("composition_original_origin_mismatch");
    if (parent.source.kind === "stage" && !this.options.journal) return fail("composition_original_journal_missing");
    if(retainedRead){
      const failure=retainedStoryboardFailure(run,operation);
      if(!failure)return fail("composition_retained_source_not_terminal");
      if(failure==="rate_limit"){
        const evidence=this.options.retainedRateLimit, root=this.options.retainedIntent?.root;
        if(!evidence||!root)return fail("composition_retained_rate_limit_unproven");
        const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,
          pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
        const seal=await new FilePipelineRunCompositionStore(root).getProduction(`pipeline_${compositionDigest(identity)}_storyboard`);
        const proof=seal?.creation_seal?.phase.proof;
        if(!seal||proof?.pipeline_operation_id!==operation.id||proof.task_id!==run.task_id||proof.request_digest!==input_digest||
           !await observeStandardRateLimitEvidence({...evidence,checkpoints:this.options.checkpoints},parent,state,run,seal.checkpoint,signal))
          return fail("composition_retained_rate_limit_unproven");
      }
      await this.#verifyRetainedIntent(parent,state,signal);
    }else if (!(historicalSource && run.status === "completed" && operation.status === "succeeded")) {
      await assertCreationAdmissionNotCancelled(parent,this.options.journal);
    }
    if (workspace.task_id !== parent.task_id || (workspace.project_id ? "project" : "global") !== parent.scope || workspace.project_id !== parent.project_id || run.task_id !== parent.task_id || run.pipeline_id !== parent.request.pipeline_id || run.pipeline_version !== parent.request.pipeline_version || run.status === "cancelled") return fail("composition_workspace_scope_mismatch");
    signal.throwIfAborted(); return { parent, run };
  }
  async #verifyRetainedIntent(parent:CreationAdmissionV2,state:import("@onepix/application").CreationStateV2,signal:AbortSignal){
    const journal=this.options.journal,evidence=this.options.retainedIntent;
    if(!journal?.visit||!evidence)throw Error("composition_retained_intent_required");
    const head=await journal.readHead(parent.task_session_id);
    const intent=await resolveActivatedCreationIntent({...evidence,journal:{visit:journal.visit.bind(journal)},admissions:this.options.admissions},parent.task_session_id);
    if(!head||!intent)throw Error("composition_retained_intent_required");
    const {grant,activation,user}=intent;
    let cancelled=-1;await journal.visit(parent.task_session_id,event=>{if(event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression.")cancelled=event.sequence;});
    if(activation.sequence<=cancelled)throw Error("creation_original_cancelled");
    const snapshot=await this.options.sessions.getDocument(parent.task_session_id,grant.document.revision);
    if(grant.scope!==state.session.scope||grant.project_id!==state.session.project_id||grant.document.id!==state.document.id||grant.document.revision>state.document.revision||!same(snapshot,grant.document)||activation.document_revision!==grant.document.revision||user.document_revision!==grant.document.revision)throw Error("composition_retained_intent_binding_mismatch");
    signal.throwIfAborted();
    const [freshHead,freshState]=await Promise.all([journal.readHead(parent.task_session_id),this.options.sessions.get(parent.task_session_id)]);
    if(!same(head,freshHead)||!same(state,freshState))throw Error("composition_retained_intent_changed");
  }
  /** Fresh final derivatives reuse the original phase journal, never a cached intent grant. */
  async verifyProducerPhaseIntent(parent:CreationAdmissionV2,state:import("@onepix/application").CreationStateV2,signal:AbortSignal){
    signal.throwIfAborted();const journal=this.options.journal;
    if(!journal?.visit||state.session.task_session_id!==parent.task_session_id||state.production_phase?.proof.pipeline_operation_id!==parent.operation_id)throw Error("production_phase_original_action_changed");
    const head=await journal.readHead(parent.task_session_id),events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
    await journal.visit(parent.task_session_id,event=>{events.push(event);});
    assertProductionPhaseIntent(parent,state,events,head);
    signal.throwIfAborted();
    if(!same(head,await journal.readHead(parent.task_session_id))||!same(state,await this.options.sessions.get(parent.task_session_id)))throw Error("production_phase_current_state_changed");
  }
  inventory(checkpoint: PipelineCheckpointV1, producer: CreationAdmissionV2) {
    if ("kind" in producer.request || checkpoint.task_id !== producer.task_id || checkpoint.pipeline_id !== producer.request.pipeline_id || checkpoint.pipeline_version !== producer.request.pipeline_version || checkpoint.request_sha256 !== producer.input_digest || checkpoint.context.task_id !== producer.task_id || checkpoint.completed_stage === null || !Array.isArray(checkpoint.context.inventory)) return fail("composition_checkpoint_mismatch");
    const schema = checkpoint.pipeline_id === "standard" ? standardArtifactInventoryItemSchema : checkpoint.pipeline_id === "asset-based" ? assetBasedArtifactInventoryItemSchema : checkpoint.pipeline_id==="short-drama"?shortDramaSourceInventoryItemSchema:undefined;
    if (!schema) return fail("composition_inventory_unsupported");
    const entries = checkpoint.context.inventory.map(item => schema.parse(item));
    assertInventoryArtifactIdentity(entries, producer.task_id, "composition_inventory_identity_mismatch");
    return entries;
  }
  private async verifyStyles(admission: Pick<CreationCompositionAdmission, "styles" | "document" | "scope">, parent: CreationAdmissionV2, firstAdmission: boolean, signal: AbortSignal) {
    const bindings = admission.document.resource_bindings.filter(binding => binding.ref.kind === "style");
    if (bindings.length !== admission.styles.length || new Set(admission.styles.map(pin => pin.target_shot_id ?? "")).size !== admission.styles.length) return fail("composition_style_selection_mismatch");
    for (const binding of bindings) {
      const pin = admission.styles.find(pin => pin.target_shot_id === binding.target_shot_id);
      if (!pin || !same(pin.ref, binding.ref) || pin.target_shot_id && !admission.document.shots.some(shot => shot.id === pin.target_shot_id) || pin.ref.scope.kind !== "global" && !sameResourceScope(pin.ref.scope, admission.scope)) return fail("composition_style_selection_mismatch");
      const context = { actor: "system" as const, task_scope: admission.scope, allow_global: true };
      // Entry admissions receive these proofs only from the host resolver, which checks
      // effective eligibility before/after reading. A proof alone is not adoption:
      // retaining a parent pin also requires its exact original work binding and target.
      const boundByParent = parent.document.resource_bindings.some(value => value.target_shot_id === pin.target_shot_id && same(value.ref, pin.ref));
      const eligibleAtParentAdmission = parent.resources.some(value => same(value.ref, pin.ref));
      if (firstAdmission && !(boundByParent && eligibleAtParentAdmission)) {
        const current = await this.options.styles?.get(context, { id: pin.ref.id, kind: pin.ref.kind, scope: pin.ref.scope });
        if (current?.status !== "ok" || !current.value || !same(current.value.state.status.effective_ref, pin.ref)) return fail("composition_style_not_effective");
      }
      if (firstAdmission && pin.selection.kind === "default") {
        if (!this.options.catalog) return fail("composition_style_default_mismatch");
        let resolved = await this.options.catalog.getDefault(context, { kind: "style", scope: admission.scope, purpose: pin.selection.purpose });
        if (resolved.status !== "ok") return fail("composition_style_default_mismatch");
        if (!resolved.value && admission.scope.kind === "project") resolved = await this.options.catalog.getDefault(context, { kind: "style", scope: { kind: "global" }, purpose: pin.selection.purpose });
        if (resolved.status !== "ok" || !resolved.value || !same(resolved.value.target, pin.ref)) return fail("composition_style_default_mismatch");
      }
      const revision = await this.options.styles?.readRevision(context, pin.ref);
      if (revision?.status !== "ok" || !revision.value || !same(revision.value.metadata.ref, pin.ref)) return fail("composition_style_revision_missing");
      signal.throwIfAborted();
    }
  }
  private async researchSource(parent: CreationAdmissionV2, ref: ArtifactRef, proof: NonNullable<CreationCompositionAdmission["sources"][number]["research_import"]>) {
    const imported = await this.options.researchSource?.(parent.task_session_id, ref);
    if (!imported?.media || imported.id !== proof.id || imported.task_id !== proof.task_id || compositionDigest(imported) !== proof.receipt_digest || imported.task_session_id !== parent.task_session_id || imported.work_id !== parent.document.id || !same(scopeOf(imported), scopeOf(parent)) || !same(imported.media.artifact, ref)) return fail("composition_research_source_mismatch");
    if (!parent.document.artifacts.some(item => item.kind !== "text" && same(item.content, ref) && item.digest === ref.digest)) return fail("composition_source_not_adopted");
    return imported.media.record;
  }
  private async workspaceSource(parent:CreationAdmissionV2, ref:ArtifactRef, proof:NonNullable<CreationCompositionAdmission["sources"][number]["workspace_adoption"]>) {
    const receipt=await this.options.workspaceSource?.(parent.task_session_id,ref);
    if(!receipt || receipt.id!==proof.id || compositionDigest(receipt)!==proof.receipt_digest || receipt.source.task_session_id!==parent.task_session_id || receipt.source.work_id!==parent.document.id || !same(receipt.source.scope,scopeOf(parent)) || !same(receipt.artifact,ref))return fail("composition_workspace_source_mismatch");
    if(!parent.document.artifacts.some(item=>item.kind!=="text"&&same(item.content,ref)&&item.digest===ref.digest))return fail("composition_source_not_adopted");
    return receipt.record;
  }
  private async recoveredSource(parent:CreationAdmissionV2,ref:ArtifactRef,signal:AbortSignal) {
    if (!this.options.resources) return;
    return resolveRecoveredCloudSource({...this.options,resources:this.options.resources},parent.task_session_id,ref,signal);
  }
  private async verifiedRecovery(parent:CreationAdmissionV2,ref:ArtifactRef,
    proof:NonNullable<CreationCompositionAdmission["sources"][number]["recovered_media"]>,signal:AbortSignal) {
    const source=await this.recoveredSource(parent,ref,signal);
    if (!source || source.work_id!==parent.document.id || !same(source.origin,proof) ||
        !parent.document.artifacts.some(row=>row.kind!=="text" && row.digest===ref.digest && same(row.content,ref))) {
      return fail("composition_recovered_source_mismatch");
    }
    return source.record;
  }
  private async fileSource(parent:CreationAdmissionV2,ref:ArtifactRef,proof:NonNullable<CreationCompositionAdmission["sources"][number]["file_reference"]>,signal:AbortSignal){
    const receipt=await this.options.fileSource?.(parent.task_session_id,ref,signal);
    if(!receipt?.artifact||!receipt.record||receipt.id!==proof.id||compositionDigest(receipt)!==proof.receipt_digest||receipt.task_session_id!==parent.task_session_id||receipt.work_id!==parent.document.id||!same(receipt.reference.scope,scopeOf(parent))||!same(receipt.artifact,ref))return fail("composition_file_source_mismatch");
    if(!parent.document.artifacts.some(item=>item.kind!=="text"&&same(item.content,ref)&&item.digest===ref.digest))return fail("composition_source_not_adopted");return receipt.record;
  }
  private async assetSource(parent:CreationAdmissionV2,ref:ArtifactRef,proof:NonNullable<CreationCompositionAdmission["sources"][number]["asset_adoption"]>,signal:AbortSignal){
    const source=await this.options.assetSource?.(parent.task_session_id,ref,signal);
    if(!source||source.adoption_id!==proof.id||source.entry_id!==proof.entry_id||source.receipt_digest!==proof.receipt_digest||source.work_id!==parent.document.id||!same(source.scope,scopeOf(parent))||!same(source.artifact,ref))return fail("composition_asset_source_mismatch");
    if(!parent.document.artifacts.some(item=>item.kind!=="text"&&same(item.content,ref)&&item.digest===ref.digest))return fail("composition_source_not_adopted");
    return source.record;
  }
  /** Resolve an original proof without dispatch, copy or generation. The caller still authenticates target selection. */
  async originalSourceSelection(operationId:string,ref:CreationArtifactSourceSelection["original"],target:CreationArtifactSourceSelection["target"],signal:AbortSignal,historicalSource = false):Promise<CreationArtifactSourceSelection>{
    const {parent}=await this.resolveProducerOwner(operationId,signal,historicalSource);
    const artifact=parent.document.artifacts.find(value=>value.id===ref.id&&value.revision===ref.revision);
    if(!artifact||artifact.kind==="text")return fail("composition_source_not_adopted");
    let origin:CompositionRequest["origins"][number];
    const adopted=await this.options.workspaceSource?.(parent.task_session_id,artifact.content);
    const imported=await this.options.researchSource?.(parent.task_session_id,artifact.content);
    const asset=await this.options.assetSource?.(parent.task_session_id,artifact.content,signal);
    const file=await this.options.fileSource?.(parent.task_session_id,artifact.content,signal);
    const recovered=await this.recoveredSource(parent,artifact.content,signal);
    if([adopted,imported,asset,file,recovered].filter(Boolean).length>1)return fail("composition_original_source_ambiguous");
    if(recovered)origin={artifact:ref,recovered_media:recovered.origin};
    else if(file)origin={artifact:ref,file_reference:{id:file.id,receipt_digest:compositionDigest(file)}};
    else if(asset)origin={artifact:ref,asset_adoption:{id:asset.adoption_id,entry_id:asset.entry_id,receipt_digest:asset.receipt_digest}};
    else if(adopted)origin={artifact:ref,workspace_adoption:{id:adopted.id,receipt_digest:compositionDigest(adopted)}};
    else {
      if(imported)origin={artifact:ref,research_import:{id:imported.id,task_id:imported.task_id,receipt_digest:compositionDigest(imported)}};
      else {
        const run=await this.options.tasks.loadRun(artifact.content.task_id);
        if(run?.origin?.kind!=="creation")return fail("composition_original_producer_missing");
        const capture=await this.options.producerCheckpoints?.getFinal?.(artifact.content.task_id);
        const checkpoint=capture?.checkpoint??await this.options.checkpoints.load(artifact.content.task_id);
        if(!checkpoint||checkpoint.completed_stage!=="finalize"||checkpoint.next_stage!==null)return fail("composition_original_producer_incomplete");
        origin={artifact:ref,producer_operation_id:run.origin.operation_id,checkpoint_digest:compositionDigest(checkpoint)};
      }
    }
    return creationArtifactSourceSelectionSchema.parse({kind:"creation-artifact",parent_operation_id:parent.operation_id,admission_digest:compositionDigest(parent),work:{id:parent.document.id,revision:parent.document.revision,digest:compositionDigest(parent.document)},original:ref,artifact:artifact.content,target,origin});
  }
  /** Authenticates original membership and provenance only; the pipeline owner separately grants the exact destination selection. */
  async readOriginalSource(raw: CreationArtifactSourceSelection, signal: AbortSignal, historicalSource = false) {
    const selection = creationArtifactSourceSelectionSchema.parse(raw);
    const { parent } = await this.resolveProducerOwner(selection.parent_operation_id, signal, historicalSource);
    if (compositionDigest(parent) !== selection.admission_digest || !same(selection.work, { id: parent.document.id, revision: parent.document.revision, digest: compositionDigest(parent.document) })) return fail("composition_original_work_mismatch");
    const artifact = parent.document.artifacts.find(value => value.id === selection.original.id && value.revision === selection.original.revision);
    if (!artifact || artifact.kind === "text" || !same(artifact.content, selection.artifact) || artifact.digest !== selection.artifact.digest || artifact.kind !== selection.artifact.kind) return fail("composition_source_not_adopted");
    const result = await this.readMediaOrigin(parent, artifact, selection.origin, signal, true,compositionLimits.maxAggregateInputBytes,selection.target);
    await this.resolveProducerOwner(selection.parent_operation_id, signal, historicalSource);
    return result;
  }
  private async readMediaOrigin(parent: CreationAdmissionV2, artifact: Exclude<CreationAdmissionV2["document"]["artifacts"][number], { kind: "text" }>, origin: CompositionRequest["origins"][number], signal: AbortSignal, requireFinal = false, remainingBytes = compositionLimits.maxAggregateInputBytes,target?:CreationArtifactSourceSelection["target"],document=parent.document) {
    if (!same(origin.artifact, { id: artifact.id, revision: artifact.revision }) || artifact.kind !== artifact.content.kind || artifact.digest !== artifact.content.digest) return fail("composition_source_selection_mismatch");
    let record: ArtifactRecord;
    let provenance: CreationCompositionAdmission["provenance"][number] | undefined;
    if("recovered_media" in origin)record=await this.verifiedRecovery(parent,artifact.content,origin.recovered_media,signal);
    else if("file_reference"in origin)record=await this.fileSource(parent,artifact.content,origin.file_reference,signal);
    else if("asset_adoption"in origin) record=await this.assetSource(parent,artifact.content,origin.asset_adoption,signal);
    else if ("workspace_adoption" in origin) record = await this.workspaceSource(parent, artifact.content, origin.workspace_adoption);
    else if ("research_import" in origin) record = await this.researchSource(parent, artifact.content, origin.research_import);
    else {
      const { parent: producer, run: producerRun } = await this.resolveProducerOwner(origin.producer_operation_id, signal, true);
      if (!sourceScopeAllowed(scopeOf(parent), scopeOf(producer))) return fail("composition_source_scope_denied");
      if (producer.operation_id !== parent.operation_id && !parent.document.artifacts.some(item => item.kind !== "text" && item.id === artifact.id && item.revision === artifact.revision && same(item.content, artifact.content) && item.digest === artifact.digest)) return fail("composition_source_not_adopted");
      let checkpoint = await this.options.checkpoints.load(producer.task_id);
      if (!checkpoint || compositionDigest(checkpoint) !== origin.checkpoint_digest) {
        const capture = await this.options.producerCheckpoints?.get(producer.task_id, origin.checkpoint_digest);
        if (!capture || capture.checkpoint_digest !== origin.checkpoint_digest || compositionDigest(capture.checkpoint) !== origin.checkpoint_digest || !same(capture.producer, { operation_id: producer.operation_id, task_id: producer.task_id, task_session_id: producer.task_session_id, scope: scopeOf(producer), admission_digest: compositionDigest(producer), identity_digest: producer.identity_digest, input_digest: producer.input_digest, run_created_at: producerRun.created_at, pipeline_id: producerRun.pipeline_id, pipeline_version: producerRun.pipeline_version })) return fail("composition_checkpoint_mismatch");
        checkpoint = capture.checkpoint;
      }
      if (requireFinal) {
        const state=await this.options.sessions.get(producer.task_session_id);
        if(producerRun.status !== "completed" || state?.operations.find(value=>value.id===producer.operation_id)?.status!=="succeeded" || checkpoint.completed_stage !== "finalize" || checkpoint.next_stage !== null) return fail("composition_original_producer_incomplete");
      }
      provenance = { operation_id: producer.operation_id, admission_digest: compositionDigest(producer), checkpoint_digest: origin.checkpoint_digest, checkpoint };
      const item = this.inventory(checkpoint, producer).find(item => same(item.artifact, artifact.content));
      if (!item) {
        const ref={id:artifact.id,revision:artifact.revision};
        const tracks=document.work_kind==="video"?document.audio_tracks.filter(track=>track.clips.some(clip=>same(clip.artifact,ref))):[];
        if(!this.options.retainedAudioSource||artifact.kind!=="video"||producerRun.status!=="completed"||checkpoint.completed_stage!=="finalize"||checkpoint.next_stage!==null||
          !tracks.length||parent.document.work_kind!=="video"||tracks.some(track=>!track.locked||track.role!=="source"||!requireVideoCreationDocument(parent.document).audio_tracks.some(original=>same(original,track)))||document.work_kind!=="video"||
          document.shots.some(shot=>same(shot.selected_visual,ref))||document.timeline.clips.some(clip=>same(clip.artifact,ref))||
          target&&(target.role!=="audio"||!tracks.some(track=>track.id===target.track_id&&track.role===target.audio_role&&track.clips.some(clip=>clip.id===target.clip_id&&same(clip.artifact,ref)))))return fail("composition_inventory_source_missing");
        record=await this.options.retainedAudioSource({parent,producer,run:producerRun,checkpoint,artifact,document},signal);
      } else {
        const match = (await this.options.artifacts.list(producer.task_id)).find(value => value.path === item.path && value.size === item.size_bytes && value.kind === artifact.kind && value.sha256 === artifact.digest && value.task_id === producer.task_id);
        if (!match) return fail("composition_artifact_record_mismatch");
        record = match;
      }
    }
    if(record.size > remainingBytes) return fail("composition_source_byte_limit");
    const bytes = await verifiedCompositionBytes(this.options.artifacts, artifact.content, record, signal);
    return { record, bytes, ...(provenance ? { provenance } : {}) };
  }
  async prepare(raw: CompositionRequest, signal: AbortSignal) {
    const request = compositionRequestSchema.parse(raw); const { parent, run } = await this.resolveProducerOwner(request.parent_operation_id, signal);
    if (request.task_session_id !== parent.task_session_id || request.expected_parent_digest !== compositionDigest(parent)) return fail("composition_parent_identity_mismatch");
    const original = request.work.kind === "existing" ? await this.options.sessions.getDocument(parent.task_session_id, request.work.revision) : request.work.document;
    if (!original || (request.work.kind === "existing" ? !same(original, parent.document) : original.id !== parent.document.id || original.revision !== parent.document.revision + 1)) return fail("composition_work_snapshot_mismatch");
    const document = compositionDocumentForVariant(requireVideoCreationDocument(original), request.variant);
    const scope = scopeOf(parent); const selected = selectedCompositionArtifacts(document);
    if (request.variant.purpose === "export" && selected.some(artifact => "placeholder" in artifact && artifact.placeholder)) return fail("composition_final_placeholder_promotion_denied");
    if (!selected.length || selected.length !== request.origins.length || new Set(request.origins.map(origin => JSON.stringify(origin.artifact))).size !== request.origins.length) return fail("composition_source_selection_mismatch");
    const provenance: CreationCompositionAdmission["provenance"] = []; const sources: CreationCompositionAdmission["sources"] = [];
    let aggregateBytes = 0;
    for (const artifact of selected) {
      const origin = request.origins.find(origin => origin.artifact.id === artifact.id && origin.artifact.revision === artifact.revision); if (!origin) return fail("composition_source_selection_mismatch");
      const resolved = await this.readMediaOrigin(parent, artifact, origin, signal, false, compositionLimits.maxAggregateInputBytes - aggregateBytes,undefined,original);
      if (resolved.provenance) {
        const previous = provenance.find(value => value.operation_id === resolved.provenance!.operation_id);
        if (previous && !same(previous, resolved.provenance)) return fail("composition_checkpoint_mismatch");
        if (!previous) provenance.push(resolved.provenance);
      }
      const record = resolved.record;
      aggregateBytes += record.size;
      if (aggregateBytes > compositionLimits.maxAggregateInputBytes) return fail("composition_source_byte_limit");
      const token = compositionDigest([request.id, compositionDigest(request), artifact.id, artifact.revision]).slice(0, 26);
      const extension = extname(record.path).toLowerCase();
      sources.push({ original: { id: artifact.id, revision: artifact.revision, digest: artifact.digest }, source: artifact.content, record,
        ...("recovered_media"in origin?{recovered_media:origin.recovered_media}:"file_reference"in origin?{file_reference:origin.file_reference}:"asset_adoption"in origin?{asset_adoption:origin.asset_adoption}:"workspace_adoption" in origin ? { workspace_adoption: origin.workspace_adoption } : "research_import" in origin ? { research_import: origin.research_import } : { producer_operation_id: origin.producer_operation_id }),
        intended: { schema_version: 1, id: `art_${token}`, task_id: parent.task_id, kind: artifact.kind, digest: artifact.digest, path: `composition/${token}${/^\.[a-z0-9]{1,8}$/u.test(extension) ? extension : ".bin"}` } });
    }
    const candidateCheckpoint = request.work.kind === "generated_candidate" ? request.work.checkpoint_digest : undefined;
    if (candidateCheckpoint && !provenance.some(proof => proof.operation_id === parent.operation_id && proof.checkpoint_digest === candidateCheckpoint)) return fail("composition_candidate_checkpoint_missing");
    const outputId = `art_${compositionDigest([request.id, compositionDigest(request), "output"]).slice(0, 26)}`;
    const admission = compositionAdmissionSchema.parse({ schema_version: 1, id: request.id, request, task_id: parent.task_id, task_session_id: parent.task_session_id, scope, parent: { operation_id: parent.operation_id, admission_digest: compositionDigest(parent), identity_digest: parent.identity_digest, input_digest: parent.input_digest, document_revision: parent.document.revision, run_created_at: run.created_at, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version }, document, document_digest: compositionDigest(document), output: requireVideoCreationDocument(document).brief.output, variant: request.variant, styles: request.styles, provenance, sources, output_artifact: { schema_version: 1, id: outputId, task_id: parent.task_id, kind: "video", path: `media/${outputId}.mp4` } });
    await this.verifyStyles(admission, parent, true, signal); signal.throwIfAborted(); return admission;
  }
  async verify(raw: CreationCompositionAdmission, signal: AbortSignal) {
    const admission = compositionAdmissionSchema.parse(raw); const { parent, run } = await this.resolveProducerOwner(admission.parent.operation_id, signal);
    if (compositionDigest(parent) !== admission.parent.admission_digest || parent.task_id !== admission.task_id || parent.task_session_id !== admission.task_session_id || !same(scopeOf(parent), admission.scope) || parent.identity_digest !== admission.parent.identity_digest || parent.input_digest !== admission.parent.input_digest || parent.document.revision !== admission.parent.document_revision || run.created_at !== admission.parent.run_created_at || run.pipeline_id !== admission.parent.pipeline_id || run.pipeline_version !== admission.parent.pipeline_version || compositionDigest(admission.document) !== admission.document_digest) return fail("composition_admission_mismatch");
    const original = requireVideoCreationDocument(admission.request.work.kind === "existing" ? parent.document : admission.request.work.document);
    if ((admission.request.work.kind === "existing" ? admission.request.work.revision !== parent.document.revision : original.revision !== parent.document.revision + 1 || original.id !== parent.document.id) ||
        !same(admission.variant, admission.request.variant) || !same(admission.document, compositionDocumentForVariant(original, admission.variant))) return fail("composition_work_snapshot_mismatch");
    for (const pin of admission.sources) {
      if (pin.recovered_media) {
        const origin=admission.request.origins.find(row=>same(row.artifact,{id:pin.original.id,revision:pin.original.revision}));
        if (!origin || !("recovered_media" in origin) || !same(origin.recovered_media,pin.recovered_media)) return fail("composition_recovered_source_mismatch");
        const record=await this.verifiedRecovery(parent,pin.source,pin.recovered_media,signal);
        if (!same(record,pin.record)) return fail("composition_recovered_source_mismatch");
        await verifiedCompositionBytes(this.options.artifacts,pin.source,pin.record,signal);
        continue;
      }
      if(pin.file_reference){const origin=admission.request.origins.find(origin=>same(origin.artifact,{id:pin.original.id,revision:pin.original.revision}));if(!origin||!("file_reference"in origin)||!same(origin.file_reference,pin.file_reference))return fail("composition_file_source_mismatch");const record=await this.fileSource(parent,pin.source,pin.file_reference,signal);if(!same(record,pin.record))return fail("composition_file_source_mismatch");await verifiedCompositionBytes(this.options.artifacts,pin.source,pin.record,signal);continue;}
      if(pin.asset_adoption){
        const origin=admission.request.origins.find(origin=>same(origin.artifact,{id:pin.original.id,revision:pin.original.revision}));
        if(!origin||!("asset_adoption"in origin)||!same(origin.asset_adoption,pin.asset_adoption))return fail("composition_asset_source_mismatch");
        const record=await this.assetSource(parent,pin.source,pin.asset_adoption,signal);if(!same(record,pin.record))return fail("composition_asset_source_mismatch");
        await verifiedCompositionBytes(this.options.artifacts,pin.source,pin.record,signal);continue;
      }
      if(pin.workspace_adoption){
        const origin=admission.request.origins.find(origin=>same(origin.artifact,{id:pin.original.id,revision:pin.original.revision}));
        if(!origin||!("workspace_adoption" in origin)||!same(origin.workspace_adoption,pin.workspace_adoption))return fail("composition_workspace_source_mismatch");
        const record=await this.workspaceSource(parent,pin.source,pin.workspace_adoption);if(!same(record,pin.record))return fail("composition_workspace_source_mismatch");
        await verifiedCompositionBytes(this.options.artifacts,pin.source,pin.record,signal);continue;
      }
      if (pin.research_import) {
        const origin = admission.request.origins.find(value => same(value.artifact, {id:pin.original.id,revision:pin.original.revision}));
        if (!origin || !("research_import" in origin) || !same(origin.research_import,pin.research_import)) return fail("composition_research_source_mismatch");
        const record = await this.researchSource(parent,pin.source,pin.research_import);
        if (!same(record,pin.record)) return fail("composition_research_source_mismatch");
        await verifiedCompositionBytes(this.options.artifacts,pin.source,pin.record,signal); continue;
      }
      const proof = admission.provenance.find(proof => proof.operation_id === pin.producer_operation_id); if (!proof) return fail("composition_checkpoint_mismatch");
      const { parent: producer } = await this.resolveProducerOwner(proof.operation_id, signal, true);
      if (compositionDigest(producer) !== proof.admission_digest || compositionDigest(proof.checkpoint) !== proof.checkpoint_digest || !sourceScopeAllowed(admission.scope, scopeOf(producer))) return fail("composition_source_scope_denied");
      const item = this.inventory(proof.checkpoint, producer).find(item => same(item.artifact, pin.source));
      if (!item) {
        const artifact=admission.document.artifacts.find(row=>row.kind!=="text"&&same({id:row.id,revision:row.revision},{id:pin.original.id,revision:pin.original.revision}));
        const origin=admission.request.origins.find(row=>same(row.artifact,{id:pin.original.id,revision:pin.original.revision}));
        if(!artifact||artifact.kind==="text"||!origin)return fail("composition_inventory_source_missing");
        const current=await this.readMediaOrigin(parent,artifact,origin,signal,false,compositionLimits.maxAggregateInputBytes,undefined,original);
        if(!same(current.record,pin.record)||!same(current.provenance,proof))return fail("composition_inventory_source_missing");
      } else if(item.path !== pin.record.path || item.size_bytes !== pin.record.size) return fail("composition_inventory_source_missing");
      await verifiedCompositionBytes(this.options.artifacts, pin.source, pin.record, signal);
    }
    await this.verifyStyles(admission, parent, false, signal);
  }
}
export async function verifiedCompositionBytes(store: ArtifactStore, artifact: ArtifactRef, record: ArtifactRecord, signal: AbortSignal) {
  signal.throwIfAborted();
  if (record.task_id !== artifact.task_id || record.kind !== artifact.kind || record.sha256 !== artifact.digest || record.size > compositionLimits.maxSourceBytes) return fail("composition_artifact_record_mismatch");
  let bytes: Uint8Array | undefined;
  if (store.getVerified) {
    bytes = await store.getVerified(record);
    if (!bytes) return fail("composition_artifact_record_mismatch");
  } else {
    if (!(await store.list(artifact.task_id)).some(item => same(item, record))) return fail("composition_artifact_record_mismatch");
    bytes = await store.get(artifact.task_id, record.path);
  }
  if (!bytes || bytes.byteLength !== record.size || byteDigest(bytes) !== artifact.digest) return fail("composition_source_bytes_mismatch");
  signal.throwIfAborted(); return new Uint8Array(bytes);
}
