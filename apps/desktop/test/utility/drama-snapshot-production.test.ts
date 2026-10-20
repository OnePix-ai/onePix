import {expect,it} from "vitest";
import {NativeDramaSnapshotOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/snapshot-production.js";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
const signal=new AbortController().signal;
it("freezes real native asset, dialogue and storyboard bindings before any video stage",async()=>{
 const {f,options,owner:storyboards}=await dramaStoryboardHostFixture(),owner=new NativeDramaSnapshotOwner({...options,storyboards}),result=await owner.prepare(f.f.f.f.admission,signal);expect(result.snapshot.work.id).toBe(f.f.f.f.admission.document.id);expect(result.snapshot.storyboards).toHaveLength(3);expect(result.snapshot.dialogue).toHaveLength(2);expect(result.document.brief.output.duration_frames).toBe(276);expect(result.snapshot.work.revision).toBe(result.document.revision);expect(result.document.audio_tracks.flatMap(row=>row.clips).map(row=>row.start_frame)).toEqual([69,159]);expect(result.snapshot.dependencies.filter(row=>row.consumer_kind==="asset-view").length).toBeGreaterThanOrEqual(7);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);expect(await owner.prepare(f.f.f.f.admission,signal)).toEqual(result);expect(f.f.f.submits()).toBe(10);
 const record=f.options.manifest.resolve(result.snapshot.storyboards[0]!.media)!;f.f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(owner.verify(f.f.f.f.admission,result.reference,signal)).rejects.toThrow();expect(f.f.f.submits()).toBe(10);
});
