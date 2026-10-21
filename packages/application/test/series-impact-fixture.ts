import {seriesProductionFixture} from "./series-production-fixture.js";
import {snapshotFixture,json} from "./production-snapshot-fixture.js";
import {sealProductionSnapshot} from "../src/creation/production-snapshot.js";
import {compileEpisodeContext,applyStoryState,sealEpisodeInput} from "@onepix/application";
export async function seriesImpactFixture(){const f=await seriesProductionFixture(),production=await sealProductionSnapshot(await snapshotFixture()),episodes=[];
 for(const script of f.input.scripts){const context=await compileEpisodeContext(script.context),commit=await applyStoryState({schema_version:1,episode_id:context.episode_id,input_state:script.context.input_state,screenplay:f.screenplay,requires:[],changes:[]}),input=await sealEpisodeInput({schema_version:1,context,context_reference:json(context),screenplay:f.screenplay,screenplay_reference:json(f.screenplay),commit,commit_reference:json(commit),input_state:script.context.input_state,entity_bindings:f.input.episodes[0]!.entity_bindings,assets:[],voices:f.input.episodes[0]!.recipe.characters.filter(row=>row.voice).map(row=>({role_id:row.role_id,voice:row.voice!})),styles:[],provider_snapshot_digest:"a".repeat(64)});episodes.push({episode_id:context.episode_id,input,context,production:structuredClone(production)});}
 return{schema_version:1 as const,manifest:f.input.manifest,episodes};}
