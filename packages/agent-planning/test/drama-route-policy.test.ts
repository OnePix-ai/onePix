import {planningValidationFeedback} from "../src/planning-validation-diagnostic.js";
import {executionInputValidationDiagnostic} from "../src/execution-input-validation.js";
import {expect,it} from "vitest";
import {parseAgentExecutionRequest,projectAgentExecutionCapabilities,assertExecutionSelectionsMatchPolicy} from "@onepix/agent-planning";
import {productionAuthoringFixture} from "../../application/test/production-authoring-fixture.js";
it.each(["duration","sound","capacity"] as const)("rejects known %s conflicts during planning with a repairable field path",reason=>{
 const draft=productionAuthoringFixture();
 Object.assign(draft.video,{audio_mode:"native",dialogue_route:"voiceover"});
 for(const shot of draft.shots)Object.assign(shot,{duration_frames:reason==="capacity"?3100:reason==="duration"?480:90});
 const execution=parseAgentExecutionRequest({kind:"short-drama",input:draft});
 const catalog=projectAgentExecutionCapabilities(execution).map(row=>({alias:"fixture",capabilities:[...row.candidate_capabilities],model_display_name:row.selection.model_id,model_id:row.selection.model_id,profile_id:row.selection.profile_id,provider_display_name:row.selection.provider_id,provider_id:row.selection.provider_id,
  ...(row.purpose==="video"?{direct_video:{native_audio:reason!=="sound",max_duration_seconds:15}}:{})}));
 let failure;
 try{assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog as never});}catch(error){failure=error;}
 expect(executionInputValidationDiagnostic(failure)?.issues[0]?.path).toEqual(reason==="capacity"?["input","shots"]:["input","shots",0,reason==="duration"?"duration_frames":"audio_mode"]);
 const fact=reason==="capacity"?{reason:"episode_capacity",frames:9300,max_frames:9000}:
  reason==="duration"?{reason:"shot_duration",frames:480,max_frames:450,locked:false,
   proposed_cuts:[{end_frame:240},{end_frame:480,cue_end:draft.shots[0]!.dialogue_cues.length}]}:{reason:"native_audio_unavailable"};
 expect(executionInputValidationDiagnostic(failure)?.issues[0]?.production).toMatchObject(fact);
 const retry=planningValidationFeedback(failure,"validation");
 expect(retry).toMatchObject({kind:"validation",issues:[{production:fact}]});
 expect(JSON.stringify(retry)).not.toContain(draft.shots[0]!.shot_id);
});
it.each(["silent","fallback"] as const)("includes the %s route in the original exact video policy",kind=>{
 const draft=productionAuthoringFixture(),extra={selection:{...draft.video.selection,model_id:`other_${kind}`},route_id:kind==="silent"?"first-frame":"first-frame-dual-driving-audio"};
 const execution=parseAgentExecutionRequest({kind:"short-drama",input:{...draft,video:{...draft.video,[kind]:extra}}});
 const uses=projectAgentExecutionCapabilities(execution);
 expect(uses.filter(row=>row.purpose==="video").map(row=>row.selection)).toEqual([draft.video.selection,extra.selection]);
 const catalog=uses.map(row=>({alias:"fixture",capabilities:row.candidate_capabilities,model_display_name:row.selection.model_id,model_id:row.selection.model_id,profile_id:row.selection.profile_id,provider_display_name:row.selection.provider_id,provider_id:row.selection.provider_id}));
 const locked={schema_version:2 as const,planning:draft.storyboard.selection,execution:{image:draft.storyboard.selection,speech:draft.characters[0]!.voice!.selection,video:draft.video.selection},automatic_execution:[]};
 expect(()=>assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog,resolved_model_policy:locked})).toThrow("Execution model unavailable for video");
 expect(()=>assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog,resolved_model_policy:{...locked,automatic_execution:["video"]}})).not.toThrow();
 expect(()=>assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog.filter(row=>row.model_id!==extra.selection.model_id),resolved_model_policy:{...locked,automatic_execution:["video"]}})).toThrow("Execution model unavailable for video");
});

import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";
it.each(["silent","fallback"] as const)("retains the series %s route under the same original video policy",async kind=>{
 const {input}=await seriesProductionFixture(["E1"]),recipe=input.episodes[0]!.recipe,extra={selection:{...recipe.video.selection,model_id:`series_${kind}`},route_id:kind==="silent"?"first-frame":"first-frame-dual-driving-audio"};
 Object.assign(recipe.video,{[kind]:extra});
 const execution=parseAgentExecutionRequest({kind:"series-production",input}),uses=projectAgentExecutionCapabilities(execution);
 expect(uses.filter(row=>row.purpose==="video").map(row=>row.selection)).toEqual([recipe.video.selection,extra.selection]);
 const catalog=uses.map(row=>({alias:"fixture",capabilities:row.candidate_capabilities,model_display_name:row.selection.model_id,model_id:row.selection.model_id,profile_id:row.selection.profile_id,provider_display_name:row.selection.provider_id,provider_id:row.selection.provider_id})),locked={schema_version:2 as const,planning:input.script_model??recipe.storyboard.selection,execution:{text:input.script_model??recipe.storyboard.selection,image:recipe.storyboard.selection,speech:recipe.characters[0]!.voice!.selection,video:recipe.video.selection},automatic_execution:[]};
 expect(()=>assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog,resolved_model_policy:locked})).toThrow("Execution model unavailable for video");
 expect(()=>assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog,resolved_model_policy:{...locked,automatic_execution:["video"]}})).not.toThrow();
 expect(()=>assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:catalog.filter(row=>row.model_id!==extra.selection.model_id),resolved_model_policy:{...locked,automatic_execution:["video"]}})).toThrow("Execution model unavailable for video");
});
