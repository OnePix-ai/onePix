import {expect,it} from "vitest";
import {DramaStoryboardBarrierOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-owner.js";
import {snapshotFixture} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {digest,json} from "../../../../packages/application/test/production-snapshot-fixture.js";
const signal=new AbortController().signal;
it("loads original production inputs and verifies every real retained media/receipt before sealing",async()=>{
 const input=await snapshotFixture(),verified:string[]=[];let current=true,saved=0;
 const admission={schema_version:2,operation_id:"op",task_id:input.task_id,document:input.document,request:{pipeline_id:"short-drama"}};
 const owner=new DramaStoryboardBarrierOwner({readAdmission:async()=>admission as never,readInputs:async()=>input,isCurrent:async()=>current,verifyMedia:async(_original,artifact)=>{verified.push(artifact.id);},verifyResource:async()=>{},verifyBindings:async()=>{},putJson:async value=>{saved++;return json(value);}});
 const sealed=await owner.seal("op",signal);expect(sealed.snapshot.storyboards).toHaveLength(3);expect(verified).toContain(input.storyboards[0]!.media.id);expect(verified).toContain(input.dialogue[1]!.canonical_audio.id);expect(sealed.reference.digest).toBe(json(sealed.snapshot).digest);expect(saved).toBe(1);
 current=false;await expect(owner.seal("op",signal)).rejects.toThrow("drama_storyboard_original");expect(saved).toBe(1);
});
it("rejects an absent original admission or changed retained media before publishing a barrier",async()=>{
 const input=await snapshotFixture();let saved=0;const ports={readAdmission:async()=>({schema_version:2,operation_id:"op",task_id:input.task_id,document:input.document,request:{pipeline_id:"short-drama"}} as never),readInputs:async()=>input,isCurrent:async()=>true,verifyMedia:async()=>{throw Error("original_record_changed");},verifyResource:async()=>{},verifyBindings:async()=>{},putJson:async(value:unknown)=>{saved++;return json(value);}};
 await expect(new DramaStoryboardBarrierOwner(ports).seal("op",signal)).rejects.toThrow("original_record_changed");expect(saved).toBe(0);
 await expect(new DramaStoryboardBarrierOwner({...ports,readAdmission:async()=>undefined}).seal("op",signal)).rejects.toThrow("drama_storyboard_original");expect(digest(input.document)).toHaveLength(64);
});
it("uses the existing production-phase entry and reads exact sealed resources after checkpoint advance",async()=>{
 const {DefaultProductionPhaseService}=await import("@onepix/application"),{DesktopProductionPhaseService}=await import("../../../../packages/node-engine/src/internal/utility/composition/production-phase.js"),{readSealedDramaProduction}=await import("../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js"),{sealProductionSnapshot,canonicalCreationValue}=await import("@onepix/application");
 const input=await snapshotFixture(),snapshot=await sealProductionSnapshot(input),reference=json(snapshot);let seals=0,approved=true;
 const native=new DesktopProductionPhaseService({drama:{seal:async(operationId:string)=>{expect(operationId).toBe("original-op");seals++;return{snapshot,reference};}}} as never),phase=new DefaultProductionPhaseService(native);
 expect((await phase.prepareDrama("original-op",signal)).reference).toEqual(reference);expect(seals).toBe(1);
 let bytes=new TextEncoder().encode(`${canonicalCreationValue(snapshot)}\n`);const options={resources:{resolve:async()=>({bytes,mediaType:"application/json"})},verifyOriginal:async()=>{if(!approved)throw Error("revoked-original-barrier");}};
 expect(await readSealedDramaProduction(options as never,reference,signal)).toEqual(snapshot);approved=false;await expect(readSealedDramaProduction(options as never,reference,signal)).rejects.toThrow("revoked-original-barrier");approved=true;bytes=new TextEncoder().encode("{}");await expect(readSealedDramaProduction(options as never,reference,signal)).rejects.toThrow("drama_snapshot_digest");
});
it("requires original generation semantics in addition to same-task byte ownership",async()=>{
 const input=await snapshotFixture();let saved=0,checked=0;
 const owner=new DramaStoryboardBarrierOwner({readAdmission:async()=>({schema_version:2,operation_id:"op",task_id:input.task_id,document:input.document,request:{pipeline_id:"short-drama"}} as never),readInputs:async()=>input,isCurrent:async()=>true,verifyMedia:async()=>{},verifyResource:async()=>{},verifyBindings:async()=>{checked++;throw Error("original_speech_request_mismatch");},putJson:async value=>{saved++;return json(value);}});
 await expect(owner.seal("op",signal)).rejects.toThrow("original_speech_request_mismatch");expect(checked).toBe(1);expect(saved).toBe(0);
});
