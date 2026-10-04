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
