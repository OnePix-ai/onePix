import {z} from "zod";
import {assetDefinitionSchema,assetPackageSchema,assetViewSetSchema,resourceRefSchema,taskSessionIdSchema,sameResourceScope,type AssetPackageV1,type AssetDefinitionV1,type AssetViewSetV1,type ResourceRef} from "@onepix/domain";
import type {CreationSessionService} from "./session-service.js";
import type {CreationStateV2} from "./contracts.js";
import {canonicalCreationValue} from "./canonical-value.js";
const revision=z.number().int().safe().nonnegative();
export const assetSelectionCommandSchema=z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,operation_id:z.string().min(1).max(128),expected_revision:revision,document_revision:revision,asset_id:z.string().min(1).max(128),expected_view_set_revision:revision.nullable(),package:resourceRefSchema,main_view_id:z.string().min(1).max(128).optional()}).strict();
export type AssetSelectionCommandV1=z.infer<typeof assetSelectionCommandSchema>;
export interface AssetSelectionPort {select(command:AssetSelectionCommandV1,signal:AbortSignal):Promise<AssetViewSetV1>;}
export interface AssetSelectionPorts {
 readonly sessions:Pick<CreationSessionService,"get"|"reviseDocument">;
 authorize(command:AssetSelectionCommandV1,state:CreationStateV2,signal:AbortSignal):Promise<void>;
 readPackage(reference:ResourceRef,signal:AbortSignal):Promise<AssetPackageV1>;
 readDefinition(reference:ResourceRef,signal:AbortSignal):Promise<AssetDefinitionV1>;
 verifyPackage(pkg:AssetPackageV1,signal:AbortSignal):Promise<void>;
 putJson(value:unknown,signal:AbortSignal):Promise<ResourceRef>;
}
/** Shared current-selection CAS. Late/cancelled production results remain immutable candidates. */
export class AssetSelectionService implements AssetSelectionPort {
 private readonly ports:AssetSelectionPorts;

 constructor(ports:AssetSelectionPorts){this.ports=ports;}
 async select(raw:unknown,signal:AbortSignal):Promise<AssetViewSetV1>{
  const command=assetSelectionCommandSchema.parse(raw),state=await this.ports.sessions.get(command.task_session_id);signal.throwIfAborted();
  if(!state||state.document.work_kind!=="asset_preparation"||state.revision!==command.expected_revision||state.document.revision!==command.document_revision)throw Error("asset_selection_work_conflict");
  await this.ports.authorize(command,state,signal);const document=state.document,planned=document.preparation?.assets.find(asset=>asset.definition.asset_id===command.asset_id);if(!planned)throw Error("asset_selection_plan_missing");
  const candidate=assetPackageSchema.parse(await this.ports.readPackage(command.package,signal));
  const scope=planned.definition.scope;
  if(candidate.asset_id!==command.asset_id||candidate.task_id!==command.package.task_id||!sameResourceScope(candidate.scope,scope))throw Error("asset_selection_scope_mismatch");
  const definition=assetDefinitionSchema.parse(await this.ports.readDefinition(candidate.definition,signal));if(canonicalCreationValue(definition)!==canonicalCreationValue(planned.definition)||candidate.view_set.recipe.required_views.some(angle=>!planned.recipe.required_views.includes(angle))||planned.recipe.required_views.some(angle=>!candidate.view_set.views.some(view=>view.angle===angle)))throw Error("asset_selection_definition_changed");
  const previous=await Promise.all(document.packages.map(async ref=>({ref,pkg:assetPackageSchema.parse(await this.ports.readPackage(ref,signal))}))),selected=previous.filter(row=>row.pkg.asset_id===command.asset_id);
  if(selected.length>1||(selected[0]?.pkg.view_set.revision??null)!==command.expected_view_set_revision)throw Error("asset_selection_view_set_conflict");
  await this.ports.verifyPackage(candidate,signal);signal.throwIfAborted();
  const nextRevision=command.expected_view_set_revision===null?0:command.expected_view_set_revision+1,view_set=assetViewSetSchema.parse({...candidate.view_set,revision:nextRevision,recipe:planned.recipe,main_view_id:command.main_view_id??candidate.view_set.main_view_id});
  // A local selection derives a task package; it must not claim a modified immutable publication identity.
  const {publication,...body}=candidate,pkg=assetPackageSchema.parse({...body,revision:nextRevision,view_set,...(publication?{derived_from:publication}: {})});
  const reference=await this.ports.putJson(pkg,signal);if(reference.task_id!==candidate.task_id)throw Error("asset_selection_package_task_mismatch");
  const artifacts=[...document.artifacts];for(const view of pkg.view_set.views){if(!artifacts.some(artifact=>artifact.id===view.id&&artifact.revision===view.revision))artifacts.push({id:view.id,revision:view.revision,kind:"image",digest:view.media.digest,content:view.media,dependencies:[]});}
  await this.ports.authorize(command,state,signal);signal.throwIfAborted();
  await this.ports.sessions.reviseDocument({task_session_id:command.task_session_id,operation_id:command.operation_id,expected_revision:command.expected_revision,document:{...document,revision:document.revision+1,packages:[...previous.filter(row=>row.pkg.asset_id!==command.asset_id).map(row=>row.ref),reference],artifacts}});
  return view_set;
 }
}
