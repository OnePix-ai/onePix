import {expect,it} from "vitest";
import {artifactRefSchema} from "@onepix/domain";
import {DramaVideoService} from "../src/creation/drama-video.js";
import {sealDialogueOutputObservation} from "../src/creation/production-assessment.js";
import {dramaVideoFixture} from "./drama-video-fixture.js";
import {json,byteDigest} from "./production-snapshot-fixture.js";
const signal=new AbortController().signal;
async function fixture(){
 const f=await dramaVideoFixture(),videoBytes=new TextEncoder().encode("controlled output bytes, not a visual analysis"),generate=f.ports.generate;
 f.ports.generate=async input=>{const result=await generate(input);return{...result,artifact:artifactRefSchema.parse({...result.artifact,digest:byteDigest(videoBytes)})};};
 f.ports.probe=async()=>({schema_version:1,stream_index:0,time_base:{numerator:1,denominator:30},start_ticks:"100",duration_ticks:"150",decoded_frames:"150"}) as never;
 const receipt=await new DramaVideoService(f.ports).produce(f.input(),signal),body={schema_version:1 as const,task_session_id:`task_session_${"a".repeat(26)}`,shot_id:"S2",output:receipt.output,video_receipt:receipt.requests.at(-1)!.receipt,interval:{time_base:{numerator:1,denominator:30},start_pts:"110",end_pts:"120"},instance_id:"person_A",utterance_id:"line_A",finding:"speaking" as const,method:{id:"controlled-offline-observer",version:"1"}},evidence={schema_version:1,source:"decoded-video-output",observation:body},evidenceBytes=new TextEncoder().encode(JSON.stringify(evidence)),evidenceRef={...json(evidence),digest:byteDigest(evidenceBytes)},observation={...body,evidence_resource:evidenceRef},ports={readOriginalVideo:async()=>({task_session_id:body.task_session_id,snapshot:f.snapshot,screenplay:f.prepared.screenplay.value,receipt}),readOutput:async()=>videoBytes,readOriginalEvidence:async()=>({bytes:evidenceBytes,mediaType:"application/json"})};
 return{observation,ports,evidence,receipt};
}
it("seals a narrowly timed independent output observation against original bytes, receipt, canonical cue and native evidence",async()=>{
 const f=await fixture(),sealed=await sealDialogueOutputObservation(f.observation,f.ports,signal);expect(sealed.observation).toEqual(f.observation);expect(sealed.digest).toMatch(/^[a-f0-9]{64}$/u);expect(f.receipt.visual_assessment).toBe("not-assessed");
});
it("rejects cross-video, receipt, planned-slot, reference, PTS, task, instance and cue substitutions before sealing",async()=>{
 const f=await fixture();
 const mutations=[(v:any)=>v.output.digest="b".repeat(64),(v:any)=>v.video_receipt.digest="b".repeat(64),(v:any)=>v.slot="right",(v:any)=>v.interval.time_base.denominator=25,(v:any)=>v.interval.start_pts="99",(v:any)=>v.interval.end_pts="1000",(v:any)=>v.interval.end_pts="200",(v:any)=>v.task_session_id=`task_session_${"b".repeat(26)}`,(v:any)=>v.output.task_id=`task_${"b".repeat(26)}`,(v:any)=>v.instance_id="person_foreign",(v:any)=>v.utterance_id="line_B",(v:any)=>v.method.version="forged",(v:any)=>v.evidence_resource.digest="b".repeat(64)];
 for(const mutate of mutations){const changed=structuredClone(f.observation);mutate(changed);await expect(sealDialogueOutputObservation(changed,f.ports,signal)).rejects.toThrow();}
 await expect(sealDialogueOutputObservation(f.observation,{...f.ports,readOutput:async()=>new Uint8Array()},signal)).rejects.toThrow("dialogue_observation_output_bytes");
});
it("cannot pass absent or authored-layout evidence as observed output",async()=>{
 const f=await fixture();await expect(sealDialogueOutputObservation(f.observation,{...f.ports,readOriginalEvidence:async()=>undefined},signal)).rejects.toThrow("dialogue_observation_evidence_required");
 const bytes=new TextEncoder().encode(JSON.stringify({...f.evidence,source:"storyboard-layout"})),observation={...f.observation,evidence_resource:{...f.observation.evidence_resource,digest:byteDigest(bytes)}};
 await expect(sealDialogueOutputObservation(observation,{...f.ports,readOriginalEvidence:async()=>({bytes,mediaType:"application/json"})},signal)).rejects.toThrow();
});
