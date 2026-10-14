import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {pipelineNativeSourceFixture} from "../../../../packages/persistence/test/pipeline-native-source-fixture.js";
import {executeNativeInput} from "../../src/utility/composition/pipeline-native-input-execution.js";
import {canonicalCreationValue} from "@onepix/application";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function fixture(){
 const {value,terminal}=pipelineNativeSourceFixture(),bytes=new Uint8Array([1,2,3]),digest=createHash("sha256").update(bytes).digest("hex"),events:string[]=[];
 const owner={...value,correlation_id:`correlation_${createHash("sha256").update(`${value.job.kind}:${value.run.task_id}:${value.job.output.id}`).digest("hex").slice(0,26)}`};
 const artifact={...terminal.artifact,digest},record={...terminal.record,sha256:digest,size:bytes.length},published={artifact,path:record.path,size:record.size};let saved:unknown;
 const store={reserveNative:vi.fn(async()=>{events.push("reserve");return {owner,created:true};}),nativeTerminal:vi.fn(async()=>saved),publishNative:vi.fn(async(value:unknown)=>{events.push("publish");saved=value;return value;})};
 const artifacts={list:vi.fn(async()=>[record]),get:vi.fn(async()=>bytes)};
 const assertCurrent=vi.fn(async()=>{events.push("authority");}),execute=vi.fn(async(_job:unknown,_signal:AbortSignal,admit:()=>Promise<void>)=>{await admit();events.push("execute");events.push("cleanup");return published;});
 return {owner,artifact,record,bytes,events,store,artifacts,assertCurrent,execute,terminal:{...terminal,owner_digest:hash(owner),artifact,record}};
}
it("reserves before real execution and publishes only after awaited cleanup, current authority and exact output bytes",async()=>{
 const f=fixture();const result=await executeNativeInput(f as never,new AbortController().signal);
 expect(result).toMatchObject({artifact:f.artifact,path:f.record.path,size:3});expect(f.events.indexOf("reserve")).toBeLessThan(f.events.indexOf("execute"));expect(f.events.indexOf("cleanup")).toBeLessThan(f.events.indexOf("publish"));expect(f.events.slice(-2)).toEqual(["authority","publish"]);expect(f.store.publishNative).toHaveBeenCalledWith(f.terminal);
});
it.each(["unknown","cancelled","bad-bytes","failed-cleanup"])("retains %s original without fabricating a terminal or dispatching again",async mode=>{
 const f=fixture(),controller=new AbortController();
 if(mode==="unknown")f.store.reserveNative.mockResolvedValue({owner:f.owner,created:false});
 if(mode==="cancelled")f.execute.mockImplementation(async()=>{controller.abort();return {artifact:f.artifact,path:f.record.path,size:3};});
 if(mode==="bad-bytes")f.artifacts.get.mockResolvedValue(new Uint8Array([9]));
 if(mode==="failed-cleanup")f.execute.mockRejectedValue(Error("actual_cleanup_failed"));
 await expect(executeNativeInput(f as never,controller.signal)).rejects.toThrow();expect(f.store.publishNative).not.toHaveBeenCalled();if(mode==="unknown")expect(f.execute).not.toHaveBeenCalled();
});
it("reads a known exact terminal without native replay but still checks original authority and bytes",async()=>{
 const f=fixture();f.store.reserveNative.mockResolvedValue({owner:f.owner,created:false});f.store.nativeTerminal.mockResolvedValue(f.terminal);
 await expect(executeNativeInput(f as never,new AbortController().signal)).resolves.toMatchObject({artifact:f.artifact});expect(f.execute).not.toHaveBeenCalled();expect(f.artifacts.get).toHaveBeenCalled();expect(f.assertCurrent).toHaveBeenCalled();
});

it.each(["extractFrame","concatAudio"])("passes the original admission callback into the actual StandardMediaService %s executor",async kind=>{
 const {StandardMediaService,StandardArtifactManifestRegistry}=await import("../../src/utility/standard/media-service.js"),{planAudioConcat,planExtractFrame}=await import("@onepix/media"),{artifactRefSchema}=await import("@onepix/domain"),f=fixture(),admit=vi.fn(async()=>{});
 const execute=vi.fn(async(_job:unknown,context:import("@onepix/media/node").MediaExecutionContext)=>{expect(context.admit).toBe(admit);await context.admit!();throw Error("actual_executor_stop");});
 const service=new StandardMediaService({artifactManifest:new StandardArtifactManifestRegistry(),artifactStore:f.artifacts as never,runtimeResolver:async()=>({}) as never,utilityRoot:"/unused",createExecutor:()=>({execute})});
 const output={schema_version:1 as const,id:f.artifact.id,task_id:f.artifact.task_id},audio=artifactRefSchema.parse({...f.artifact,kind:"audio"}),probe={format:{duration:1,format_name:"mp3"},streams:[{codec_type:"audio" as const,codec_name:"mp3",channels:1,sample_rate:48000}]};
 const call=kind==="extractFrame"?service.extractFrame(planExtractFrame({output:{...output,kind:"image"},video:artifactRefSchema.parse(f.owner.job.video)}),new AbortController().signal,admit):service.concatAudio(planAudioConcat({output:{...output,kind:"audio"},inputs:[{artifact:audio,probe},{artifact:{...audio,id:`art_${"z".repeat(26)}`},probe}]}),new AbortController().signal,admit);
 await expect(call).rejects.toThrow("actual_executor_stop");expect(admit).toHaveBeenCalledOnce();expect(execute).toHaveBeenCalledOnce();
});
