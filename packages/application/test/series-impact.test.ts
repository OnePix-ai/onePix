import {expect,it} from "vitest";
import {deriveSeriesImpact} from "../src/series/impact-service.js";
import {seriesImpactFixture} from "./series-impact-fixture.js";
import {productionValueDigest,compileEpisodeContext} from "@onepix/application";
import {seriesContextFixture} from "./series-context-fixture.js";
it("caption_only_and_state_preserving_edits_keep_unread_media",async()=>{
 const before=await seriesImpactFixture(),after=structuredClone(before),caption=after.episodes[1]!.production.dependencies.find(row=>row.consumer==="composition"&&row.source_kind==="caption")!;caption.digest="f".repeat(64);
 const impact=await deriveSeriesImpact({schema_version:1,before,after,repair_remaining:{local:2,paid_rounds:1,media_nodes:3}});expect(impact.episodes.map(row=>row.episode_id)).toEqual(["E2"]);expect(impact.episodes[0]!.media.affected_nodes).toEqual(["composition"]);expect(impact.paid_media_nodes).toEqual([]);expect(impact.script_preparation).toEqual([]);expect(impact.authorization).toBe("impact-only");
 const wording=structuredClone(before);wording.episodes[1]!.input.screenplay.digest="d".repeat(64);wording.episodes[1]!.input.state_commit_digest="e".repeat(64);const {digest:_digest,...body}=wording.episodes[1]!.input;wording.episodes[1]!.input.digest=await productionValueDigest(body);expect((await deriveSeriesImpact({schema_version:1,before,after:wording})).paid_media_nodes).toEqual([]);
 const renamed=structuredClone(before);renamed.manifest.title="新剧名";renamed.manifest.episodes.reverse();renamed.manifest.episodes[0]!.display_number=99;expect((await deriveSeriesImpact({schema_version:1,before,after:renamed})).episodes).toEqual([]);
});
it("propagates actual compiled body changes and reports semantic state impact separately from paid media",async()=>{
 const before=await seriesImpactFixture(),after=structuredClone(before),context=await seriesContextFixture();after.episodes[2]!.context=await compileEpisodeContext({...context.input,outline:{...context.input.outline,episode_id:"E3",objective:"当前约定发生改变"},source_spans:[],selected_source_span_ids:[]});after.episodes[2]!.input.context_digest=after.episodes[2]!.context.digest;after.episodes[2]!.input.context={...after.episodes[2]!.input.context,digest:await productionValueDigest(after.episodes[2]!.context,true)};let {digest:_digest,...body}=after.episodes[2]!.input;after.episodes[2]!.input.digest=await productionValueDigest(body);
 const impact=await deriveSeriesImpact({schema_version:1,before,after});expect(impact.script_preparation).toEqual(["E3"]);expect(impact.paid_media_nodes).toEqual([]);
 for(let n=1;n<3;n++){Object.assign(before.episodes[n]!,{predecessor_episode_id:`E${n}`});Object.assign(after.episodes[n]!,{predecessor_episode_id:`E${n}`});}
 after.episodes[0]!.input.output_state_digest="b".repeat(64);({digest:_digest,...body}=after.episodes[0]!.input);after.episodes[0]!.input.digest=await productionValueDigest(body);const stateImpact=await deriveSeriesImpact({schema_version:1,before,after});expect(stateImpact.semantic_review).toEqual(["E2","E3"]);expect(stateImpact.paid_media_nodes).toEqual([]);
 after.manifest.order=["E3","E2","E1"];await expect(deriveSeriesImpact({schema_version:1,before,after})).rejects.toThrow("series_impact_story_order_conflict");
});
it("never grants a repair allowance and reports insufficient original paid scope",async()=>{
 const before=await seriesImpactFixture(),after=structuredClone(before);after.episodes[1]!.production.dependencies.find(row=>row.consumer==="video_S3"&&row.source_kind==="voice")!.digest="c".repeat(64);const impact=await deriveSeriesImpact({schema_version:1,before,after,repair_remaining:{local:2,paid_rounds:0,media_nodes:3}});expect(impact.paid_media_nodes).toEqual([{episode_id:"E2",node_id:"video_S3"}]);expect(impact.requires_additional_authorization).toBe(true);expect(impact.episodes.every(row=>row.episode_id==="E2")).toBe(true);
});
