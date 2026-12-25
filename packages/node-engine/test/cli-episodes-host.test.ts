import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { creationCliSchemas } from "@onepix/agent-execution";
import { pipelineRequestSchema, type ResourceRef } from "@onepix/domain";
import { createStandaloneCreationHost } from "../src/standalone.js";

it("admits a project-bound existing take without a provider and restores its series index after restart", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-episode-host-"));
  const project = join(home,"project");
  await mkdir(project);
  const target = process.platform + "-" + process.arch;
  const install = {schema_version:1,onePixRoot:join(home,".onepix"),repositoryRoot:resolve("."),
    resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",target),
    documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development"};
  let host = await createStandaloneCreationHost(install);
  try {
    const { project_id } = (await host.execute({command:"register-root",input:{schema_version:1,path:project,display_name:"Film"}})).value as {project_id:string};
    const workspace = {project_id,output_policy:"project" as const,display_title:"EP1"};
    execFileSync(resolve(".cache/ffmpeg",target,"ffmpeg"),["-loglevel","error","-f","lavfi","-i","color=red:s=160x96:r=24","-t","1","-c:v","libx264",join(project,"shot.mp4")]);
    const {resource} = (await host.execute({command:"file-reference",input:{schema_version:1,kind:"pipeline",
      task_id:"task_"+"b".repeat(26),relative_path:"shot.mp4",scope:{kind:"project",project_id},workspace}})).value as {resource:ResourceRef};
    const request = (source:unknown, preflight_digest?:string) => ({task_id:"task_"+"c".repeat(26), workspace,
      input:pipelineRequestSchema.parse({schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:{
        schema_version:1,series_id:"M",requested_episode_ids:["E01"],max_new_video_calls:0,
        episodes:[{episode_id:"E01",shots:[{shot_id:"S14",take_id:"B",source}]}],...(preflight_digest && {preflight_digest}),
      }})});
    const source = {kind:"locked",resource};
    const draft = await host.execute({command:"preflight",input:request({kind:"generate"})});
    expect(draft).toMatchObject({status:"failed",value:{shots:[{shot_id:"S14",task_id:expect.stringMatching(/^task_/)}]}});
    const wrong = {kind:"locked",resource:{...resource,digest:"0".repeat(64)}};
    expect(await host.execute({command:"preflight",input:request(wrong)})).toMatchObject({status:"failed",value:{issues:[{code:"LOCKED_SOURCE_UNAVAILABLE"}]}});
    const plan = await host.execute({command:"preflight",input:request(source)});
    expect(plan).toMatchObject({status:"ready",value:{estimated_new_video_calls:0,preflight_digest:expect.any(String)}});
    const signed = request(source,(plan.value as {preflight_digest:string}).preflight_digest);
    expect(await host.execute({command:"start",input:signed})).toMatchObject({status:"completed",value:{shots:[{resource,status:"completed"}]}});
    await host.close();
    host=await createStandaloneCreationHost(install);
    expect(await host.execute({command:"status",input:{schema_version:1,task_id:signed.task_id}})).toMatchObject({status:"completed"});
    const input = creationCliSchemas["episode-status"].parse({schema_version:1,project_id,series_id:"M",episode_id:"E01",shot_id:"S14"});
    expect(await host.execute({command:"episode-status",input})).toMatchObject({status:"ready",value:{shots:[{take_id:"B",resource}]}});
    expect(await host.execute({command:"episode-status",input:{...input,project_id:"project_"+"f".repeat(26)}}))
      .toMatchObject({status:"unknown",value:{shots:[]}});
    // A batch ID is already visible via status and cannot name a second work.
    await expect(host.execute({command:"file-reference",input:{schema_version:1,kind:"pipeline",
      task_id:signed.task_id,relative_path:"shot.mp4",scope:{kind:"project",project_id},workspace}}))
      .rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
    const compose = {task_id:signed.task_id,workspace,input:pipelineRequestSchema.parse({
      schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{
        episode_id:"E01",width:160,height:96,fps:{numerator:24,denominator:1},
        clips:[{shot_id:"S14",video:resource,source_start_frame:0,duration_frames:12}],
      },
    })};
    expect(await host.execute({command:"preflight",input:compose})).toMatchObject({
      status:"failed",value:{ready:false,issues:[{code:"IDENTITY_CONFLICT",path:["task_id"]}]},
    });
    await expect(host.execute({command:"start",input:compose})).rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
    expect(await host.execute({command:"start",input:signed})).toMatchObject({
      status:"completed",value:{shots:[{resource,status:"completed"}]},
    });
  } finally {
    await host.close();
    await rm(home,{recursive:true,force:true});
  }
},150_000);
