import {join} from "node:path";
import {FsTaskWorkspaceStore} from "@onepix/persistence";
import {DesktopPipelineRunCompositionPort} from "../../../../packages/node-engine/src/internal/utility/composition/full-pipeline-port.js";
import {rm} from "node:fs/promises";
import {expect,it} from "vitest";
import {NativeDramaFinalSources} from "../../../../packages/node-engine/src/internal/utility/short-drama/final-sources.js";
import {artifactRefSchema,pipelineCheckpointSchema} from "@onepix/domain";
import {buildProductionPlan,productionPhaseTargets} from "@onepix/application";
import {DialogueDrivingAudioProcessor,inspectDialogueWav} from "@onepix/media/node";
import {NativeDramaSnapshotOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/snapshot-production.js";
import {NativeDramaVideoHost,type NativeDramaVideoOptions} from "../../../../packages/node-engine/src/internal/utility/short-drama/video-production.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
import {configureVoiceoverFixture} from "./drama-voiceover-fixture.js";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
const signal=new AbortController().signal;
it.each([false,true])("generates owned clips from the original frozen dialogue mode without replay (voiceover=%s)",async voiceover=>{
 const h=await harness();try{
  const {f,options,owner:storyboards}=await dramaStoryboardHostFixture(),snapshots=new NativeDramaSnapshotOwner({...options,storyboards}),admission=f.f.f.f.admission;if(voiceover)configureVoiceoverFixture(admission,{threeLines:true});const prepared=await snapshots.prepare(admission,signal),document=prepared.document,policy=f.f.input.production_phase,requests:any[]=[],originalResults=new Map<string,{artifact:unknown;result_ref:unknown}>(),canonical={schema_version:1 as const,task_id:admission.task_id,pipeline_id:"short-drama" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))},plan=buildProductionPlan({phase_id:"controlled_media_plan",request_digest:admission.input_digest,checkpoint_digest:productionDigest("checkpoint"),canonical,prepared:document,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:admission.input_digest,policy_digest:productionDigest(policy),draft_digest:productionDigest(document),targets:productionPhaseTargets(document)},parent_allowance_digest:productionDigest("controlled-plan-port"),feedback_event_ids:[]},productionDigest);
  // The plan reader and external video port are controlled; native bytes, DSP, requests, probes and replay are actual services.
  const generateVideo=async(request:any)=>{requests.push(request);const seconds=request.parameters.duration,{bytes}=await h.run(["-f","lavfi","-i",`color=c=blue:s=1080x1920:r=30:d=${seconds}`,"-f","lavfi","-i",`sine=frequency=880:sample_rate=48000:duration=${seconds}`,"-t",String(seconds),"-c:v","libx264","-preset","ultrafast","-pix_fmt","yuv420p","-c:a","aac"],"mp4"),record=await options.artifacts.put({task_id:admission.task_id,path:`provider/video_${requests.length}.mp4`,kind:"video",bytes}),artifact=artifactRefSchema.parse({schema_version:1,task_id:admission.task_id,id:`art_${productionDigest(request).slice(0,26)}`,kind:"video",digest:record.sha256});options.manifest.bind(artifact,record);originalResults.set(productionDigest(request),{artifact,result_ref:await options.resources.putJson(admission.task_id,{request,artifact})});return{artifact,path:record.path,size:record.size,probe:{format:{duration:seconds,format_name:"mov,mp4,m4a,3gp,3g2,mj2"},streams:[{codec_type:"audio",codec_name:"aac",channels:1,sample_rate:48000},{codec_type:"video",codec_name:"h264",width:1080,height:1920}]}};};
  const standardTaskServices={create:()=>({services:{assets:{generateVideo}}} as never)};
  const audio=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>h.runtime,utilityRoot:h.root});
  let updatedCatalog: "added-route" | "changed-route" | undefined;
  const lease = { ...options.lease, productionCapabilities: (...args: Parameters<NonNullable<typeof options.lease.productionCapabilities>>) => {
    const descriptor = options.lease.productionCapabilities?.(...args);
    if (!updatedCatalog || descriptor?.capability !== "video") return descriptor;
    const route = descriptor.routes[0]!;
    return { ...descriptor, routes: updatedCatalog === "added-route"
      ? [...descriptor.routes, { ...route, id: "new-route", output_sizes: [{ width: 720, height: 1280 }] }]
      : [{ ...route, duration_seconds: [120] }, ...descriptor.routes.slice(1)] };
  } };
  const host=new NativeDramaVideoHost({...options,lease,authenticateGeneration:async({request,artifact})=>{const original=originalResults.get(productionDigest(request));if(!original||productionDigest(original.artifact)!==productionDigest(artifact))throw Error("original controlled result missing");return{kind:"provider-result",call_id:`provider_${productionDigest({task_id:request.task_id,capability:"video",correlation_id:request.correlation_id}).slice(0,48)}`,result_ref:original.result_ref as never,request:JSON.parse(JSON.stringify(request)),request_digest:productionDigest(request),provider_snapshot_digest:admission.provider_snapshot!.digest};},snapshots,plans:{read:async()=>plan},audio,runtime:h.runtime,utilityRoot:h.root,standardTaskServices});
  const progress:number[]=[],runtime={emitProgress:async(value:number)=>{progress.push(value);},externalTaskRef:()=>undefined,registerExternalTaskRef:async()=>{}};
  const result=await host.produce(admission,prepared.reference,signal,runtime as never);expect(progress).toHaveLength(3);expect(progress.every(value=>value>0&&value<1)).toBe(true);const {NativeProductionWorkView}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/work-view.js"),view=new NativeProductionWorkView({...options,admission:async()=>admission,state:async()=>f.f.f.f.state}),analysis=await view.analysisSource(admission.task_session_id,result.receipts[0]!.output,signal);expect(analysis?.proof.selection.kind).toBe("clip");expect((await view.verifyAnalysisSource(admission,analysis!,signal,"current")).source).toEqual(analysis);expect(result.receipts.map(row=>row.range.duration_frames)).toEqual(voiceover?[90,126,90]:[60,90,126]);expect(result.receipts.map(row=>row.requested_native_duration_seconds)).toEqual(voiceover?[3,5,3]:[2,3,5]);expect(result.receipts.every(row=>row.provider_audio==="discard")).toBe(true);expect(requests.map(row=>row.inputs.map((input:any)=>input.kind))).toEqual(voiceover?[["first_frame"],["first_frame"],["first_frame"]]:[["first_frame"],["first_frame","driving_audio"],["first_frame","driving_audio"]]);expect(result.receipts.map(row=>row.route)).toEqual(voiceover?["voiceover","voiceover","voiceover"]:["silent","native","native"]);
  const driving=[];for(const request of (voiceover?[]:requests.slice(1))){const ref=request.inputs.find((row:any)=>row.kind==="driving_audio").resource,measured=inspectDialogueWav((await options.resources.resolve(ref,signal)).bytes);driving.push(measured.samples);expect(measured.pcm.slice(0,14400).every(value=>value===0)).toBe(true);}expect(driving).toEqual(voiceover?[]:[144000,201600]);expect(f.requests).toHaveLength(voiceover?3:2);expect(f.f.f.submits()).toBe(10);expect(await host.produce(admission,prepared.reference,signal,runtime as never)).toEqual(result);expect(requests).toHaveLength(3);expect(await host.verify(admission,prepared.reference,result.reference,signal)).toEqual(result);expect(requests).toHaveLength(3);
  updatedCatalog = "added-route";
  expect(await host.produce(admission, prepared.reference, signal, runtime as never)).toEqual(result);
  expect(requests).toHaveLength(3);
  updatedCatalog = "changed-route";
  await expect(host.produce(admission, prepared.reference, signal, runtime as never)).rejects.toThrow("drama_video_exact_plan_required");
  expect(requests).toHaveLength(3);
  updatedCatalog = undefined;
  const finalSources=new NativeDramaFinalSources({...options,snapshots,videos:host,plans:{read:async()=>plan}}),final=await finalSources.prepare(admission,prepared.reference,result.reference,signal);expect(final.inventory.map(row=>row.artifact.kind).sort()).toEqual(voiceover?["audio","audio","audio","image","image","image","video","video","video"]:["audio","audio","image","image","image","video","video","video"]);if(voiceover){const speech=final.inventory.filter(row=>row.operation==="speech").sort((a,b)=>(a.frame_index??-1)-(b.frame_index??-1)),original=await snapshots.readInputs(admission,signal,prepared.reference);expect(speech.map(row=>row.frame_index)).toEqual([0,1,2]);expect(speech.map(row=>row.generation_receipt)).toEqual(original.performances.map(performance=>original.dialogue.find(line=>line.utterance_id===performance.dialogue_cues[0]?.utterance_id)!.generation_receipt));expect(speech[0]!.artifact).toEqual(speech[2]!.artifact);expect(speech[0]!.generation_receipt).not.toEqual(speech[2]!.generation_receipt);}expect(final.document.audio_tracks).toEqual(document.audio_tracks);const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:admission.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",completed_stage:"produce_assets",next_stage:"post_production",original_request:admission.request,request_sha256:admission.input_digest,external_task_refs:{},updated_at:"2026-10-21T00:00:00Z",context:{provider_snapshot:{provider_snapshot_id:options.lease.snapshot_id,provider_snapshot_sha256:options.lease.snapshot_id.slice("provider_snapshot_".length)},task_id:admission.task_id,input:"kind"in admission.request?{}:admission.request.input,snapshot:prepared.reference,videos:result.reference,production_plan:plan,production_work:final.work,inventory:final.inventory}});expect((await finalSources.read(checkpoint,final.document,signal)).inventory).toEqual(final.inventory);expect(requests).toHaveLength(3);
  const tasksRoot=join(h.root,"final-tasks"),workspaces=new FsTaskWorkspaceStore(tasksRoot),now="2026-10-21T00:00:00Z";await workspaces.create({schema_version:1,task_id:admission.task_id,display_title:"受控短剧",output_policy:"global",created_at:now,updated_at:now});const compositionOptions={root:join(h.root,"final-owners"),tasksRoot,workspaces,tasks:{loadRun:async()=>({schema_version:1 as const,task_id:admission.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",origin:{kind:"creation" as const,operation_id:admission.operation_id,task_session_id:admission.task_session_id},provider_invocation_scope:"direct" as const,status:"running" as const,created_at:now,updated_at:now})},checkpoints:{load:async()=>checkpoint,save:async()=>{throw Error("read-only checkpoint");},remove:async()=>{throw Error("read-only checkpoint");}},creationAuthority:options.authority,artifacts:options.artifacts,resources:options.resources,runtime:h.runtime,utilityRoot:h.root},request={task_id:admission.task_id,pipeline_id:"short-drama" as const,context:checkpoint.context,document:final.document};await expect(new DesktopPipelineRunCompositionPort(compositionOptions).compose(request,signal)).rejects.toThrow("pipeline_composition_drama_source_authority_required");let sourceReads=0;await expect(new DesktopPipelineRunCompositionPort({...compositionOptions,dramaFinal:{read:async(...args:Parameters<NativeDramaFinalSources["read"]>)=>{sourceReads++;return finalSources.read(...args);}}}).compose(request,signal)).rejects.toThrow("production_plan_original_owner_missing");expect(sourceReads).toBe(1);expect(requests).toHaveLength(3);
  const originalKey=[...originalResults.keys()][0]!,originalFact=originalResults.get(originalKey)!;originalResults.delete(originalKey);await expect(host.verify(admission,prepared.reference,result.reference,signal)).rejects.toThrow("original controlled result missing");expect(requests).toHaveLength(3);originalResults.set(originalKey,originalFact);
  const missing=`production/drama-video-v2/${result.receipts[1]!.id}/result.json`;f.f.f.records.delete(missing);f.f.f.records.delete(`production/drama-video-v2/${result.receipts[1]!.id}/inputs.json`);
  const effects={dsp:0,artifact:0,resource:0};audio.preparePerformance=async()=>{effects.dsp++;throw Error("readonly DSP forbidden");};audio.prepareSilentPerformance=async()=>{effects.dsp++;throw Error("readonly DSP forbidden");};options.artifacts.put=async()=>{effects.artifact++;throw Error("readonly artifact write forbidden");};options.resources.putDerivedMedia=async()=>{effects.resource++;throw Error("readonly derived media forbidden");};options.resources.putJson=async()=>{effects.resource++;throw Error("readonly JSON write forbidden");};
  await expect(host.verify(admission,prepared.reference,result.reference,signal)).rejects.toThrow("drama_video_readonly_cache_required");expect(effects).toEqual({dsp:0,artifact:0,resource:0});expect(requests).toHaveLength(3);
 }finally{await rm(h.root,{recursive:true,force:true});}
},90_000);

it("keeps the original first video and independently verifies supplemental voiceover slots", async () => {
 const h = await harness();
 try {
  const { f, options, owner: storyboards } = await dramaStoryboardHostFixture();
  const snapshots = new NativeDramaSnapshotOwner({ ...options, storyboards });
  const admission = f.f.f.f.admission;
  configureVoiceoverFixture(admission, { threeLines: true });
  const prepared = await snapshots.prepare(admission, signal), document = prepared.document;
  const policy = f.f.input.production_phase;
  const plan = buildProductionPlan({
   phase_id: "controlled_media_plan", request_digest: admission.input_digest, checkpoint_digest: productionDigest("checkpoint"),
   canonical: { schema_version: 1, task_id: admission.task_id, pipeline_id: "short-drama", context: {},
    title: document.brief.title, objective: document.brief.objective, output: document.brief.output, narration_requested: false,
    shots: document.shots.map(shot => ({ id: shot.id, text: shot.intent, duration_frames: shot.duration_frames })) },
   prepared: document, current: document, policy, target_seal: { schema_version: 1, selector: policy.automatic_repair.target_selector,
    request_digest: admission.input_digest, policy_digest: productionDigest(policy), draft_digest: productionDigest(document), targets: productionPhaseTargets(document) },
   parent_allowance_digest: productionDigest("controlled-plan-port"), feedback_event_ids: [],
  }, productionDigest);
  const { bytes } = await h.run(["-f", "lavfi", "-i", "color=c=blue:s=160x90:r=30:d=6",
   "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"], "mp4");
  const retainVideo = async (id: string) => {
   const record = await options.artifacts.put({ task_id: admission.task_id, path: `provider/${id}.mp4`, kind: "video", bytes });
   const artifact = artifactRefSchema.parse({ schema_version: 1, task_id: admission.task_id, kind: "video",
    id: `art_${productionDigest(id).slice(0, 26)}`, digest: record.sha256 });
   options.manifest.bind(artifact, record);
   return { artifact, path: record.path, size: record.size, probe: { format: { duration: 6, format_name: "mp4" },
    streams: [{ codec_type: "video", codec_name: "h264", width: 160, height: 90 }] } };
  };
  const originalOutput = await retainVideo("original");
  let originalCalls = 0, alternateCalls = 0, reads = 0, originalRequest: unknown, originalRetained = false;
  const originalResult = await options.resources.putJson(admission.task_id, originalOutput);
  const supplemental = new Map<number, Awaited<ReturnType<NonNullable<NativeDramaVideoOptions["supplement"]>["verify"]>>>();
  const supplement: NonNullable<NativeDramaVideoOptions["supplement"]> = {
   produce: async slot => {
    if (slot.shot_index === 0) {
     if (originalRetained) throw Error("retained original slot must never be offered to the supplement port");
     return undefined;
    }
    expect(slot.input.snapshot).toEqual(prepared.reference);
    expect(slot.input.shot_id).toBe(document.shots[slot.shot_index]!.id);
    expect(slot.range.duration_frames).toBe(document.shots[slot.shot_index]!.duration_frames);
    const cached = supplemental.get(slot.shot_index);
    if (cached) return cached;
    alternateCalls++;
    const { artifact: output } = await retainVideo(`supplement-${slot.shot_index}`);
    const request_digest = productionDigest(["controlled alternate provider", slot.input.shot_id]);
    const proof = await options.resources.putJson(admission.task_id, { request_digest, output, original: slot.input });
    const result = { proof, output, request: { key: `drama_${request_digest}`, kind: "direct" as const, request_digest, receipt: proof },
     requested_native_duration_seconds: 6 };
    supplemental.set(slot.shot_index, result);
    return result;
   },
   verify: async (slot, proof) => {
    reads++;
    const original = supplemental.get(slot.shot_index);
    if (!original || original.proof.digest !== proof.digest) throw Error("original supplemental result unavailable");
    return original;
   },
  };
  const baseOptions: NativeDramaVideoOptions = { ...options, snapshots, plans: { read: async () => plan },
   audio: new DialogueDrivingAudioProcessor({ resolveRuntime: async () => h.runtime, utilityRoot: h.root }),
   runtime: h.runtime, utilityRoot: h.root,
   standardTaskServices: { create: () => ({ services: { assets: { generateVideo: async (request: unknown) => {
    originalCalls++;
    if (originalCalls > 1) throw Error("original suffix was submitted");
    originalRequest = request;
    return originalOutput;
   } } } } as never) },
   authenticateGeneration: async ({ request, artifact }) => {
    expect(request).toEqual(originalRequest);
    expect(artifact).toEqual(originalOutput.artifact);
    return { kind: "provider-result", call_id: `provider_${productionDigest({ task_id: request.task_id,
     capability: "video", correlation_id: request.correlation_id }).slice(0, 48)}`, result_ref: originalResult,
     request: JSON.parse(JSON.stringify(request)), request_digest: productionDigest(request), provider_snapshot_digest: admission.provider_snapshot!.digest };
   },
  };
  const host = new NativeDramaVideoHost({ ...baseOptions, supplement });
  const runtime = { emitProgress: async () => {}, externalTaskRef: () => undefined, registerExternalTaskRef: async () => {} } as never;
  const result = await host.produce(admission, prepared.reference, signal, runtime);
  expect(result.receipts.map(row => row.range.duration_frames)).toEqual([90, 126, 90]);
  expect(result.receipts.map(row => row.route)).toEqual(["voiceover", "voiceover", "voiceover"]);
  expect(result.receipts[0]!.output).toEqual(originalOutput.artifact);
  expect(result.receipts.map(row => row.supplement)).toEqual([undefined, supplemental.get(1)!.proof, supplemental.get(2)!.proof]);
  expect(result.receipts.every(row => row.snapshot.digest === prepared.reference.digest && row.driving.kind === "none" && row.provider_audio === "discard")).toBe(true);
  originalRetained = true;
  expect(await host.produce(admission, prepared.reference, signal, runtime)).toEqual(result);
  const before = reads;
  expect(await host.verify(admission, prepared.reference, result.reference, signal)).toEqual(result);
  expect(reads - before).toBe(2);
  const finalSources = new NativeDramaFinalSources({ ...options, snapshots, videos: host, plans: { read: async () => plan } });
  const final = await finalSources.prepare(admission, prepared.reference, result.reference, signal);
  expect(final.document.audio_tracks).toEqual(document.audio_tracks);
  expect(final.inventory.filter(row => row.artifact.kind === "video").map(row => row.generation_receipt))
   .toEqual(result.receipts.map(row => row.requests[0]!.receipt));
  expect([originalCalls, alternateCalls]).toEqual([1, 2]);
  await expect(new NativeDramaVideoHost(baseOptions).verify(admission, prepared.reference, result.reference, signal)).rejects.toThrow("drama_video_supplement_authority_required");
  const known = supplemental.get(1)!;
  supplemental.set(1, { ...known, requested_native_duration_seconds: 7 });
  await expect(host.verify(admission, prepared.reference, result.reference, signal)).rejects.toThrow("drama_video_supplement_result_changed");
  supplemental.delete(1);
  await expect(host.verify(admission, prepared.reference, result.reference, signal)).rejects.toThrow("original supplemental result unavailable");
  expect([originalCalls, alternateCalls]).toEqual([1, 2]);
 } finally {
  await rm(h.root, { recursive: true, force: true });
 }
}, 90_000);
