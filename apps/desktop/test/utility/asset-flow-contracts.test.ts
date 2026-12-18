import {expect,it} from "vitest";
import {assetWorkspaceCommandSchema,creationLocalToolPolicySchema,defaultCreationLocalToolPolicy} from "@onepix/agent-contracts";
import {creationAuthorizationSchema} from "@onepix/domain";
import {creationAssetPolicy, selectedMaterialEvidence} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-asset-policy.js";
it("accepts the full selection budget in both the original grant and the local tool policy", () => {
 const references=Array.from({length:64},(_,i)=>({asset_id:"m".repeat(124)+i,revision:1,digest:"c".repeat(64),
   scope:{kind:"project",project_id:`project_${"p".repeat(26)}`}}));
 const authorization=creationAuthorizationSchema.parse({schema_version:1,execution_policy:{mode:"direct"},
   capabilities:["creation.compose"],budget:{max_calls:null},assets:{publish_global:true,references}});
 expect(creationLocalToolPolicySchema.parse(creationAssetPolicy(defaultCreationLocalToolPolicy,authorization))
   .asset_access?.references).toEqual(references);
});

it("presents only exact selected material metadata to the Agent, separately from automatic discovery",async()=>{
 const scope={kind:"project" as const,project_id:`project_${"p".repeat(26)}`};
 const selected={scope,asset_id:"cup",revision:1,digest:"b".repeat(64)};
 const missing={...selected,asset_id:"bowl"};
 const row={version:selected,kind:"media" as const,name:"Teacup",selected:true,publication_operation_id:"src",
   view_ids:[],media:[{kind:"image" as const,byte_count:13,media_type:"image/png"}]};
 let calls=0;
 const catalog={async list(){calls++;return {revision:1,entries:[row,
   {...row,name:"Private sibling",version:{...selected,asset_id:"other"}},
   {...row,name:"Different version",version:{...missing,digest:"e".repeat(64)}}]};}};
 const signal=new AbortController().signal;
 expect(await selectedMaterialEvidence([],catalog,signal)).toEqual([]);
 expect(calls).toBe(0);
 expect(await selectedMaterialEvidence([missing,selected],catalog,signal)).toEqual([
   {version:missing,status:"unavailable"},{version:selected,status:"listed",name:"Teacup",kind:"image"},
 ]);
 expect(calls).toBe(1);
});
it("pins manual material versions without granting discovery over their projects", () => {
 const item = {asset_id:"cup",revision:2,digest:"c".repeat(64)};
 const references = [{...item,scope:{kind:"global"}}, ...["a","b"].map(letter =>
   ({...item,scope:{kind:"project",project_id:`project_${letter.repeat(26)}`}}))];
 const request = (refs:unknown[]) => ({schema_version:1,execution_policy:{mode:"direct"},
   capabilities:["creation.compose"],budget:{max_calls:null},assets:{publish_global:true,references:refs}});
 const selected = creationAuthorizationSchema.parse(request(references));
 const policy = creationLocalToolPolicySchema.parse(creationAssetPolicy(defaultCreationLocalToolPolicy,selected));
 expect(policy.asset_access).toEqual({...defaultCreationLocalToolPolicy.asset_access,read_projects:[],references});
 expect(creationAssetPolicy(policy,creationAuthorizationSchema.parse(request([]))).asset_access?.references??[]).toEqual([]);
 const {assets: _removed, ...withoutAssets} = selected;
 expect(creationAssetPolicy(policy,withoutAssets).asset_access).toEqual({...defaultCreationLocalToolPolicy.asset_access,read_projects:[]});
 for (const invalid of [[references[0],references[0]],[{...references[0],digest:"x"}],
   [{...references[0],path:"/private/file"}],Array.from({length:65},(_,revision)=>({...references[0],revision}))]) {
   expect(creationAuthorizationSchema.safeParse(request(invalid)).success).toBe(false);
 }
});
it("exposes bounded portable snapshots and ordinary-media registration while keeping scope host-owned",()=>{const resource={schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)},version={scope:{kind:"global"},asset_id:"cup",revision:1,digest:"b".repeat(64)};for(const value of [{schema_version:1,operation:"register",asset_id:"logo",name:"Logo",resource},{schema_version:1,operation:"export",version},{schema_version:1,operation:"import",asset_id:"local_cup",transfer:resource,entries:[{entry_id:"front",resource}]},{schema_version:1,operation:"promote",asset_id:"global_cup",version}])expect(assetWorkspaceCommandSchema.safeParse(value).success).toBe(true);expect(assetWorkspaceCommandSchema.safeParse({schema_version:1,operation:"register",asset_id:"x",name:"X",resource,target_scope:{kind:"global"}}).success).toBe(false);});
it("derives only explicitly selected project reads and global publication from native user submission",()=>{const id=`project_${"p".repeat(26)}`,authorization=creationAuthorizationSchema.parse({schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:null,cost_policy:{kind:"unknown_allowed"}},assets:{publish_global:true,read_project_ids:[id]}}),policy=creationAssetPolicy(defaultCreationLocalToolPolicy,authorization);expect(policy.asset_access?.read_projects).toEqual([id]);expect(policy.asset_publication?.write_global).toBe(true);expect(defaultCreationLocalToolPolicy.asset_access?.read_projects??[]).toEqual([]);});
