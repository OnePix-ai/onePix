import {assetManagementPreAdmissionRejection} from "./management-preflight.js";
import {AssetManagementAdmissions,assetManagementReceipt,assetManagementSourceTarget,assetManagementTargetScope,type AssetManagementAdmission} from "./management-admission.js";
import {requireAssetManagementIntent,assetManagementReadScopes} from "./management-authority.js";
import type {NativeAssetCommandFlows} from "./command-flows.js";
import {NativeAdoptedImages,adoptedImageReference} from "./adopted-image-sources.js";
import {NativeAssetPackageHydration} from "./hydration-owner.js";
import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {createHash} from "node:crypto";
import {assetWorkspaceCommandSchema,assetWorkspaceAdmissionSchema} from "@onepix/agent-contracts";
import {createHostAssetCommandDefinitions,type AgentCommandExecutionContext} from "@onepix/agent-execution";
import {AssetCatalogService,AssetAdoptionService,AssetLocationService,AssetLifecycleService,canonicalCreationValue} from "@onepix/application";
import {FileAssetAdoptionStore,FileAssetCatalogStore,FileAssetPublicationStore,FileAssetReferenceStore,type TaskResourceStore} from "@onepix/persistence";
import type {ArtifactStore} from "@onepix/application";
import type {AssetVersionRefV1} from "@onepix/domain";
import type {CreationResourceExecutionBinding} from "../task-session/creation-runner-factory.js";
import type {WorkspaceBridgeClient} from "../agent/workspace-client.js";
import type {NativeAssetPackageReader} from "./package-reader.js";
import {AssetCatalogOwner} from "./catalog-owner.js";
import {AssetLocationOwner} from "./location-owner.js";
import {DualScopeAssetAdoptionAuthority,NativeAssetAdoptionMaterializer} from "./adoption-owner.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export function createCreatorAssetCommands(options:{root:string;flows?:Pick<NativeAssetCommandFlows,"execute"|"lookup">&Partial<Pick<NativeAssetCommandFlows,"settlePreflight">>;binding:CreationResourceExecutionBinding;bridge:Pick<WorkspaceBridgeClient,"assetAdmission">;packages:NativeAssetPackageReader;resources:TaskResourceStore;artifacts:ArtifactStore;inspectImage?:ConstructorParameters<typeof NativeAssetPackageHydration>[0]["inspectImage"]}){
 const publications=new FileAssetPublicationStore(options.root),catalog=new FileAssetCatalogStore(options.root),references=new FileAssetReferenceStore(options.root),adoptions=new FileAssetAdoptionStore(options.root);
 const managementAdmissions=new AssetManagementAdmissions(publications);
 const lifecycleOperation=(owned:{task_session_id:string;action:{event_id:string}})=>`asset_lifecycle_${hash({session:owned.task_session_id,action:owned.action.event_id}).slice(0,40)}`;
 const lifecycleOutput=(command:Extract<import("@onepix/agent-contracts").AssetWorkspaceCommandV1,{operation:"archive"|"restore"}>,receipt:{before:unknown;after:unknown})=>({schema_version:1,status:command.operation==="archive"?"archived":"restored",version:command.version,...receipt});
 const lifecycleLookup=async(command:import("@onepix/agent-contracts").AssetWorkspaceCommandV1,owned:import("../task-session/creation-runner-factory.js").CreationResourceExecution)=>{if(command.operation!=="archive"&&command.operation!=="restore")return undefined;const owner=await new FileWorkspaceOwnerStore(options.root).get(owned.task_session_id);if(!owner||owner.revoked||owner.source_read_revoked)throw Error("asset_command_lookup_scope");const receipt=await references.lifecycleReceipt(command.version,lifecycleOperation(owned),hash({command,action:owned.action}));return receipt?{status:"succeeded" as const,output:lifecycleOutput(command,receipt)}:undefined;};
 const managementLookup=async(command:import("@onepix/agent-contracts").AssetWorkspaceCommandV1,owned:import("../task-session/creation-runner-factory.js").CreationResourceExecution)=>{
  const owner=await new FileWorkspaceOwnerStore(options.root).get(owned.task_session_id);if(!owner||owner.revoked||owner.source_read_revoked)throw Error("asset_command_lookup_scope");
  const evidence=owned.management_evidence;if(!evidence||!["copy","edit","archive","restore","import","promote","rebind"].includes(command.operation))return undefined;
  const target_scope=assetManagementTargetScope(command,owned.access.task_scope);
  const admission=await managementAdmissions.read({execution:owned,evidence,command,target_scope});if(!admission)return undefined;
  const result=await managementAdmissions.result(admission);if(result!==undefined)return{status:"succeeded" as const,output:result};const original={...owned,action:admission.action};const retained=await lifecycleLookup(command,original)??await options.flows?.lookup(command,original);return retained?.status==="succeeded"?{...retained,output:assetManagementReceipt(admission,retained.output)}:retained;
 };
 const rejection=(command:import("@onepix/agent-contracts").AssetWorkspaceCommandV1,execution:import("../task-session/creation-runner-factory.js").CreationResourceExecution)=>assetManagementPreAdmissionRejection({command,execution,admissions:managementAdmissions,catalog:{list:scope=>catalog.list(scope),archived:async version=>(await references.lifecycle(version)).archived}});
 const operationId=(context:AgentCommandExecutionContext)=>`asset_adopt_${hash({task:context.request.task_id,key:context.request.idempotency_key}).slice(0,40)}`;
 const hydration=(context:AgentCommandExecutionContext)=>new NativeAssetPackageHydration({adoptions,resources:options.resources,artifacts:options.artifacts,...(options.inspectImage?{inspectImage:options.inspectImage}:{}),manifest:async version=>{const publication=await publications.findPublication(version),state=await publications.load(publication.operation_id);if(!state?.receipt)throw Error("asset_hydration_publication_missing");return state.intent.manifest;},authorize:async(admission,_signal,mode)=>{const owned=await options.binding.resolve(context,mode==="write"?"execute":"lookup");await owned.revalidate();const owner=await new FileWorkspaceOwnerStore(options.root).get(owned.task_session_id),command=assetWorkspaceCommandSchema.parse(context.request.input);if(command.operation!=="adopt"||admission.request.id!==operationId(context)||hash(admission.request.version)!==hash(command.version)||admission.request.target_work.id!==owned.original.document.id||hash(admission.request.target_scope)!==hash(owned.access.task_scope)||!owner||owner.revoked||owner.source_read_revoked||owner.task_id!==admission.request.target_task_id)throw Error("asset_hydration_target_scope_denied");}});
 const adoptedImages=(context:AgentCommandExecutionContext)=>new NativeAdoptedImages({root:options.root,resources:options.resources,artifacts:options.artifacts,...(options.inspectImage?{inspectImage:options.inspectImage}:{}),authorize:async(admission,_signal,mode)=>{const owned=await options.binding.resolve(context,mode==="write"?"execute":"lookup");await owned.revalidate();const owner=await new FileWorkspaceOwnerStore(options.root).get(owned.task_session_id),command=assetWorkspaceCommandSchema.parse(context.request.input);if(command.operation!=="adopt"||admission.request.id!==operationId(context)||hash(admission.request.version)!==hash(command.version)||admission.request.target_work.id!==owned.original.document.id||hash(admission.request.target_scope)!==hash(owned.access.task_scope)||!owner||owner.revoked||owner.source_read_revoked||owner.task_id!==admission.request.target_task_id)throw Error("asset_hydration_target_scope_denied");}});
 const adopter=(command:Extract<import("@onepix/agent-contracts").AssetWorkspaceCommandV1,{operation:"adopt"}>,context:AgentCommandExecutionContext,check:(version?:AssetVersionRefV1)=>Promise<import("@onepix/agent-contracts").AssetWorkspaceAdmissionV1>,preflightOnly=false)=>{
   const authority=new DualScopeAssetAdoptionAuthority({source:{authorize:async version=>{const proof=await check(version);if(!proof.source_root)throw Error("asset_source_scope_denied");return{version,root_binding:proof.source_root,authorization_digest:hash(proof)};}},target:{authorize:async request=>{const proof=await check();if(request.target_task_id!==proof.task_id||hash(request.target_work)!==hash(proof.work)||hash(request.target_scope)!==hash(proof.target_scope))throw Error("asset_target_scope_denied");return{target_task_id:proof.task_id,target_work:proof.work,target_scope:proof.target_scope,admission_digest:hash(proof)};}}});
   const forbid=async():Promise<never>=>{throw Error("asset_preflight_has_no_effect_authority");};
   return new AssetAdoptionService({authority,store:preflightOnly?{load:id=>adoptions.load(id),reject:(a,r)=>adoptions.reject(a,r),reserve:forbid,recordEntry:forbid,commit:forbid}:adoptions,source:{open:async()=>{
    const publication=await publications.findPublication(command.version),before=await publications.loadLocation(command.version);
    await options.packages.verifyPublication(publication,context.signal,before.binding,"current");
    const location=await publications.loadLocation(command.version);
    return{publication,manifest:await options.packages.open(publication,context.signal,location.binding),location};
   },read:async(_a,entry,signal)=>options.packages.readEntry(await publications.findPublication(command.version),entry,signal),withStream:async(_a,entry,consume,signal)=>options.packages.withEntry(await publications.findPublication(command.version),entry,consume,signal)},target:new NativeAssetAdoptionMaterializer({resources:options.resources,artifacts:options.artifacts,revalidate:(admission,signal)=>authority.revalidate(admission,signal)})});
 };
 return createHostAssetCommandDefinitions({
  async execute(raw,context){
   const command=assetWorkspaceCommandSchema.parse(raw),owned=await options.binding.resolve(context,"execute");await owned.revalidate();
   const denied=await rejection(command,owned);if(denied)return denied;
   const maintenance=["copy","edit","archive","restore","import","promote","rebind"].includes(command.operation);
   let sourceTarget:{name:string;name_ambiguous?:true|undefined}|undefined;
   const management=async()=>{if(!maintenance)return;const evidence=owned.management_evidence,prior=evidence?await managementAdmissions.read({execution:owned,evidence,command,target_scope:assetManagementTargetScope(command,owned.access.task_scope)}):undefined;
    sourceTarget=await assetManagementSourceTarget(command,assetManagementReadScopes(owned.access.task_scope,owned.original.local_tool_policy),prior,{list:scope=>catalog.list(scope),archived:async version=>(await references.lifecycle(version)).archived});return requireAssetManagementIntent(owned,command,owned.original.local_tool_policy,sourceTarget);};
   const managementEvidence=await management();
   const request={session_id:owned.task_session_id,action_id:owned.action.event_id,command};
   const admission=async(version?:AssetVersionRefV1)=>{
    await owned.revalidate();await management();const proof=assetWorkspaceAdmissionSchema.parse(await options.bridge.assetAdmission({...request,...(version?{read_version:version}:{})},context.signal));
    if(proof.preflight_only||proof.task_session_id!==owned.task_session_id||proof.action_id!==owned.action.event_id||proof.action_digest!==hash(owned.action)||proof.request_digest!==hash(command)||proof.work.id!==owned.original.document.id||(command.operation!=="promote"&&hash(proof.target_scope)!==hash("version"in command&&["edit","archive","restore","rebind"].includes(command.operation)?command.version.scope:owned.access.task_scope)||command.operation==="promote"&&proof.target_scope.kind!=="global"))throw Error("asset_host_admission_mismatch");
    return proof;
   };
   const initial=await admission();
   const check=async(version?:AssetVersionRefV1)=>{const proof=await admission(version);if(hash({...proof,source_root:undefined})!==hash({...initial,source_root:undefined}))throw Error("asset_host_authority_changed");return proof;};
   let managementAdmission:AssetManagementAdmission|undefined;
   if(managementEvidence){managementAdmission=await managementAdmissions.admit({execution:owned,evidence:managementEvidence,command,target_scope:initial.target_scope,...(sourceTarget?{source_target:sourceTarget}:{})},async()=>{await check();});const prior=await managementAdmissions.result(managementAdmission);if(prior!==undefined)return prior;
    const original={...owned,action:managementAdmission.action},retained=await lifecycleLookup(command,original)??await options.flows?.lookup(command,original);if(retained?.status==="succeeded")return assetManagementReceipt(managementAdmission,retained.output);
    managementAdmissions.assertOriginalAction(managementAdmission,owned);
   }
   const complete=async(output:unknown)=>{const result=managementAdmission?assetManagementReceipt(managementAdmission,output):output;if(managementAdmission)await managementAdmissions.complete(managementAdmission,result,async()=>{await check();});return result;};
   const location=new AssetLocationService(new AssetLocationOwner({publications,reader:options.packages,authorize:async version=>{const proof=await check(version);if(!proof.source_root)throw Error("asset_source_scope_denied");return proof.source_root;}}));
   if(command.operation==="query"){for(const scope of initial.source_scopes){await check();await catalog.rebuild(scope,await publications.listRetained(scope),context.signal);}
   return new AssetCatalogService(new AssetCatalogOwner({store:catalog,scopes:async()=>{await check();return initial.source_scopes;},publication:async version=>{await check(version);return publications.findPublication(version);},status:(version,signal)=>location.verify(version,signal),archived:async version=>(await references.lifecycle(version)).archived,assessment:async version=>{const publication=await publications.findPublication(version),state=await publications.load(publication.operation_id);return state?.intent.manifest.evidence.some(item=>item.trust==="imported-claim"&&item.kind==="assessment")?"imported-claim":"unassessed";}})).query(command.query,context.signal);}
   if(command.operation==="impact"){const lifecycle=new AssetLifecycleService({references,authorize:async version=>{await check(version);},visibleScope:scope=>initial.source_scopes.some(visible=>hash(scope)===hash(visible))});return{schema_version:1,version:command.version,lifecycle:await references.lifecycle(command.version).then(({revision,archived})=>({revision,archived})),references:await lifecycle.deletionImpact(command.version)};}
   if(command.operation==="archive"||command.operation==="restore"){const receipt=await references.transitionLifecycle(command.version,{operation_id:lifecycleOperation(owned),request_digest:hash({command,action:owned.action}),expected_revision:command.expected_lifecycle_revision,archived:command.operation==="archive"},async()=>{await check(command.version);});return complete(lifecycleOutput(command,receipt));}
   if(command.operation==="rebind"){await location.rebind({version:command.version,expected_revision:command.expected_revision},context.signal);return complete({schema_version:1,status:"rebound",version:command.version});}
   if(command.operation==="export"||command.operation==="import"||command.operation==="register"||command.operation==="promote"||command.operation==="copy"||command.operation==="edit"){if(!options.flows)throw Error("asset_command_flow_unavailable");return complete(await options.flows.execute(command,owned,initial,async()=>{await check();},context.signal));}
   const requestAdoption={schema_version:1 as const,id:operationId(context),version:command.version,target_task_id:initial.task_id,target_work:initial.work,target_scope:initial.target_scope};
   const receipt=await adopter(command,context,check).adopt(requestAdoption,context.signal);const asset_package=await hydration(context).prepare(receipt.id,context.signal),adopted_images=await adoptedImages(context).prepare(receipt.id,context.signal);return{...receipt,...(asset_package?{asset_package}:{}),...(adopted_images.length?{adopted_images}:{})};
  },
  async settlePreflight(raw,context){
   const command=assetWorkspaceCommandSchema.parse(raw);if(command.operation!=="adopt"){if(command.operation!=="promote"&&command.operation!=="copy")return undefined;const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();return options.flows?.settlePreflight?.(command,owned,context.signal);}
   const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();
   // Existing state must be handled by original lookup/reconciliation, including corruption.
   if(await adoptions.load(operationId(context)))return undefined;

    // Every target write requires the original adoption reservation. Under that
    // fence, source-only preflight can settle an old pre-effect unknown; CAS
    // refuses a rejection if another executor already reserved the original.
    const proof=async(version?:AssetVersionRefV1)=>{
     await owned.revalidate();const value=assetWorkspaceAdmissionSchema.parse(await options.bridge.assetAdmission({preflight_only:true,session_id:owned.task_session_id,action_id:owned.action.event_id,command,...(version?{read_version:version}:{})},context.signal));
     if(value.preflight_only!==true||value.task_session_id!==owned.task_session_id||value.action_id!==owned.action.event_id||value.action_digest!==hash(owned.action)||value.request_digest!==hash(command)||value.work.id!==owned.original.document.id||hash(value.target_scope)!==hash(owned.access.task_scope))throw Error("asset_host_admission_mismatch");return value;
    };
    const initial=await proof(),check=async(version?:AssetVersionRefV1)=>{const value=await proof(version);if(hash({...value,source_root:undefined})!==hash({...initial,source_root:undefined}))throw Error("asset_host_authority_changed");return value;};
    const rejection=await adopter(command,context,check,true).preflight({schema_version:1,id:operationId(context),version:command.version,target_task_id:initial.task_id,target_work:initial.work,target_scope:initial.target_scope},context.signal);
    return rejection?{code:rejection.code,message:rejection.message,retryable:rejection.retryable}:undefined;

  },
  async reconcile(raw,context){const command=assetWorkspaceCommandSchema.parse(raw);if(command.operation!=="adopt"){const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();const denied=await rejection(command,owned);if(denied)return{status:"succeeded",output:denied};return await managementLookup(command,owned)??await lifecycleLookup(command,owned)??options.flows?.lookup(command,owned,context.signal);}const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();
   const state=await adoptions.load(operationId(context));
   if(state&&(state.admission.request.target_work.id!==owned.original.document.id||hash(state.admission.request.version)!==hash(command.version)||hash(state.admission.request.target_scope)!==hash(owned.access.task_scope)))throw Error("asset_adoption_original_conflict");
   if(state?.rejection)return{status:"failed",output:state.rejection};
   if(!state?.receipt)return undefined;const imageOwner=adoptedImages(context),rejected=await imageOwner.rejection(state.id,context.signal);if(rejected)return{status:"failed",output:rejected};try{const asset_package=await hydration(context).prepare(state.id,context.signal),adopted_images=await imageOwner.prepare(state.id,context.signal);return{status:"succeeded",output:{...state.receipt,...(asset_package?{asset_package}:{}),...(adopted_images.length?{adopted_images}:{})}};}catch(error){const failure=await imageOwner.rejection(state.id,context.signal);if(failure)return{status:"failed",output:failure};throw error;}},
  async lookup(raw,context){
   const command=assetWorkspaceCommandSchema.parse(raw);if(command.operation!=="adopt"){const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();const denied=await rejection(command,owned);if(denied)return{status:"succeeded",output:denied};return await managementLookup(command,owned)??await lifecycleLookup(command,owned)??options.flows?.lookup(command,owned,context.signal);}
   const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();const state=await adoptions.load(operationId(context));
   if(state&&(state.admission.request.target_work.id!==owned.original.document.id||hash(state.admission.request.version)!==hash(command.version)))throw Error("asset_adoption_original_conflict");
   if(state?.rejection)return{status:"failed",output:state.rejection};
   if(!state?.receipt)return undefined;
   if(state.receipt.target_work.id!==owned.original.document.id||hash(state.receipt.version)!==hash(command.version))throw Error("asset_adoption_original_conflict");
   const rejectedImage=await adoptedImages(context).rejection(state.id,context.signal);if(rejectedImage)return{status:"failed",output:rejectedImage};
   const target=new NativeAssetAdoptionMaterializer({resources:options.resources,artifacts:options.artifacts,revalidate:async()=>{throw Error("lookup_has_no_effect_authority");}});
   for(const entry of state.receipt.entries)await target.verify(state.admission,entry,context.signal);
   const packageOwner=hydration(context),asset_package=await packageOwner.read(state.id,context.signal);if(!asset_package&&await packageOwner.isPackage(state.id,context.signal))return undefined;const imageOwner=adoptedImages(context),adopted_images=(await imageOwner.read(state.id,context.signal)).map(adoptedImageReference);if(!adopted_images.length&&await imageOwner.isImage(state.id,context.signal))return undefined;return{status:"succeeded",output:{...state.receipt,...(asset_package?{asset_package}:{}),...(adopted_images.length?{adopted_images}:{})}};
  }
 });
}
