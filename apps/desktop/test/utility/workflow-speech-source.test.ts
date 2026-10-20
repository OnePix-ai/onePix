import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {ArtifactStore} from "@onepix/application";
import {artifactRefSchema} from "@onepix/domain";
import type {VerifiedSpeechAudioProcessor} from "@onepix/media/node";
import {FsArtifactStore} from "@onepix/persistence";
import {expect,it,vi} from "vitest";

import {
  createComfyUiWorkflowResultMaterializer,
  createRunningHubWorkflowResultMaterializer,
} from "../../src/utility/provider/workflow-resources.js";
import {createUtilityWorkflowSpeechFinalizer} from "../../src/utility/speech/artifacts.js";
import {StandardArtifactManifestRegistry} from "../../src/utility/standard/media-service.js";

const taskId="task_workflow_speech_source";
const correlationId=`correlation_${"a".repeat(26)}`;
const bytes=new Uint8Array([1,2,3,4]);
const clock={now:()=>new Date("2026-10-20T00:00:00.000Z")};
type Provider="comfyui"|"runninghub";
type Defect="path"|"metadata"|"bytes"|"duplicate"|"cancel";

async function fixture(provider:Provider,defect?:Defect){
  const root=await mkdtemp(join(tmpdir(),"onepix-workflow-speech-source-"));
  const artifacts=new FsArtifactStore(join(root,"tasks"),clock);
  const manifest=new StandardArtifactManifestRegistry(),controller=new AbortController();
  let sequence=0;
  const ids={nextArtifactId:()=>`art_${String(++sequence).padStart(26,"0")}`,nextCorrelationId:()=>correlationId};
  const store:ArtifactStore={
    put:input=>artifacts.put(input),
    get:(id,path)=>artifacts.get(id,path),
    async list(id){
      const records=await artifacts.list(id);
      if(defect==="path")return records.map(record=>({...record,path:"unrelated/same-bytes.wav"}));
      if(defect==="metadata")return records.map(record=>({...record,created_at:"2026-10-20T00:00:01.000Z"}));
      if(defect==="duplicate")return [...records,...records];
      return records;
    },
    async getVerified(record){
      if(defect==="bytes")return new Uint8Array([9,9,9,9]);
      const result=await artifacts.getVerified(record);
      if(defect==="cancel")controller.abort(new DOMException("Cancelled","AbortError"));
      return result;
    },
  };
  const bind=vi.fn((...args:Parameters<StandardArtifactManifestRegistry["bind"]>)=>manifest.bind(...args));
  const artifactManifest={bind};
  const materialize=provider==="comfyui"?(()=>{
    const materializer=createComfyUiWorkflowResultMaterializer({
      artifactStore:store,artifactManifest,ids,
      transport:{readView:async()=>({body:new Uint8Array(bytes),content_type:"audio/wav"})},
    });
    return ()=>materializer.materialize({task_id:taskId,kind:"audio",content_type:"audio/wav",output:{filename:"speech.wav",subfolder:"",type:"output"}},controller.signal);
  })():(()=>{
    const materializer=createRunningHubWorkflowResultMaterializer({
      artifactStore:store,artifactManifest,ids,
      createDownloader:()=>({async materializeOutput(input){
        const record=await artifacts.put({task_id:input.output.task_id,kind:input.output.kind,path:`media/${input.output.id}.wav`,bytes:new Uint8Array(bytes)});
        return artifactRefSchema.parse({...input.output,digest:record.sha256});
      }}),
    });
    return ()=>materializer.materialize({task_id:taskId,kind:"audio",content_type:"audio/wav",url:"https://rh-images.xiaoyaoyou.com/speech.wav"},controller.signal);
  })();
  return {root,artifacts,manifest,ids,bind,materialize,controller};
}

it.each(["comfyui","runninghub"] as const)("binds exact %s raw outputs before repeated same-byte speech normalization",async provider=>{
  const f=await fixture(provider);
  try{
    const process=vi.fn(async(request:{bytes:Uint8Array})=>({bytes:new Uint8Array(request.bytes),channels:1,sample_rate:24000,format:"wav",duration_seconds:1}));
    const finalizer=createUtilityWorkflowSpeechFinalizer({
      artifactStore:f.artifacts,ids:f.ids,resolveSourceArtifact:artifact=>f.manifest.resolve(artifact),
      processor:{process} as unknown as VerifiedSpeechAudioProcessor,
    });
    const outputs=[];
    for(let index=0;index<2;index++){
      const source=await f.materialize(),bound=f.manifest.resolve(source);
      expect(bound?.path).toBe(`${provider==="comfyui"?"workflow":"media"}/${source.id}.wav`);
      expect(new Uint8Array((await f.artifacts.getVerified(bound!))!)).toEqual(bytes);
      outputs.push(await finalizer.finalize({artifact:source,task_id:taskId,correlation_id:correlationId,format:"wav",budget:{max_duration_seconds:30,max_text_characters:1000}},f.controller.signal));
    }
    expect(outputs[0]!.artifact.id).not.toBe(outputs[1]!.artifact.id);
    expect(outputs.map(output=>output.artifact.digest)).toEqual([createHash("sha256").update(bytes).digest("hex"),createHash("sha256").update(bytes).digest("hex")]);
    expect(await f.artifacts.list(taskId)).toHaveLength(4);
    expect(process).toHaveBeenCalledTimes(2);expect(f.bind).toHaveBeenCalledTimes(2);
  }finally{await rm(f.root,{recursive:true,force:true});}
});

it.each((["comfyui","runninghub"] as const).flatMap(provider=>
  (["path","metadata","bytes","duplicate","cancel"] as const).map(defect=>[provider,defect] as const),
))("rejects %s publication with %s before binding a speech source",async(provider,defect)=>{
  const f=await fixture(provider,defect);
  try{
    await expect(f.materialize()).rejects.toThrow();
    expect(f.bind).not.toHaveBeenCalled();
    expect(await f.artifacts.list(taskId)).toHaveLength(1);
  }finally{await rm(f.root,{recursive:true,force:true});}
});
