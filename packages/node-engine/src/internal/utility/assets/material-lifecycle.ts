import {MANAGED_ASSET_ROOT_ID,sameResourceScope,type AssetReferenceEdgeV1,type ResourceScope} from "@onepix/domain";
import {type MaterialManagementPort,type MaterialValueV1,materialValueSchema} from "@onepix/application";
import {FileMaterialManagementStore,FileAssetCatalogStore,FileAssetPublicationStore,FileAssetReferenceStore,type TaskWorkspaceStore} from "@onepix/persistence";
import {productionDigest} from "../short-drama/files.js";
import type {NativeAssetPackageReader} from "./package-reader.js";
import type {NativeMaterialFileCleanup} from "./material-file-cleanup.js";
interface Options {root:string;store:FileMaterialManagementStore;packages:NativeAssetPackageReader;cleanup:Pick<NativeMaterialFileCleanup,"prepare"|"remove">;workspaces:Pick<TaskWorkspaceStore,"load">;rootBinding(scope:ResourceScope):Promise<import("@onepix/domain").AssetPublicationV1["root_binding"]>;}
export class NativeMaterialLifecycle {
 readonly catalog:FileAssetCatalogStore;readonly publications:FileAssetPublicationStore;readonly references:FileAssetReferenceStore;
 constructor(readonly options:Options){this.catalog=new FileAssetCatalogStore(options.root);this.publications=new FileAssetPublicationStore(options.root);this.references=new FileAssetReferenceStore(options.root);}
 private async rows(scope:ResourceScope,id:string){return(await this.publications.listRetained(scope)).filter(row=>row.publication.version.asset_id===id);}
 private async independent(edge:AssetReferenceEdgeV1,signal:AbortSignal){
  if(edge.relation!=="derived"||edge.from.kind!=="derived-version")return false;
  const state=await this.publications.load(edge.from.id);
  if(!state)return false;
  if(!state.receipt){
   // An interrupted native commit can leave the derived edge without a receipt.
   const {intent}=state,source=intent.manifest.derived_from;
   const scope=intent.version.scope,nativeRootId=scope.kind==="global"?"root_global":`root_${scope.project_id}`;
   const edgeId=`ref_${productionDigest({operationId:intent.operation_id,relation:"derived"}).slice(0,40)}`;
   if(intent.root_binding.root_id!==nativeRootId||!source||!sameResourceScope(scope,edge.from.scope)||
    productionDigest(source)!==productionDigest(edge.to)||edge.from.task_id!==undefined||edge.id!==edgeId)return false;
   const indexed=await this.publications.loadByTask(intent.publication_task_id);
   return indexed!==undefined&&!indexed.receipt&&productionDigest(indexed.intent)===productionDigest(intent);
  }
  if(await this.references.deletion(state.receipt.version))return true;
  try{await this.options.packages.verifyPublication(state.receipt,signal);return true;}catch{signal.throwIfAborted();return false;}
 }
 async impact(scope:ResourceScope,id:string,signal:AbortSignal){
  const catalog=await this.catalog.list(scope),rows=await this.rows(scope,id),tasks=new Map<string,AssetReferenceEdgeV1>(),dependencies=new Set<string>();
  for(const row of rows)for(const edge of await this.references.forVersion(row.publication.version)){
   if(edge.relation==="publication"||await this.independent(edge,signal))continue;
   if(edge.from.task_id)tasks.set(edge.from.task_id,edge);else dependencies.add(edge.id);
  }
  const pending=(await this.publications.listOriginals(scope)).filter(row=>row.intent.version.asset_id===id&&!row.receipt).length;
  const visible=[];let restricted=0;for(const [task,edge]of tasks){if(!sameResourceScope(scope,edge.from.scope)){restricted++;continue;}const workspace=await this.options.workspaces.load(task);visible.push({task_id:task,display_title:workspace?.display_title??task});}
  return materialValueSchema.parse({kind:"impact",asset_id:id,current_version:catalog.entries.find(r=>r.selected&&r.version.asset_id===id)?.version??null,deletable:tasks.size===0&&dependencies.size===0&&pending===0,blocking_task_count:tasks.size,restricted_count:restricted,dependency_count:dependencies.size+pending,pending_publication_count:pending,tasks:visible}) as Extract<MaterialValueV1,{kind:"impact"}>;
 }
 private async recoverableDeletions(scope: ResourceScope, signal: AbortSignal) {
  const pending = await this.options.store.pendingDeletions(scope);
  signal.throwIfAborted();
  return pending.filter(original=>original.root_binding.root_id===MANAGED_ASSET_ROOT_ID&&original.root_binding.revision===0);
 }
 /** Reconcile only previously admitted original deletes; never invent another nonce or target. */
 async recoverPending(scope:ResourceScope,signal:AbortSignal,check:()=>Promise<void>):Promise<number>{
  const pending=await this.recoverableDeletions(scope,signal);
  for(const original of pending.slice(0,4)){signal.throwIfAborted();await check();try{await this.execute(original.action,{actor:"user",task_scope:scope,operation_id:original.user_operation_id,timestamp:original.created_at},signal,check);}catch{signal.throwIfAborted();}}
  return(await this.recoverableDeletions(scope,signal)).length;
 }
 readonly execute:MaterialManagementPort=async(action,context,signal,check)=>{
  await check();const scope=context.task_scope;
  if(action.kind==="delete_impact"){const impact=await this.impact(scope,action.asset_id,signal);await check();return impact;}
  if(action.kind!=="delete")throw Error("material_deletion_action_invalid");if(!sameResourceScope(scope,action.version.scope))throw Error("material_scope_denied");
  const prior=await this.options.store.operation(action.operation_id);if(prior&&(productionDigest(prior.action)!==productionDigest(action)||!sameResourceScope(prior.scope,scope)))throw Error("material_operation_conflict");if(prior?.result)return prior.result;
  const original=prior??await this.options.store.reserve({id:action.operation_id,scope,root_binding:await this.options.rootBinding(scope),action,user_operation_id:context.operation_id,created_at:context.timestamp},check);
  if(original.root_binding.root_id!==MANAGED_ASSET_ROOT_ID||original.root_binding.revision!==0)throw Error("material_deletion_requires_new_operation");
  const retainedPlan=original.deletion;
  const recheck=async()=>{await check();if(productionDigest(await this.options.rootBinding(scope))!==productionDigest(original.root_binding))throw Error("material_deletion_root_changed");};
  const prepared=await this.references.withDeletionProtection(async()=>{
   await recheck();const fence=await this.references.deletion(action.version);
   if(fence){
    if(fence.operation_id!==original.id||productionDigest(fence.version)!==productionDigest(action.version)||!retainedPlan)throw Error("material_deletion_conflict");
    return retainedPlan;
   }
   const impact=await this.impact(scope,action.version.asset_id,signal);if(!impact.deletable)return impact;if(productionDigest(impact.current_version)!==productionDigest(action.version))throw Error("material_catalog_head_conflict");
   const rows=await this.rows(scope,action.version.asset_id);for(const row of rows)await this.options.packages.verifyPublication(row.publication,signal);
   const plan=await this.options.store.retainDeletion(original.id,await this.options.cleanup.prepare(rows,signal),recheck);
   await this.references.beginDeletion(action.version,original.id,recheck,edge=>this.independent(edge,signal));return plan;
  });
  if("kind"in prepared)return prepared;
  const plan=prepared;
  await recheck();await this.options.store.retireSources(original.id,action.version.asset_id,plan.source_operations,recheck);await this.options.cleanup.remove(plan,scope,original.id,signal,recheck);await this.catalog.removeAsset(action.version,signal);
  return this.options.store.complete(original.id,{kind:"deleted",operation_id:original.id,asset_id:action.version.asset_id},recheck);
 };
}
