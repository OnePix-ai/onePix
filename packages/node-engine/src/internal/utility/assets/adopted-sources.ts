import type {NativeWorkspaceAssetSources} from "./workspace-sources.js";
import {creationAssetReferenceKey,type AssetVersionRefV1,assetImageTransformEvidenceSchema,assetAdoptionReceiptSchema,assetDefinitionSchema,assetPackageSchema,assetSourceBindingSchema,sameResourceScope,type ArtifactRef,type AssetPreparationPlanV1,type AssetSourceBindingV1,type ResourceRef,type ResourceScope,type TaskSessionId,type AssetAdoptionReceiptV1,type AssetVersionManifestV1} from "@onepix/domain";
import {assetAdoptionAdmissionSchema,assetPreparationPipelineInputSchema,shortDramaPipelineInputSchema,type ArtifactStore} from "@onepix/application";
import {FileAssetAdoptionStore,FileWorkspaceOwnerStore,type TaskResourceStore} from "@onepix/persistence";
import {workspaceGrantPathPolicy,workspacePathAllows,type CreationAdmissionV2,type CreationJournalStore} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import {NativeAssetPackageHydration} from "./hydration-owner.js";
import {NativeAssetSnapshotAdoption} from "./snapshot-adoption.js";
import {resolveCreationAdoptedImage} from "./adopted-image-sources.js";
import {resolveCreationWorkspaceArtifact} from "../task-session/creation-source-adoption.js";
import {resolveCreationFileArtifact} from "../task-session/creation-file-references.js";
import {NativeProductionStageStore} from "../short-drama/records.js";
import {productionDigest,productionBytesDigest} from "../short-drama/files.js";
interface Options {reuse?:{authorizeTask(admission:CreationAdmissionV2,task:string,signal:AbortSignal):Promise<boolean>;authorizeReceipt(admission:CreationAdmissionV2,receipt:AssetAdoptionReceiptV1,signal:AbortSignal):Promise<boolean>};workspace?:Pick<NativeWorkspaceAssetSources,"verify"|"projectOne"|"authorizeRedraw">;series?:Pick<import("../series/source-authority.js").NativeSeriesSourceAuthority,"authorizeTask"|"authorizeReceipt">;root:string;entry():DesktopCreationEntry;resources:TaskResourceStore;artifacts:ArtifactStore;manifest(version:AssetAdoptionReceiptV1["version"],signal:AbortSignal):Promise<AssetVersionManifestV1>;inspectImage?:NonNullable<ConstructorParameters<typeof NativeAssetPackageHydration>[0]["inspectImage"]>;}
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
const conditioningImageMediaTypes = ["image/png", "image/jpeg", "image/webp"];

export interface ConditioningImageInput {
 readonly task_session_id: TaskSessionId;
 readonly artifact: ArtifactRef;
 readonly document_revision: number;
 readonly scope: ResourceScope;
 readonly read_global_asset: boolean;
 readonly asset_references?: readonly AssetVersionRefV1[] | undefined;
}

/** A task-owned adoption may reuse only the selected version of an outside project. */
function explicitlyReferenced(version: AssetVersionRefV1, references?: readonly AssetVersionRefV1[]): boolean {
 return version.scope.kind === "project" && !!references?.some(ref => creationAssetReferenceKey(ref) === creationAssetReferenceKey(version));
}

/** Resolve exact task-owned image evidence under the same rules in planning and dispatch. */
export async function resolveCreationConditioningImage(
 options: Parameters<typeof resolveCreationWorkspaceArtifact>[0] & {
  resources: Pick<TaskResourceStore, "resolve">;
  journal?: CreationJournalStore;
 },
 input: ConditioningImageInput,
 signal: AbortSignal,
) {
 signal.throwIfAborted();
 const { task_session_id: id, artifact, document_revision, scope, read_global_asset } = input;
 if (artifact.kind !== "image") return undefined;
 const captured = await resolveCreationFileArtifact(options, id, artifact, signal);
 if (captured) {
  const owner = await new FileWorkspaceOwnerStore(options.root).get(id);
  if (!owner || owner.revoked || owner.source_read_revoked || owner.task_id !== artifact.task_id ||
      owner.original_sha256 !== captured.original_owner_digest || !sameResourceScope(owner.scope, scope)) {
   throw Error("asset_conditioning_reference_scope_denied");
  }
  if (!captured.record || !captured.artifact || !conditioningImageMediaTypes.includes(captured.media_type)) {
   throw Error("asset_conditioning_reference_unverified");
  }
  signal.throwIfAborted();
  return { ...captured, record: captured.record };
 }
 const imported = await resolveCreationWorkspaceArtifact(options, id, artifact, signal);
 if (imported) {
  const { mediaType } = await options.resources.resolve(imported.source.resource, signal);
  const owner = await new FileWorkspaceOwnerStore(options.root).get(id);
  if (!owner || owner.revoked || owner.source_read_revoked || owner.task_id !== artifact.task_id ||
      owner.original_sha256 !== imported.source.original_owner_digest || !sameResourceScope(owner.scope, scope) ||
      !workspacePathAllows(workspaceGrantPathPolicy({ ...owner, output_prefix: `onepix-output/${owner.task_id}` }), imported.source.relative_path, "read")) {
   throw Error("asset_conditioning_reference_scope_denied");
  }
  if (!conditioningImageMediaTypes.includes(mediaType)) throw Error("asset_conditioning_reference_unverified");
  signal.throwIfAborted();
  return { record: imported.record, media_type: mediaType };
 }

 const asset = await resolveCreationAdoptedImage(options, id, artifact, signal, document_revision);
 if (!asset || !sameResourceScope(asset.scope, scope) ||
     (asset.version.scope.kind === "global" ? !read_global_asset : !sameResourceScope(asset.version.scope, scope) &&
      !explicitlyReferenced(asset.version, input.asset_references))) return undefined;
 return asset;
}

/** Library claims authorize logical asset identity only. Perceptual/human quality remains unassessed. */
export class NativeAdoptedAssetSources {
 private readonly options:Options;
 private readonly adoptions:FileAssetAdoptionStore;
 constructor(options:Options){this.options=options;this.adoptions=new FileAssetAdoptionStore(options.root);}
 private async current(admission:CreationAdmissionV2,signal:AbortSignal){signal.throwIfAborted();const entry=this.options.entry(),original=await entry.originalAdmission(admission.task_id),state=await entry.sessions.get(admission.task_session_id),operation=state?.operations.find(row=>row.id===admission.operation_id);if(!same(original??null,admission)||!state||!same(state.document,admission.document)||!operation||operation.cancel_requested_at||!["running","dispatched"].includes(operation.status))throw Error("asset_source_current_owner");if(admission.workspace_output_owner){const proof=admission.workspace_output_owner,owner=await new FileWorkspaceOwnerStore(this.options.root).get(admission.task_session_id);if(!owner||owner.revoked||owner.original_sha256!==proof.original_sha256||owner.task_id!==proof.task_id||owner.scope.kind!==admission.scope||owner.scope.kind==="project"&&owner.scope.project_id!==admission.project_id)throw Error("asset_source_scope_denied");}}
 private async task(admission:CreationAdmissionV2,task:string,signal:AbortSignal){await this.current(admission,signal);if(task===admission.task_id)return;if(await this.options.reuse?.authorizeTask(admission,task,signal))return;if(admission.series_parent){if(!this.options.series)throw Error("series_source_authority_required");await this.options.series.authorizeTask(admission,task,signal);return;}const proof=admission.workspace_output_owner,owner=await new FileWorkspaceOwnerStore(this.options.root).get(admission.task_session_id);if(!proof||!owner||owner.revoked||owner.source_read_revoked||proof.task_id!==task||owner.task_id!==task||proof.original_sha256!==owner.original_sha256||owner.scope.kind!==admission.scope||owner.scope.kind==="project"&&owner.scope.project_id!==admission.project_id)throw Error("asset_source_scope_denied");}
 private async read(reference:ResourceRef,signal:AbortSignal){const value=await this.options.resources.resolve(reference,signal);if(value.mediaType!=="application/json"||value.bytes.length>1_000_000||productionBytesDigest(value.bytes)!==reference.digest)throw Error("asset_source_json_changed");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes)) as unknown;}
 private async authorize(admission:CreationAdmissionV2,receipt:AssetAdoptionReceiptV1,signal:AbortSignal){await this.task(admission,receipt.target_task_id,signal);if(await this.options.reuse?.authorizeReceipt(admission,receipt,signal))return;if(admission.series_parent&&receipt.target_task_id!==admission.task_id){if(!this.options.series)throw Error("series_source_authority_required");await this.options.series.authorizeReceipt(admission,receipt,signal);return;}if(receipt.target_work.id!==admission.document.id||receipt.target_scope.kind!==admission.scope||receipt.target_scope.kind==="project"&&receipt.target_scope.project_id!==admission.project_id||receipt.version.scope.kind==="global"&&!admission.local_tool_policy?.asset_access?.read_global||receipt.version.scope.kind==="project"&&(admission.scope!=="project"||receipt.version.scope.project_id!==admission.project_id)&&!explicitlyReferenced(receipt.version,admission.local_tool_policy?.asset_access?.references))throw Error("asset_source_scope_denied");const state=await this.adoptions.load(receipt.id);if(!state?.receipt||!same(state.receipt,receipt)||receipt.target_task_id===admission.task_id&&state.admission.target_admission_digest!==productionDigest(admission))throw Error("asset_source_original_receipt");}
 private hydration(admission:CreationAdmissionV2,signal:AbortSignal){return new NativeAssetPackageHydration({...this.options,adoptions:this.adoptions,authorize:async original=>{const state=await this.adoptions.load(original.request.id);if(!state?.receipt)throw Error("asset_source_original_receipt");await this.authorize(admission,state.receipt,signal);}});}
 private selected(admission:CreationAdmissionV2){if("kind"in admission.request)throw Error("asset_source_not_admitted");const plan=admission.request.pipeline_id==="asset-preparation"?assetPreparationPipelineInputSchema.parse(admission.request.input).plan:admission.request.pipeline_id==="short-drama"?shortDramaPipelineInputSchema.parse(admission.request.input).asset_preparation.plan:undefined;if(!plan)throw Error("asset_source_not_admitted");return plan.assets.flatMap(asset=>asset.sources);}
 private async proof(admission:CreationAdmissionV2,source:AssetSourceBindingV1,signal:AbortSignal){
  if(source.origin.kind!=="asset-version"||source.subject.kind!=="single"||source.subject.authority!=="verified-source")throw Error("asset_source_assignment_required");const selected=this.selected(admission);if(!selected.some(row=>same(row,source))){const stage=await new NativeProductionStageStore({artifacts:this.options.artifacts,admission,originalAdmission:id=>this.options.entry().originalAdmission(id)}).read(`asset_sources_${productionDigest(selected)}`,signal) as {projected?:unknown[]}|undefined;if(!stage?.projected?.some(row=>same(row,source)))throw Error("asset_source_not_admitted");}await this.task(admission,source.origin.adoption.task_id,signal);const receipt=assetAdoptionReceiptSchema.parse(await this.read(source.origin.adoption,signal));await this.authorize(admission,receipt,signal);if(!same(receipt.version,source.origin.version)||receipt.target_task_id!==source.source.task_id)throw Error("asset_source_original_receipt");
  const reference=await this.hydration(admission,signal).read(receipt.id,signal);if(!reference)throw Error("asset_source_package_missing");const pkg=assetPackageSchema.parse(await this.read(reference,signal)),candidate=pkg.sources.find(row=>row.id===source.id);if(!candidate||!same({...candidate,subject:source.subject},source))throw Error("asset_source_binding_changed");
  const manifest=await this.options.manifest(receipt.version,signal);if(manifest.content.kind!=="subject")throw Error("asset_source_assignment_required");const definition=receipt.entries.find(row=>row.entry_id===(manifest.content.kind==="subject"?manifest.content.definition_entry_id:""));if(!definition||"kind"in definition.target)throw Error("asset_source_package_missing");const root=await this.read(definition.target,signal) as {view_set?:{views?:Array<{angle:string;media:{digest:string};evidence:ResourceRef;claim_kind:string}>}};
  const view=root.view_set?.views?.find(row=>row.angle===source.known_view&&row.media.digest===source.source.digest),evidenceEntry=view&&receipt.entries.find(row=>same(row.target,view.evidence));if(!view||!["generation","source","transformation"].includes(view.claim_kind)||!evidenceEntry||!manifest.evidence.some(row=>row.entry_id===evidenceEntry.entry_id&&row.kind===view.claim_kind&&row.trust==="local-verified"))throw Error("asset_source_assignment_required");const proof=await this.read(view.evidence,signal) as {kind?:string;output_digest?:string;artifact_digest?:string;workspace_adoption_id?:string};if(view.claim_kind==="generation"?(proof.kind!=="asset-generation"||proof.output_digest!==source.source.digest):view.claim_kind==="source"?(!proof.workspace_adoption_id||proof.artifact_digest!==source.source.digest):assetImageTransformEvidenceSchema.parse(proof).output_digest!==source.source.digest)throw Error("asset_source_assignment_required");
  return{receipt,pkg,definition:assetDefinitionSchema.parse(await this.read(pkg.definition,signal))};
 }
 async reusableVersion(admission:CreationAdmissionV2,asset:AssetPreparationPlanV1["assets"][number],signal:AbortSignal){
  if(!asset.sources.length||asset.nodes.some(node=>node.kind!=="adopt")||asset.sources.some(row=>row.origin.kind!=="asset-version"||row.normalized_source||row.transformation_receipt))return undefined;
  const proofs=[];for(const source of asset.sources)proofs.push(await this.proof(admission,source,signal));const first=proofs[0]!;if(proofs.some(row=>!same(row.receipt.version,first.receipt.version)||!same(row.definition,asset.definition)||!same(row.pkg.view_set.recipe,asset.recipe))||!asset.recipe.required_views.every(angle=>asset.sources.some(row=>row.known_view===angle)))return undefined;return first.receipt.version;
 }
 async authorizeReadOnly(admission:CreationAdmissionV2,asset:AssetPreparationPlanV1["assets"][number],publish:boolean,signal:AbortSignal){
  const globalSource = admission.scope === "project" && asset.definition.scope.kind === "global";
  const manualSource = asset.sources.every(({origin}) => origin.kind === "asset-version" &&
    sameResourceScope(origin.version.scope, asset.definition.scope) &&
    explicitlyReferenced(origin.version, admission.local_tool_policy?.asset_access?.references));
  if ((!globalSource && !manualSource) || publish || !asset.sources.length || asset.nodes.some(node => node.kind !== "adopt")) throw Error("asset_preparation_scope_denied");
  for(const source of asset.sources){const proof=await this.proof(admission,source,signal);if(!same(asset.definition,proof.definition)||!same(asset.recipe,proof.pkg.view_set.recipe)||!asset.recipe.required_views.every(angle=>asset.sources.some(row=>row.known_view===angle)))throw Error("asset_preparation_scope_denied");}
 }
 async verify(admission:CreationAdmissionV2,source:AssetSourceBindingV1,signal:AbortSignal){if(source.origin.kind==="workspace"){if(!this.options.workspace)throw Error("asset_source_assignment_required");await this.options.workspace.verify(admission,source,signal);return;}await this.proof(admission,source,signal);}
 private async conditioningOwner(admission: CreationAdmissionV2, reference: ArtifactRef, signal: AbortSignal): Promise<void> {
  await this.task(admission, reference.task_id, signal);
  const owner = await new FileWorkspaceOwnerStore(this.options.root).get(admission.task_session_id);
  const scope = admission.scope === "global" ? { kind: "global" as const } : { kind: "project" as const, project_id: admission.project_id! };
  if (!owner || owner.task_id !== reference.task_id || owner.revoked || owner.source_read_revoked || !sameResourceScope(owner.scope, scope)) {
   throw Error("asset_conditioning_reference_scope_denied");
  }
  signal.throwIfAborted();
 }
 async assertConditioningOwner(admission: CreationAdmissionV2, reference: ArtifactRef, signal: AbortSignal): Promise<void> {
  // A cached conditioning copy still requires the current source grant and original proof.
  await this.conditioningReference(admission, reference, signal);
 }
 /** A generic image can condition generation without acquiring subject or camera-view authority. */
 async conditioningReference(admission: CreationAdmissionV2, reference: ArtifactRef, signal: AbortSignal) {
  if ("kind" in admission.request || admission.series_parent) throw Error("asset_conditioning_reference_not_admitted");
  const standalone = admission.request.pipeline_id === "asset-preparation";
  const plan = standalone ? assetPreparationPipelineInputSchema.parse(admission.request.input).plan : admission.request.pipeline_id === "short-drama" ? shortDramaPipelineInputSchema.parse(admission.request.input).asset_preparation.plan : undefined;
  if (!plan || !standalone && plan.publish || !plan.assets.some(asset => asset.nodes.some(node => node.reference_artifact && same(node.reference_artifact, reference)))) throw Error("asset_conditioning_reference_not_admitted");
  const document = admission.document;
  const pinned = document.work_kind === "video" && document.continuity?.visual_pins.some(pin =>
    pin.locked && pin.kind === "character" && document.artifacts.some(artifact => artifact.id === pin.artifact.id && artifact.revision === pin.artifact.revision &&
      artifact.kind === "image" && !artifact.placeholder && same(artifact.content, reference)) &&
    document.shots.some(shot => shot.continuity?.visuals.some(binding => binding.pin_id === pin.id && binding.role === "reference_image")));
  if (standalone ? document.work_kind !== "asset_preparation" || !document.preparation || !same(document.preparation, plan) : !pinned) throw Error("asset_conditioning_reference_not_admitted");
  await this.conditioningOwner(admission, reference, signal);
  const entry = this.options.entry();
  const scope = admission.scope === "global" ? { kind: "global" as const } : { kind: "project" as const, project_id: admission.project_id! };
  const original = await resolveCreationConditioningImage({
   ...this.options, tasksRoot: entry.dependencies.sourceTasksRoot, sessions: entry.sessions.store, journal: entry.journal,
  }, {
   task_session_id: admission.task_session_id, artifact: reference, document_revision: document.revision, scope,
   read_global_asset: admission.local_tool_policy?.asset_access?.read_global === true,
   asset_references: admission.local_tool_policy?.asset_access?.references,
  }, signal);
  if (!original) throw Error("asset_conditioning_reference_unverified");
  await this.conditioningOwner(admission, reference, signal);
  return original;
 }
 async authorizeRedraw(admission:CreationAdmissionV2,source:AssetSourceBindingV1,node:string,signal:AbortSignal):Promise<void>{if(source.origin.kind==="workspace"&&this.options.workspace)return this.options.workspace.authorizeRedraw(admission,source,node,signal);throw Error("asset_redraw_not_authorized");}
 async project(admission:CreationAdmissionV2,sources:readonly AssetSourceBindingV1[],signal:AbortSignal){
  if(!same(sources,this.selected(admission)))throw Error("asset_source_not_admitted");if(!sources.length)return[];await this.current(admission,signal);const stages=new NativeProductionStageStore({artifacts:this.options.artifacts,admission,originalAdmission:id=>this.options.entry().originalAdmission(id)}),key=`asset_sources_${productionDigest(sources)}`,prior=await stages.read(key,signal);if(prior){const value=prior as {original:unknown;projected:unknown[]};if(!same(value.original,sources))throw Error("asset_source_projection_changed");const projected=value.projected.map(row=>assetSourceBindingSchema.parse(row));for(const source of projected)await this.verify(admission,source,signal);return projected;}
  const projected:AssetSourceBindingV1[]=[];
  for(const source of sources){if(source.origin.kind==="workspace"){if(!this.options.workspace)throw Error("asset_source_assignment_required");projected.push(await this.options.workspace.projectOne(admission,source,signal));continue;}const proof=await this.proof(admission,source,signal);if(source.source.task_id===admission.task_id){projected.push(source);continue;}const original=await this.adoptions.load(proof.receipt.id),request={schema_version:1 as const,id:`asset_projection_${productionDigest([admission.identity_digest,proof.receipt.id]).slice(0,40)}`,version:proof.receipt.version,target_task_id:admission.task_id,target_work:{id:admission.document.id,revision:admission.document.revision,digest:productionDigest(admission.document)},target_scope:proof.receipt.target_scope},target=assetAdoptionAdmissionSchema.parse({schema_version:1,request,request_digest:productionDigest(request),source_authorization_digest:productionDigest(proof.receipt),target_admission_digest:productionDigest(admission),source_root:original!.admission.source_root}),copier=new NativeAssetSnapshotAdoption({...this.options,adoptions:this.adoptions,authorize:async receipt=>{await this.authorize(admission,receipt,signal);await this.current(admission,signal);}}),receipt=await copier.adopt(proof.receipt.id,target,signal),reference=await this.hydration(admission,signal).prepare(receipt.id,signal);if(!reference)throw Error("asset_source_package_missing");const pkg=assetPackageSchema.parse(await this.read(reference,signal)),current=pkg.sources.find(row=>row.id===source.id);if(!current)throw Error("asset_source_binding_changed");projected.push(assetSourceBindingSchema.parse({...current,subject:source.subject}));}
  await stages.retain(key,{original:sources,projected},signal);return projected;
 }
}
