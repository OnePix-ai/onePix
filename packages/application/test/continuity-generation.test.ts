import {expect,it} from "vitest";
import {creationFixture} from "./creation-fixture.js";
import {continuitySourceSelectors,validateContinuityPreparation} from "../src/creation/continuity-generation.js";
const digest="a".repeat(64),task_id="task_continuity",resource={schema_version:1 as const,id:`res_${"a".repeat(26)}`,task_id,digest};
function fixture(){const document=creationFixture();document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}]};return document;}
it("requires every exact pin role to retain original source, copied artifact and actual generation resource",()=>{
 const document=fixture(),selections=continuitySourceSelectors(document);expect(selections).toEqual([{kind:"creation-work",original:{id:"image_a",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}}]);
 const proof={selection:selections[0]!,artifact:{schema_version:1 as const,id:`art_${"a".repeat(26)}`,task_id,kind:"image" as const,digest},resource,source_receipt:resource};
 expect(()=>validateContinuityPreparation(document,[proof],task_id)).not.toThrow();
 for(const proofs of [[],[proof,proof],[{...proof,resource:{...resource,task_id:"task_foreign"}}],[{...proof,artifact:{...proof.artifact,digest:"b".repeat(64)}}],[{...proof,selection:{...proof.selection,target:{...proof.selection.target,shot_id:"shot_2"}}}]])expect(()=>validateContinuityPreparation(document,proofs,task_id)).toThrow();
});
