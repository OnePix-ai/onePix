import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {canonicalCreationValue,compositionExecutionBindingSchema,validateLocalCompositionRepair} from "@onepix/application";
import {compositionSceneSchema,mediaLimits,planComposition,renderRequestSchema} from "@onepix/media";
import {resourceRefSchema} from "@onepix/domain";
import {styleRenderAttemptSchema, styleRenderBudgetSchema} from "@onepix/library-management";
import {imageBytes,imagePlan} from "../../../../packages/media/test/composition-fixture.js";
import * as historical from "../../src/utility/composition/historical-scene-policy.js";
import {CompositionExecutionService} from "../../src/utility/media/composition-execution-service.js";
import {stylePlaneCaptureSchema} from "../../src/utility/media/style-render-service.js";

const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const oldPolicies={
 v1:{id:"creation-style-v1",title:"first_visual_shot",layout:"automatic"},
 v2:{id:"creation-style-v2",title:"verified_recipe_or_first_visual_shot",caption:"current_work",layout:"verified_recipe_or_automatic"},
};
function fixture(kind:"creation"|"pipeline-run"="pipeline-run",version:"v1"|"v2"|"current"="v2"){
 const input=imagePlan([imageBytes([10,40,90])]),document=input.document;
 document.brief.title="Original metadata title";
 const owner="a".repeat(64),id="original_owner",style={kind:"style" as const,id:"original-style",scope:{kind:"global" as const},revision:1,digest:"b".repeat(64)};
 document.resource_bindings=[{ref:style}];
 const ref=(name:string,value:unknown)=>resourceRefSchema.parse({schema_version:1,task_id:input.output.task_id,id:`res_${name.repeat(26)}`,digest:hash(value)});
 const raster={...input.sources[0]!.artifact,id:`art_${"r".repeat(26)}`,digest:"c".repeat(64)};
 const planeId="title_plane",bindingDigest=hash([owner,planeId,document.id]);
 const measurement={schema_version:1,id:`style_measurement_${bindingDigest}`,revision:0,renderer_id:"onepix.render-window",renderer_version:"1",work:{id:document.id,revision:document.revision},shot_id:document.shots[0]!.id,role:"title",content:document.brief.title,style,font_digests:["d".repeat(64)],width:160,height:90,bounds:[{x:5,y:5,width:100,height:10}],safe_area:{x:0,y:0,width:160,height:90},raster_digest:raster.digest};
 const measurementRef=ref("m",measurement);
 const scene=compositionSceneSchema.parse({...input.job.scenes[0],layers:[{kind:"media"},{kind:"raster",id:planeId,artifact:raster,revision:0,start_frame:0,duration_frames:30,coordinate_space:"scene",text:{measurement,measurement_ref:measurementRef}}]});
 const work=ref("w",document),budgetId=kind==="pipeline-run"?`pipeline_style_${version==="current"?"v2_":""}${owner}`:`creation_style_${hash({admission:owner,policy:version==="current"?{id:"creation-style-v3",title:"explicit_verified_recipe",caption:"current_work",layout:"verified_recipe_or_automatic"}:oldPolicies[version]})}`;
 const output={width:160,height:90};
 const request=renderRequestSchema.parse({schema_version:1,task_id:input.output.task_id,request_id:`render_${"q".repeat(26)}`,correlation_id:`correlation_${"q".repeat(26)}`,bundle:{id:"onepix.160x90.historical-title",version:"1.0.0",digest:"e".repeat(64)},expected_canvas:output,parameters:{title:measurement.content},measure_text:["title"],purpose:"frame",resource_grants:{},max_png_bytes:mediaLimits.maxPngBytes,timeout_ms:mediaLimits.renderTimeoutMs});
 const requestRef=ref("q",request);
 const capture=stylePlaneCaptureSchema.parse({
  schema_version:1,binding_digest:bindingDigest,request_ref:requestRef,
  host:{task_id:request.task_id,request_id:request.request_id,correlation_id:request.correlation_id,bundle:request.bundle,png_sha256:raster.digest,renderer_id:measurement.renderer_id,renderer_version:measurement.renderer_version},
  raster,path:"planes/title.png",...output,has_alpha:true,
  text_measurements:[{field:"title",content:measurement.content,bounds:measurement.bounds,box:measurement.safe_area,font:{family:"Original font",size_px:12,weight:"400",ready:true},visible:true,overflow:false}],
 });
 const captureRef=ref("h",capture);
 const attempt=styleRenderAttemptSchema.parse({schema_version:1,plane_id:planeId,binding_digest:bindingDigest,request:requestRef,request_id:request.request_id,correlation_id:request.correlation_id,max_bytes:request.max_png_bytes,max_duration_ms:request.timeout_ms,ordinal:1,terminal:captureRef});
 const manifest={schema_version:1,budget_id:budgetId,work:{id:document.id,revision:document.revision,digest:work.digest},style,media_source:input.sources[0]!.artifact,output,scene,planes:[{id:planeId,record:{schema_version:1,task_id:input.output.task_id,path:capture.path,kind:"image",sha256:raster.digest,size:100,created_at:"2026-09-08T00:00:00Z"},host_receipt_ref:captureRef,request_ref:requestRef}]};
 const binding=compositionExecutionBindingSchema.parse({schema_version:1,intent:{execution_id:"original_execution",owner:kind==="pipeline-run"?{kind,admission_id:id,task_id:input.output.task_id,run_created_at:"2026-09-08T00:00:00Z",request_digest:hash("request")}:{kind,admission_id:id}},owner_digest:owner,task_id:input.output.task_id,scope:{kind:"global"},document,document_digest:hash(document),work_ref:work,variant:{id:"authored",revision:0,purpose:"export",policy_version:"composition-v1"},sources:input.sources,source_receipts:[ref("s",{})],scenes:[scene],scene_receipts:[ref("p",manifest)],styles:[style],inputs:[input.sources[0]!.artifact,raster,ref("m",measurement)],output_path:`media/${input.output.id}.mp4`,thumbnail_path:`media/art_${"t".repeat(26)}.png`,output:input.output,thumbnail:{frame:0,width:90,height:50,fit:"contain",output:{...input.output,id:`art_${"t".repeat(26)}`,kind:"image"}},job_ref:ref("j",{}),job_digest:hash("job"),budget:{schema_version:1,id:kind==="pipeline-run"?`pipeline_media_${hash(id)}`:`creation_media_${owner}`,parent:{id,digest:hash("parent")},policy_version:kind==="pipeline-run"?"pipeline-composition-v1":"composition-v1:media-1",composition:{max_attempts:1,max_input_bytes:256*1024*1024,max_output_bytes:512*1024*1024,max_duration_ms:600000},thumbnail:{max_attempts:1,max_input_bytes:512*1024*1024,max_output_bytes:24*1024*1024,max_duration_ms:30000}}});
 const styleJson=new Map<string,unknown>([[measurementRef.digest,measurement],[requestRef.digest,request],[captureRef.digest,capture]]);
 const styleRenderAttempts={lookup:async(rawBudget:unknown,id:string,digest:string)=>{
  const budget=styleRenderBudgetSchema.parse(rawBudget);
  return budget.id===budgetId&&budget.task_id===binding.task_id&&budget.parent.digest===owner&&id===planeId&&digest===bindingDigest?attempt:undefined;
 }};
 return{binding,manifest,styleJson,styleRenderAttempts,input:{document,sources:input.sources,scenes:[scene],output:input.output}};
}
it.each(["pipeline-run","creation"] as const)("compiles an exact committed original %s title scene only under its producing policy",kind=>{
 const f=fixture(kind),options=historical.historicalCompositionTitlePolicy(f.binding,[f.manifest]);
 expect(options).toEqual({historicalTitleFallback:true});
 expect(()=>planComposition(f.input)).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
 expect(planComposition(f.input,options).scenes).toEqual(f.binding.scenes);
});
it("recognizes the exact original creation v1 producing policy",()=>{
 const f=fixture("creation","v1");expect(historical.historicalCompositionTitlePolicy(f.binding,[f.manifest])).toEqual({historicalTitleFallback:true});
});
it("never selects old fallback for a current producing policy",()=>{
 const f=fixture("pipeline-run","current");expect(historical.historicalCompositionTitlePolicy(f.binding,[f.manifest])).toEqual({});
 expect(()=>planComposition(f.input)).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
});
it("requires a measured plane for every explicit host presentation title including later shots",()=>{
 const f=imagePlan([imageBytes([10,20,30]),imageBytes([30,20,10])]);f.document.brief.title="Metadata only";
 const input={document:f.document,sources:f.sources,output:f.output};
 expect(planComposition(input).scenes.every(scene=>scene.layers.length===1)).toBe(true);
 expect(()=>planComposition(input,{explicitPresentationTitles:[{shot_id:f.document.shots[1]!.id,title:"Explicit later title"}]})).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
});
it.each(["v2","current"] as const)("recognizes an exact %s storyboard owner and its original phase allowance",version=>{
 const f=fixture("pipeline-run",version),id=f.binding.intent.owner.admission_id;
 f.binding.variant={id:"storyboard",revision:0,purpose:"preview",policy_version:"production-phase-v1"};
 f.binding.budget={...f.binding.budget,id:`phase_media_${hash(id)}`,policy_version:"production-phase-v1"};
 expect(historical.historicalCompositionTitlePolicy(f.binding,[f.manifest])).toEqual(version==="v2"?{historicalTitleFallback:true}:{});
 f.binding.budget.id=`phase_media_${"f".repeat(64)}`;
 expect(()=>historical.historicalCompositionTitlePolicy(f.binding,[f.manifest])).toThrow("Original scene owner differs");
});
it("distinguishes the canonical pipeline work digest from the original JSON resource byte digest",()=>{
 const f=fixture();f.binding.work_ref={...f.binding.work_ref,digest:"e".repeat(64)};
 expect(historical.historicalCompositionTitlePolicy(f.binding,[f.manifest])).toEqual({historicalTitleFallback:true});
});
function repairedFixture(){
 const f=fixture(),parent=f.binding,parentAttempt={correlation_id:`correlation_${"a".repeat(26)}`,dispatch:"dispatched",started_at:1,deadline_at:600001};
 const base={policy_version:"native-local-composition-repair-v1",original_owner_id:parent.intent.owner.admission_id,original_owner_digest:parent.owner_digest,parent_binding_digest:hash(parent),parent_attempt_digest:hash(parentAttempt)},key=hash(base),id=`local_repair_${key}`;
 const record=validateLocalCompositionRepair({...base,schema_version:1,id,task_id:parent.task_id,run_digest:hash("run"),request_digest:parent.intent.owner.kind==="pipeline-run"?parent.intent.owner.request_digest:"",checkpoint_digest:hash("checkpoint"),document_digest:parent.document_digest,parent_intent:parent.intent,parent_journal_digest:hash({schema_version:1,binding:parent,attempts:{composition:parentAttempt}}),parent_attempt:parentAttempt,child_intent:{execution_id:`local_repair_execution_${key}`,owner:{...parent.intent.owner,admission_id:id}},output:{...parent.output,id:`art_${hash([id,"video"]).slice(0,26)}`},thumbnail:{...parent.thumbnail,output:{...parent.thumbnail.output,id:`art_${hash([id,"thumbnail"]).slice(0,26)}`}},budget:{...parent.budget,id:`local_repair_budget_${key}`,policy_version:base.policy_version,parent:{id:parent.intent.owner.admission_id,digest:hash(base)}}},hash);
 const job=planComposition({...f.input,output:record.output},{historicalTitleFallback:true});
 const child=compositionExecutionBindingSchema.parse({...parent,intent:record.child_intent,owner_digest:hash(record),output:record.output,thumbnail:record.thumbnail,budget:record.budget,output_path:`media/${record.output.id}.mp4`,thumbnail_path:`media/${record.thumbnail.output.id}.png`,job_digest:hash(job),job_ref:{...parent.job_ref,digest:hash(job)}});
 return{...f,parent,record,child};
}
it("verifies a committed repair child's exact original parent scene policy without granting fresh fallback",()=>{
 const f=repairedFixture();
 expect(historical.historicalCompositionTitlePolicy(f.child,[f.manifest],{record:f.record,binding:f.parent})).toEqual({historicalTitleFallback:true});
 expect(()=>historical.historicalCompositionTitlePolicy(f.child,[f.manifest])).toThrow();
 expect(()=>planComposition({...f.input,output:f.child.output})).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
});
it.each(["parent","child-sources","child-budget","lineage"] as const)("rejects a forged completed repair lineage: %s",change=>{
 const f=repairedFixture(),parent=structuredClone(f.parent),child=structuredClone(f.child),record=structuredClone(f.record);
 if(change==="parent")parent.owner_digest="f".repeat(64);
 if(change==="child-sources")child.sources=[];
 if(change==="child-budget")child.budget.composition.max_input_bytes--;
 if(change==="lineage")record.document_digest="f".repeat(64);
 expect(()=>historical.historicalCompositionTitlePolicy(child,[f.manifest],{record,binding:parent})).toThrow();
});
it.each(["foreign-budget","foreign-work","foreign-source","foreign-scene","foreign-style","missing","extra","mixed"] as const)("rejects unauthenticated or mixed original title policy: %s",change=>{
 const f=fixture(),receipts:unknown[]=[structuredClone(f.manifest)],value=receipts[0] as typeof f.manifest;
 if(change==="foreign-budget")value.budget_id=`pipeline_style_${"f".repeat(64)}`;
 if(change==="foreign-work")value.work.revision++;
 if(change==="foreign-source")value.media_source.digest="f".repeat(64);
 if(change==="foreign-scene")value.scene.background="#FFFFFF";
 if(change==="foreign-style")value.style.digest="f".repeat(64);
 if(change==="missing")receipts.length=0;
 if(change==="extra")receipts.push(value);
 if(change==="mixed"){f.binding.scenes.push(f.binding.scenes[0]!);f.binding.scene_receipts.push(f.binding.scene_receipts[0]!);receipts.push({...value,budget_id:`pipeline_style_v2_${f.binding.owner_digest}`});}
 expect(()=>historical.historicalCompositionTitlePolicy(f.binding,receipts)).toThrow();
});
it.each(["committed","unknown","composition-only"] as const)("uses historical compilation only inside the original %s publication reader",async mode=>{
 const f=fixture(),job=planComposition(f.input,{historicalTitleFallback:true}),objects=new Map(f.styleJson);
 const save=(name:string,value:unknown)=>{const ref=resourceRefSchema.parse({schema_version:1,task_id:f.binding.task_id,id:`res_${name.repeat(26)}`,digest:hash(value)});objects.set(ref.digest,value);return ref;};
 f.binding.job_ref=save("j",job);f.binding.job_digest=hash(job);objects.set(f.binding.work_ref.digest,f.binding.document);objects.set(f.binding.scene_receipts[0]!.digest,f.manifest);objects.set(f.binding.source_receipts[0]!.digest,{});
 const proofRead=Error("original_capture_validation_boundary"),capture=save("c",{original_capture:true}),terminal=save("t",{original_terminal:true}),published=save("z",{publication:true});
 const attempt={correlation_id:`correlation_${"a".repeat(26)}`,dispatch:"dispatched" as const,started_at:1,deadline_at:600001,capture_ref:capture,terminal_ref:terminal};
 const journal={schema_version:1,binding:f.binding,attempts:mode==="unknown"?{composition:{...attempt,capture_ref:undefined,terminal_ref:undefined}}:{composition:attempt,...(mode==="committed"?{thumbnail:{...attempt,deadline_at:30001}}:{})}};
 const denied=vi.fn(async():Promise<never>=>{throw Error("unexpected_effect");});
 const resources={putJson:denied,resolve:vi.fn(async(ref:typeof capture)=>{if(ref.digest===capture.digest)throw proofRead;const value=objects.get(ref.digest);if(value===undefined)throw Error("missing_original_json");const bytes=new TextEncoder().encode(canonicalCreationValue(value));return{reference:ref,displayName:"Original JSON",mediaType:"application/json",bytes,size:bytes.length};})};
 const service=new CompositionExecutionService({authority:{resolve:denied},store:{get:async()=>journal as never,admit:denied,reserve:denied,claimDispatch:denied,capture:denied,complete:denied},resources,styleRenderAttempts:f.styleRenderAttempts,artifacts:{get:denied,list:denied,put:denied},runtime:{} as never,utilityRoot:"/never_execute"});
 if(mode==="committed")await expect(service.verifyPublished(f.binding,published,new AbortController().signal)).rejects.toBe(proofRead);
 else{await expect(service.verifyPublished(f.binding,published,new AbortController().signal)).rejects.toThrow("Composition publication is pending");expect(resources.resolve).not.toHaveBeenCalled();}
 expect(denied).not.toHaveBeenCalled();
});
it.each(["valid","foreign-parent","incomplete"] as const)("proves the protected original parent before reading a repaired %s publication",async mode=>{
 const f=repairedFixture(),objects=new Map(f.styleJson),save=(name:string,value:unknown)=>{const ref=resourceRefSchema.parse({schema_version:1,task_id:f.child.task_id,id:`res_${name.repeat(26)}`,digest:hash(value)});objects.set(ref.digest,value);return ref;};
 const job=planComposition({...f.input,output:f.child.output},{historicalTitleFallback:true});f.child.job_ref=save("j",job);objects.set(f.child.work_ref.digest,f.child.document);objects.set(f.child.scene_receipts[0]!.digest,f.manifest);objects.set(f.child.source_receipts[0]!.digest,{});
 const capture=save("c",{capture:true}),terminal=save("t",{terminal:true}),publication=save("z",{publication:true}),proofRead=Error("verified_repair_capture_boundary");
 const attempt={correlation_id:`correlation_${"a".repeat(26)}`,dispatch:"dispatched" as const,started_at:1,deadline_at:600001,capture_ref:capture,terminal_ref:terminal};
 const child={schema_version:1,binding:f.child,attempts:{composition:attempt,thumbnail:{...attempt,deadline_at:30001,...(mode==="incomplete"?{terminal_ref:undefined}:{})}}},parent={schema_version:1,binding:f.parent,attempts:{composition:{...f.record.parent_attempt,...(mode==="foreign-parent"?{correlation_id:`correlation_${"f".repeat(26)}`}:{})}}};
 const denied=vi.fn(async():Promise<never>=>{throw Error("unexpected_effect");}),get=vi.fn(async(binding:typeof f.child)=>hash(binding)===hash(f.child)?child:parent);
 const service=new CompositionExecutionService({authority:{resolve:denied},store:{get:get as never,admit:denied,reserve:denied,claimDispatch:denied,capture:denied,complete:denied},resources:{putJson:denied,resolve:async ref=>{if(ref.digest===capture.digest)throw proofRead;const value=objects.get(ref.digest);if(value===undefined)throw Error("missing_original");const bytes=new TextEncoder().encode(canonicalCreationValue(value));return{reference:ref,displayName:"Original JSON",bytes,size:bytes.length,mediaType:"application/json"};}},styleRenderAttempts:f.styleRenderAttempts,artifacts:{get:denied,list:denied,put:denied},runtime:{} as never,utilityRoot:"/never_execute"});
 if(mode==="valid")await expect(service.verifyPublished(f.child,publication,new AbortController().signal,{record:f.record,binding:f.parent})).rejects.toBe(proofRead);
 else await expect(service.verifyPublished(f.child,publication,new AbortController().signal,{record:f.record,binding:f.parent})).rejects.toThrow(mode==="incomplete"?"pending":"protected parent differs");
 expect(get).toHaveBeenCalledTimes(mode==="incomplete"?1:2);expect(denied).not.toHaveBeenCalled();
});
