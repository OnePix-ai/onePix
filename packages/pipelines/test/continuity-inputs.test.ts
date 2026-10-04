import {expect,it} from "vitest";
import {creationFixture} from "../../application/test/creation-fixture.js";
import {continuityVisualProjection} from "../src/continuity-inputs.js";
const task_id="task_continuity",digest="a".repeat(64),ref={schema_version:1,id:`res_${"a".repeat(26)}`,task_id,digest};
function fixture(locked=true){const document=creationFixture();document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked}],voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}]};return {task_id,production_plan:{document},production_preparation:{continuity_sources:[{selection:{kind:"creation-work",original:{id:"image_a",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}},artifact:{schema_version:1,id:`art_${"a".repeat(26)}`,task_id,digest,kind:"image"},resource:ref,source_receipt:ref}]}};}
it("projects exactly verified role-tagged task resources",()=>{expect(continuityVisualProjection(fixture() as never,"shot_1",["reference_image"])).toEqual({inputs:[{kind:"reference_image",resource:ref}],outcomes:[{shot_id:"shot_1",pin_id:"hero",role:"reference_image",status:"applied",resource:ref}]});});
it("refuses unsupported locked roles before dispatch and visibly omits optional roles",()=>{
 expect(()=>continuityVisualProjection(fixture() as never,"shot_1",[])).toThrow("continuity_required_role_unsupported");
 expect(continuityVisualProjection(fixture(false) as never,"shot_1",[])).toMatchObject({inputs:[],outcomes:[{status:"unsupported",reason:"The retained capability does not support reference_image"}]});
});
it("does not use a foreign copy or an unsealed current document",()=>{
 const value=fixture();value.production_preparation.continuity_sources[0]!.resource={...ref,task_id:"task_foreign"};expect(()=>continuityVisualProjection(value as never,"shot_1",["reference_image"])).toThrow();
 const unsealed=fixture();delete (unsealed as {production_plan?:unknown}).production_plan;expect(()=>continuityVisualProjection(unsealed as never,"shot_1",["reference_image"])).toThrow();
});

it("projects an exact retained voice configuration and refuses unsupported locked voice/speed/reference options",async()=>{
 const {continuitySpeechProjection}=await import("../src/continuity-inputs.js"),value=fixture();
 const selection={provider_id:"voice-provider",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"voice-model"};
 value.production_plan.document.continuity!.voice_pins=[{id:"narrator",selection,voice_id:"voice_a",speed:1.2,locked:true}];value.production_plan.document.shots[0]!.continuity!.voice_pin_id="narrator";
 const descriptor={selection,speech_configuration:{voice_ids:["voice_a"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}};
 expect(continuitySpeechProjection(value as never,"shot_1",descriptor)).toMatchObject({speech:{selection,voice_id:"voice_a",speed:1.2,reference_audio:null},outcomes:[{pin_id:"narrator",status:"applied",role:"voice"}]});
 for(const invalid of [{...descriptor,selection:{...selection,model_id:"other"}},{...descriptor,speech_configuration:undefined},{...descriptor,speech_configuration:{...descriptor.speech_configuration,voice_ids:["voice_b"]}},{...descriptor,speech_configuration:{...descriptor.speech_configuration,speed:{min:1,max:1}}}])expect(()=>continuitySpeechProjection(value as never,"shot_1",invalid)).toThrow();
 value.production_plan.document.continuity!.voice_pins[0]!.locked=false;expect(continuitySpeechProjection(value as never,"shot_1",{selection})).toMatchObject({outcomes:[{status:"unsupported"}]});
});

it("fills only exact compiled workflow slots with their declared reference kind and refuses positional gaps",async()=>{
 const {continuityWorkflowProjection}=await import("../src/continuity-inputs.js"),value=fixture(),proof=value.production_preparation.continuity_sources[0]!;
 expect(continuityWorkflowProjection(value as never,"shot_1",{workflow_digest:digest,inputs:[{source:"resource",parameter:"reference_image",required:true}]})).toMatchObject({resources:[ref],artifacts:[]});
 expect(continuityWorkflowProjection(value as never,"shot_1",{workflow_digest:digest,inputs:[{source:"artifact",parameter:"reference_image",required:true}]})).toMatchObject({resources:[],artifacts:[proof.artifact]});
 expect(()=>continuityWorkflowProjection(value as never,"shot_1",{workflow_digest:digest,inputs:[{source:"resource",parameter:"first_frame",required:false},{source:"resource",parameter:"reference_image",required:true}]})).toThrow("continuity_workflow_positional_gap");
 expect(()=>continuityWorkflowProjection(value as never,"shot_1",{workflow_digest:digest,inputs:[{source:"resource",parameter:"arbitrary_upload",required:true}]})).toThrow("continuity_required_role_unsupported");
});
