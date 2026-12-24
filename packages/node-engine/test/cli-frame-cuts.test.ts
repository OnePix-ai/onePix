import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { DesktopCompletedCompositionPublication } from "../src/internal/utility/composition/completed-publication.js";
import { pipelineRequestSchema, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import { TaskResourceStore } from "@onepix/persistence";
import { createStandaloneCreationHost } from "../src/standalone.js";

it("binds a clip, preflights a seam, renders in the local kernel and verifies the adopted project export", async()=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),"onepix-cut-"));
  const dir=join(home,"project");
  await mkdir(dir);
  const install={schema_version:1,onePixRoot:join(home,".onepix"),repositoryRoot:resolve("."),
    resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard/"+process.platform+"-"+process.arch),
    documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development"};
  let host=await createStandaloneCreationHost(install);
  try{
    const {project_id}=(await host.execute({command:"register-root",input:{schema_version:1,path:dir,display_name:"Cuts"}})).value as {project_id:string};
    expect(project_id).toBeTruthy();
    const workspace={output_policy:"project" as const,project_id,display_title:"Cut test"};
    const task_id="task_"+"b".repeat(26);
    execFileSync(resolve(".cache/ffmpeg/"+process.platform+"-"+process.arch+"/ffmpeg"),["-loglevel","error","-f","lavfi","-i","color=red:s=160x96:r=24","-f","lavfi","-i","sine=f=200:r=48000","-t","1","-c:v","libx264","-bf","0","-c:a","aac",join(dir,"source.mp4")]);
    const {resource}=(await host.execute({command:"file-reference",input:{schema_version:1,task_id,kind:"pipeline",purpose:"compose",scope:{kind:"project",project_id},workspace,relative_path:"source.mp4"}})).value as {resource:ResourceRef};
    const sheet={episode_id:"E01",width:160,height:96,fps:{numerator:24,denominator:1},
      clips:[{shot_id:"13",video:resource,source_start_frame:0,duration_frames:12},
        {shot_id:"14",take_id:"B",video:resource,source_start_frame:12,duration_frames:11,audio:"original"}]};
    const request=(input:unknown,id=task_id)=>({task_id:id,workspace,input:pipelineRequestSchema.parse({
      schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input,
    })});
    const preview=request({...sheet,range:{start_frame:8,end_frame:16}});
    const check=await host.execute({command:"preflight",input:preview});
    expect(check,JSON.stringify(check)).toMatchObject({status:"ready",value:{ready:true,estimated_new_video_calls:0,duration_frames:23,render_frames:8,seams:[{frame:12}]}});
    const invalid=request({...sheet,clips:[{...sheet.clips[1],duration_frames:13}]});
    expect(await host.execute({command:"preflight",input:invalid})).toMatchObject({status:"failed",value:{ready:false,issues:[{shot_id:"14",source:"video"},{shot_id:"14",source:"audio"}]}});
    const start=await host.execute({command:"start",input:preview});
    expect(start.status,JSON.stringify(start)).toBe("completed");
    await host.close();
    host=await createStandaloneCreationHost(install);
    const replay=await host.execute({command:"start",input:preview});
    expect(replay.status).toBe("completed");
    await expect(host.execute({command:"start",input:request(sheet)})).rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
    const {task_session_id}=replay.value as {task_session_id:string};
    const {document_revision,artifacts}=(await host.execute({command:"artifacts",input:{schema_version:1,task_session_id}})).value as {document_revision:number;artifacts:{artifact:ArtifactRef}[]};
    expect(artifacts).toMatchObject([{availability:"ready",final:true}]);
    const artifact=artifacts[0]!.artifact;
    const exported=await host.execute({command:"export",input:{schema_version:1,task_session_id,document_revision,artifact}});
    expect(exported.status).toBe("completed");
    expect((await stat((exported.value as {output_absolute_path:string}).output_absolute_path)).size).toBeGreaterThan(0);
    const next=request({...sheet,clips:[{shot_id:"intro",video:artifact,source_start_frame:0,duration_frames:8},...sheet.clips]},"task_"+"c".repeat(26));
    expect(await host.execute({command:"preflight",input:next})).toMatchObject({value:{ready:true,render_frames:31}});
    expect(await host.execute({command:"preflight",input:{...next,workspace:{output_policy:"global",display_title:"Elsewhere"}}})).toMatchObject({value:{ready:false}});
    // The media bytes and final checkpoint exist when the project publisher goes away.
    // The next process must only publish that result, without reopening the inputs.
    const failure=vi.spyOn(DesktopCompletedCompositionPublication.prototype,"isStagePreviewBeforeCompletion")
      .mockRejectedValueOnce(Error("publication unavailable"));
    const stopped=await host.execute({command:"start",input:next}).finally(()=>failure.mockRestore());
    expect(stopped).toMatchObject({value:{progress:{next_action:"resume",retry_generation:false,checkpoint_stage:"finalize"}}});
    const {progress}=stopped.value as {progress:{lookup:{schema_version:1,task_id:string,task_session_id:string}}};
    const sources=vi.spyOn(TaskResourceStore.prototype,"withStream");
    try {
      expect((await host.execute({command:"resume",input:progress.lookup})).status).toBe("completed");
      expect(sources).not.toHaveBeenCalled();
    } finally { sources.mockRestore(); }
  }finally{await host.close();await rm(home,{recursive:true,force:true});}
},480_000);
