import {expect,it} from "vitest";
import {videoCreationDocumentSchema} from "@onepix/domain";
import {creationFixture} from "./creation-fixture.js";
import {assertCreationProposal} from "../src/creation/session-service.js";
import {deriveProductionDocument} from "../src/creation/production-document.js";
function fixture(){
 const base=creationFixture();
 return {...base,continuity:{schema_version:1 as const,visual_pins:[{id:"hero",kind:"character" as const,artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[{id:"narrator",selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"speech"},voice_id:"voice_a",speed:1,locked:true}]},shots:base.shots.map((shot,index)=>({...shot,...(index===0?{continuity:{visuals:[{pin_id:"hero",role:"reference_image" as const}],voice_pin_id:"narrator"}}:{})}))};
}
it("accepts exact visual and voice pins associated with stable shots",()=>{
 expect(videoCreationDocumentSchema.safeParse(fixture()).success).toBe(true);
});
it.each(["foreign-pin","wrong-source-kind","duplicate-pin","missing-voice"])("rejects %s continuity association",mode=>{
 const document=fixture();
 if(mode==="foreign-pin")document.shots[0]!.continuity!.visuals[0]!.pin_id="foreign";
 if(mode==="wrong-source-kind")document.continuity.visual_pins[0]!.artifact={id:"local_video",revision:0};
 if(mode==="duplicate-pin")document.continuity.visual_pins.push({...document.continuity.visual_pins[0]!});
 if(mode==="missing-voice")document.shots[0]!.continuity!.voice_pin_id="foreign_voice";
 expect(videoCreationDocumentSchema.safeParse(document).success).toBe(false);
});
it.each(["source","voice","association"])("preserves locked %s continuity across document edits",mode=>{
 const before=fixture(),after=structuredClone(before);after.revision++;
 if(mode==="source")after.continuity.visual_pins[0]!.artifact={id:"image_b",revision:0};
 if(mode==="voice")after.continuity.voice_pins[0]!.voice_id="voice_b";
 if(mode==="association")after.shots[0]!.continuity!.visuals=[];
 expect(()=>assertCreationProposal(before,after)).toThrow();
});
it.each(["visual_pins","voice_pins"] as const)("does not allow an Agent to unlock required %s before removing them",kind=>{
 const before=fixture(),after=structuredClone(before);after.revision++;after.continuity[kind][0]!.locked=false;
 expect(()=>assertCreationProposal(before,after)).toThrow();
});
it("retains original pins and shot associations through canonical production derivation",()=>{
 const before=fixture(),after=deriveProductionDocument(before,creationFixture(),"phase_continuity");
 expect(after.continuity).toEqual(before.continuity);expect(after.shots[0]!.continuity).toEqual(before.shots[0]!.continuity);
});
