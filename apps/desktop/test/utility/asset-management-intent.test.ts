import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {assetWorkspaceCommandSchema,type AssetWorkspaceCommandV1} from "@onepix/agent-contracts";
import type {ResourceScope} from "@onepix/domain";
import {requireAssetManagementIntent} from "../../../../packages/node-engine/src/internal/utility/assets/management-authority.js";
const globalScope={kind:"global" as const},project={kind:"project" as const,project_id:`project_${"a".repeat(26)}`},version={scope:globalScope,asset_id:"cup",revision:1,digest:"a".repeat(64)},policy={asset_access:{read_global:true,write_global:false,read_projects:[project.project_id]},asset_publication:{write_global:false}};
const execution=(message:string,scope:ResourceScope=globalScope)=>({task_session_id:"task_session_"+"a".repeat(26),access:{actor:"agent" as const,task_scope:scope,allow_global:true,allow_global_write:false},management_evidence:{task_session_id:"task_session_"+"a".repeat(26),event_id:"original_user",sequence:1,message,digest:createHash("sha256").update(message).digest("hex"),scope}});
it.each(["archive","restore","edit","rebind","copy"] as const)("issues only the requested %s global maintenance authority from authentic user intent",operation=>{
 const command={schema_version:1,operation,version,...(operation==="archive"||operation==="restore"?{expected_lifecycle_revision:0}:operation==="edit"?{name:"New cup"}:operation==="rebind"?{expected_revision:0}:{asset_id:"copy_cup"})} as AssetWorkspaceCommandV1;
 expect(requireAssetManagementIntent(execution(`${operation} Cup asset in the library`),command,policy,"Cup")?.event_id).toBe("original_user");
});
it("does not derive global writes from generic work, model assertions, read access or an implicit project-to-global request",()=>{
 const command={schema_version:1 as const,operation:"archive" as const,version,expected_lifecycle_revision:0};
 expect(()=>requireAssetManagementIntent(execution("Create a video with Cup"),command,policy,"Cup")).toThrow("creation_management_action_not_authorized");
 expect(()=>requireAssetManagementIntent({...execution("Archive Cup asset"),management_evidence:undefined},command,policy,"Cup")).toThrow("creation_management_original_evidence_required");
 expect(()=>requireAssetManagementIntent(execution("Archive Cup asset",project),command,policy,"Cup")).toThrow("creation_management_global_scope_not_requested");
 expect(()=>requireAssetManagementIntent(execution("Archive Cup asset"),command,{...policy,asset_access:{...policy.asset_access,read_global:false}},"Cup")).toThrow("asset_source_scope_denied");
 expect(requireAssetManagementIntent(execution("Archive global Cup asset",project),command,policy,"Cup")).toBeDefined();
});
it("requires original publication consent for private-project copy into a global task",()=>{
 const command={schema_version:1 as const,operation:"copy" as const,version:{...version,scope:project,asset_id:"private_cup"},asset_id:"published_cup"};
 expect(()=>requireAssetManagementIntent(execution("Copy private_cup asset to global"),command,policy,"Private cup")).toThrow("asset_private_global_publication_required");
 const publishing={...policy,asset_publication:{write_global:true}};
 expect(()=>requireAssetManagementIntent(execution("Copy private_cup asset"),command,publishing,"Private cup")).toThrow("asset_private_global_publication_required");
 expect(()=>requireAssetManagementIntent(execution('Publish private_cup asset with label "global"'),command,publishing,"Private cup")).toThrow("asset_private_global_publication_required");
 expect(requireAssetManagementIntent(execution("Copy private_cup asset to global"),command,publishing,"Private cup")).toBeDefined();
 expect(()=>requireAssetManagementIntent(execution("Copy private_cup asset to global"),command,{...publishing,asset_access:{...policy.asset_access,read_projects:[]}},"Private cup")).toThrow("asset_source_scope_denied");
});

it("requires explicit ID for an ambiguous source name that collides with its exact ID",()=>{
 const command={schema_version:1 as const,operation:"copy" as const,version,asset_id:"another_copy"},source={name:"Cup",name_ambiguous:true};
 expect(()=>requireAssetManagementIntent(execution("Copy Cup asset"),command,policy,source)).toThrow("creation_management_target_not_identified");
 expect(requireAssetManagementIntent(execution("Copy asset id cup"),command,policy,source)).toBeDefined();
});

it("requires private publication consent before a project task can replace global media",()=>{
 const command=assetWorkspaceCommandSchema.parse({schema_version:1,operation:"edit",version,replacement:{resource:{schema_version:1,task_id:`task_${"p".repeat(26)}`,id:`res_${"p".repeat(26)}`,digest:"b".repeat(64)}}});
 expect(()=>requireAssetManagementIntent(execution("Edit global Cup asset to replace media",project),command,policy,"Cup")).toThrow("asset_private_global_publication_required");
 const publishing={...policy,asset_publication:{write_global:true}};
 expect(requireAssetManagementIntent(execution("Edit global Cup asset to replace media",project),command,publishing,"Cup")).toBeDefined();
 expect(()=>requireAssetManagementIntent(execution("Publish global Cup asset with replacement media",project),command,publishing,"Cup")).toThrow("creation_management_action_not_authorized");
 expect(()=>requireAssetManagementIntent(execution("Edit global wrong_asset to replace media",project),command,publishing,"Cup")).toThrow("creation_management_target_not_identified");
 expect(()=>requireAssetManagementIntent(execution("Edit Cup asset to replace media",project),command,publishing,"Cup")).toThrow("asset_private_global_publication_required");
 expect(requireAssetManagementIntent(execution("Edit global Cup asset name",project),{schema_version:1,operation:"edit",version,name:"Renamed"},policy,"Cup")).toBeDefined();
});
