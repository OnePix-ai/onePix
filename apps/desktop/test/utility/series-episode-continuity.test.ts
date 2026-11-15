import {expect,it} from "vitest";
import {assetAdoptionReceiptSchema,assetPackageSchema,seriesCreationDocumentSchema,pipelineRequestSchema,videoCreationDocumentSchema,episodeInputSnapshotSchema,assertCreationContinuityGraph} from "@onepix/domain";
import {assertContinuityNativeProduction,shortDramaPipelineInputSchema,seriesProductionInputSchema} from "@onepix/application";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
import {productionFixture} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {NativeSeriesPreparationOwner} from "../../../../packages/node-engine/src/internal/utility/series/preparation-owner.js";
import {NativeSeriesPlanStore} from "../../../../packages/node-engine/src/internal/utility/series/plan-store.js";
import {assertDramaAuthoringCapacity} from "../../../../packages/node-engine/src/internal/utility/short-drama/authoring-capacity.js";
import {NativeSeriesScriptOwner} from "../../../../packages/node-engine/src/internal/utility/series/script-owner.js";
import {NativeProductionFiles,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";

const signal=new AbortController().signal;
type Mutation="none"|"wrong_role"|"wrong_category"|"wrong_version"|"pinned"|"missing_binding"|"description"|"locked"|"presentation";
async function fixture(mutation:Mutation="none"){
 const seed=await assetHostFixture(),source=productionFixture(),series=await seriesProductionFixture(["E1"]),root=structuredClone(seed.f.admission);
 root.scope="project";root.project_id=series.input.manifest.project_id;
 root.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"Original series",objective:"Original selected cast and scene",language:"zh-CN"},resource_bindings:[],artifacts:[],series:{}});
 if(mutation==="wrong_role"){series.input.episodes[0]!.entity_bindings[0]!.role_id="B";series.input.episodes[0]!.entity_bindings[1]!.role_id="A";}
 if(mutation==="missing_binding")series.input.episodes[0]!.entity_bindings.shift();
 if(mutation==="wrong_category"){series.input.bible.entities[0]!.category="animal";for(const row of series.input.scripts)row.context.bible=structuredClone(series.input.bible);}
 if(mutation==="description")series.input.shared_assets.plan.assets[0]!.definition.invariants=[];
 if(mutation==="locked"){
  const shot=series.input.episodes[0]!.recipe.shots[1]!;
  shot.duration_policy="locked";
  shot.duration_frames=48;
 }
 if(mutation==="presentation"){
  root.document.style_selection={schema_version:1,components:{brand:null},title_font:"zhuque-fangsong"};
  series.input.manifest.episodes[0]!.display_number=8;
  Object.assign(series.input.episodes[0]!.recipe,{presentation:{series_title:"Ignored fallback",episode_number:1,opening:{duration_frames:45},ending:{duration_frames:35}}});
 }
 series.input.work={id:root.document.id,revision:0,digest:productionDigest(root.document)};
 const files=new NativeProductionFiles({...seed.nativeOptions,task_id:root.task_id,admit:async()=>{}}),packages=[];
 for(const row of source.packages){
  const definition=series.input.shared_assets.plan.assets.find(asset=>asset.definition.asset_id===row.definition.asset_id)!.definition,definitionRef=await files.putJson(definition,signal),definitionIdentity={scope:definition.scope,asset_id:definition.asset_id,revision:definition.revision,digest:definitionRef.digest},version={...definitionIdentity,digest:productionDigest(["original-publication",definitionIdentity])};
  const views=row.package.view_set.views.map(view=>({...view,definition:definitionIdentity,media:{...view.media,task_id:root.task_id}})),sources=views.map(view=>({schema_version:1,id:`source_${view.id}`,asset_id:definition.asset_id,source:view.media,origin:{kind:"workspace",evidence:definitionRef},image:{width:32,height:32,exif_orientation:1},subject:{kind:"single",authority:"verified-source"},known_view:view.angle}));
  const pkg=assetPackageSchema.parse({...row.package,task_id:root.task_id,scope:definition.scope,definition:definitionRef,view_set:{...row.package.view_set,definition:definitionIdentity,views},sources,derived_from:version});
  const receipt=assetAdoptionReceiptSchema.parse({schema_version:1,id:`adoption_${definition.asset_id}`,version,publication_digest:"a".repeat(64),target_task_id:root.task_id,target_work:series.input.work,target_scope:definition.scope,source_authorization_digest:"b".repeat(64),target_admission_digest:"c".repeat(64),entries:[{entry_id:"definition",source_digest:definitionRef.digest,target:definitionRef,transform:"identity"}]});
  packages.push({package:await files.putJson(pkg,signal),adoption:await files.putJson(receipt,signal)});
  if((mutation==="wrong_version"||mutation==="pinned")&&definition.asset_id==="A"){series.input.bible.entities[0]!.asset={...version,revision:version.revision+(mutation==="wrong_version"?1:0)};for(const input of series.input.scripts)input.context.bible=structuredClone(series.input.bible);}
 }
 root.request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:series.input});root.input_digest=productionDigest(root.request);root.identity_digest=productionDigest(creationAdmissionIdentity(root));
 const original=structuredClone(root),stages=new NativeProductionStageStore({...seed.nativeOptions,admission:root,originalAdmission:async()=>root}),plans=new NativeSeriesPlanStore({task_id:root.task_id,resources:seed.nativeOptions.resources,stages,authorize:async()=>{}}),scripts=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async()=>({screenplay:series.screenplay,requires:[],changes:[]})},retained:{read:async()=>undefined,save:async()=>{}}});
 const owner=new NativeSeriesPreparationOwner({admission:root,files,stages,plans,scripts,execution:{run:async()=>{throw Error("No media dispatch during materialization");}},authorize:async()=>{},shared:{adopt:async()=>{throw Error("No adoption dispatch during materialization");},verify:async()=>{}}});
 const sharedPlan=await owner.resolve(signal),prepared=await owner.prepareScripts(signal),shared=await files.putJson({status:"ready",journal:sharedPlan,packages},signal);
 return{root,original,files,plans,owner,screenplay:series.screenplay,materialize:()=>owner.materializeEpisodes(prepared,shared,signal)};
}

it("materializes exact selected cast and scene continuity before hashing the immutable episode admission",async()=>{
 const f=await fixture(),reference=await f.materialize(),plan=await f.plans.readOriginal(reference,signal),node=plan.value.nodes.find(row=>row.pipeline_id==="short-drama")!,document=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal)),request=pipelineRequestSchema.parse(await f.files.readJson(node.request,signal)),input=shortDramaPipelineInputSchema.parse(request.input);
 expect(()=>assertCreationContinuityGraph(document,["S1","S2","S3"])).not.toThrow();
 expect(document.continuity?.requirements?.map(row=>({kind:row.kind,shots:row.shot_ids,subjects:row.preparation?.subject_ids,invariants:row.invariants}))).toEqual([
  {kind:"character",shots:["S1","S2"],subjects:["A"],invariants:"Never mirror asymmetric logo"},
  {kind:"character",shots:["S1","S3"],subjects:["B"],invariants:"Never mirror asymmetric logo"},
  {kind:"scene",shots:["S1","S2","S3"],subjects:["room"],invariants:"Never mirror asymmetric logo"},
 ]);
 expect(document.shots).toEqual(input.shots.map(row=>({id:row.shot_id,intent:row.action,duration_frames:row.duration_frames??1,candidates:[],locked:{visual:false,duration:row.duration_policy==="locked",caption:false}})));
 expect(document.artifacts).toEqual([]);expect(document.timeline.clips).toEqual([]);expect(document.audio_tracks).toEqual([]);
 expect(()=>assertContinuityNativeProduction(document,input,f.screenplay)).not.toThrow();
 expect(()=>assertDramaAuthoringCapacity(document,input,f.screenplay)).not.toThrow();
 expect(input.work.digest).toBe(productionDigest(document));expect(f.root).toEqual(f.original);expect(await f.materialize()).toEqual(reference);
 const altered=structuredClone(input);altered.shots[1]!.visible_instance_ids=["person_B"];expect(()=>assertContinuityNativeProduction(document,altered)).toThrow();
});

it("keeps an unlocked asset's original description as exact identity guidance without inventing an invariant",async()=>{
 const f=await fixture("description"),plan=await f.plans.readOriginal(await f.materialize(),signal),node=plan.value.nodes.find(row=>row.pipeline_id==="short-drama")!,document=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal)),request=pipelineRequestSchema.parse(await f.files.readJson(node.request,signal)),input=shortDramaPipelineInputSchema.parse(request.input),requirement=document.continuity?.requirements?.find(row=>row.preparation?.subject_ids.includes("A"));
 expect(requirement?.invariants).toBe("fixed A");expect(input.asset_preparation.plan.assets.find(row=>row.definition.asset_id==="A")!.definition.invariants).toEqual([]);
 expect(()=>assertContinuityNativeProduction(document,input,f.screenplay)).not.toThrow();
 const altered=structuredClone(document);altered.continuity!.requirements!.find(row=>row.preparation?.subject_ids.includes("A"))!.invariants="Invented red coat";expect(()=>assertContinuityNativeProduction(altered,input)).toThrow("creation_continuity_native:invariants_missing");expect(f.root).toEqual(f.original);
});

it("retains an exact original bible asset pin instead of substituting an unpinned or latest identity",async()=>{
 const f=await fixture("pinned"),plan=await f.plans.readOriginal(await f.materialize(),signal),node=plan.value.nodes.find(row=>row.pipeline_id==="short-drama")!,snapshot=episodeInputSnapshotSchema.parse(await f.files.readJson(node.input_snapshot!,signal));
 if("kind"in f.original.request)throw Error("Original pipeline request required");
 const original=seriesProductionInputSchema.parse(f.original.request.input);expect(snapshot.assets.find(row=>row.entity_id==="A")?.version).toEqual(original.bible.entities.find(row=>row.entity_id==="A")!.asset);
 expect(f.root).toEqual(f.original);
});

it.each(["wrong_role","wrong_category","wrong_version","missing_binding"] as const)("rejects %s original series bindings before sealing an executable child",async mutation=>{
 const f=await fixture(mutation);await expect(f.materialize()).rejects.toThrow(/series_episode_continuity_/);expect(f.root).toEqual(f.original);
});


it("preserves an admitted locked shot duration in the pending child document",async()=>{
 const f=await fixture("locked"),plan=await f.plans.readOriginal(await f.materialize(),signal),node=plan.value.nodes.find(row=>row.pipeline_id==="short-drama")!,document=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal));
 expect(document.shots[1]).toMatchObject({id:"S2",duration_frames:48,candidates:[],locked:{visual:false,duration:true,caption:false}});
 expect(f.root).toEqual(f.original);
});

it("sources enabled episode overlays from the original series manifest", async () => {
  const f = await fixture("presentation");
  const plan = await f.plans.readOriginal(await f.materialize(), signal);
  const node = plan.value.nodes.find(row => row.pipeline_id === "short-drama")!;
  const request = pipelineRequestSchema.parse(await f.files.readJson(node.request, signal));
  const input = shortDramaPipelineInputSchema.parse(request.input);
 const document = videoCreationDocumentSchema.parse(await f.files.readJson(node.document, signal));
  expect(input.presentation).toEqual({ series_title: "约定", episode_number: 8, opening: { duration_frames: 45 }, ending: { duration_frames: 35 } });
 expect(document.style_selection).toEqual({schema_version:1,components:{brand:null},title_font:"zhuque-fangsong"});
  expect(f.root).toEqual(f.original);
});
