import {PNG} from "pngjs";
import {expect,it} from "vitest";
import {creationGeneratedAnalysisSourceSchema,creationAssetAnalysisInputSchema,creationMaterializationSourceSchema} from "@onepix/application";
import {GeneratedAnalysisSourceOwner} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-generated-analysis-source.js";
import {creationDocumentSchema,artifactRefSchema,artifactRecordSchema,DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
import {json,digest,byteDigest} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {assetWorkFixture} from "../../../../packages/domain/test/production-work-fixture.js";
const signal=new AbortController().signal;
it("analyzes_real_generated_outputs_without_workspace_impersonation and keeps role-labelled references",async()=>{
 const task=`task_${"a".repeat(26)}`,session=`task_session_${"a".repeat(26)}`,bytes=PNG.sync.write(new PNG({width:16,height:16})),artifact=artifactRefSchema.parse({schema_version:1,task_id:task,id:`art_${"a".repeat(26)}`,kind:"image",digest:byteDigest(bytes)}),record=artifactRecordSchema.parse({schema_version:1,task_id:task,path:"assets/original.png",kind:"image",sha256:artifact.digest,size:bytes.length,created_at:"2026-10-21T00:00:00Z"}),document={...assetWorkFixture(),packages:[json({package:"cup"})],artifacts:[{id:"front",revision:0,kind:"image",digest:artifact.digest,content:artifact,dependencies:[]}]},source=creationGeneratedAnalysisSourceSchema.parse({kind:"generated-publication",artifact,proof:{schema_version:2,task_session_id:session,scope:{kind:"global"},work:{id:document.id,revision:0,digest:digest(document)},media_type:"image/png",producer:{operation_id:"prepare_original",admission_digest:"a".repeat(64),receipt:json({generation:"original"}),transformations:[]},selection:{kind:"asset-view",asset_id:"cup",view_id:"front",selected:json({package:"cup"})},record}});
 let current=true;const owner=new GeneratedAnalysisSourceOwner({artifacts:{list:async()=>[record],get:async()=>bytes},readOriginal:async()=>source,current:async()=>{if(!current)throw Error("original_selection_changed");return{task_session_id:session,scope:{kind:"global"},document};}});
 expect((await owner.verify(source,signal)).bytes).toEqual(new Uint8Array(bytes));expect(creationMaterializationSourceSchema.parse(source).kind).toBe("generated-publication");
 const input=creationAssetAnalysisInputSchema.parse({schema_version:2,source,comparisons:[{role:"reference",purpose:"identity",source}],mode:"vision",question:"Compare subject identity",authorization_digest:"b".repeat(64),limits:DEFAULT_CREATION_ANALYSIS_LIMITS,deadline:"2026-10-21T01:00:00Z"});expect(input.comparisons[0]!.role).toBe("reference");expect(input.source.kind).not.toBe("workspace-adoption");
 await expect(owner.verify({...source,proof:{...source.proof,work:{...source.proof.work,revision:1}}},signal)).rejects.toThrow();await expect(owner.verify({...source,proof:{...source.proof,producer:{...source.proof.producer,receipt:json({generation:"forged"})}}},signal)).rejects.toThrow();current=false;await expect(owner.verify(source,signal)).rejects.toThrow("original_selection_changed");
});

import {creationAdoptedAssetAnalysisSourceSchema} from "@onepix/application";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
it.each(["storyboard","asset-version-adoption"] as const)("verifies selected %s bytes from their own original owner, including restart history",async kind=>{
 const task=`task_${"a".repeat(26)}`,session=`task_session_${"a".repeat(26)}`,bytes=PNG.sync.write(new PNG({width:24,height:16})),artifact=artifactRefSchema.parse({schema_version:1,task_id:task,id:`art_${"b".repeat(26)}`,kind:"image",digest:byteDigest(bytes)}),record=artifactRecordSchema.parse({schema_version:1,task_id:task,path:"generated/selected.png",kind:"image",sha256:artifact.digest,size:bytes.length,created_at:"2026-10-21T00:00:00Z"});
 const doc=creationFixture();doc.artifacts[0]={id:"image_a",revision:0,kind:"image",digest:artifact.digest,content:artifact,dependencies:[]};
 const asset={...assetWorkFixture(),packages:[json({package:"adopted"})],artifacts:[{id:"front",revision:0,kind:"image",digest:artifact.digest,content:artifact,dependencies:[]}]},document=kind==="storyboard"?doc:asset,base={schema_version:2,task_session_id:session,scope:{kind:"global"},work:{id:document.id,revision:0,digest:digest(document)},record,media_type:"image/png",selection:kind==="storyboard"?{kind:"storyboard",shot_id:"shot_1",selected:json({original:"phase"})}:{kind:"asset-view",asset_id:"cup",view_id:"front",selected:asset.packages[0]}};
 const source=kind==="storyboard"?creationGeneratedAnalysisSourceSchema.parse({kind:"generated-publication",artifact,proof:{...base,producer:{operation_id:"original_storyboard",admission_digest:digest("original_admission"),receipt:json({receipt:"storyboard"}),transformations:[]}}}):creationAdoptedAssetAnalysisSourceSchema.parse({kind:"asset-version-adoption",artifact,proof:{...base,version:{scope:{kind:"global"},asset_id:"cup",revision:1,digest:digest("published_asset")},adoption:json({adoption:"original"})}});
 const originalDocument=creationDocumentSchema.parse(document);let current=originalDocument;const owner=new GeneratedAnalysisSourceOwner({artifacts:{list:async()=>[record],get:async()=>bytes},readOriginal:async()=>source,current:async()=>({task_session_id:session,scope:{kind:"global"},document:current}),readDocument:async revision=>revision===0?originalDocument:undefined});
 expect((await owner.verify(source,signal)).bytes).toEqual(new Uint8Array(bytes));current={...originalDocument,revision:1};await expect(owner.verify(source,signal)).rejects.toThrow("generated_analysis_current_work_mismatch");expect((await owner.verify(source,signal,"historical")).source).toEqual(source);
 await expect(owner.verify({...source,artifact:{...artifact,task_id:"task_other"}},signal,"historical")).rejects.toThrow();
});

import {creationAssetAnalysisCommandSchema} from "@onepix/application";
it("admits only distinct video candidates for a video comparison and still permits reference images",()=>{
 const video=(id:string)=>artifactRefSchema.parse({schema_version:1,task_id:"task_take",id:`art_${id.repeat(26)}`,kind:"video",digest:digest(id)});
 const artifact=video("a"),take={role:"candidate",purpose:"performance",artifact:video("b")};
 const request={schema_version:2,mode:"video",artifact,comparisons:[take]};
 expect(creationAssetAnalysisCommandSchema.safeParse(request).success).toBe(true);
 for(const input of [
  {...request,mode:"vision"},
  {...request,comparisons:[{...take,role:"reference"}]},
  {...request,comparisons:[{...take,artifact}]},
  {...request,comparisons:[take,{...take,artifact:{...video("c"),digest:take.artifact.digest}}]},
 ])expect(creationAssetAnalysisCommandSchema.safeParse(input).success).toBe(false);
 expect(creationAssetAnalysisCommandSchema.safeParse({...request,comparisons:[take,{...take,role:"reference",artifact:{...video("c"),kind:"image"}}]}).success).toBe(true);
});
it("rejects comparisons for document or transcription instead of silently dropping them",()=>{
 const artifact=artifactRefSchema.parse({schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`art_${"a".repeat(26)}`,kind:"image",digest:digest("source")}),comparisons=[{role:"reference",purpose:"identity",artifact}];
 expect(creationAssetAnalysisCommandSchema.safeParse({schema_version:2,mode:"document",document:json({document:"original"}),import_operation_id:digest("import"),question:"Read",comparisons}).success).toBe(false);
 expect(creationAssetAnalysisCommandSchema.safeParse({schema_version:2,mode:"transcription",artifact,question:"Read",comparisons}).success).toBe(false);
});
