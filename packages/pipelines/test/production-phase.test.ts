import { expect, it } from "vitest";
import { createStandardDefinition,createAssetBasedDefinition } from "../src/index.js";
import {pipelineProductionDraft} from "../src/production-phase.js";
import {defaultProductionPhasePolicy,productionPhaseDraftSchema} from "@onepix/application";

it.each([createStandardDefinition,createAssetBasedDefinition])("requires shared production preparation immediately before bulk generation",create=>{
 const definition=create();const stages=definition.steps.map(step=>step.id);
 expect(stages.slice(stages.indexOf("initialize_storyboard"),stages.indexOf("post_production"))).toEqual(["initialize_storyboard","prepare_production","produce_assets"]);
 expect(definition.afterCheckpoint).toBeTypeOf("function");
});
it("carries only the original logical work source and exact shot role in the canonical draft",()=>{
 const original={id:"adopted_image",revision:4},input={production_phase:defaultProductionPhasePolicy(),text:"Original",video_fps:30,authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:"selected_shot",visual_kind:"image",source_work:original,duration_frames:30}]}};
 const context={task_id:"task_original",input,title:"Original",narrations:["Original"],storyboard:{frames:[{index:0,narration:"Original"}]}};
 const before=structuredClone(context),draft=productionPhaseDraftSchema.parse(pipelineProductionDraft("standard",context as never));
 expect(draft.shots[0]!.source).toEqual({kind:"creation-work",original,target:{role:"visual",shot_id:"selected_shot"}});expect(context).toEqual(before);
});
it.each(["","Spoken story only."])("carries visual intent and motion requirements without replacing spoken text: %j",spoken=>{
 const visual_intent="A red windmill turns clockwise in a steady medium shot.",visual_requirement={motion:"required" as const,description:"The blades must visibly rotate."};
 const input={production_phase:defaultProductionPhasePolicy(),text:"Create the authored windmill scene.",video_fps:30,authoring:{schema_version:1,narration:spoken!=="",visual_kind:"video",shots:[{id:"windmill",visual_kind:"video",visual_intent,visual_requirement,duration_frames:48,visual_motion:{kind:"native_video"}}]}};
 const context={task_id:"task_visual_intent",input,title:"Windmill",narrations:[spoken],storyboard:{frames:[{index:0,narration:spoken,image_prompt:"The red windmill is rotating."}]}};
 const before=structuredClone(context),draft=productionPhaseDraftSchema.parse(pipelineProductionDraft("standard",context as never));
 expect(draft.shots[0]).toMatchObject({id:"windmill",text:spoken,visual_intent,visual_requirement,visual_prompt:"The red windmill is rotating.",duration_frames:48});
 expect(draft.shots[0]!.narration).toEqual({schema_version:1,parts:spoken?[spoken]:[]});expect(context).toEqual(before);
});
it.each([
 {visual_kind:"video",expected:{kind:"native_video"}},
 {visual_kind:"image",expected:undefined},
 {visual_kind:"graphic",expected:undefined},
 {visual_kind:"video",visual_motion:{kind:"native_video"},expected:{kind:"native_video"}},
 {visual_kind:"image",visual_motion:{kind:"image_pan_zoom",interpolation:"linear",from:{zoom:1,center_x:.5,center_y:.5},to:{zoom:1.1,center_x:.5,center_y:.5}},expected:{kind:"image_pan_zoom",interpolation:"linear",from:{zoom:1,center_x:.5,center_y:.5},to:{zoom:1.1,center_x:.5,center_y:.5}}},
] as const)("preserves the canonical media strategy before any storyboard placeholder: %j",({visual_kind,expected,...motion})=>{
 const input={production_phase:defaultProductionPhasePolicy(),text:"Create this shot.",video_fps:30,authoring:{schema_version:1,narration:false,visual_kind,shots:[{id:"authored",visual_kind,duration_frames:48,...motion}]}};
 const context={task_id:"task_visual_strategy",input,title:"Authored",narrations:[""],storyboard:{frames:[{index:0,narration:"",image_prompt:"An authored scene."}]}};
 const before=structuredClone(context),draft=productionPhaseDraftSchema.parse(pipelineProductionDraft("standard",context as never));
 expect(draft.shots[0]!.visual_motion).toEqual(expected);expect(context).toEqual(before);
});

it.each(["animate", "native_video", "still"] as const)("keeps %s source semantics distinct in the canonical storyboard",strategy=>{
 const resource={schema_version:1,task_id:"task_original",id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)};
 const selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"animation"};
 const shot={id:"selected_asset",visual_kind:strategy==="still"?"image":"video",source:resource,duration_frames:30,
  ...(strategy==="animate"?{animation:{mode:"provider",selection,parameters:{},reference:"source"}}:{}),
  ...(strategy!=="still"?{source_audio:{gain:.6,locked:true}}:{})};
 const asset={resource,kind:strategy==="native_video"?"video":"image",display_name:"Original source"};
 const input={production_phase:defaultProductionPhasePolicy(),intent:"Preserve the original selected input",video_fps:30,target_duration_seconds:1,animation:{mode:"none"},assets:[asset],authoring:{schema_version:1,narration:false,visual_kind:shot.visual_kind,shots:[shot]}};
 const context={task_id:"task_original",input,title:"Original",scenes:[{asset,narrations:["Original"],duration_seconds:1}],storyboard:{frames:[{index:0,narration:"Original"}]}};
 const before=structuredClone(context),draft=productionPhaseDraftSchema.parse(pipelineProductionDraft("asset-based",context as never));
 expect(draft.shots[0]!.source).toEqual(strategy==="animate"?undefined:{kind:"task-resource",ref:resource});
 if(strategy!=="still"){
  expect(draft.shots[0]!.visual_motion).toEqual({kind:"native_video"});
  expect(draft.shots[0]!.source_audio).toEqual({gain:.6,locked:true});
 }
 expect(draft.context.input).toEqual(input);expect(context).toEqual(before);
});
