import {expect,it} from "vitest";
import {createStandardInput} from "@onepix/application";
import {creationExecutionInputsSchema,type AgentCapabilityCatalogEntryV1} from "@onepix/agent-contracts";
import {templateBundleRefSchema} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {assertCreationContinuityCapabilities} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-continuity-capabilities.js";

const select=(model_id:string)=>({provider_id:"configured-provider",profile_id:`provider_profile_${"a".repeat(26)}`,model_id}),template=templateBundleRefSchema.parse({id:"onepix.720x1280.fixture",version:"1.0.0",digest:"a".repeat(64)});
function catalog(model_id="video",roles:AgentCapabilityCatalogEntryV1["video_input_roles"]=["reference_image"]):AgentCapabilityCatalogEntryV1{return{...select(model_id),capabilities:["video"],alias:"Saved",provider_display_name:"Configured",model_display_name:model_id,...(roles===undefined?{}:{video_input_roles:roles})};}
function fixture(){
 const document=creationFixture();document.continuity={schema_version:1,requirements:[{id:"cast",kind:"character",shot_ids:["shot_1","shot_2"],invariants:"The same children retain yellow clothing.",visual_inputs:[{pin_id:"cast_ref",role:"reference_image"}]}],visual_pins:[{id:"cast_ref",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[]};
 document.shots[0]!.continuity={visuals:[{pin_id:"cast_ref",role:"reference_image"}]};document.shots[1]!.continuity={visuals:[{pin_id:"cast_ref",role:"reference_image"}]};
 const execution={kind:"standard" as const,input:structuredClone(createStandardInput({schema_version:2,mode:"fixed",text:"First scene.\nSecond scene.\nThird scene.",split_mode:"line",text_selection:select("text"),visual:select("video"),speech:null,authoring:{schema_version:1,narration:false,visual_kind:"video",shots:document.shots.map(shot=>({id:shot.id,visual_kind:"video"}))}},{defaultTemplate:template}))};
 const inputs=creationExecutionInputsSchema.parse({schema_version:1,provider_snapshot:{id:`provider_snapshot_${"a".repeat(64)}`,digest:"a".repeat(64)},capability_catalog:[catalog()],capability_defaults:{video:select("video")}});
 return{document,execution,inputs,assert:()=>assertCreationContinuityCapabilities(document,execution,inputs)};
}

it("admits required reference inputs only when the exact selected direct-video model supports them",()=>{const h=fixture();expect(h.assert).not.toThrow();});

it.each(["unknown","missing","unsupported"] as const)("rejects %s direct-video conditioning before prompt or preparation calls",mode=>{
 const h=fixture();h.inputs.capability_catalog=mode==="missing"?[]:[catalog("video",mode==="unknown"?undefined:["first_frame"])];
 // Omit the optional metadata deliberately; the catalog cannot establish any input roles.
 if(mode==="unknown")h.inputs.capability_catalog=[{...catalog(),video_input_roles:undefined}];
 const reason=`creation_continuity_capability:${mode==="missing"?"video_selection_unavailable":mode==="unknown"?"video_roles_unknown":"video_role_unsupported"}`;
 expect(h.assert).toThrow(expect.objectContaining({message:reason,validation:{schema_version:1,issues:[{code:"invalid_value",path:["input","visual"]}]}}));
});

it("uses the per-shot selection without borrowing reference support from the default model",()=>{
 const h=fixture();h.execution.input.authoring!.shots![1]!.selection=select("override");h.inputs.capability_catalog=[catalog(),catalog("override",["first_frame"])];
 expect(h.assert).toThrow(expect.objectContaining({message:"creation_continuity_capability:video_role_unsupported",validation:{schema_version:1,issues:[{code:"invalid_value",path:["input","authoring","shots",1,"selection"]}]}}));
 h.inputs.capability_catalog=[catalog("video",["first_frame"]),catalog("override")];h.execution.input.authoring!.shots![0]!.selection=select("override");expect(h.assert).not.toThrow();
});

it.each(["provider","profile"] as const)("does not borrow roles from a matching model ID in another %s",field=>{
 const h=fixture(),foreign={...catalog(),...(field==="provider"?{provider_id:"another-provider"}:{profile_id:`provider_profile_${"b".repeat(26)}`})};h.inputs.capability_catalog=[foreign];expect(h.assert).toThrow("creation_continuity_capability:video_selection_unavailable");
});

it.each(["first_frame","last_frame"] as const)("refuses multiple required %s images rather than allowing a later paid rejection",role=>{
 const h=fixture();h.document.continuity!.visual_pins.push({id:"another",kind:"character",artifact:{id:"image_b",revision:0},locked:true});h.document.shots[0]!.continuity!.visuals=[{pin_id:"cast_ref",role},{pin_id:"another",role}];h.inputs.capability_catalog=[catalog("video",[role])];
 expect(h.assert).toThrow(expect.objectContaining({message:"creation_continuity_capability:singular_role_conflict",validation:{schema_version:1,issues:[{code:"invalid_value",path:["document","shots",0,"continuity","visuals"]}]}}));
});

it("preserves explicit independent shots when there are no required conditioning inputs",()=>{
 const h=fixture();h.document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};for(const shot of h.document.shots)delete shot.continuity;h.inputs.capability_catalog=[];expect(h.assert).not.toThrow();
});

it("retains workflow role validation at its existing exact descriptor boundary",()=>{
 const h=fixture();if("mode"in h.execution.input.visual)throw Error("fixture");h.execution.input.visual={...h.execution.input.visual,workflow_id:"verified-workflow"};h.inputs.capability_catalog=[{...catalog(),video_input_roles:undefined,workflow:{workflow_id:"verified-workflow",display_name:"Verified workflow"}}];expect(h.assert).not.toThrow();
 h.inputs.capability_catalog=[{...catalog(),video_input_roles:undefined,workflow:{workflow_id:"different-workflow",display_name:"Different workflow"}}];expect(h.assert).toThrow("creation_continuity_capability:video_selection_unavailable");
});

it("does not require generation capability roles for a locked retained visual",()=>{
 const h=fixture();for(const shot of h.document.shots.slice(0,2)){shot.locked.visual=true;h.execution.input.authoring!.shots!.find(row=>row.id===shot.id)!.source_work=shot.selected_visual!;}h.inputs.capability_catalog=[];expect(h.assert).not.toThrow();
});
