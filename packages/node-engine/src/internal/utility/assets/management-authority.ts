import {sameResourceScope,creationManagementDirectText} from "@onepix/domain";
import type {AssetWorkspaceCommandV1} from "@onepix/agent-contracts";
import {CreationManagementIntentError,requireCreationManagementIntent,type CreationManagementExecution} from "../resources/resource-management-intent.js";
interface AssetManagementPolicy {
 readonly asset_access?: {readonly read_global:boolean;readonly write_global:boolean;readonly read_projects?:readonly string[]|undefined}|undefined;
 readonly asset_publication?: {readonly write_global:boolean}|undefined;
}
/** Per-operation authority comes only from host-authenticated original user bytes, never a read grant. */
export function requireAssetManagementIntent(execution:CreationManagementExecution,command:AssetWorkspaceCommandV1,policy:AssetManagementPolicy|undefined,sourceName?:string|{name:string;name_ambiguous?:boolean|undefined}){
 if(!["copy","edit","archive","restore","import","promote","rebind"].includes(command.operation))return undefined;
 const source="version"in command?command.version.scope:undefined;
 if(source&&(source.kind==="global"?policy?.asset_access?.read_global!==true:!sameResourceScope(source,execution.access.task_scope)&&!policy?.asset_access?.read_projects?.includes(source.project_id)))throw new CreationManagementIntentError("asset_source_scope_denied");
 const scope="version"in command&&["edit","archive","restore","rebind"].includes(command.operation)?command.version.scope:command.operation==="promote"?{kind:"global" as const}:execution.access.task_scope;
 const target="version"in command?{id:command.version.asset_id,scope:command.version.scope,...(sourceName?typeof sourceName==="string"?{name:sourceName}:sourceName:{})}:"asset_id"in command?{id:command.asset_id}:undefined;
 const privatePublication=scope.kind==="global"&&(command.operation==="copy"&&source?.kind==="project"||command.operation==="edit"&&command.replacement!==undefined&&execution.access.task_scope.kind==="project");
 if(privatePublication&&(!policy?.asset_publication?.write_global||!/全局|\bglobal\b/iu.test(creationManagementDirectText(execution.management_evidence?.message??"")??"")))throw new CreationManagementIntentError("asset_private_global_publication_required");
 // A global source can be maintained directly. A private source becoming global retains the publication gate.
 const directGlobal=scope.kind==="global"&&source?.kind==="global"&&["copy","edit","archive","restore","rebind"].includes(command.operation);
 const publicationGrant=command.operation==="promote"||command.operation==="import"||privatePublication?policy?.asset_publication?.write_global===true:false;
 return requireCreationManagementIntent({...execution,access:{...execution.access,allow_global:true,allow_global_write:directGlobal||publicationGrant}},{kind:"asset",action:command.operation,scope,...(target?{target}:{})});
}

export function assetManagementReadScopes(taskScope:import("@onepix/domain").ResourceScope,policy:AssetManagementPolicy|undefined){
 const scopes:import("@onepix/domain").ResourceScope[]=taskScope.kind!=="global"||policy?.asset_access?.read_global?[taskScope]:[];
 for(const project_id of policy?.asset_access?.read_projects??[])if(taskScope.kind!=="project"||taskScope.project_id!==project_id)scopes.push({kind:"project",project_id});
 if(policy?.asset_access?.read_global&&taskScope.kind!=="global")scopes.push({kind:"global"});return scopes;
}
