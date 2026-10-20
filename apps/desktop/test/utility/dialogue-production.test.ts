import {expect,it} from "vitest";
import {DialogueProductionService,assertDistinctProductionVoices} from "@onepix/application";
import {line,character,binding,taskId} from "../../../../packages/application/test/dialogue-fixture.js";
import {hash} from "../../../../packages/application/test/asset-preparation-fixture.js";
const signal=new AbortController().signal;
it("binds exact canonical text and voice to measured audio, retaining paid results before cancellation",async()=>{
 const calls:unknown[]=[],retained:unknown[]=[];let current=true;
 const service=new DialogueProductionService({digest:hash,assertCurrent:async()=>{if(!current)throw Error("stale");},read:async()=>undefined,synthesize:async request=>{calls.push(request);return{artifact:binding("A").canonical_audio,receipt:binding("A").generation_receipt};},measure:async()=>({sample_rate:48000,samples:115200,channels:1}),retain:async(_key,value)=>{retained.push(value);}});
 const input={schema_version:1,task_id:taskId,operation_id:"op:dialogue",work:{id:"work",revision:0,digest:"a".repeat(64)},utterance:line("A"),character:character("A")};
 const result=await service.synthesize(input,signal);expect(result.voice).toEqual(input.character.voice);expect(result.utterance_digest).toBe(hash(input.utterance));expect(result.measurement.samples).toBe(115200);
 expect(calls).toEqual([expect.objectContaining({text:input.utterance.text,voice:input.character.voice,emotion_guidance:"calm"})]);expect(retained).toHaveLength(1);
 current=false;await expect(service.synthesize(input,signal)).rejects.toThrow("stale");expect(calls).toHaveLength(1);
});
it("requires distinct actual voice identities and rejects mismatched role, measurement or original ownership",async()=>{
 expect(()=>assertDistinctProductionVoices([character("A"),{...character("B"),voice:character("A").voice}])).toThrow("dialogue_voice_identity_conflict");
 expect(()=>assertDistinctProductionVoices([character("A"),character("B")])).not.toThrow();
 let submitted=0;const service=new DialogueProductionService({digest:hash,assertCurrent:async()=>{},read:async()=>undefined,synthesize:async()=>{submitted++;return{artifact:binding("A").canonical_audio,receipt:binding("A").generation_receipt};},measure:async()=>({sample_rate:48000,samples:1.5,channels:1}),retain:async()=>{}});
 const input={schema_version:1,task_id:taskId,operation_id:"op:dialogue",work:{id:"work",revision:0,digest:"a".repeat(64)},utterance:line("A"),character:character("B")};await expect(service.synthesize(input,signal)).rejects.toThrow("dialogue_role_mismatch");expect(submitted).toBe(0);
 await expect(service.synthesize({...input,character:character("A")},signal)).rejects.toThrow();
});
it("archives a late measured paid result before rejecting a cancelled selection and reuses exact retained bindings",async()=>{
 const controller=new AbortController(),retained=new Map<string,ReturnType<typeof binding>>();let submits=0;
 const ports={digest:hash,assertCurrent:async()=>{},read:async(key:string)=>retained.get(key),synthesize:async()=>{submits++;controller.abort(Error("cancelled-original"));return{artifact:binding("A").canonical_audio,receipt:binding("A").generation_receipt};},measure:async(_artifact:unknown,signal:AbortSignal)=>{signal.throwIfAborted();return{sample_rate:48000,samples:115200,channels:1};},retain:async(key:string,value:ReturnType<typeof binding>)=>{retained.set(key,value);}};
 const service=new DialogueProductionService(ports),input={schema_version:1,task_id:taskId,operation_id:"op:late",work:{id:"work",revision:0,digest:"a".repeat(64)},utterance:line("A"),character:character("A")};
 await expect(service.synthesize(input,controller.signal)).rejects.toThrow("cancelled-original");expect(retained.size).toBe(1);
 expect((await service.synthesize(input,new AbortController().signal)).canonical_audio).toEqual(binding("A").canonical_audio);expect(submits).toBe(1);
});
it("reads canonicalization input only through its exact original artifact record and retained authority",async()=>{
 const {createUtilityDialogueAudioPreparation}=await import("../../../../packages/node-engine/src/internal/utility/speech/artifacts.js");const {createHash}=await import("node:crypto"),sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex"),bytes=Uint8Array.of(1,2,3),output=Uint8Array.of(4,5,6),artifact={...binding("A").canonical_audio,digest:sha(bytes)},record={schema_version:1 as const,created_at:"2026-10-21T00:00:00Z",task_id:taskId,path:"speech/source.wav",kind:"audio",sha256:sha(bytes),size:3},records=[record],stored=new Map<string,Uint8Array>([[record.path,bytes]]);let permitted=true,decodes=0;
 const owner=createUtilityDialogueAudioPreparation({artifactStore:{list:async()=>records,get:async(_task,path)=>stored.get(path),put:async input=>{stored.set(input.path,input.bytes);const value={...record,path:input.path,kind:input.kind,sha256:sha(input.bytes),size:input.bytes.byteLength};records.push(value);return value;}},processor:{canonicalize:async()=>{decodes++;return{bytes:output,measurement:{sample_rate:48000,samples:115200,channels:1},receipt:{source_digest:sha(bytes),output_digest:sha(output)}};}} as never,resolveSourceArtifact:()=>record,authorize:async()=>{if(!permitted)throw Error("revoked-original");}});
 const result=await owner.canonicalize(artifact,`correlation_${"a".repeat(26)}`,signal);expect(result.artifact.digest).toBe(sha(output));expect(result.measurement.samples).toBe(115200);expect(stored.get(record.path)).toEqual(bytes);
 permitted=false;await expect(owner.canonicalize(artifact,`correlation_${"a".repeat(26)}`,signal)).rejects.toThrow("revoked-original");expect(decodes).toBe(1);
 permitted=true;stored.set(record.path,Uint8Array.of(7,8,9));await expect(owner.canonicalize(artifact,`correlation_${"a".repeat(26)}`,signal)).rejects.toThrow("dialogue_original_audio");expect(decodes).toBe(1);
});
it("does not count another credential profile or speed as a different canonical voice",()=>{
 const a=character("A"),b=character("B");b.voice={...a.voice!,revision:3,speed:1.2,selection:{...a.voice!.selection,profile_id:`provider_profile_${"b".repeat(26)}`}};
 expect(()=>assertDistinctProductionVoices([a,b])).toThrow("dialogue_voice_identity_conflict");
});
