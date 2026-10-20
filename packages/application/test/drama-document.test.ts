import {expect,it} from "vitest";
import {shortDramaPipelineInputSchema} from "../src/creation/production-input.js";
import {buildDramaStoryboardDocument} from "../src/creation/drama-document.js";
import {productionFixture,digest} from "./production-snapshot-fixture.js";
import {productionAuthoringFixture} from "./production-authoring-fixture.js";
function fixture(){const f=productionFixture(),original=structuredClone(f.document);original.shots=[];original.timeline.clips=[];original.artifacts=[];original.audio_tracks=[];const input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());input.work={id:original.id,revision:original.revision,digest:digest(original)};return{...f,original,input};}
it("authors exact dialogue placements once, real board selections and the measured shared frame clock",async()=>{
 const f=fixture(),document=await buildDramaStoryboardDocument({...f,performances:f.performances,clock:f.clock.value});expect(document.id).toBe(f.original.id);expect(document.revision).toBe(f.original.revision+1);expect(document.brief.output.duration_frames).toBe(276);expect(document.shots.map(row=>row.duration_frames)).toEqual([60,90,126]);expect(document.shots.map(row=>row.caption??null)).toEqual([null,"你终于来了。","我一直在这里。"]);expect(document.audio_tracks.map(row=>row.role)).toEqual(["dialogue","dialogue"]);expect(document.audio_tracks.flatMap(row=>row.clips).map(row=>row.start_frame)).toEqual([69,159]);expect(document.audio_tracks.flatMap(row=>row.clips).map(row=>row.dialogue_binding?.utterance_id)).toEqual(["line_A","line_B"]);expect(document.audio_tracks.flatMap(row=>row.clips)).toHaveLength(2);expect(document.shots.every(row=>row.visual_motion?.kind==="still")).toBe(true);
});
it("preserves immutable history and rejects a changed original work or locked visual",async()=>{
 const f=fixture();f.original.artifacts.push(f.document.artifacts[0]!);f.input.work.digest=digest(f.original);const document=await buildDramaStoryboardDocument({...f,clock:f.clock.value});expect(document.artifacts).toContainEqual(f.original.artifacts[0]);f.input.work.digest="f".repeat(64);await expect(buildDramaStoryboardDocument({...f,clock:f.clock.value})).rejects.toThrow("drama_document_original_work");
 const locked=fixture();locked.original=structuredClone(locked.document);locked.original.shots[0]!.locked.visual=true;locked.input.work.digest=digest(locked.original);locked.storyboards[0]!.media={...locked.storyboards[0]!.media,digest:"f".repeat(64)};await expect(buildDramaStoryboardDocument({...locked,clock:locked.clock.value})).rejects.toThrow();
});
