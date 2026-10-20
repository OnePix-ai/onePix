import {expect,it} from "vitest";
import {creationDocumentSchema} from "@onepix/domain";
import {assertCreationProposal} from "../src/creation/session-service.js";
import {assetWorkFixture} from "../../domain/test/production-work-fixture.js";
import {creationFixture} from "../../domain/test/creation-fixture.js";
it("a video goal cannot become an easier asset goal through a model proposal",()=>{
 const original=creationFixture(),asset=creationDocumentSchema.parse({...assetWorkFixture(),id:original.id,revision:original.revision+1});
 expect(()=>assertCreationProposal(original,asset)).toThrow();
});
it("asset proposals preserve locked appearance independently of voice and video concerns",()=>{
 const original=creationDocumentSchema.parse(assetWorkFixture()),candidate=creationDocumentSchema.parse({...assetWorkFixture(),revision:1});
 expect(()=>assertCreationProposal(original,candidate)).not.toThrow();
 if(candidate.work_kind!=="asset_preparation")throw Error("fixture");candidate.preparation!.assets[0]!.definition.invariants[0]!.value="透明玻璃";
 expect(()=>assertCreationProposal(original,candidate)).toThrow();
});
it("retains a real asset JSON result without requiring a video artifact",async()=>{
 const {creationOperationOutcomeSchema}=await import("../src/creation/contracts.js");
 const results=[{schema_version:1,task_id:"task_asset",id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)}];
 expect(creationOperationOutcomeSchema.safeParse({status:"succeeded",artifacts:[],results}).success).toBe(true);
});
it("model proposals cannot rewrite or remove an existing user source binding",()=>{
 const original=creationDocumentSchema.parse(assetWorkFixture());if(original.work_kind!=="asset_preparation"||!original.preparation)throw Error("fixture");
 const {sources}=original.preparation.assets[0]!;const source={schema_version:1,id:"photo",asset_id:"cup",source:{schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`art_${"a".repeat(26)}`,kind:"image",digest:"a".repeat(64)},origin:{kind:"workspace",evidence:{schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)}},image:{width:100,height:100,exif_orientation:1},subject:{kind:"single",authority:"user"},known_view:"front"};
 const before=creationDocumentSchema.parse({...original,preparation:{...original.preparation,assets:[{...original.preparation.assets[0],sources:[source]}]}}),after=creationDocumentSchema.parse({...original,revision:1});expect(sources).toEqual([]);expect(()=>assertCreationProposal(before,after)).toThrow();
});
