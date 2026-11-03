import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {creationAdmissionIdentity,creationAdmissionSchema,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {resourceRefSchema,seriesCreationDocumentSchema,type TaskWorkspaceRecordV1} from "@onepix/domain";
import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
import {NativeSeriesHost} from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";

it.each([false,true])("publishes a project series into its selected global destination (source owner=%s)",async withOwner=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-series-destination-")));
 try{
  const f=await seriesProductionFixture(),project_id=f.input.manifest.project_id,id=`task_session_${"p".repeat(26)}`,task_id="task_series_global",ownerId="task_series_source",at="2026-11-03T00:00:00Z";
  const document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"Original series",objective:"Original episodes",language:"zh"},artifacts:[],resource_bindings:[],series:{}});
  const identity="nfi1:windows:0000000000000001:00000000000000000000000000000002";
  const owner=withOwner?await new FileWorkspaceOwnerStore(root).create({schema_version:2,session_id:id,original_sha256:"a".repeat(64),source:"initialization",source_operation_id:"initialize",task_id:ownerId,root_id:`root_${project_id}`,root_identity:identity,root_revision:2,scope:{kind:"project",project_id},created_at:at,writable_prefixes:[],revision:0,revoked:false}):undefined;
  const request={schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:f.input};
  const raw=creationAdmissionSchema.parse({schema_version:2,task_id,task_session_id:id,operation_id:"series_global",scope:"project",project_id,document,input_revision:0,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"},source:{kind:"direct"},intent_journal_revision:null,input_digest:productionDigest(request),identity_digest:"b".repeat(64),admitted_at:at,...(owner?{workspace_output_owner:{schema_version:1,task_session_id:id,task_id:ownerId,original_sha256:owner.original_sha256}}:{})});
  const admission={...raw,identity_digest:productionDigest(creationAdmissionIdentity(raw))};
  const workspace:TaskWorkspaceRecordV1={schema_version:1,task_id,created_at:at,updated_at:at,display_title:"Global delivery",output_policy:"global",project_id};
  let output_policy:"global"|"project"="global";
  const metadata={get:async()=>({schema_version:1,task_session_id:id,kind:"agent",phase:"running",revision:0,created_at:at,updated_at:at,display_title:"Global delivery",output_policy,project_id,agent_session_ids:[],run_task_ids:[task_id]})};
  const entry={dependencies:{metadata,workspaces:{load:async()=>({...workspace,task_id:ownerId,output_policy:"project"})}}};
  const host=new NativeSeriesHost({root,entry:()=>entry} as never);
  const authorize=vi.spyOn(host,"authorize").mockResolvedValue(undefined);
  const env={schema_version:1,project_id,root_identity:identity,revision:2,manifest:resourceRefSchema.parse({schema_version:1,task_id,id:`res_${"m".repeat(26)}`,digest:"c".repeat(64)}),provider_snapshot_digest:"d".repeat(64)};
  const stages=vi.spyOn(host as unknown as {stages(root:CreationAdmissionV2):{readSnapshot():Promise<unknown>}},"stages").mockReturnValue({readSnapshot:async()=>env});
  try{
   const result=await host.publicationOwner(admission,workspace);
   expect(result).toMatchObject({output_owner_task_id:withOwner?ownerId:task_id,workspace:{task_id:withOwner?ownerId:task_id,output_policy:"global",project_id}});
   expect(result).not.toHaveProperty("expected_root_identity");
   expect(result).not.toHaveProperty("expected_root_revision");
   output_policy="project";
   await expect(host.publicationOwner(admission,workspace)).rejects.toThrow("series_publication_scope_revoked");
  }finally{authorize.mockRestore();stages.mockRestore();}
 }finally{await rm(root,{recursive:true,force:true});}
});
