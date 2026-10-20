import {expect,it} from "vitest";
import {NativeProductionFiles} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {StandardArtifactManifestRegistry} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {encodeDialogueWav} from "@onepix/media/node";
const signal=new AbortController().signal;
it("recovers the exact original record after registry loss when two owned files have identical bytes",async()=>{
 const f=await assetHostFixture(),options={...f.nativeOptions,task_id:f.f.admission.task_id,admit:async()=>{}},bytes=encodeDialogueWav(new Int16Array(48000),48000),publication=await new NativeProductionFiles(options).putArtifact(bytes,"audio","wav",signal);await options.artifacts.put({task_id:options.task_id,path:"provider/identical.wav",kind:"audio",bytes});const cold=new NativeProductionFiles({...options,manifest:new StandardArtifactManifestRegistry(),admit:async()=>{throw Error("read-only replay");}});expect((await cold.readArtifact(publication.artifact,signal)).record.path).toBe(publication.path);expect((await cold.readArtifact(publication.artifact,signal)).bytes).toEqual(bytes);
});

it("resolves the exact native record for a streamed consumer without eagerly loading its media bytes",async()=>{
 const f=await assetHostFixture(),options={...f.nativeOptions,task_id:f.f.admission.task_id,admit:async()=>{}},bytes=encodeDialogueWav(new Int16Array(48000),48000),files=new NativeProductionFiles(options),publication=await files.putArtifact(bytes,"audio","wav",signal),original=options.artifacts.get.bind(options.artifacts);options.artifacts.get=async(task,path)=>{if(path===publication.path)throw Error("eager media read");return original(task,path);};expect((await files.resolveRecord(publication.artifact,signal)).path).toBe(publication.path);
});
