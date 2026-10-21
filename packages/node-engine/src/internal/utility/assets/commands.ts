import type {NativeAssetCommandFlows} from "./command-flows.js";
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
export function createCreatorAssetCommands(options:{root:string;flows?:Pick<NativeAssetCommandFlows,"execute"|"lookup">;binding:CreationResourceExecutionBinding;bridge:Pick<WorkspaceBridgeClient,"assetAdmission">;packages:NativeAssetPackageReader;resources:TaskResourceStore;artifacts:ArtifactStore;inspectImage?:ConstructorParameters<typeof NativeAssetPackageHydration>[0]["inspectImage"]}){
 const publications=new FileAssetPublicationStore(options.root),catalog=new FileAssetCatalogStore(options.root),references=new FileAssetReferenceStore(options.root),adoptions=new FileAssetAdoptionStore(options.root);
 const operationId=(context:AgentCommandExecutionContext)=>`asset_adopt_${hash({task:context.request.task_id,key:context.request.idempotency_key}).slice(0,40)}`;
 const hydration=(context:AgentCommandExecutionContext)=>new NativeAssetPackageHydration({adoptions,resources:options.resources,artifacts:options.artifacts,...(options.inspectImage?{inspectImage:options.inspectImage}:{}),manifest:async version=>{const publication=await publications.findPublication(version),state=await publications.load(publication.operation_id);if(!state?.receipt)throw Error("asset_hydration_publication_missing");return state.intent.manifest;},authorize:async(admission,_signal,mode)=>{const owned=await options.binding.resolve(context,mode==="write"?"execute":"lookup");await owned.revalidate();const owner=await new FileWorkspaceOwnerStore(options.root).get(owned.task_session_id),command=assetWorkspaceCommandSchema.parse(context.request.input);if(command.operation!=="adopt"||admission.request.id!==operationId(context)||hash(admission.request.version)!==hash(command.version)||admission.request.target_work.id!==owned.original.document.id||hash(admission.request.target_scope)!==hash(owned.access.task_scope)||!owner||owner.revoked||owner.task_id!==admission.request.target_task_id)throw Error("asset_hydration_target_scope_denied");}});
 return createHostAssetCommandDefinitions({
  async execute(raw,context){
   const command=assetWorkspaceCommandSchema.parse(raw),owned=await options.binding.resolve(context,"execute");await owned.revalidate();
   const request={session_id:owned.task_session_id,action_id:owned.action.event_id,command};
   const admission=async(version?:AssetVersionRefV1)=>{
    await owned.revalidate();const proof=assetWorkspaceAdmissionSchema.parse(await options.bridge.assetAdmission({...request,...(version?{read_version:version}:{})},context.signal));
    if(proof.task_session_id!==owned.task_session_id||proof.action_id!==owned.action.event_id||proof.action_digest!==hash(owned.action)||proof.request_digest!==hash(command)||proof.work.id!==owned.original.document.id||(command.operation!=="promote"&&hash(proof.target_scope)!==hash(owned.access.task_scope)||command.operation==="promote"&&proof.target_scope.kind!=="global"))throw Error("asset_host_admission_mismatch");
    return proof;
   };
   const initial=await admission();
   const check=async(version?:AssetVersionRefV1)=>{const proof=await admission(version);if(hash({...proof,source_root:undefined})!==hash({...initial,source_root:undefined}))throw Error("asset_host_authority_changed");return proof;};
   const location=new AssetLocationService(new AssetLocationOwner({publications,reader:options.packages,authorize:async version=>{const proof=await check(version);if(!proof.source_root)throw Error("asset_source_scope_denied");return proof.source_root;}}));
   if(command.operation==="query"){for(const scope of initial.source_scopes){await check();await catalog.rebuild(scope,await publications.listRetained(scope),context.signal);}
   return new AssetCatalogService(new AssetCatalogOwner({store:catalog,scopes:async()=>{await check();return initial.source_scopes;},publication:async version=>{await check(version);return publications.findPublication(version);},status:(version,signal)=>location.verify(version,signal),archived:async version=>(await references.lifecycle(version)).archived,assessment:async version=>{const publication=await publications.findPublication(version),state=await publications.load(publication.operation_id);return state?.intent.manifest.evidence.some(item=>item.trust==="imported-claim"&&item.kind==="assessment")?"imported-claim":"unassessed";}})).query(command.query,context.signal);}
   if(command.operation==="archive"){await new AssetLifecycleService({references,authorize:async version=>{await check(version);}}).archive(command.version);return{schema_version:1,status:"archived",version:command.version};}
   if(command.operation==="rebind"){await location.rebind({version:command.version,expected_revision:command.expected_revision},context.signal);return{schema_version:1,status:"rebound",version:command.version};}
   if(command.operation==="export"||command.operation==="import"||command.operation==="register"||command.operation==="promote"){if(!options.flows)throw Error("asset_command_flow_unavailable");return options.flows.execute(command,owned,initial,async()=>{await check();},context.signal);}
   const requestAdoption={schema_version:1 as const,id:operationId(context),version:command.version,target_task_id:initial.task_id,target_work:initial.work,target_scope:initial.target_scope};
   const authority=new DualScopeAssetAdoptionAuthority({source:{authorize:async version=>{const proof=await check(version);if(!proof.source_root)throw Error("asset_source_scope_denied");return{version,root_binding:proof.source_root,authorization_digest:hash(proof)};}},target:{authorize:async request=>{const proof=await check();if(request.target_task_id!==proof.task_id||hash(request.target_work)!==hash(proof.work)||hash(request.target_scope)!==hash(proof.target_scope))throw Error("asset_target_scope_denied");return{target_task_id:proof.task_id,target_work:proof.work,target_scope:proof.target_scope,admission_digest:hash(proof)};}}});
   const receipt=await new AssetAdoptionService({authority,store:adoptions,source:{open:async()=>{const publication=await publications.findPublication(command.version),location=await publications.loadLocation(command.version);return{publication,manifest:await options.packages.open(publication,context.signal),location};},read:async(_a,entry,signal)=>options.packages.readEntry(await publications.findPublication(command.version),entry,signal),withStream:async(_a,entry,consume,signal)=>options.packages.withEntry(await publications.findPublication(command.version),entry,consume,signal)},target:new NativeAssetAdoptionMaterializer({resources:options.resources,artifacts:options.artifacts,revalidate:(admission,signal)=>authority.revalidate(admission,signal)})}).adopt(requestAdoption,context.signal);const asset_package=await hydration(context).prepare(receipt.id,context.signal);return{...receipt,...(asset_package?{asset_package}:{})};
  },
  async reconcile(raw,context){const command=assetWorkspaceCommandSchema.parse(raw);if(command.operation!=="adopt"){const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();return options.flows?.lookup(command,owned);}const state=await adoptions.load(operationId(context));if(!state?.receipt)return undefined;const asset_package=await hydration(context).prepare(state.id,context.signal);return{status:"succeeded",output:{...state.receipt,...(asset_package?{asset_package}:{})}};},
  async lookup(raw,context){
   const command=assetWorkspaceCommandSchema.parse(raw);if(command.operation!=="adopt"){const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();return options.flows?.lookup(command,owned);}
   const owned=await options.binding.resolve(context,"lookup");await owned.revalidate();const state=await adoptions.load(operationId(context));
   if(!state?.receipt)return undefined;
   if(state.receipt.target_work.id!==owned.original.document.id||hash(state.receipt.version)!==hash(command.version))throw Error("asset_adoption_original_conflict");
   const target=new NativeAssetAdoptionMaterializer({resources:options.resources,artifacts:options.artifacts,revalidate:async()=>{throw Error("lookup_has_no_effect_authority");}});
   for(const entry of state.receipt.entries)await target.verify(state.admission,entry,context.signal);
   const packageOwner=hydration(context),asset_package=await packageOwner.read(state.id,context.signal);if(!asset_package&&await packageOwner.isPackage(state.id,context.signal))return{status:"running",output:{status:"hydrating",id:state.id}};return{status:"succeeded",output:{...state.receipt,...(asset_package?{asset_package}:{})}};
  }
 });
}
