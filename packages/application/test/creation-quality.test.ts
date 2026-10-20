import {creationShotRecipeSchema} from "@onepix/domain";
import {expect,it} from "vitest";
import {createHash} from "node:crypto";
import * as application from "../src/creation/index.js";
import {creationFixture} from "./creation-fixture.js";
import {artifactRefSchema,type VideoCreationDocumentV2,type ArtifactRef} from "@onepix/domain";

const api=()=>{
 const value=application as unknown as {qualityRenderInputs:(document:VideoCreationDocumentV2)=>unknown;qualityWorkCorresponds:(rendered:VideoCreationDocumentV2,current:VideoCreationDocumentV2,derived:readonly ArtifactRef[])=>boolean;qualityRepairInput:(document:VideoCreationDocumentV2,category:string,target:{kind:string;id:string})=>unknown};
 expect(value.qualityWorkCorresponds,"quality must authenticate derived inventory correspondence").toBeTypeOf("function");
 return value;
};
const digest=(value:unknown)=>createHash("sha256").update(application.canonicalCreationValue(value)).digest("hex");
it("accepts only authenticated derived-output inventory additions to exact render inputs",()=>{
 const rendered=creationFixture(),current=structuredClone(rendered);current.revision++;
 const output=artifactRefSchema.parse({schema_version:1,id:`art_${"f".repeat(26)}`,task_id:"task_render",kind:"video",digest:"b".repeat(64)});
 current.artifacts.push({id:"rendered",revision:0,kind:"video",digest:output.digest,content:output,dependencies:[]});
 expect(api().qualityWorkCorresponds(rendered,current,[])).toBe(false);
 expect(api().qualityWorkCorresponds(rendered,current,[output])).toBe(true);
 expect(digest(api().qualityRenderInputs(current))).toBe(digest(api().qualityRenderInputs(rendered)));
 const forged=structuredClone(current);forged.artifacts[0]!.digest="f".repeat(64);
 expect(api().qualityWorkCorresponds(rendered,forged,[output])).toBe(false);
});
it.each(["caption","intent","lock","timing","selection","style","spec"])("marks %s change stale even if a derived output was admitted",kind=>{
 const rendered=creationFixture(),current=structuredClone(rendered);current.revision++;
 if(kind==="caption")current.shots[0]!.caption="Changed";
 if(kind==="intent")current.shots[0]!.intent="Changed";
 if(kind==="lock")current.shots[0]!.locked.caption=true;
 if(kind==="timing")current.timeline.clips[0]!.source_in_frame=1;
 if(kind==="selection")current.shots[0]!.selected_visual={id:"image_b",revision:0};
 if(kind==="style")current.resource_bindings=[];
 if(kind==="spec")current.brief.output.width=1920;
 expect(api().qualityWorkCorresponds(rendered,current,[])).toBe(false);
});
it("keeps repair identity stable across unrelated edits but changes it with relevant input",()=>{
 const original=creationFixture(),next=structuredClone(original),target={kind:"cue",id:"caption:shot_1"};
 original.shots[0]!.caption="Example title";next.shots[0]!.caption="Example title";
 next.revision++;next.shots[2]!.caption="Unrelated changed caption";
 const key=digest(api().qualityRepairInput(original,"placeholder-copy",target));
 expect(digest(api().qualityRepairInput(next,"placeholder-copy",target))).toBe(key);
 next.shots[0]!.caption="Actual caption";
 expect(digest(api().qualityRepairInput(next,"placeholder-copy",target))).not.toBe(key);
});

it("uses the actual per-shot title override for stable cue repair identity",()=>{
 const document=creationFixture(),shot=document.shots[0]!;
 shot.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"f".repeat(64)},parameters:{},title:"Actual title plane",layout:{id:"fixture",description:"Measured title recipe",regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}},layers:["media","title"]},overrides:{}});
 const input=api().qualityRepairInput(document,"text-bounds",{kind:"cue",id:`title:${shot.id}`});
 expect(input).toMatchObject({text:"Actual title plane"});
});

it("isolates placeholder text from same-shot title and layout while retaining layout and visual repair dependencies",()=>{
 const original=creationFixture(),shot=original.shots[0]!;
 shot.caption="Example caption";
 shot.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"f".repeat(64)},parameters:{},title:"Example title",layout:{id:"fixture",description:"Measured recipe",regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}},layers:["media","title"]},overrides:{}});
 const caption={kind:"cue",id:"caption:shot_1"},title={kind:"cue",id:"title:shot_1"};
 const input=(doc:VideoCreationDocumentV2,category:string,target=caption)=>digest(api().qualityRepairInput(doc,category,target));
 const next=structuredClone(original);next.shots[0]!.recipe!.title="New title";
 expect(input(next,"placeholder-copy")).toBe(input(original,"placeholder-copy"));
 expect(input(next,"placeholder-copy",title)).not.toBe(input(original,"placeholder-copy",title));
 next.shots[0]!.recipe!.layout.regions.title!.width=0.5;next.resource_bindings=[];next.brief.output.width=720;
 next.shots[0]!.caption_timing={start_frame:1,duration_frames:100};next.shots[0]!.locked.caption=true;
 expect(input(next,"placeholder-copy")).toBe(input(original,"placeholder-copy"));
 expect(input(next,"text-bounds")).not.toBe(input(original,"text-bounds"));
 expect(input(next,"visual-content",{kind:"shot",id:"shot_1"})).not.toBe(input(original,"visual-content",{kind:"shot",id:"shot_1"}));
 const captionEdit=structuredClone(original);captionEdit.shots[0]!.caption="Different example caption";
 expect(input(captionEdit,"placeholder-copy")).not.toBe(input(original,"placeholder-copy"));
 expect(input(captionEdit,"placeholder-copy",title)).toBe(input(original,"placeholder-copy",title));
});
