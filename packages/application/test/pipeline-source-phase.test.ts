import { expect,it } from "vitest";
import { pipelineSourceMaterializationSchema } from "@onepix/application";
import { artifactRefSchema,resourceRefSchema } from "@onepix/domain";
import { pipelineRunCompositionFixture } from "./pipeline-run-composition-fixture.js";

it("binds storyboard and bulk materialization to distinct exact original checkpoints",()=>{
 const original=pipelineRunCompositionFixture(),ref=resourceRefSchema.parse({schema_version:1,task_id:original.run.task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)}),artifact=artifactRefSchema.parse({schema_version:1,task_id:original.run.task_id,id:`art_${"a".repeat(26)}`,kind:"image",digest:ref.digest});
 const value={schema_version:1,id:"source_original",run:original.run,request:original.request,request_digest:original.request_digest,workspace:original.workspace,workspace_root_digest:original.workspace_root_digest,checkpoint_digest:original.checkpoint_digest,selection:{kind:"task-resource",ref},source:{kind:"task-resource",ref,display_name:"source.png",media_type:"image/png",size:12},intended:{artifact,path:`assets/${artifact.id}.png`}};
 for(const phase of ["storyboard","production"] as const){
  const checkpoint={...original.checkpoint,completed_stage:phase==="storyboard"?"initialize_storyboard":"prepare_production",next_stage:phase==="storyboard"?"prepare_production":"produce_assets"};
  expect(pipelineSourceMaterializationSchema.safeParse({...value,phase,checkpoint}).success).toBe(true);
  expect(pipelineSourceMaterializationSchema.safeParse({...value,phase:phase==="storyboard"?"production":"storyboard",checkpoint}).success).toBe(false);
  expect(pipelineSourceMaterializationSchema.safeParse({...value,phase,checkpoint:{...checkpoint,next_stage:"post_production"}}).success).toBe(false);
 }
 expect(pipelineSourceMaterializationSchema.safeParse({...value,phase:"production",checkpoint:{...original.checkpoint,completed_stage:"initialize_storyboard",next_stage:"produce_assets"}}).success).toBe(false);
});
