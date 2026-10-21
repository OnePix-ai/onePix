import {createHash} from "node:crypto";
import {assetPreparationPlanSchema,assetViewSchema,sameResourceScope,type AssetViewV1} from "@onepix/domain";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import {AssetPreparationService,assetPreparationInputSchema,type AssetPreparationInputV1,type AssetPreparationPorts} from "@onepix/application";
export {AssetSelectionService as AssetSelectionOwner} from "@onepix/application";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
/** Original task artifact transactions own node receipts; no new storage/runtime is introduced. */
export class NativeAssetViewNodeStore {
 constructor(private readonly options:{task_id:string;artifacts:ArtifactStore;admitRetention():Promise<void>}){}
 private path(key:string){if(!/^view_[a-f0-9]{64}$/u.test(key))throw Error("asset_node_key_invalid");return `production/asset-views/${key}.json`;}
 async readNode(key:string,signal:AbortSignal){
  signal.throwIfAborted();const path=this.path(key),record=(await this.options.artifacts.list(this.options.task_id)).find(row=>row.path===path);if(!record)return undefined;
  if(record.task_id!==this.options.task_id||record.kind!=="asset-view-node"||record.size>1_000_000)throw Error("asset_node_record_invalid");const bytes=await this.options.artifacts.get(this.options.task_id,path);
  if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==record.sha256)throw Error("asset_node_record_digest_mismatch");const view=assetViewSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));if(view.id!==key||view.media.task_id!==this.options.task_id)throw Error("asset_node_view_mismatch");signal.throwIfAborted();return view;
 }
 async retainNode(key:string,raw:AssetViewV1){const view=assetViewSchema.parse(raw);if(view.id!==key||view.media.task_id!==this.options.task_id)throw Error("asset_node_view_mismatch");const bytes=new TextEncoder().encode(canonicalCreationValue(view));await this.options.admitRetention();const record=await this.options.artifacts.put({task_id:this.options.task_id,path:this.path(key),kind:"asset-view-node",bytes,admit:()=>this.options.admitRetention()});if(record.sha256!==createHash("sha256").update(bytes).digest("hex"))throw Error("asset_node_retention_mismatch");}
}
/** Trusted assembly resolves the original immutable admission and plan; model input cannot supply either authority. */
export class AssetPreparationOwner {
 constructor(private readonly options:{authorizeScope?(admission:CreationAdmissionV2,input:AssetPreparationInputV1,signal:AbortSignal):Promise<void>;readAdmission(operationId:string):Promise<CreationAdmissionV2|undefined>;readPlan(admission:CreationAdmissionV2,signal:AbortSignal):Promise<unknown>;isCurrent(admission:CreationAdmissionV2,signal:AbortSignal):Promise<boolean>;ports:Omit<AssetPreparationPorts,"assertCurrent">}){}
 private async assert(input:AssetPreparationInputV1,signal:AbortSignal){
  signal.throwIfAborted();const admission=await this.options.readAdmission(input.operation_id);
  if(!admission||admission.task_id!==input.task_id||"kind"in admission.request||!["asset-preparation","short-drama"].includes(admission.request.pipeline_id)||admission.document.id!==input.work.id||admission.document.revision!==input.work.revision||digest(admission.document)!==input.work.digest)throw Error("asset_preparation_original_owner_mismatch");
  const scope=admission.scope==="global"?{kind:"global" as const}:{kind:"project" as const,project_id:admission.project_id!};if(!sameResourceScope(input.asset.definition.scope,scope)){if(!this.options.authorizeScope)throw Error("asset_preparation_scope_denied");await this.options.authorizeScope(admission,input,signal);}
  const plan=assetPreparationPlanSchema.parse(await this.options.readPlan(admission,signal)),asset=plan.assets.find(asset=>asset.definition.asset_id===input.asset.definition.asset_id);if(!asset||canonicalCreationValue(asset)!==canonicalCreationValue(input.asset)||!await this.options.isCurrent(admission,signal))throw Error("asset_preparation_current_plan_changed");signal.throwIfAborted();
 }
 async prepare(raw:unknown,signal:AbortSignal){const input=assetPreparationInputSchema.parse(raw);return new AssetPreparationService({...this.options.ports,assertCurrent:(original,active)=>this.assert(original,active)}).prepare(input,signal);}
}
