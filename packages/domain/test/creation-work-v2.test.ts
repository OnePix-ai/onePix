import {expect,it} from "vitest";
import {creationDocumentSchema,videoCreationDocumentSchema,creationApplicableStages} from "../src/index.js";
import {assetWorkFixture} from "./production-work-fixture.js";
it("asset work carries no video output, shots, timeline, or audio fields",()=>{
 const work=creationDocumentSchema.parse(assetWorkFixture());expect(work.work_kind).toBe("asset_preparation");
 for(const field of ["shots","timeline","audio_tracks"])expect(field in work).toBe(false);expect("output" in work.brief).toBe(false);
 expect(videoCreationDocumentSchema.safeParse(work).success).toBe(false);expect(creationApplicableStages(work.work_kind)).toEqual(["brief","storyboard","final"]);
 expect(creationDocumentSchema.safeParse({...assetWorkFixture(),work_kind:"video"}).success).toBe(false);
});
it("series roots reference their own plan and delivery without fake media timelines",()=>{
 const asset=assetWorkFixture(),{preparation:_preparation,packages:_packages,...common}=asset;
 const series=creationDocumentSchema.parse({...common,work_kind:"series",series:{}});expect(series.work_kind).toBe("series");expect("timeline" in series).toBe(false);
});
