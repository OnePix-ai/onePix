import {expect,it} from "vitest";
import {rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {artifactRefSchema,assetAdoptionReceiptSchema,assetPackageSchema,assetViewSchema,seriesCreationDocumentSchema,pipelineRequestSchema,videoCreationDocumentSchema,episodeInputSnapshotSchema,assertCreationContinuityGraph,assetPreparationDocumentSchema,creationDeliveryOutput} from "@onepix/domain";
import {assertAssetPreparationRecipe,assertContinuityNativeProduction,deriveSeriesChildRequest,seriesChildIdentity,shortDramaPipelineInputSchema,seriesProductionInputSchema} from "@onepix/application";
import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {planComposition} from "@onepix/media";
import {encodeDialogueWav} from "@onepix/media/node";
import {context as mediaContext,harness,imageBytes,imagePlan} from "../../../../packages/media/test/composition-fixture.js";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
import {productionFixture} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {NativeSeriesPreparationOwner} from "../../../../packages/node-engine/src/internal/utility/series/preparation-owner.js";
import {NativeSeriesPlanStore} from "../../../../packages/node-engine/src/internal/utility/series/plan-store.js";
import {assertDramaAuthoringCapacity} from "../../../../packages/node-engine/src/internal/utility/short-drama/authoring-capacity.js";
import {NativeSeriesScriptOwner} from "../../../../packages/node-engine/src/internal/utility/series/script-owner.js";
import {NativeProductionFiles,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {NativeDramaAuthoredAudio} from "../../../../packages/node-engine/src/internal/utility/short-drama/authored-audio.js";
import {NativeSeriesSourceAuthority} from "../../../../packages/node-engine/src/internal/utility/series/source-authority.js";

const signal=new AbortController().signal;
const audioBytes=new Uint8Array(encodeDialogueWav(Int16Array.from({length:48_000},(_,sample)=>Math.round(6_000*Math.sin(2*Math.PI*440*sample/48_000))),48_000));
type Mutation="none"|"wrong_role"|"wrong_category"|"wrong_version"|"pinned"|"missing_binding"|"description"|"locked"|"presentation"|"audio"|"voice_reference"|"shared_style"|"delivery_fps"|"shared_view_source"|"custom_shared_view";
async function fixture(mutation:Mutation="none",canMaterialize:NativeSeriesSourceAuthority["canMaterializeAudio"]=async(_root,_episodeId,cue)=>cue.id==="theme"||cue.id==="tap"){
 const seed=await assetHostFixture(),source=productionFixture(),series=await seriesProductionFixture(["E1"]),root=structuredClone(seed.f.admission);
 root.scope="project";root.project_id=series.input.manifest.project_id;
 root.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"Original series",objective:"Original selected cast and scene",language:"zh-CN"},resource_bindings:[],artifacts:[],series:{}});
 if(mutation==="wrong_role"){series.input.episodes[0]!.entity_bindings[0]!.role_id="B";series.input.episodes[0]!.entity_bindings[1]!.role_id="A";}
 if(mutation==="missing_binding")series.input.episodes[0]!.entity_bindings.shift();
 if(mutation==="wrong_category"){series.input.bible.entities[0]!.category="animal";for(const row of series.input.scripts)row.context.bible=structuredClone(series.input.bible);}
 if(mutation==="description")series.input.shared_assets.plan.assets[0]!.definition.invariants=[];
 if(mutation==="custom_shared_view"){
  const asset=series.input.shared_assets.plan.assets.find(row=>row.definition.asset_id==="A")!;
  asset.recipe.required_views.push("custom");
  asset.nodes.push({id:"custom",angle:"custom",custom_angle:{yaw_degrees:35,pitch_degrees:-8},kind:"generate",depends_on:[asset.nodes[0]!.id]});
 }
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
 if(mutation==="shared_style"){
  const art={kind:"style" as const,id:"approved_art",scope:{kind:"global" as const},revision:3,digest:"f".repeat(64)};
  root.document.resource_bindings=[{ref:art}];
  root.document.style_selection={schema_version:1,components:{art,brand:null},title_font:"zhuque-fangsong",shots:[{shot_id:"S1",components:{art:null}}]};
 }
 if(mutation==="delivery_fps")Object.assign(series.input.episodes[0]!,{delivery_fps:{numerator:60000,denominator:1001}});
 if(mutation==="voice_reference"){
  const record=await seed.nativeOptions.artifacts.put({task_id:"task_series_voice",path:"capture/reference.wav",kind:"audio",bytes:audioBytes});
  const content=artifactRefSchema.parse({schema_version:1,kind:"audio",id:`art_${"c".repeat(26)}`,task_id:record.task_id,digest:record.sha256});
  root.document.artifacts.push({id:"character_voice",revision:0,kind:"audio",content,digest:content.digest,dependencies:[]});
  series.input.episodes[0]!.recipe.characters[0]!.voice!.reference_audio=content;
 }
 if(mutation==="audio"){
  const record=await seed.nativeOptions.artifacts.put({task_id:"task_series_audio",path:"capture/score.wav",kind:"audio",bytes:audioBytes});
  const content=artifactRefSchema.parse({schema_version:1,kind:"audio",id:`art_${"a".repeat(26)}`,task_id:record.task_id,digest:record.sha256});
  const source={id:"score",revision:0};
  root.document.artifacts.push({...source,kind:"audio",content,digest:content.digest,dependencies:[]});
  Object.assign(series.input.episodes[0]!,{audio_cues:[
   {id:"theme",role:"music",description:"Opening theme",start_frame:0,duration_frames:24,source_in_frame:3,gain:0.6,fade_in_frames:3,fade_out_frames:4,source},
   {id:"tap",role:"effect",description:"Start tap",start_frame:20,duration_frames:4,source},
   {id:"start",role:"effect",description:"Source is too short for this sound",start_frame:24,duration_frames:4,source_in_frame:36,source},
   {id:"finish",role:"effect",description:"Finish sound",start_frame:55,duration_frames:5},
  ]});
 }
 series.input.work={id:root.document.id,revision:0,digest:productionDigest(root.document)};
 const files=new NativeProductionFiles({...seed.nativeOptions,task_id:root.task_id,admit:async()=>{}}),packages=[];
 for(const row of source.packages){
  const definition=series.input.shared_assets.plan.assets.find(asset=>asset.definition.asset_id===row.definition.asset_id)!.definition,definitionRef=await files.putJson(definition,signal),definitionIdentity={scope:definition.scope,asset_id:definition.asset_id,revision:definition.revision,digest:definitionRef.digest},version={...definitionIdentity,digest:productionDigest(["original-publication",definitionIdentity])};
  const views=row.package.view_set.views.map(view=>({...view,definition:definitionIdentity,media:artifactRefSchema.parse({...view.media,task_id:root.task_id})}));
  const recipe=structuredClone(row.package.view_set.recipe);
  if(mutation==="custom_shared_view"&&definition.asset_id==="A"){
   recipe.required_views.push("custom");
   views.push(assetViewSchema.parse({...views[0],id:"A_custom",angle:"custom",custom_angle:{yaw_degrees:35,pitch_degrees:-8},origin:{kind:"source",binding_id:"source_A_custom",evidence:definitionRef}}));
  }
  const sources=views.map(view=>({schema_version:1,id:`source_${view.id}`,asset_id:definition.asset_id,source:view.media,origin:{kind:"workspace",evidence:definitionRef},image:{width:32,height:32,exif_orientation:1},subject:{kind:"single",authority:"verified-source"},known_view:view.angle,...(view.custom_angle?{known_custom_angle:view.custom_angle}:{})}));
  if(mutation==="shared_view_source"&&definition.asset_id==="A")sources.unshift({...sources[0]!,id:"raw_front_not_published",source:sources[1]!.source});
  const pkg=assetPackageSchema.parse({...row.package,task_id:root.task_id,scope:definition.scope,definition:definitionRef,view_set:{...row.package.view_set,recipe,definition:definitionIdentity,views},sources,derived_from:version});
  const receipt=assetAdoptionReceiptSchema.parse({schema_version:1,id:`adoption_${definition.asset_id}`,version,publication_digest:"a".repeat(64),target_task_id:root.task_id,target_work:series.input.work,target_scope:definition.scope,source_authorization_digest:"b".repeat(64),target_admission_digest:"c".repeat(64),entries:[{entry_id:"definition",source_digest:definitionRef.digest,target:definitionRef,transform:"identity"}]});
  packages.push({package:await files.putJson(pkg,signal),adoption:await files.putJson(receipt,signal)});
  if((mutation==="wrong_version"||mutation==="pinned")&&definition.asset_id==="A"){series.input.bible.entities[0]!.asset={...version,revision:version.revision+(mutation==="wrong_version"?1:0)};for(const input of series.input.scripts)input.context.bible=structuredClone(series.input.bible);}
 }
 root.request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:series.input});root.input_digest=productionDigest(root.request);root.identity_digest=productionDigest(creationAdmissionIdentity(root));
 const original=structuredClone(root),stages=new NativeProductionStageStore({...seed.nativeOptions,admission:root,originalAdmission:async()=>root}),plans=new NativeSeriesPlanStore({task_id:root.task_id,resources:seed.nativeOptions.resources,stages,authorize:async()=>{}}),scripts=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async()=>({screenplay:series.screenplay,requires:[],changes:[]})},retained:{read:async()=>undefined,save:async()=>{}}});
 const owner=new NativeSeriesPreparationOwner({admission:root,files,stages,plans,scripts,execution:{run:async()=>{throw Error("No media dispatch during materialization");}},authorize:async()=>{},audio:{canMaterialize},shared:{adopt:async()=>{throw Error("No adoption dispatch during materialization");},verify:async()=>{}}});
 const sharedPlan=await owner.resolve(signal),prepared=await owner.prepareScripts(signal),shared=await files.putJson({status:"ready",journal:sharedPlan,packages},signal);
 return{root,original,files,plans,owner,sharedPlan,nativeOptions:seed.nativeOptions,screenplay:series.screenplay,materialize:()=>owner.materializeEpisodes(prepared,shared,signal)};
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

it("seals only available music and effects as exact authored child tracks",async()=>{
 const f=await fixture("audio"),plan=await f.plans.readOriginal(await f.materialize(),signal),node=plan.value.nodes.find(row=>row.pipeline_id==="short-drama")!;
 const doc=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal));
 const request=pipelineRequestSchema.parse(await f.files.readJson(node.request,signal));
 expect(doc.artifacts).toEqual(f.original.document.artifacts);
 expect(doc.audio_tracks).toEqual([{id:"series_audio_theme",role:"music",locked:false,clips:[{
  id:"series_audio_theme",artifact:{id:"score",revision:0},start_frame:0,duration_frames:24,source_in_frame:3,gain:0.6,fade_in_frames:3,fade_out_frames:4,
 }]},{id:"series_audio_tap",role:"effect",locked:false,clips:[{
  id:"series_audio_tap",artifact:{id:"score",revision:0},start_frame:20,duration_frames:4,source_in_frame:0,gain:1,
 }]}]);
 expect(shortDramaPipelineInputSchema.parse(request.input).work.digest).toBe(productionDigest(doc));
 expect(f.root).toEqual(f.original);
});

it.each([
 {mutation:"shared_view_source" as const,angle:"front",source:"source_A_front"},
 {mutation:"custom_shared_view" as const,angle:"custom",source:"source_A_custom",custom_angle:{yaw_degrees:35,pitch_degrees:-8}},
])("adopts the exact published $angle view into the episode plan",async({mutation,angle,source,custom_angle})=>{
 const f=await fixture(mutation),plan=(await f.plans.readOriginal(await f.materialize(),signal)).value;
 const node=plan.nodes.find(row=>row.pipeline_id==="short-drama")!,request=pipelineRequestSchema.parse(await f.files.readJson(node.request,signal));
 const asset=shortDramaPipelineInputSchema.parse(request.input).asset_preparation.plan.assets.find(row=>row.definition.asset_id==="A")!;
 expect(asset.nodes.find(candidate=>candidate.angle===angle)).toMatchObject({source_binding_id:source,...(custom_angle?{custom_angle}:{})});
 expect(asset.sources.some(candidate=>candidate.id==="raw_front_not_published")).toBe(false);
 expect(()=>assertAssetPreparationRecipe(asset)).not.toThrow();
});

it("binds the approved voice sample to child custody in both the request and episode snapshot",async()=>{
 const f=await fixture("voice_reference"),planReference=await f.materialize(),plan=(await f.plans.readOriginal(planReference,signal)).value;
 const node=plan.nodes.find(row=>row.pipeline_id==="short-drama")!;
 const request=pipelineRequestSchema.parse(await f.files.readJson(node.request,signal)),input=shortDramaPipelineInputSchema.parse(request.input);
 const snapshot=episodeInputSnapshotSchema.parse(await f.files.readJson(node.input_snapshot!,signal));
 const original=seriesProductionInputSchema.parse(f.root.request.input).episodes[0]!.recipe.characters[0]!;
 const expected={...original.voice!,reference_audio:{...original.voice!.reference_audio!,task_id:(await seriesChildIdentity(f.root.identity_digest,node.id)).task_id,
  id:`art_${productionDigest(["audio",original.voice!.reference_audio!.digest]).slice(0,26)}`}};
 expect(input.characters[0]!.voice).toEqual(expected);
 expect(snapshot.voices.find(row=>row.role_id===original.role_id)?.voice).toEqual(expected);
 expect(f.root).toEqual(f.original);
 const source=original.voice!.reference_audio!,record=(await f.nativeOptions.artifacts.list(source.task_id)).find(item=>item.path==="capture/reference.wav")!;
 const child:CreationAdmissionV2={...f.root,task_id:expected.reference_audio.task_id,request,
  document:videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal)),
  series_parent:{task_id:f.root.task_id,operation_id:f.root.operation_id,identity_digest:f.root.identity_digest,plan:planReference,node_id:node.id}};
 let reads=0;
 const owner=new NativeSeriesSourceAuthority({root:"unused",authority:{resolve:async()=>f.root},authorizeRoot:async()=>{},plans:{readJson:(ref,active)=>f.files.readJson(ref,active)},composition:()=>({
  sourceAuthority:{
   originalSourceSelection:async(operation,logical,target)=>{
    expect(operation).toBe(f.root.operation_id);expect(logical).toEqual({id:"character_voice",revision:0});
    return {kind:"creation-artifact",parent_operation_id:operation,admission_digest:productionDigest(f.root),work:seriesProductionInputSchema.parse(f.root.request.input).work,
     original:logical,artifact:source,target,origin:{artifact:logical,file_reference:{id:`agent_file_${"a".repeat(32)}`,receipt_digest:"a".repeat(64)}}};
   },
   readOriginalSource:async()=>{reads++;return{record,bytes:audioBytes};},
  },fullPipeline:{options:{artifacts:f.nativeOptions.artifacts,runtime:undefined as never,utilityRoot:"unused"}},
 })});
 await expect(owner.readVoiceReference(child,original.role_id,artifactRefSchema.parse(expected.reference_audio),signal)).resolves.toMatchObject({record,bytes:audioBytes});
 await expect(owner.readVoiceReference(child,"foreign_role",artifactRefSchema.parse(expected.reference_audio),signal)).rejects.toThrow("series_voice_reference_not_admitted");
 await expect(owner.readVoiceReference(child,original.role_id,source,signal)).rejects.toThrow("series_voice_reference_not_admitted");
 expect(reads).toBe(1);
});

it("pins audio from the original series after verifying the materialized child cue",async()=>{
 const f=await fixture("audio"),reference=await f.materialize(),plan=(await f.plans.readOriginal(reference,signal)).value,node=plan.nodes.find(row=>row.pipeline_id==="short-drama")!;
 const document=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal));
 const derived=await deriveSeriesChildRequest({plan,node_id:node.id,document,request:await f.files.readJson(node.request,signal) as never,input_snapshot:episodeInputSnapshotSchema.parse(await f.files.readJson(node.input_snapshot!,signal))});
 const child:CreationAdmissionV2={...f.root,task_id:derived.task_id,task_session_id:derived.task_session_id,operation_id:derived.operation_id,document,request:pipelineRequestSchema.parse(derived.request),
  series_parent:{task_id:f.root.task_id,operation_id:f.root.operation_id,identity_digest:f.root.identity_digest,plan:reference,node_id:node.id}};
 child.input_digest=productionDigest(child.request);
 child.identity_digest=productionDigest(creationAdmissionIdentity(child));
 const seriesAudio=new NativeSeriesSourceAuthority({root:"unused",authority:{resolve:async()=>f.root},authorizeRoot:async()=>{},plans:{readJson:(ref,active)=>f.files.readJson(ref,active)}});
 const ref={id:"score",revision:0},artifact=artifactRefSchema.parse(f.root.document.artifacts[0]!.content);
 const record=(await f.nativeOptions.artifacts.list(artifact.task_id)).find(item=>item.path==="capture/score.wav")!;
 let sourceReads=0;
 const audio=new NativeDramaAuthoredAudio({...f.nativeOptions,originalAdmission:async()=>child,authority:{resolveProducerOwner:async()=>({parent:child,run:{} as never})},seriesAudio,sourceAuthority:{
  originalSourceSelection:async(operation,original,target)=>{
   expect(operation).toBe(f.root.operation_id);
   return {kind:"creation-artifact",parent_operation_id:operation,admission_digest:productionDigest(f.root),work:seriesProductionInputSchema.parse(f.root.request.input).work,
    original,artifact,target,origin:{artifact:original,file_reference:{id:`agent_file_${"a".repeat(32)}`,receipt_digest:"a".repeat(64)}}};
  },
  readOriginalSource:async()=>{sourceReads++;return {record,bytes:audioBytes};},
 }});
 await audio.retain(child,signal);
 await audio.retain(child,signal);
 expect(sourceReads).toBe(1);
 expect(await audio.read(child,ref,signal)).toMatchObject({artifact:{task_id:child.task_id,digest:artifact.digest},originalArtifact:artifact});
 const forged=structuredClone(child);
 if(forged.document.work_kind!=="video")throw Error("Expected video child");
 forged.document.audio_tracks[0]!.clips[0]!.gain=0.1;
 await expect(seriesAudio.audioOwner(forged,ref,{role:"audio",track_id:"series_audio_theme",clip_id:"series_audio_theme",audio_role:"music"},signal)).rejects.toThrow("series_source_original_audio");
});

it("probes the owned WAV before materialization and renders audible music from the exact child track",async()=>{
 const h=await harness();
 try {
  let check:NativeSeriesSourceAuthority["canMaterializeAudio"];
  const f=await fixture("audio",(...args)=>check(...args));
  const source=artifactRefSchema.parse(f.root.document.artifacts[0]!.content),record=(await f.nativeOptions.artifacts.list(source.task_id)).find(item=>item.path==="capture/score.wav")!;
  let breakCustody=false;
  const sources=new NativeSeriesSourceAuthority({root:"unused",authority:{resolve:async()=>f.root},authorizeRoot:async()=>{},plans:{readJson:(ref,active)=>f.files.readJson(ref,active)},composition:()=>({
   sourceAuthority:{
    originalSourceSelection:async(operation,original,target)=>({kind:"creation-artifact",parent_operation_id:operation,admission_digest:productionDigest(f.root),
     work:seriesProductionInputSchema.parse(f.root.request.input).work,original,artifact:source,target,origin:{artifact:original,file_reference:{id:`agent_file_${"a".repeat(32)}`,receipt_digest:"a".repeat(64)}}}),
    readOriginalSource:async()=>{
     if(breakCustody)throw Error("composition_source_bytes_mismatch");
     return {record,bytes:audioBytes};
    },
   },
   fullPipeline:{options:{artifacts:f.nativeOptions.artifacts,runtime:h.runtime,utilityRoot:h.root}},
  })});
  check=sources.canMaterializeAudio.bind(sources);
  const plan=(await f.plans.readOriginal(await f.materialize(),signal)).value;
  const node=plan.nodes.find(row=>row.pipeline_id==="short-drama")!;
  const child=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal));
  expect(child.audio_tracks.map(track=>track.id)).toEqual(["series_audio_theme","series_audio_tap"]);
  const cue=seriesProductionInputSchema.parse(f.root.request.input).episodes[0]!.audio_cues![0]!;
  await expect(check(f.root,"E1",cue,AbortSignal.abort(Error("Probe cancelled")))).rejects.toThrow("Probe cancelled");
  breakCustody=true;
  await expect(check(f.root,"E1",cue,signal)).rejects.toThrow("composition_source_bytes_mismatch");

  const frame=imageBytes([15,25,35]),visual=imagePlan([frame]),renderAudio=artifactRefSchema.parse({...source,task_id:mediaContext.taskId});
  h.values.set(visual.sources[0]!.artifact.digest,frame);
  h.values.set(renderAudio.digest,audioBytes);
  const probed=await h.executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:renderAudio},mediaContext);
  if(probed.kind!=="composition-source")throw Error("Expected decoded source evidence");
  const work=videoCreationDocumentSchema.parse({...visual.document,artifacts:[...visual.document.artifacts,...child.artifacts],audio_tracks:child.audio_tracks});
  const result=await h.executor.execute(planComposition({document:work,sources:[...visual.sources,{original:{...cue.source!,digest:source.digest},artifact:renderAudio,evidence:probed.evidence}],output:visual.output}),mediaContext);
  if(result.kind!=="composition-artifact")throw Error("Expected composed video");
  const path=join(h.workspace.inputs,"series-audio.mp4");
  await writeFile(path,h.published.get(result.artifact.digest)!);
  const pcm=await h.run(["-i",path,"-map","0:a:0","-c:a","pcm_s16le","-f","s16le"],"pcm");
  expect(pcm.bytes.length).toBeGreaterThan(48_000);
  expect(Array.from({length:480},(_,index)=>Math.abs(pcm.bytes.readInt16LE(4800+index*2))).some(sample=>sample>100)).toBe(true);
 } finally { await rm(h.root,{recursive:true,force:true}); }
},60_000);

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

it("seals the selected task-wide art and explicit style clears for shared asset generation",async()=>{
 const f=await fixture("shared_style"),plan=await f.plans.readOriginal(f.sharedPlan,signal),node=plan.value.nodes[0]!;
 const document=assetPreparationDocumentSchema.parse(await f.files.readJson(node.document,signal));
 expect(document.style_selection).toEqual({schema_version:1,components:{art:f.root.document.resource_bindings[0]!.ref,brand:null}});
 expect(document.resource_bindings).toEqual(f.root.document.resource_bindings);
 expect(f.root).toEqual(f.original);
});

it("seals the delivered frame rate independently of the authored picture and audio clock",async()=>{
 const f=await fixture("delivery_fps"),plan=await f.plans.readOriginal(await f.materialize(),signal),node=plan.value.nodes.find(row=>row.episode_id==="E1")!;
 const document=videoCreationDocumentSchema.parse(await f.files.readJson(node.document,signal));
 const input=shortDramaPipelineInputSchema.parse(pipelineRequestSchema.parse(await f.files.readJson(node.request,signal)).input);
 expect(document.brief.output).toEqual(input.output);
 expect(document.brief.output.fps).not.toEqual({numerator:60000,denominator:1001});
 expect(creationDeliveryOutput(document).fps).toEqual({numerator:60000,denominator:1001});
 expect(input.work.digest).toBe(productionDigest(document));
});

it("reuses the sealed child graph when materialization is retried after source availability changes",async()=>{
 let available=true,sourceChecks=0;
 const f=await fixture("audio",async()=>{sourceChecks++;return available;});
 const reference=await f.materialize(),checksAfterSealing=sourceChecks;
 expect(checksAfterSealing).toBeGreaterThan(0);
 available=false;
 await expect(f.materialize()).resolves.toEqual(reference);
 expect(sourceChecks).toBe(checksAfterSealing);
});
