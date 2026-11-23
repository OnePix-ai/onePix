import { requireVideoCreationDocument } from "@onepix/domain";
import {expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {CreationSessionService,type CreationSessionStore,type CreationStateV2,type CreationQualityReportStore} from "@onepix/application";
import {DEFAULT_CREATION_ANALYSIS_LIMITS,artifactRefSchema,resourceRefSchema,type CreationQualityReportV2} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {DesktopCreationQuality} from "../../src/utility/composition/creation-quality.js";
import {harness,taskId as nativeTaskId} from "../../../../packages/media/test/composition-fixture.js";
import {StandardArtifactManifestRegistry,StandardMediaService} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import type {AgentCommandExecutionContext} from "@onepix/agent-execution";
import type {CreationResourceExecution} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
const id=`task_session_${"a".repeat(26)}`,signal=new AbortController().signal;
async function fixture(withContinuity=false,bytes=new TextEncoder().encode("exact controlled output")){
 let state:CreationStateV2|undefined;const documents=new Map<number,ReturnType<typeof creationFixture>>(),reports=new Map<string,CreationQualityReportV2>();
 const sessions:CreationSessionStore={get:async()=>structuredClone(state),getDocument:async(_,revision)=>structuredClone(documents.get(revision)),save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);documents.set(next.document.revision,requireVideoCreationDocument(structuredClone(next.document)));return true;}};
 const document=creationFixture();if(withContinuity)document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"art",kind:"style",shot_ids:["shot_1","shot_2","shot_3"],invariants:"Watercolor cartoon",visual_inputs:[]}]};await new CreationSessionService({store:sessions,clock:{now:()=>new Date("2026-10-02T00:00:00Z")}}).create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 const byteHash=createHash("sha256").update(bytes).digest("hex");
 const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:nativeTaskId,kind:"video",digest:byteHash}),receipt=resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:artifact.task_id,digest:"c".repeat(64)});
 const owner={id:"pipeline_original",phase:{kind:"final"},run:{task_id:artifact.task_id,origin:{kind:"creation",operation_id:"original_operation",task_session_id:id}},snapshots:{creation:{admission_digest:"d".repeat(64),operation_id:"original_operation",task_session_id:id}},document};
 const publication={receipt_ref:receipt,binding:{document,scenes:[]},video:{artifact,record:{schema_version:1,task_id:artifact.task_id,kind:"video",path:"composition/original.mp4",size:bytes.length,sha256:byteHash,created_at:"2026-10-02T00:00:00Z"},evidence:{schema_version:1,work:{id:document.id,revision:document.revision},video:{width:1080,height:1920,frames:600,fps:{numerator:30,denominator:1}},audio:null,motion:[],sources:[],rasters:[]}},thumbnail:{artifact:artifactRefSchema.parse({...artifact,id:`art_${"t".repeat(26)}`,kind:"image"})}};
 let reads=0,available=true;
 const compositionOwner={id:"composition_original",task_id:artifact.task_id,task_session_id:id,parent:{operation_id:"composition_operation",admission_digest:"f".repeat(64)},document};
 const store:CreationQualityReportStore={get:async(key)=>structuredClone(reports.get(key)),save:async(report)=>{const old=reports.get(report.id);if(old&&hash(old)!==hash(report))throw Error("immutable");reports.set(report.id,structuredClone(report));return report;}};
 // Controlled authenticated-reader boundary; native owner/bytes are proved separately by the real host chain.
 const quality=new DesktopCreationQuality({sessions,reports:store,artifacts:{list:async()=>[publication.video.record] as never,get:async()=>bytes},clock:{now:()=>new Date("2026-10-02T00:00:00Z")},readPublication:async key=>{reads++;if(!available||key!==owner.id)throw Error("original_publication_missing");return {owner,publication} as never;},readComposition:async key=>{if(key!==compositionOwner.id)throw Error("composition_original_missing");return {owner:compositionOwner,publication} as never;}});
 const advanceWork=(caption?:string)=>{
  const work=requireVideoCreationDocument(state!.document);
  work.revision++;
  state!.revision++;
  if(caption!==undefined)work.shots[0]!.caption=caption;
  documents.set(work.revision,structuredClone(work));
 };
 return {quality,owner,compositionOwner,publication,reports,get:()=>state!,reads:()=>reads,missing:()=>available=false,advanceWork,revise:()=>advanceWork("Current edit")};
}

it("probes authenticated publication bytes without publishing another artifact",async()=>{
 const native=await harness();
 try{
  const video=await native.run(["-f","lavfi","-i","color=s=64x48:r=24:d=1","-c:v","libx264"],"mp4");
  const h=await fixture(false,video.bytes);
  const media=new StandardMediaService({
   artifactManifest:new StandardArtifactManifestRegistry(),
   artifactStore:{list:async()=>[],get:async()=>undefined,put:async()=>{throw Error("unexpected_artifact_write");}},
   runtimeResolver:async()=>native.runtime,
   utilityRoot:native.root,
  });
  const result=await media.executeAnalysisSource({kind:"probe",operation:"collect_stable_probe",media:h.publication.video.artifact},video.bytes,signal,async()=>{});
  expect(result).toMatchObject({kind:"probe",probe:{format:{duration:1},streams:[{codec_name:"h264",width:64,height:48}]}});
 }finally{await native.workspace.cleanup();}
});

function inspectionBinding(revalidate:()=>Promise<void>=async()=>{}) {
 return {resolve:async()=>{
  await revalidate();
  return {task_session_id:id,access:{actor:"agent",task_scope:{kind:"global"},allow_global:true,allow_global_write:false},revalidate} as CreationResourceExecution;
 }};
}

it("measures exact published intervals with native mono PCM and reports missing audio in metadata",async()=>{
 const {createCreationMediaInspectCommand}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-media-inspect.js");
 const native=await harness();
 try{
  const media=new StandardMediaService({
   artifactManifest:new StandardArtifactManifestRegistry(),
   artifactStore:{list:async()=>[],get:async()=>undefined,put:async()=>{throw Error("unexpected_artifact_write");}},
   runtimeResolver:async()=>native.runtime,
   utilityRoot:native.root,
  });
  const binding=inspectionBinding();
  const context={signal} as AgentCommandExecutionContext;
  const video=await native.run(["-f","lavfi","-i","color=s=64x48:r=24:d=1","-f","lavfi","-i","aevalsrc=if(gte(t\\,0.5)\\,0.25\\,0):s=48000:d=1","-c:v","libx264","-c:a","pcm_s16le"],"mov");
  const h=await fixture(false,video.bytes);
  await h.quality.publish(id,h.owner.id,signal);
  const command=createCreationMediaInspectCommand({binding,quality:h.quality,media});
  const input={schema_version:1,artifact:h.publication.video.artifact,mode:"audio-levels"};
  const mixed=await command.execute({...input,start_ms:250,end_ms:750},context);
  expect(mixed).toMatchObject({
   artifact:input.artifact,work:{id:h.get().document.id,revision:0,digest:hash(h.get().document)},
   start_ms:250,end_ms:750,sample_rate:48000,sample_count:24000,longest_digital_silence_samples:12000,
   sample_peak_dbfs:expect.closeTo(-12.0412),rms_dbfs:expect.closeTo(-15.0515),
  });
  expect(await command.execute({...input,start_ms:0,end_ms:500},context)).toMatchObject({
   sample_count:24000,longest_digital_silence_samples:24000,sample_peak_dbfs:null,rms_dbfs:null,
  });
  await expect(command.execute({...input,start_ms:750,end_ms:1250},context)).rejects.toThrow();

  const silentVideo=await native.run(["-f","lavfi","-i","color=s=64x48:r=24:d=1","-c:v","libx264"],"mp4");
  const noAudio=await fixture(false,silentVideo.bytes);
  await noAudio.quality.publish(id,noAudio.owner.id,signal);
  const commandWithoutAudio=createCreationMediaInspectCommand({binding,quality:noAudio.quality,media});
  expect(await commandWithoutAudio.execute({schema_version:1,artifact:noAudio.publication.video.artifact,mode:"video-properties"},context)).toMatchObject({
   duration_ms:1000,audio:null,video:{codec_name:"h264",width:64,height:48,r_frame_rate:"24/1"},
  });
  await expect(commandWithoutAudio.execute({...input,artifact:noAudio.publication.video.artifact,start_ms:0,end_ms:500},context)).rejects.toThrow();
 }finally{await native.workspace.cleanup();}
},30000);

it("refuses unsafe requests and observations after publication revocation",async()=>{
 const {createCreationMediaInspectCommand}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-media-inspect.js");
 const h=await fixture();await h.quality.publish(id,h.owner.id,signal);
 let authorized=true;
 const binding=inspectionBinding(async()=>{
  if(!authorized)throw Error("creation_local_tool_owner_mismatch");
 });
 const executeAnalysisSource=vi.fn(async()=>{
  h.missing();
  return {kind:"probe" as const,probe:{format:{duration:1,format_name:"mp4"},streams:[{codec_type:"video" as const,codec_name:"h264",width:64,height:48}]}};
 });
 const command=createCreationMediaInspectCommand({binding,quality:h.quality,media:{executeAnalysisSource}});
 const context={signal} as AgentCommandExecutionContext;
 const input={schema_version:1,artifact:h.publication.video.artifact,mode:"video-properties"};
 const unsafe=[
  {...input,path:"/outside.mp4"}, {...input,url:"https://example.test/video.mp4"},
  {...input,argv:["-i","/outside.mp4"]}, {...input,artifact:{...input.artifact,kind:"image"}},
  {...input,mode:"audio-levels",start_ms:0,end_ms:30001},
  {...input,mode:"audio-levels",start_ms:1,end_ms:1},
 ];
 for(const commandInput of unsafe)await expect(command.execute(commandInput,context)).rejects.toThrow();
 await expect(command.execute({...input,artifact:{...input.artifact,digest:"f".repeat(64)}},context)).rejects.toThrow("quality_analysis_output_mismatch");
 authorized=false;
 await expect(command.execute(input,context)).rejects.toThrow("creation_local_tool_owner_mismatch");
 authorized=true;
 expect(executeAnalysisSource).not.toHaveBeenCalled();
 await expect(command.execute(input,context)).rejects.toThrow("original_publication_missing");
 expect(executeAnalysisSource).toHaveBeenCalledOnce();
});

it("binds the observed revision even when the current publication still corresponds to newer work",async()=>{
 const {createCreationMediaInspectCommand}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-media-inspect.js");
 const h=await fixture();
 await h.quality.publish(id,h.owner.id,signal);
 h.advanceWork();
 const executeAnalysisSource=vi.fn(async()=>({
  kind:"probe" as const,probe:{format:{duration:1,format_name:"mp4"},streams:[{codec_type:"video" as const,codec_name:"h264",width:64,height:48}]},
 }));
 const command=createCreationMediaInspectCommand({binding:inspectionBinding(),quality:h.quality,media:{executeAnalysisSource}});
 const context={signal} as AgentCommandExecutionContext;
 const input={schema_version:1,artifact:h.publication.video.artifact,mode:"video-properties"};
 expect(await command.execute(input,context)).toMatchObject({work:{revision:1,digest:hash(h.get().document)}});

 executeAnalysisSource.mockImplementationOnce(async()=>{
  h.advanceWork();
  return {kind:"probe",probe:{format:{duration:1,format_name:"mp4"},streams:[{codec_type:"video",codec_name:"h264",width:64,height:48}]}};
 });
 await expect(command.execute(input,context)).rejects.toThrow("creation_media_inspection_publication_changed");
 expect(await h.quality.current(id,signal)).toMatchObject({status:"current",publication:{output:input.artifact}});
});
it("publishes exact original composition facts and rechecks immutable owner on reads",async()=>{
 const h=await fixture();await h.quality.publish(id,h.owner.id,signal);const current=await h.quality.current(id,signal);expect(current?.status).toBe("current");expect(current?.report.origin).toMatchObject({operation_id:"original_operation",publication:{kind:"pipeline-run",owner_id:h.owner.id,owner_digest:hash(h.owner)}});expect(current?.report.findings.find(row=>row.category==="blank-frames")?.status).toBe("not-covered");expect(h.reports.size).toBe(1);expect(h.reads()).toBeGreaterThan(1);
 const revision=h.get().revision;await h.quality.publish(id,h.owner.id,signal);expect(h.get().revision).toBe(revision);
 h.missing();await expect(h.quality.current(id,signal)).rejects.toThrow("original_publication_missing");
});
it("retains old report as stale after material edit without retargeting or overwriting",async()=>{
 const h=await fixture();await h.quality.publish(id,h.owner.id,signal);const old=structuredClone([...h.reports.values()][0]);h.revise();expect((await h.quality.current(id,signal))?.status).toBe("stale");await expect(h.quality.publish(id,h.owner.id,signal)).rejects.toThrow("quality_report_stale");expect([...h.reports.values()][0]).toEqual(old);
});
it("refuses foreign session and altered receipt or exact original publication identity",async()=>{
 const h=await fixture();await expect(h.quality.publish(`task_session_${"f".repeat(26)}`,h.owner.id,signal)).rejects.toThrow("quality_original_session_mismatch");await h.quality.publish(id,h.owner.id,signal);
 h.publication.receipt_ref={...h.publication.receipt_ref,digest:"e".repeat(64)};await expect(h.quality.current(id,signal)).rejects.toThrow("quality_original_publication_mismatch");
});

it("publishes the repaired composition through its exact separate original owner without claiming a producer run",async()=>{
 const h=await fixture();await h.quality.publishComposition(id,h.compositionOwner.id,signal);const current=await h.quality.current(id,signal);expect(current?.status).toBe("current");expect(current?.report.origin).toMatchObject({operation_id:"composition_operation",admission_digest:"f".repeat(64),publication:{kind:"creation",owner_id:h.compositionOwner.id,owner_digest:hash(h.compositionOwner)}});
});

it("pins a composed output as an exact analysis source instead of inventing a workspace adoption",async()=>{
 const h=await fixture();await h.quality.publish(id,h.owner.id,signal);
 const source=await h.quality.analysisSource(id,h.publication.video.artifact,signal);
 expect(source.kind).toBe("composition-publication");expect(source.proof.work).toMatchObject({id:h.get().document.id,revision:0});expect(source.proof.publication).toMatchObject({owner_id:h.owner.id,owner_digest:hash(h.owner)});
 expect(source.proof.record).toEqual(h.publication.video.record);
 const resolved=await h.quality.verifyAnalysisSource(source,requireVideoCreationDocument(h.get().document),signal);expect(resolved.bytes).toEqual(new TextEncoder().encode("exact controlled output"));
 await expect(h.quality.analysisSource(id,h.publication.thumbnail.artifact,signal)).rejects.toThrow(/output/);
 await expect(h.quality.verifyAnalysisSource({...source,proof:{...source.proof,record:{...source.proof.record,path:"foreign.mp4"}}},requireVideoCreationDocument(h.get().document),signal)).rejects.toThrow(/publication/);
 h.revise();await expect(h.quality.analysisSource(id,h.publication.video.artifact,signal)).rejects.toThrow(/current/);
});

async function sampled(h:Awaited<ReturnType<typeof fixture>>){
 await h.quality.publish(id,h.owner.id,signal);
 const source=await h.quality.analysisSource(id,h.publication.video.artifact,signal),task_id="task_analysis",ref=resourceRefSchema.parse({...h.publication.receipt_ref,task_id,id:`res_${"a".repeat(26)}`});
 const input={comparisons:[],schema_version:2,source,mode:"video",question:"Review visible content",selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"vision"},authorization_digest:"a".repeat(64),limits:{...DEFAULT_CREATION_ANALYSIS_LIMITS,max_frames:4},deadline:"2026-10-02T00:02:00Z"};
 const evidence={schema_version:2,task_id,input_digest:hash(input),source:{schema_version:2,source,target:{...ref,digest:source.artifact.digest},task_session_id:id,work_id:h.get().document.id,role:"analysis-input",byte_count:source.proof.record.size,media_type:"video/mp4"},mode:"video",provider_result_refs:[ref],description:"A mountain is visible at the sampled instant.",text:"",basis:"model-derived",confidence:"unknown",coverage:{kind:"sampled-video",sample_count:1,complete:false},diagnostics:[],adapter:{id:"fixture",version:"1"},video:{native_ref:ref,source_digest:source.artifact.digest,time_base:{numerator:1,denominator:30},start_pts:"0",end_pts:"600",decoded_frames:600,frames:[{pts:"0",duration_ticks:"1",frame_index:0,resource:ref,width:1080,height:1920}],cuts:{threshold:0.3,capped:false,coverage:"full-decoded-clock",candidates:[]},scenes:[{start_pts:"0",end_pts:"300",sample_indices:[0],description:"Mountain visible; motion between samples is not observed.",basis:"sampled-visual-evidence",confidence:"unknown"},{start_pts:"300",end_pts:"600",sample_indices:[],description:"Not sampled",basis:"unobserved",confidence:"unknown"}]}};
 const admission={operation_id:"analysis_original",task_session_id:id,task_id,document:structuredClone(h.get().document),request:{schema_version:1,pipeline_id:"asset.analysis",pipeline_version:"1.0.0",input},provider_snapshot:{id:"snapshot_original",digest:"d".repeat(64)}};
 const output={schema_version:2,task_id,result_ref:ref,input_digest:hash(input)};
 h.quality.options.readAnalysis=async key=>{if(key!==admission.operation_id)throw Error("original_analysis_missing");return {admission,evidence,output} as never;};
 return {admission,evidence,output};
}
it("publishes actual sampled analysis with exact original configuration, timestamps and explicit unobserved coverage",async()=>{
 const h=await fixture(),a=await sampled(h),report=await h.quality.publishAnalysis(id,a.admission.operation_id,signal);
 expect(report.analysis).toMatchObject([{operation_id:a.admission.operation_id,artifact_digest:h.publication.video.artifact.digest,configuration_digest:hash(a.admission.request.input),provider_snapshot_digest:"d".repeat(64),evidence:a.output.result_ref}]);
 expect(report.findings.some(row => row.id === "visual_content_unavailable")).toBe(false);
 expect(report.findings.find(row => row.category === "audio-content")?.status).toBe("not-covered");
 const findings=report.findings.filter(row=>row.id.startsWith("analysis_"));expect(findings).toHaveLength(2);
 expect(findings[0]).toMatchObject({source:"model-judgment",status:"concern",uncertainty:"unknown",interval:{start_pts:"0",end_pts:"300"},coverage:{kind:"sampled",examined_frames:1,total_frames:600,unobserved:true}});
 expect(findings[1]).toMatchObject({status:"not-covered",interval:{start_pts:"300",end_pts:"600"},coverage:{kind:"sampled",examined_frames:0,unobserved:true}});
 const revision=h.get().revision;await h.quality.publishAnalysis(id,a.admission.operation_id,signal);expect(h.get().revision).toBe(revision);
 expect((await h.quality.current(id,signal))?.report.id).toBe(report.id);
 await h.quality.publish(id,h.owner.id,signal);expect((await h.quality.current(id,signal))?.report.id).toBe(report.id);
 a.evidence.video.source_digest="e".repeat(64);await expect(h.quality.current(id,signal)).rejects.toThrow(/analysis/);
});
it("refuses analysis from another output or work revision and never republishes a stale result as current",async()=>{
 const h=await fixture(),a=await sampled(h);a.evidence.source.source.artifact.digest="e".repeat(64);
 await expect(h.quality.publishAnalysis(id,a.admission.operation_id,signal)).rejects.toThrow();
 const old=await fixture(),b=await sampled(old);old.revise();await expect(old.quality.publishAnalysis(id,b.admission.operation_id,signal)).rejects.toThrow(/current/);
});

it("keeps required continuity explicitly unassessed until scoped sampled observations exist",async()=>{
 const h=await fixture(true);await h.quality.publish(id,h.owner.id,signal);
 const report=(await h.quality.current(id,signal))!.report;
 expect(report.findings.find(row=>row.category==="continuity")).toMatchObject({status:"not-covered",targets:[{kind:"shot",id:"shot_1"},{kind:"shot",id:"shot_2"},{kind:"shot",id:"shot_3"}],coverage:{kind:"unavailable"}});
});

it("projects cross-shot concerns and uncovered shots without a deterministic or human verdict",async()=>{
 const h=await fixture(true),a=await sampled(h);
 Object.assign(a.evidence.video,{continuity:{policy_version:"sampled-continuity-v1",requirements:[{id:"art",kind:"style",shot_ids:["shot_1","shot_2","shot_3"],invariants:"Watercolor cartoon",sample_indices:[0],uncovered_shot_ids:["shot_2","shot_3"]}],observations:[{requirement_id:"art",dimension:"style",status:"concern",sample_indices:[0],explanation:"The sampled frame is live action despite the cartoon requirement."}]}});
 const report=await h.quality.publishAnalysis(id,a.admission.operation_id,signal),findings=report.findings.filter(row=>row.category==="continuity");
 expect(findings).toHaveLength(2);expect(findings).toEqual(expect.arrayContaining([expect.objectContaining({source:"model-judgment",status:"concern",targets:[{kind:"shot",id:"shot_1"},{kind:"shot",id:"shot_2"},{kind:"shot",id:"shot_3"}],coverage:expect.objectContaining({kind:"sampled",examined_frames:1,unobserved:true}),uncertainty:"limited"}),expect.objectContaining({status:"not-covered",targets:[{kind:"shot",id:"shot_2"},{kind:"shot",id:"shot_3"}],coverage:{kind:"unavailable",reason:expect.any(String)}})]));
 expect((await h.quality.current(id,signal))?.report.id).toBe(report.id);
 const continuity=(a.evidence.video as unknown as {continuity:{requirements:Array<{shot_ids:string[]}>}}).continuity;continuity.requirements[0]!.shot_ids=["shot_1","invented"];
 await expect(h.quality.current(id,signal)).rejects.toThrow(/continuity/);
});

it("publishes the current short-drama completion through the common quality owner",async()=>{
 const h=await fixture(),run={schema_version:1,task_id:h.publication.video.artifact.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",provider_invocation_scope:"direct",origin:h.owner.run.origin,created_at:"2026-10-02T00:00:00Z",updated_at:"2026-10-02T00:00:00Z",status:"completed"},identity={task_id:run.task_id,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin,created_at:run.created_at};
 Object.assign(h.owner.run,run);h.owner.id=`pipeline_${hash(identity)}`;h.quality.options.tasks={loadRun:async()=>run as never};
 await h.quality.completed({task_id:run.task_id,task_session_id:id,operation_id:run.origin.operation_id,request:{schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:{}}} as never,signal);
 const current=await h.quality.current(id,signal);expect(current?.status).toBe("current");expect(current?.report.artifacts).toEqual([h.publication.video.artifact]);expect(current?.report.origin.publication?.owner_id).toBe(h.owner.id);
 h.revise();expect((await h.quality.current(id,signal))?.status).toBe("stale");
});
