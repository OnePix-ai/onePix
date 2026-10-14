import {expect,it} from "vitest";
import * as source from "../src/creation/creation-artifact-source.js";
import {creationFixture} from "./creation-fixture.js";
import {pipelineSourceSelectionSchema} from "../src/pipeline-source-materialization.js";
const digest="a".repeat(64),artifact={schema_version:1,id:`art_${"a".repeat(26)}`,task_id:`task_${"a".repeat(26)}`,kind:"image",digest};
const value={kind:"creation-artifact",parent_operation_id:"original",admission_digest:digest,work:{id:"work",revision:0,digest},original:{id:"image",revision:0},artifact,target:{role:"visual",shot_id:"shot_1"},origin:{artifact:{id:"image",revision:0},producer_operation_id:"producer",checkpoint_digest:digest}};
it("requires precise original artifact revision, original work and destination role",()=>{
 expect(source.creationArtifactSourceSelectionSchema.parse(value)).toEqual(value);
 expect(pipelineSourceSelectionSchema.parse(value)).toEqual(value);
 for(const invalid of [{...value,work:undefined},{...value,target:{role:"visual"}},{...value,origin:{...value.origin,artifact:{id:"other",revision:0}}},{...value,artifact:{...artifact,kind:"text"}},{...value,artifact:{...artifact,kind:"audio"}}])expect(source.creationArtifactSourceSelectionSchema.safeParse(invalid).success).toBe(false);
 expect(source.creationArtifactSourceSelectionSchema.safeParse({...value,artifact:{...artifact,kind:"audio"},target:{role:"audio",track_id:"music",clip_id:"clip",audio_role:"music"}}).success).toBe(true);
});
it("allows original selection or a proved same-shot candidate, never membership alone or a locked switch",()=>{
 const original=creationFixture(),selected=original.shots[0]!.selected_visual!,candidate=original.shots[0]!.candidates[1]!;
 const make=(ref:typeof selected)=>source.creationArtifactSourceSelectionSchema.parse({...value,original:ref,artifact:original.artifacts.find(a=>a.id===ref.id)!.content,target:{role:"visual",shot_id:"shot_1"},origin:{...value.origin,artifact:ref}});
 expect(()=>source.assertOriginalCreationSourceTarget(make(selected),original)).not.toThrow();
 expect(()=>source.assertOriginalCreationSourceTarget(make(candidate),original)).toThrow("not_selected");
 const document=structuredClone(original);document.shots[0]!.selected_visual=candidate;document.timeline.clips[0]!.artifact=candidate;
 const projection={document,feedback_event_ids:["actual_feedback"],source_overrides:[{shot_id:"shot_1",artifact:candidate}]};
 expect(()=>source.assertOriginalCreationSourceTarget(make(candidate),original,{projection,allowSourceSelection:true})).not.toThrow();
 expect(()=>source.assertOriginalCreationSourceTarget(make(candidate),original,{projection,allowSourceSelection:false})).toThrow("not_selected");
 expect(()=>source.assertOriginalCreationSourceTarget(make(selected),original,{projection,allowSourceSelection:true})).toThrow("current_selection");
 original.shots[0]!.locked.visual=true;expect(()=>source.assertOriginalCreationSourceTarget(make(candidate),original,{projection,allowSourceSelection:true})).toThrow("locked");
});
it("binds continuity reads to the exact original shot pin and provider input role",()=>{
 const document=creationFixture();document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}]};
 const ref=document.continuity.visual_pins[0]!.artifact;
 const selection=()=>source.creationArtifactSourceSelectionSchema.parse({...value,original:ref,artifact:document.artifacts.find(a=>a.id===ref.id)!.content,origin:{...value.origin,artifact:ref},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}});
 expect(()=>source.assertOriginalCreationSourceTarget(selection(),document)).not.toThrow();
 for(const target of [{shot_id:"shot_2"},{pin_id:"other"},{input_role:"first_frame"}])expect(()=>source.assertOriginalCreationSourceTarget({...selection(),target:{...selection().target,...target}} as never,document)).toThrow();
 const current=structuredClone(document);current.shots[0]!.continuity!.visuals=[];
 expect(()=>source.assertOriginalCreationSourceTarget(selection(),document,{projection:{document:current,feedback_event_ids:["feedback"],source_overrides:[]},allowSourceSelection:true})).toThrow();
});
it("requires an exact voice pin for reference audio; visual continuity cannot carry audio",()=>{
 const document=creationFixture(),audio={id:"voice_audio",revision:0,content:{...artifact,kind:"audio"}},ref={id:audio.id,revision:audio.revision};
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[{id:"voice",selection:{provider_id:"fixture",profile_id:"profile",model_id:"speech"},voice_id:"a",speed:1,reference_audio:ref,locked:true}]};document.shots[0]!.continuity={visuals:[],voice_pin_id:"voice"};
 const raw={...value,original:ref,artifact:audio.content,origin:{...value.origin,artifact:ref},target:{role:"continuity",shot_id:"shot_1",pin_id:"voice",input_role:"reference_audio"}};
 expect(()=>source.assertOriginalCreationSourceTarget(source.creationArtifactSourceSelectionSchema.parse(raw),document)).not.toThrow();
 expect(source.creationArtifactSourceSelectionSchema.safeParse({...raw,target:{...raw.target,input_role:"reference_image"}}).success).toBe(false);
});
