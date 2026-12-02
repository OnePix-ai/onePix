import {expect,it} from "vitest";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {buildResolvedStylePlan,standardSafeJsonRecordSchema} from "@onepix/application";
import {FsCheckpointStore} from "@onepix/persistence";
import {pipelineCheckpointSchema,styleSourceRevisionSchema,styleSelectionSchema,type ResourceRevisionRef} from "@onepix/domain";
import {loadPackagedCreationResources} from "../../src/utility/resources/packaged-inventory.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";

it("persists the actual packaged video style plan in a Standard checkpoint without changing its source digest",async({signal})=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-standard-style-checkpoint-"));
 try{
  const inventory=await loadPackagedCreationResources({root:join(root,"sources"),resourcesRoot:resolve("resources"),signal}),headers=await inventory.headers();
  const preset=headers.find(row=>row.metadata.ref.id==="onepix.1080x1920.video-default")!.metadata.ref,neutral=headers.find(row=>row.metadata.ref.id==="onepix-neutral.layout")!.metadata.ref;
  const sources:ReturnType<typeof styleSourceRevisionSchema.parse>[]=[],read=async(ref:ResourceRevisionRef):Promise<void>=>{
   if(sources.some(source=>compositionDigest(source.metadata.ref)===compositionDigest(ref)))return;
   const saved=await inventory.read(ref);expect(saved).toBeDefined();const source=styleSourceRevisionSchema.parse(saved!.content);sources.push(source);
   for(const dependency of source.metadata.dependencies)await read(dependency);
  };
  await read(preset);await read(neutral);
  expect(sources[0]!.metadata.summary).toBe("视频字幕安全区 / A cinematic frame with a disciplined caption-safe zone.");
  const task_id="task_packaged_video_style",plan=buildResolvedStylePlan({task_id,request_digest:"a".repeat(64),scope:{kind:"global"},root:preset,selection:styleSelectionSchema.parse({schema_version:1,preset}),neutral,sources,shots:["shot-1","shot-2","shot-3"].map(id=>({id,kind:"video" as const,existing:false,locked:false}))},compositionDigest);
  const context=standardSafeJsonRecordSchema.parse({resolved_style_plan:plan}),store=new FsCheckpointStore(join(root,"tasks"));
  const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",completed_stage:"plan_visuals",next_stage:"initialize_storyboard",request_sha256:"a".repeat(64),external_task_refs:{},context,updated_at:"2026-10-26T00:00:00Z"});
  await store.save(checkpoint);expect(await store.load(task_id)).toEqual(checkpoint);
  expect(plan.root).toEqual(preset);expect(context.resolved_style_plan).toEqual(plan);
 }finally{await rm(root,{recursive:true,force:true});}
},120_000);
