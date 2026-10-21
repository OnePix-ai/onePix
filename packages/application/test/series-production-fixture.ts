import {seriesProductionInputSchema} from "../src/series/production-input.js";
import {productionAuthoringFixture} from "./production-authoring-fixture.js";
import {seriesContextFixture} from "./series-context-fixture.js";
export async function seriesProductionFixture(episodes=["E1","E2","E3"]){
 const base=productionAuthoringFixture(),f=await seriesContextFixture(),project_id=`project_${"p".repeat(26)}`,shared=structuredClone(base.asset_preparation);shared.plan.publish=true;for(const asset of shared.plan.assets)asset.definition.scope={kind:"project",project_id} as never;
 const {work,screenplay,asset_preparation:_assets,...recipe}=base;
 const input=seriesProductionInputSchema.parse({schema_version:1,work,series_id:"series_A",script_model:base.storyboard.selection,manifest:{schema_version:1,series_id:"series_A",project_id,revision:0,title:"约定",groups:[],episodes:episodes.map((episode_id,index)=>({episode_id,display_number:index+1,title:episode_id})),order:episodes},bible:f.input.bible,requested_episode_ids:episodes,max_input_bytes:32768,repair_limits:{local:2,paid_rounds:0,media_nodes:3},scripts:episodes.map(episode_id=>({context:{...f.input,max_input_bytes:32768,source_spans:[],selected_source_span_ids:[],outline:{...f.input.outline,episode_id,predecessor_episode_id:undefined}},state_source:"explicit"})),shared_assets:shared,episodes:episodes.map(episode_id=>({episode_id,recipe,entity_bindings:base.characters.map(row=>({entity_id:row.role_id,instance_id:row.instance_id,role_id:row.role_id}))}))});
 if(screenplay.kind!=="inline")throw Error("fixture screenplay");return{input:seriesProductionInputSchema.parse(JSON.parse(JSON.stringify(input))),screenplay:screenplay.value};
}
