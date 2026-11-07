import {expect,it} from "vitest";
import {assetPreparationDocumentSchema,type AssetPreparationDocumentV2} from "@onepix/domain";
import {CreationSessionService,creationStateSchema,type CreationStateV2,type CreationSessionStore} from "../src/creation/index.js";
import {assetFixture,artifact,resource} from "./asset-preparation-fixture.js";

const id=`task_session_${"a".repeat(26)}`,clock={now:()=>new Date("2026-11-07T00:00:00Z")};
function draft(){
 const asset=assetFixture("human",["front","left","back"],["front"]).asset,source=asset.sources[0]!;
 return assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:"asset_draft",revision:0,brief:{title:"Character views",objective:"Generate conditioned views from the original portrait",language:"en"},artifacts:[{id:"original_portrait",revision:0,kind:"image",digest:source.source.digest,content:source.source,dependencies:[]}],resource_bindings:[],preparation:{schema_version:1,id:"prepare_character",revision:0,assets:[asset],publish:true},packages:[]});
}
function conditioned(before:AssetPreparationDocumentV2){
 const after=structuredClone(before);after.revision++;
 const asset=after.preparation!.assets[0]!,source=asset.sources[0]!;
 asset.sources=[];asset.definition.source_binding_ids=[];
 asset.nodes=asset.nodes.map(({source_binding_id:_binding,...node}):typeof asset.nodes[number]=>({...node,kind:"generate",...(node.angle==="front"?{reference_artifact:source.source}:{})}));
 return assetPreparationDocumentSchema.parse(after);
}
async function setup(document=draft()){
 let state:CreationStateV2|undefined;const documents=new Map<number,CreationStateV2["document"]>(),reads:number[]=[];
 const store:CreationSessionStore={get:async()=>state&&creationStateSchema.parse(state),getDocument:async(_id,revision)=>{reads.push(revision);const document=documents.get(revision);return document&&structuredClone(document);},save:async(value,expected)=>{if((state?.revision??null)!==expected)return false;state=creationStateSchema.parse(value);documents.set(state.document.revision,structuredClone(state.document));return true;}};
 const service=new CreationSessionService({store,clock});await service.create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const revise=async(document:AssetPreparationDocumentV2,operation_id="revise")=>service.reviseDocument({task_session_id:id,operation_id,expected_revision:(await service.get(id))!.revision,document});
 return {service,store,documents,reads,revise};
}

it("downgrades an unprepared single portrait source only to exact generated-view conditioning",async()=>{
 const before=draft(),after=conditioned(before),f=await setup(before);await f.revise(after);
 expect((await f.service.get(id))!.document).toEqual(after);expect(f.documents.get(0)).toEqual(before);
 expect(after.preparation!.assets[0]!.sources).toEqual([]);expect(after.preparation!.assets[0]!.nodes.every(node=>node.kind==="generate")).toBe(true);
 expect(after.preparation!.assets[0]!.nodes[0]!.reference_artifact).toEqual(before.preparation!.assets[0]!.sources[0]!.source);
 expect(after.packages).toEqual([]);expect(after.artifacts).toEqual(before.artifacts);expect((await f.service.get(id))!.operations).toEqual([]);
});

it.each(["id","digest","task","missing-reference","unconditioned-view","adopt-view","omitted-view"] as const)("rejects a source-conditioning correction with %s changed",async defect=>{
 const before=draft(),after=conditioned(before),asset=after.preparation!.assets[0]!,front=asset.nodes[0]!;
 if(defect==="id")front.reference_artifact={...front.reference_artifact!,id:artifact("other").id};
 else if(defect==="digest")front.reference_artifact={...front.reference_artifact!,digest:"b".repeat(64)};
 else if(defect==="task")front.reference_artifact={...front.reference_artifact!,task_id:"task_other"};
 else if(defect==="missing-reference")delete front.reference_artifact;
 else if(defect==="unconditioned-view")asset.nodes[1]!.depends_on=[];
 else if(defect==="adopt-view"){front.kind="adopt";delete front.reference_artifact;}
 else{asset.recipe.required_views=["front"];asset.nodes=[front];}
 const f=await setup(before);await expect(f.revise(after)).rejects.toMatchObject({code:"INVALID_STATE",proposal_conflict:"locked_asset_source",affected_ids:["person","source_front"]});
 expect((await f.service.get(id))!.document).toEqual(before);
});

it.each(["region","normalized"] as const)("preserves a %s source instead of converting it to an uncropped reference",async defect=>{
 const before=draft(),source=before.preparation!.assets[0]!.sources[0]!;
 if(defect==="region")source.subject={kind:"region",authority:"user",region:{coordinate_system:"oriented-normalized",x:0,y:0,width:0.5,height:1}};
 else{source.normalized_source=artifact("normalized");source.transformation_receipt=resource("normalization");}
 const after=conditioned(before),f=await setup(before);await expect(f.revise(after)).rejects.toMatchObject({proposal_conflict:"locked_asset_source"});expect(f.reads).toEqual([]);
});

it.each(["value","kind","unlocked","removed"] as const)("reports the exact locked invariant boundary for %s changes",async defect=>{
 const before=draft(),after=structuredClone(before);after.revision++;
 const asset=after.preparation!.assets[0]!,invariant=asset.definition.invariants[0]!;
 if(defect==="value")invariant.value+=" ";else if(defect==="kind")invariant.kind="identity";else if(defect==="unlocked")invariant.locked=false;else asset.definition.invariants=[];
 const f=await setup(before);await expect(f.revise(after)).rejects.toMatchObject({code:"INVALID_STATE",proposal_conflict:"locked_asset_invariant",affected_ids:["person","material"]});expect(f.reads).toEqual([]);
});

it.each(["initial","later"] as const)("does not unlock a previously prepared asset by clearing its %s packages",async when=>{
 const before=draft();if(when==="initial")before.packages=[resource("prepared_package")];
 const f=await setup(before);
 if(when==="later"){const prepared=structuredClone(before);prepared.revision++;prepared.packages=[resource("prepared_package")];await f.revise(prepared,"retain_package");}
 const current=(await f.service.get(id))!.document as AssetPreparationDocumentV2,cleared=structuredClone(current);cleared.revision++;cleared.packages=[];await f.revise(cleared,"clear_selection");
 expect(f.reads).toEqual([]);await expect(f.revise(conditioned(cleared),"downgrade_after_clear")).rejects.toMatchObject({proposal_conflict:"locked_asset_source"});
 expect((await f.service.get(id))!.document).toEqual(cleared);
});

it("fails closed when a draft correction cannot verify immutable document history",async()=>{
 const f=await setup(),before=(await f.service.get(id))!.document as AssetPreparationDocumentV2,next=structuredClone(before);next.revision++;next.brief.title="Current draft";await f.revise(next);
 expect(f.reads).toEqual([]);f.documents.delete(0);
 await expect(f.revise(conditioned(next),"missing_history")).rejects.toMatchObject({proposal_conflict:"locked_asset_source"});expect((await f.service.get(id))!.document).toEqual(next);
});

it.each(["failed","succeeded"] as const)("does not downgrade a source after a %s pipeline operation",async status=>{
 const before=draft(),f=await setup(before),state=(await f.service.get(id))!,at=clock.now().toISOString();
 await f.store.save({...state,revision:state.revision+1,operations:[{id:"original_pipeline",stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),capability:"asset-preparation",resource_versions:[],estimated_cost:{kind:"known",microunits:0},provider_id:"kernel",authorization:{input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:0},status,created_at:at,updated_at:at,dispatched_at:at,...(status==="succeeded"?{outcome:{status:"succeeded",artifacts:[]}}:{outcome:{status:"failed"}})}]},state.revision);
 await expect(f.revise(conditioned(before))).rejects.toMatchObject({proposal_conflict:"locked_asset_source"});expect(f.reads).toEqual([]);expect((await f.service.get(id))!.document).toEqual(before);
});

it("keeps ordinary asset revisions on the existing short path",async()=>{
 const before=draft(),after=structuredClone(before);after.revision++;after.brief.title="A renamed draft";
 const f=await setup(before);await f.revise(after);expect(f.reads).toEqual([]);expect((await f.service.get(id))!.document).toEqual(after);
});

it("keeps package reselection on its existing path without unlocking or changing sources",async()=>{
 const before=draft();before.packages=[resource("previous_package")];const after=structuredClone(before);after.revision++;after.packages=[resource("selected_package")];
 const f=await setup(before);await f.revise(after);expect(f.reads).toEqual([]);expect((await f.service.get(id))!.document).toEqual(after);
});

it("never removes the retained original image while correcting its draft source metadata",async()=>{
 const before=draft(),after=conditioned(before);after.artifacts=[];
 const f=await setup(before);await expect(f.revise(after)).rejects.toMatchObject({code:"INVALID_STATE"});expect((await f.service.get(id))!.document).toEqual(before);
});
