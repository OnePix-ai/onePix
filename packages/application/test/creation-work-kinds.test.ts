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
