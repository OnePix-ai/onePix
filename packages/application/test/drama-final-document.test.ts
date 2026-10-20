import {expect,it} from "vitest";
import {DramaVideoService,dramaVideoBundleSchema} from "../src/creation/drama-video.js";
import {buildDramaFinalDocument} from "../src/creation/drama-final-document.js";
import {dramaVideoFixture} from "./drama-video-fixture.js";
import {snapshotFixture} from "./production-snapshot-fixture.js";
const signal=new AbortController().signal;
async function fixture(){const f=await dramaVideoFixture(),bundle=dramaVideoBundleSchema.parse(await f.ports.load()),prepared=await snapshotFixture(),receipts=[];for(const shot of ["S1","S2","S3"])receipts.push(await new DramaVideoService(f.ports as never).produce(f.input(shot),signal));return{task_id:f.input().task_id,prepared:prepared.document,snapshot:{reference:f.input().snapshot,value:bundle.snapshot},receipts};}
it("selects actual measured video ranges while preserving canonical dialogue once and discarding implicit provider audio",async()=>{
 const input=await fixture(),result=await buildDramaFinalDocument(input);expect(result.id).toBe(input.prepared.id);expect(result.revision).toBe(input.prepared.revision+1);expect(result.brief.output.duration_frames).toBe(276);expect(result.timeline.clips.map(row=>row.duration_frames)).toEqual([60,90,126]);expect(result.shots.every(shot=>shot.visual_motion?.kind==="native_video"&&result.artifacts.find(row=>row.id===shot.selected_visual?.id)?.kind==="video")).toBe(true);expect(result.audio_tracks).toEqual(input.prepared.audio_tracks);expect(result.audio_tracks.flatMap(row=>row.clips)).toHaveLength(2);expect(result.audio_tracks.some(row=>row.role==="source")).toBe(false);expect(result.production?.snapshot).toEqual(input.snapshot.reference);for(const artifact of input.prepared.artifacts)expect(result.artifacts).toContainEqual(artifact);
});
it("rejects another snapshot, a changed requested range, or a foreign clip before shared composition",async()=>{
 const input=await fixture();await expect(buildDramaFinalDocument({...input,snapshot:{...input.snapshot,reference:{...input.snapshot.reference,digest:"f".repeat(64)}}})).rejects.toThrow();const changed=structuredClone(input);changed.receipts[1]!.range.duration_frames--;await expect(buildDramaFinalDocument(changed)).rejects.toThrow("drama_final_clip_mismatch");changed.receipts[1]!.range.duration_frames++;changed.receipts[2]!.output={...changed.receipts[2]!.output,task_id:"task_other"};await expect(buildDramaFinalDocument(changed)).rejects.toThrow("drama_final_clip_mismatch");
});
