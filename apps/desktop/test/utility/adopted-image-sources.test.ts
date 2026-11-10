import {createHash} from "node:crypto";
import {mkdtemp,rm,readdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {canonicalCreationValue,CreationSessionService,compileMediaAssetManifest,assetPublicationIntentSchema,CreationOperationService,createStandardInput} from "@onepix/application";
import {assetPublicationSchema,assetAdoptionReceiptSchema,templateBundleRefSchema,pipelineCheckpointSchema,artifactRefSchema,videoCreationDocumentSchema,assetPreparationDocumentSchema,assetPreparationPlanSchema} from "@onepix/domain";
import {creationJournalEventSchema,creationAdmissionSchema,creationAdmissionAuthorization,type CreationJournalStore,type CreationJournalEventV2} from "@onepix/agent-contracts";
import {FileAssetAdoptionStore,FileAssetPublicationStore,FileWorkspaceOwnerStore,FileCreationSessionStore,FsArtifactStore,TaskResourceStore,FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FileCreationAdmissionStore} from "@onepix/persistence";
import {imageBytes} from "../../../../packages/media/test/composition-fixture.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {assetFixture} from "../../../../packages/application/test/asset-preparation-fixture.js";
import {NativeAdoptedImages,resolveCreationAdoptedImage,resolveCreationAdoptedImages} from "../../../../packages/node-engine/src/internal/utility/assets/adopted-image-sources.js";
import {NativeAdoptedAssetSources} from "../../../../packages/node-engine/src/internal/utility/assets/adopted-sources.js";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {defaultCreationLocalToolPolicy} from "@onepix/agent-contracts";
import {NativeAssetAdoptionMaterializer} from "../../../../packages/node-engine/src/internal/utility/assets/adoption-owner.js";
import {creationDurableActionEvidence} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-durable-action-evidence.js";
import {DesktopCreationCompositionAuthority} from "../../src/utility/media/creation-composition-authority.js";
import {DesktopPipelineSourceOwner} from "../../src/utility/composition/pipeline-source-owner.js";
import {FfmpegRuntimeResolver,MediaExecutionError} from "@onepix/media/node";
const roots:string[]=[];afterEach(async()=>{vi.restoreAllMocks();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),byteHash=(value:Uint8Array)=>createHash("sha256").update(value).digest("hex"),now="2026-11-01T00:00:00.000Z",clock={now:()=>new Date(now)},signal=()=>new AbortController().signal;
const id=`task_session_${"a".repeat(26)}`,task="task_adopted_images",identity="nfi1:darwin:0000000000000001:0000000000000002:00000000000000000000000000000003";
async function fixture(native=false){
 const root=await mkdtemp(join(tmpdir(),"onepix-adopted-image-"));roots.push(root);const tasksRoot=join(root,"tasks"),sessions=new FileCreationSessionStore(root),service=new CreationSessionService({store:sessions,clock}),artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot);
 const video=creationFixture();await service.create({task_session_id:id,scope:"global",document:native?assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:video.id,revision:0,brief:{title:video.brief.title,objective:video.brief.objective,language:video.brief.language},artifacts:[],resource_bindings:[],packages:[]}):video,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 const state=(await sessions.get(id))!,owners=new FileWorkspaceOwnerStore(root);await owners.create({schema_version:2,session_id:id,original_sha256:"a".repeat(64),source:"initialization",source_operation_id:"original",task_id:task,root_id:"root_global",root_identity:identity,root_revision:0,scope:{kind:"global"},created_at:now,writable_prefixes:[""],revision:0,revoked:false});
 await new FsTaskWorkspaceStore(tasksRoot).create({schema_version:1,task_id:task,display_title:"Adopted character references",output_policy:"global",created_at:now,updated_at:now});await new FsTaskStore(tasksRoot).saveMetadata(task,{task_id:task,status:"running",created_at:now,input:{text:"Adopt images"}});
 const events:CreationJournalEventV2[]=[],journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>{for(const event of events)visit(event);}} as CreationJournalStore;
 const add=(event_id:string,payload:unknown)=>{const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:events.length,timestamp:now,document_revision:state.document.revision,stage:state.session.current_stage,payload});events.push(event);return event;};
 const owner=new NativeAdoptedImages({root,resources,artifacts,authorize:async()=>{const current=await owners.get(id);if(!current||current.revoked||current.source_read_revoked)throw Error("adopted_image_scope_denied");}});
 async function adopt(key:string,color:[number,number,number],originalBytes?:Uint8Array){
  const bytes=originalBytes??new Uint8Array(imageBytes(color,32,32)),digest=byteHash(bytes),manifest=compileMediaAssetManifest({asset:{asset_id:key,scope:{kind:"global"},revision:1},name:key,entry:{id:"media",path:"media.png",digest,byte_count:bytes.length,media_type:"image/png",role:"media",required:true,metadata:{kind:"image",width:32,height:32}}}),version={...manifest.asset,digest:hash(manifest)},publications=new FileAssetPublicationStore(root),operation_id=`publication_${key}`;
  const intent=assetPublicationIntentSchema.parse({schema_version:1,operation_id,publication_task_id:`task_publication_${key}`,source_task_id:"task_source",source_work:{id:"source_work",revision:0,digest:"a".repeat(64)},version,manifest,root_binding:{root_id:"root_global",identity,revision:0,scope:{kind:"global"}},request_digest:"a".repeat(64),payload_digest:"b".repeat(64),source_authorization_digest:"c".repeat(64),target_admission_digest:"d".repeat(64),expected_catalog_revision:0});await publications.createIntent(intent);
  const retained_evidence=await publications.retainNativeEvidence(operation_id,{schema_version:1,state:"committed",task_id:intent.publication_task_id,output_owner_task_id:intent.publication_task_id,manifest_sha256:intent.payload_digest,expected_root_identity:identity,expected_project_revision:0,project_id:"project_00000000000000000000000000",artifact_count:1,total_bytes:bytes.length,attempt_id:"original",protocol_version:"2.0",slot:0,prepared_at:now,updated_at:now});
  const publication=await publications.commitReceipt(operation_id,assetPublicationSchema.parse({schema_version:1,operation_id,publication_task_id:intent.publication_task_id,source_task_id:intent.source_task_id,source_work:intent.source_work,version,root_binding:intent.root_binding,payload_digest:intent.payload_digest,receipt:{outcome:"committed",native_manifest_digest:intent.payload_digest,retained_evidence}}));
  const decision=add(`decision_${key}`,{type:"model.decision",continuation_id:"run",request_event_id:`request_${key}`,decision:{schema_version:2,type:"command",assistant_message:"Adopt reference",tool:{id:"assets.adopt",version:"1.0.0"},input:{schema_version:1,operation:"adopt",version}}}),action=add(`action_${key}`,{type:"action.intent",continuation_id:"run",decision_event_id:decision.event_id,operation_id:`operation_${key}`}),adoptionId=`asset_adopt_${hash({task:`agtask_${hash(id).slice(0,32)}`,key:hash({task_session_id:id,operation_id:`operation_${key}`})}).slice(0,40)}`;
  const request={schema_version:1 as const,id:adoptionId,version,target_task_id:task,target_work:{id:state.document.id,revision:state.document.revision,digest:hash(state.document)},target_scope:{kind:"global" as const}},admission={schema_version:1 as const,request,request_digest:hash(request),source_authorization_digest:"c".repeat(64),target_admission_digest:"d".repeat(64),source_root:intent.root_binding},store=new FileAssetAdoptionStore(root);await store.reserve(admission);
  const materializer=new NativeAssetAdoptionMaterializer({resources,artifacts,revalidate:async()=>{}}),resource=await materializer.writeStream(admission,manifest.entries[0]!,{size:bytes.length,sha256:digest,read:async(buffer,offset,length,position)=>{const selected=bytes.subarray(position,position+length);buffer.set(selected,offset);return {bytesRead:selected.length};},stat:async()=>({identity,nlink:1,size:bytes.length,isFile:()=>true}),verify:async()=>{}},signal());
  const entry={entry_id:"media",source_digest:digest,target:resource,transform:"identity" as const};await store.recordEntry(adoptionId,0,entry);const receipt=assetAdoptionReceiptSchema.parse({schema_version:1,id:adoptionId,version,publication_digest:hash(publication),target_task_id:task,target_work:request.target_work,target_scope:request.target_scope,source_authorization_digest:admission.source_authorization_digest,target_admission_digest:admission.target_admission_digest,entries:[entry]});await store.commit(adoptionId,receipt);
  const adopted_images=await owner.prepare(adoptionId,signal()),observation=add(`observation_${key}`,{type:"action.observation",continuation_id:"run",action_event_id:action.event_id,operation_id:`operation_${key}`,status:"succeeded",output:{...receipt,adopted_images}});return {bytes,resource,receipt,adopted_images,action,observation};
 }
 const options={root,resources,artifacts,sessions,journal},resolve=(ref:Parameters<typeof resolveCreationAdoptedImage>[2])=>resolveCreationAdoptedImage(options,id,ref,signal());
 return {root,tasksRoot,sessions,service,state,resources,artifacts,owners,owner,events,journal,adopt,options,resolve};
}
it("collects only current adopted image facts and rejects revoked source authority",async()=>{
 const f=await fixture(),one=await f.adopt("one",[20,30,40]),two=await f.adopt("two",[50,60,70]);
 const document=videoCreationDocumentSchema.parse({...f.state.document,revision:1,artifacts:[...f.state.document.artifacts,{id:"retained_image",revision:0,kind:"image",digest:one.adopted_images[0]!.artifact.digest,dependencies:[],content:one.adopted_images[0]!.artifact}]});
 await f.service.reviseDocument({task_session_id:id,operation_id:"retain_one",expected_revision:0,document});
 const before=await f.artifacts.list(task),rows=await resolveCreationAdoptedImages(f.options,id,1,signal());
 expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({entry_id:"media",artifact:one.adopted_images[0]!.artifact,version:one.receipt.version});
 expect(rows.some(row=>row.artifact.digest===two.adopted_images[0]!.artifact.digest)).toBe(false);
 expect(await f.artifacts.list(task)).toEqual(before);
 const owner=(await f.owners.get(id))!;await f.owners.updateGrant(id,owner.revision,{writable_prefixes:[],revoked:false,source_read_revoked:true});
 await expect(resolveCreationAdoptedImages(f.options,id,1,signal())).rejects.toThrow("adopted_image_scope_denied");
});

it("derives two streamed image refs and preserves their exact originals across restart and compaction",async()=>{
 const f=await fixture(),pip=await f.adopt("pip",[20,30,40]),posy=await f.adopt("posy",[120,90,10]);expect("kind"in pip.resource).toBe(false);expect(pip.adopted_images).toHaveLength(1);
 const references=[pip,posy].map(row=>row.adopted_images[0]!.artifact),before=await readdir(f.root,{recursive:true}),put=vi.spyOn(f.artifacts,"put");
 for(const [index,ref]of references.entries()){const source=await f.resolve(ref);expect(source?.artifact).toEqual(ref);expect(new Uint8Array((await f.artifacts.get(task,source!.record.path))!)).toEqual([pip,posy][index]!.bytes);expect(await resolveCreationAdoptedImage({...f.options,sessions:new FileCreationSessionStore(f.root)},id,ref,signal())).toEqual(source);}
 const facts=await creationDurableActionEvidence({...f,verifyResource:async ref=>{await f.resources.resolve(ref);},verifyAdoptedImage:f.resolve});expect(facts.truncated).toBe(false);expect(facts.items).toHaveLength(2);expect(facts.items.map(row=>(row.output as {adopted_images:unknown}).adopted_images)).toEqual([pip.adopted_images,posy.adopted_images]);expect(put).not.toHaveBeenCalled();expect(await readdir(f.root,{recursive:true})).toEqual(before);
 expect((await new FileAssetAdoptionStore(f.root).load(pip.receipt.id))!.receipt).toEqual(pip.receipt);
 const {NativeWorkspaceAssetAnalysisSources}=await import("../../../../packages/node-engine/src/internal/utility/assets/workspace-analysis-sources.js"),analysis=new NativeWorkspaceAssetAnalysisSources({root:f.root,entry:()=>({sessions:{get:f.sessions.get.bind(f.sessions),store:f.sessions},journal:f.journal}) as never,resources:f.resources,artifacts:f.artifacts}),source=await analysis.source(id,references[0]!,signal());expect(source).toMatchObject({kind:"asset-version-adoption",artifact:references[0],proof:{version:pip.receipt.version,selection:{kind:"asset-media",asset_id:"pip",status:"candidate"}}});await analysis.verify({task_session_id:id} as never,source!,signal(),"current");
});
it.each(["missing","corrupt","forged","revoked","action","work","scope","partial"] as const)("refuses %s original image authority without writes or source repair",async fault=>{
 const f=await fixture(),row=await f.adopt("pip",[20,30,40]),ref=row.adopted_images[0]!.artifact,source=(await f.resolve(ref))!;let candidate=ref;
 if(fault==="missing")await rm(join(f.tasksRoot,task,source.record.path));if(fault==="corrupt")await writeFile(join(f.tasksRoot,task,source.record.path),new Uint8Array(row.bytes.length));if(fault==="forged")candidate=artifactRefSchema.parse({...ref,id:`art_${"f".repeat(26)}`});if(fault==="revoked")await f.owners.updateGrant(id,0,{writable_prefixes:[],revoked:true});if(fault==="scope")await f.owners.updateGrant(id,0,{writable_prefixes:[],revoked:false,source_read_revoked:true});if(fault==="action"&&row.action.payload.type==="action.intent")row.action.payload.operation_id="foreign";if(fault==="work"){const state=(await f.sessions.get(id))!;vi.spyOn(f.sessions,"get").mockResolvedValue({...state,document:{...state.document,id:"foreign_work"}});}
 if(fault==="partial"){const {writeAgentRecord}=await import("../../../../packages/persistence/src/agent-record-file.js"),saved=(await new FileAssetAdoptionStore(f.root).load(row.receipt.id))!,{image_materialization:_images,...partial}=saved;await writeAgentRecord(f.root,"asset-adoptions-v1",saved.id,partial);}
 const put=vi.spyOn(f.artifacts,"put"),importMedia=vi.spyOn(f.resources,"importProductionMedia");if(fault==="forged"||fault==="action")await expect(f.resolve(candidate)).resolves.toBeUndefined();else await expect(f.resolve(candidate)).rejects.toThrow();expect(put).not.toHaveBeenCalled();expect(importMedia).not.toHaveBeenCalled();
 if(fault==="partial"){expect(await f.owner.read(row.receipt.id,signal())).toEqual([]);expect(put).not.toHaveBeenCalled();}
});
it("uses both adopted character images in a draft and standard continuity materialization",async()=>{
 const f=await fixture(),rows=[await f.adopt("pip",[20,30,40]),await f.adopt("posy",[120,90,10])],refs=rows.map(row=>row.adopted_images[0]!.artifact),document=videoCreationDocumentSchema.parse({...f.state.document,revision:1,resource_bindings:[]});
 document.artifacts.push(...refs.map((content,index)=>({id:index===0?"pip_source":"posy_source",revision:0,kind:"image" as const,digest:content.digest,dependencies:[],content})));
 document.continuity={schema_version:1,visual_pins:refs.map((_ref,index)=>({id:index===0?"pip":"posy",kind:"character",artifact:{id:index===0?"pip_source":"posy_source",revision:0},locked:true})),voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"pip",role:"reference_image"},{pin_id:"posy",role:"reference_image"}]};
 await f.service.reviseDocument({task_session_id:id,expected_revision:0,operation_id:"draft_with_original_references",document});
 const tasks=new FsTaskStore(f.tasksRoot),workspaces=new FsTaskWorkspaceStore(f.tasksRoot),checkpoints=new FsCheckpointStore(f.tasksRoot),pipelineTask=`task_${"b".repeat(26)}`;
 for(const task_id of [pipelineTask])await workspaces.create({schema_version:1,task_id,display_title:"Adopted character references",output_policy:"global",created_at:now,updated_at:now});
 const {createCreationArtifactVerifier}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-artifact-verifier.js"),verify=createCreationArtifactVerifier({entry:{sessions:f.sessions,dependencies:{},verifyOriginalFinalArtifact:async()=>false} as never,workspaces,artifacts:f.artifacts,manifest:{resolve:()=>undefined},workspace:async()=>undefined,research:async()=>undefined,retainedAsset:async(session,ref,revision,active)=>!!await resolveCreationAdoptedImage(f.options,session,ref,active,revision)});
 for(const ref of refs)await expect(verify(id as never,ref,1)).resolves.toEqual(ref);
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Pip and Posy together",visual:{mode:"none"},text_selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"fixture"},authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:document.shots[0]!.id,visual_kind:"image"}]}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})}),request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input};
 const admissionInput={operation_id:"generate_with_references",task_id:pipelineTask,task_session_id:id,scope:"global" as const,input_revision:0,document,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known" as const,microunits:0}},parent=creationAdmissionSchema.parse({...admissionInput,schema_version:2,source:{kind:"direct"},identity_digest:hash({kind:"direct",...admissionInput}),input_digest:hash(request),intent_journal_revision:null,admitted_at:now}),admissions=new FileCreationAdmissionStore(f.root);await admissions.save(parent);
 const operations=new CreationOperationService({store:f.sessions,clock,authorization:{resolve:async()=>({scope:"global",capabilities:["standard"],...creationAdmissionAuthorization(parent)})},port:{id:"fixture",supports_idempotency_lookup:false,submit:async()=>{throw Error("unexpected provider");},lookup:async()=>undefined}});
 await operations.prepare({task_session_id:id,expected_revision:1,operation_id:parent.operation_id,stage:"brief",document_revision:document.revision,input_revision:0,input_digest:parent.input_digest,capability:"standard",resource_versions:[],estimated_cost:{kind:"known",microunits:0}});await operations.markDispatched({task_session_id:id,expected_revision:2,operation_id:parent.operation_id});
 const run={schema_version:1 as const,task_id:pipelineTask,pipeline_id:"standard",pipeline_version:"1.0.0",origin:{kind:"creation" as const,operation_id:parent.operation_id,task_session_id:id},provider_invocation_scope:"direct" as const,status:"running" as const,created_at:now,updated_at:now};await tasks.saveRun(run);await tasks.saveMetadata(pipelineTask,{task_id:pipelineTask,status:"running",created_at:now,input:JSON.parse(JSON.stringify(input))});
 const context={task_id:pipelineTask,input,inventory:[]};await checkpoints.save(pipelineCheckpointSchema.parse({schema_version:1,task_id:pipelineTask,pipeline_id:"standard",pipeline_version:"1.0.0",original_request:request,request_sha256:hash(request),completed_stage:"initialize_storyboard",next_stage:"prepare_production",context,updated_at:now,external_task_refs:{}}));
 const authority=new DesktopCreationCompositionAuthority({admissions,sessions:f.sessions,tasks,workspaces:{load:workspaces.loadSnapshot.bind(workspaces)},checkpoints,artifacts:f.artifacts,assetSource:(_session,ref)=>f.resolve(ref)}),runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:new URL("../../../..",import.meta.url).pathname}),sourceOptions={root:f.root,tasksRoot:f.tasksRoot,tasks,workspaces,checkpoints,resources:f.resources,artifacts:f.artifacts,runtime,utilityRoot:f.root,creationAuthority:authority},owner=new DesktopPipelineSourceOwner(sourceOptions);
 for(const [index,pin]of document.continuity.visual_pins.entries()){
  const selection={kind:"creation-work" as const,original:pin.artifact,target:{role:"continuity" as const,shot_id:document.shots[0]!.id,pin_id:pin.id,input_role:"reference_image" as const}},expanded=await authority.originalSourceSelection(parent.operation_id,selection.original,selection.target,signal());expect(expanded.origin).toMatchObject({asset_adoption:{id:rows[index]!.receipt.id,entry_id:"media"}});expect((await authority.readOriginalSource(expanded,signal())).bytes).toEqual(rows[index]!.bytes);
  const raw={task_id:pipelineTask,pipeline_id:"standard" as const,phase:"storyboard" as const,context,source:selection,kind:"image" as const},published=await owner.materialize(raw,signal());expect(published.generation_resource?.digest).toBe(refs[index]!.digest);expect((await f.resources.resolve(published.generation_resource!)).bytes).toEqual(rows[index]!.bytes);expect(await new DesktopPipelineSourceOwner(sourceOptions).materialize(raw,signal())).toEqual(published);
 }
},30000);

it("authenticates both generic library images for short-drama conditioning and rejects a forged admitted pin", async () => {
 const f=await fixture(),pip=await f.adopt("pip",[20,30,40]),posy=await f.adopt("posy",[120,90,10]);
 const references=[pip,posy].map(row=>row.adopted_images[0]!.artifact);
 const forged=artifactRefSchema.parse({...references[1]!,id:`art_${"f".repeat(26)}`});
 const pins=[...references,forged],document=videoCreationDocumentSchema.parse({...f.state.document,revision:1});
 document.artifacts.push(...pins.map((content,index)=>({id:`character_image_${index}`,revision:0,kind:"image" as const,digest:content.digest,dependencies:[],content})));
 document.continuity={schema_version:1,visual_pins:pins.map((_ref,index)=>({id:`character_${index}`,kind:"character",artifact:{id:`character_image_${index}`,revision:0},locked:true})),voice_pins:[]};
 for(const shot of document.shots.slice(0,2))shot.continuity={visuals:document.continuity.visual_pins.map(pin=>({pin_id:pin.id,role:"reference_image"}))};
 await f.service.reviseDocument({task_session_id:id,expected_revision:0,operation_id:"draft_character_sources",document});

 const input=productionAuthoringFixture();
 input.work={id:document.id,revision:document.revision,digest:hash(document)};
 Object.assign(input.asset_preparation.plan.assets[0]!.nodes[0]!,{reference_artifact:references[0]});
 Object.assign(input.asset_preparation.plan.assets[1]!.nodes[0]!,{reference_artifact:references[1]});
 Object.assign(input.asset_preparation.plan.assets[1]!.nodes[1]!,{reference_artifact:forged,depends_on:[]});
 const request={schema_version:1 as const,pipeline_id:"short-drama",pipeline_version:"1.0.0",input};
 const admission=creationAdmissionSchema.parse({
  schema_version:2,operation_id:"short_drama_generation",task_id:`task_${"b".repeat(26)}`,task_session_id:id,scope:"global",
  input_revision:0,document,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},
  estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},identity_digest:"a".repeat(64),input_digest:hash(request),
  intent_journal_revision:null,admitted_at:now,local_tool_policy:defaultCreationLocalToolPolicy,
  workspace_output_owner:{schema_version:1,task_session_id:id,task_id:task,original_sha256:"a".repeat(64)},
 });
 const entry=()=>({
  originalAdmission:async()=>admission,
  sessions:{get:async()=>({...await f.sessions.get(id),operations:[{id:admission.operation_id,status:"running"}]}),store:f.sessions},
  journal:f.journal,
 }) as never;
 const owner=new NativeAdoptedAssetSources({...f.options,entry,manifest:async()=>{throw Error("Generic images require no subject package");}});
 const put=vi.spyOn(f.artifacts,"put");
 for(const [index,ref]of references.entries()){
  const result=await owner.conditioningReference(admission,ref,signal());
  expect(result).toMatchObject({artifact:ref,adoption_id:[pip,posy][index]!.receipt.id,scope:{kind:"global"}});
 }
 await expect(owner.conditioningReference(admission,forged,signal())).rejects.toThrow("asset_conditioning_reference_unverified");
 await f.owners.updateGrant(id,0,{writable_prefixes:[],revoked:false,source_read_revoked:true});
 await expect(owner.assertConditioningOwner(admission,references[0]!,signal())).rejects.toThrow(/scope_denied/);
 expect(put).not.toHaveBeenCalled();
});

it("allows an exact adopted media image to condition standalone generated views without a verified subject package",async()=>{
 const f=await fixture(true),row=await f.adopt("portrait",[20,30,40]),reference=row.adopted_images[0]!.artifact,asset=assetPreparationPlanSchema.shape.assets.element.parse(assetFixture("human",["front","left","back"],[]).asset);
 asset.definition.source_binding_ids=[];asset.nodes[0]!.reference_artifact=reference;
 const document=assetPreparationDocumentSchema.parse({...f.state.document,revision:1,preparation:{schema_version:1,id:"portrait_views",revision:0,assets:[asset],publish:true}});await f.service.reviseDocument({task_session_id:id,expected_revision:0,operation_id:"prepare_views",document});
 const request={schema_version:1,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",input:{schema_version:1,work:{id:document.id,revision:document.revision,digest:hash(document)},plan:document.preparation,width:32,height:32,projection:"orthographic",framing:"full-subject"}},admission=creationAdmissionSchema.parse({schema_version:2,operation_id:"generate_views",task_id:`task_${"b".repeat(26)}`,task_session_id:id,scope:"global",input_revision:0,document,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:3,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},identity_digest:"a".repeat(64),input_digest:hash(request),intent_journal_revision:null,admitted_at:now,local_tool_policy:defaultCreationLocalToolPolicy,workspace_output_owner:{schema_version:1,task_session_id:id,task_id:task,original_sha256:"a".repeat(64)}});
 const owner=new NativeAdoptedAssetSources({...f.options,entry:()=>({dependencies:{sourceTasksRoot:f.tasksRoot},originalAdmission:async()=>admission,sessions:{get:async()=>({...await f.sessions.get(id),operations:[{id:admission.operation_id,status:"running"}]}),store:f.sessions},journal:f.journal}) as never,manifest:async()=>{throw Error("Media image is no verified subject package");}});
 await expect(owner.conditioningReference(admission,reference,signal())).resolves.toMatchObject({artifact:reference,adoption_id:row.receipt.id});
 admission.local_tool_policy={...defaultCreationLocalToolPolicy,asset_access:{read_global:false,write_global:false}};await expect(owner.conditioningReference(admission,reference,signal())).rejects.toThrow("asset_conditioning_reference_unverified");admission.local_tool_policy=defaultCreationLocalToolPolicy;
 const unselected={...reference,id:`art_${"e".repeat(26)}`};await expect(owner.conditioningReference(admission,unselected,signal())).rejects.toThrow("asset_conditioning_reference_not_admitted");
 if(admission.document.work_kind!=="asset_preparation")throw Error("asset");const originalPlan=admission.document.preparation!;admission.document.preparation={...originalPlan,revision:1};await expect(owner.conditioningReference(admission,reference,signal())).rejects.toThrow("asset_conditioning_reference_not_admitted");admission.document.preparation=originalPlan;
 admission.series_parent={} as never;await expect(owner.conditioningReference(admission,reference,signal())).rejects.toThrow("asset_conditioning_reference_not_admitted");
});

it("rejects malformed convertible image bytes while retaining the committed adoption",async()=>{
 const f=await fixture();await expect(f.adopt("broken",[20,30,40],new Uint8Array([1,2,3]))).rejects.toThrow("adopted_image_media_type");const adoptionId=`asset_adopt_${hash({task:`agtask_${hash(id).slice(0,32)}`,key:hash({task_session_id:id,operation_id:"operation_broken"})}).slice(0,40)}`,saved=await new FileAssetAdoptionStore(f.root).load(adoptionId);expect(saved?.receipt?.entries).toHaveLength(1);expect(saved?.image_materialization).toBeUndefined();expect(await f.artifacts.list(task)).toEqual([]);
});

it("does not retain process or I/O failures as invalid-source rejection and permits original admitted repair",async()=>{
 const f=await fixture(),skip=vi.spyOn(f.owner,"prepare").mockResolvedValueOnce([]),row=await f.adopt("valid",[20,30,40]);skip.mockRestore();const inspectImage=vi.fn().mockRejectedValueOnce(new MediaExecutionError({code:"MEDIA_PROCESS_FAILED",correlation_id:`correlation_${"a".repeat(26)}`,detail:"fixture temporary output disk full",exit_code:1,retryable:false,stage:"media"})).mockResolvedValue({width:32,height:32,exif_orientation:1}),owner=new NativeAdoptedImages({...f.options,authorize:async()=>{},inspectImage});await expect(owner.prepare(row.receipt.id,signal())).rejects.toMatchObject({diagnostic:{code:"MEDIA_PROCESS_FAILED"}});const saved=(await new FileAssetAdoptionStore(f.root).load(row.receipt.id))!;expect(saved.image_rejection).toBeUndefined();expect(saved.image_materialization).toBeUndefined();expect(await owner.prepare(row.receipt.id,signal())).toHaveLength(1);expect((await new FileAssetAdoptionStore(f.root).load(row.receipt.id))!.receipt).toEqual(row.receipt);
});
