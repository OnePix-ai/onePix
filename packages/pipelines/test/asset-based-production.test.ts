import { describe, expect, it } from "vitest";
import { assetBasedAuthoredWork } from "../src/asset-based/authored-work.js";
import { parseAssetBasedProducedContext } from "../src/asset-based/steps/state.js";

import { createAssetBasedInput, type Clock } from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  storyboardSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";

import {
  assetBasedContextSchema,
  produceAssetBasedAssets,
  type AssetBasedProductionServices,
} from "../src/index.js";

const taskId = "task_asset_production";
const clock: Clock = { now: () => new Date("2026-08-03T10:11:12.000Z") };
const signal = new AbortController().signal;
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.asset-default",
  version: "1.0.0",
});
const ANALYSIS_SELECTION = {
  model_id: "qwen-vl-max",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
} as const;
const TEXT_SELECTION = {
  model_id: "qwen-max",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "dashscope",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "fixture",
} as const;

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
  });
}

function artifact(
  id: string,
  kind: "audio" | "image" | "video",
  digestChar: string,
) {
  return artifactRefSchema.parse({
    digest: digestChar.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function audioProbe(duration: number): NormalizedProbe {
  return {
    format: { duration, format_name: "mp3" },
    streams: [{
      channels: 1,
      codec_name: "mp3",
      codec_type: "audio",
      sample_rate: 48_000,
    }],
  };
}

function videoProbe(duration: number): NormalizedProbe {
  return {
    format: { duration, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    streams: [
      { channels: 1, codec_name: "aac", codec_type: "audio", sample_rate: 48_000 },
      {
        codec_name: "h264",
        codec_type: "video",
        height: 360,
        pixel_format: "yuv420p",
        r_frame_rate: "30/1",
        width: 640,
      },
    ],
  };
}

function initializedContext() {
  const input = createAssetBasedInput({
    analysis_selection: ANALYSIS_SELECTION,
    animation: {
      mode: "provider",
      parameters: {
        motion_strength: 0.5,
        use_narration_audio_as_driving_audio: true,
      },
      selection: {
        model_id: "wan-i2v",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "dashscope",
      },
    },
    assets: [
      { display_name: "cover.png", kind: "image", resource: resource(1) },
      { display_name: "alternate.png", kind: "image", resource: resource(2) },
    ],
    intent: "Introduce the collection",
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    title: "Collection",
  }, {
    defaultTemplate: template,
  });
  const scenes = [
    {
      asset: input.assets[0]!,
      duration_seconds: 5,
      narrations: ["First.", "Second."],
      scene_number: 1,
    },
    {
      asset: input.assets[0]!,
      duration_seconds: 5,
      narrations: ["Third."],
      scene_number: 2,
    },
  ];
  return assetBasedContextSchema.parse({
    analyzed_assets: [
      { ...input.assets[0], description: "A bright cover" },
      { ...input.assets[1], description: "A second cover" },
    ],
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    progress: { completed_work: 6, total_work: 9 },
    provider_snapshot: null,
    scenes,
    schema_version: 1,
    script: scenes.map((scene) => ({
      asset_reference: scene.asset.resource.id,
      duration_seconds: scene.duration_seconds,
      narrations: scene.narrations,
      scene_number: scene.scene_number,
    })),
    storyboard: storyboardSchema.parse({
      completed_at: null,
      config: {
        api_video_params: input.animation.mode === "provider" ? input.animation.parameters : null,
        frame_template: "onepix.1080x1920.asset-default",
        media_height: 1920,
        media_width: 1080,
        media_workflow: null,
        n_storyboard: 2,
        ref_audio: null,
        task_id: taskId,
        template_params: null,
        tts_inference_mode: "local",
        tts_speed: 1.2,
        tts_workflow: null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      created_at: clock.now().toISOString(),
      frames: scenes.map((scene, index) => ({
        index,
        media_type: "image",
        narration: scene.narrations.join(" "),
      })),
      title: "Collection",
    }),
    tail_frame: null,
    task_id: taskId,
    template: {
      bundle: template,
      canvas: { height: 1920, width: 1080 },
      compatible_resource_fields: [],
      default_parameters: { brand: "onePix" },
      frame_template: "onepix.1080x1920.asset-default",
    },
    title: "Collection",
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  });
}

function productionFixture(options: { readonly abortSpeech?: boolean; readonly foreignSpeech?: boolean } = {}) {
  const calls = {
    animate: [] as unknown[],
    compose: [] as unknown[],
    concatAudio: [] as unknown[],
    materialize: [] as unknown[],
    speech: [] as unknown[],
    tail: [] as unknown[],
  };
  let speechIndex = 0;
  let publishIndex = 0;
  const services: AssetBasedProductionServices = {
    assets: {
      async animate(request) {
        calls.animate.push(request);
        const published = {
          artifact: artifact(request.output.id, "video", (++publishIndex).toString(16)),
          path: `media/${request.output.id}.mp4` as const,
          probe: videoProbe(request.duration_seconds),
          size: 100,
        };
        return published;
      },
      async composeScene(request) {
        calls.compose.push(request);
        return {
          artifact: artifact(request.output.id, "video", (++publishIndex).toString(16)),
          path: `media/${request.output.id}.mp4` as const,
          probe: videoProbe(request.duration_ms / 1_000),
          size: 120,
        };
      },
      async extractTailFrame(request) {
        calls.tail.push(request);
        return {
          artifact: artifact(request.output.id, "image", (++publishIndex).toString(16)),
          path: `media/${request.output.id}.png` as const,
          size: 80,
        };
      },
      async materializeVisual(request) {
        calls.materialize.push(request);
        return {
          artifact: artifact(request.output.id, request.output.kind, (++publishIndex).toString(16)),
          path: `media/${request.output.id}.png` as const,
          probe: null,
          size: 90,
        };
      },
      async synthesizeSpeech(request, requestSignal) {
        calls.speech.push(request);
        if (options.abortSpeech) {
          (requestSignal as AbortSignal & { throwIfAborted?: () => void }).throwIfAborted?.();
          throw new DOMException("cancelled", "AbortError");
        }
        speechIndex += 1;
        const owner = options.foreignSpeech ? "task_foreign" : taskId;
        const speechArtifact = artifactRefSchema.parse({
          digest: speechIndex.toString(16).repeat(64),
          id: `art_${speechIndex.toString(36).padStart(26, "0")}`,
          kind: "audio",
          schema_version: 1,
          task_id: owner,
        });
        return {
          artifact: speechArtifact,
          path: `speech/${speechArtifact.id}.mp3` as const,
          probe: audioProbe([0.4, 0.6, 0.8][speechIndex - 1]!),
          size: 40,
        };
      },
    },
    media: {
      async concatAudio(job) {
        calls.concatAudio.push(job);
        return {
          artifact: artifact(job.output.id, "audio", "c"),
          path: `media/${job.output.id}.mp3` as const,
          probe: audioProbe(1),
          size: 70,
        };
      },
    },
  };
  return { calls, services };
}

describe("AssetBased production", () => {
  it("produces original local material on the authored clock without narration or baked scene segments", async () => {
    const fixture = productionFixture();
    const original = initializedContext();
    const context = assetBasedContextSchema.parse({ ...original, input: { ...original.input, speech: null, animation: { mode: "none" }, authoring: {
      schema_version: 1, narration: false, visual_kind: "image",
      output: { schema_version: 1, width: 640, height: 360, fps: { numerator: 30, denominator: 1 }, duration_frames: 90, duration_tolerance_frames: 0 },
      shots: [{ id: "first", visual_kind: "image", duration_frames: 30 }, { id: "second", visual_kind: "image", duration_frames: 60 }],
    } } });
    let materializations = 0;
    const produced = await produceAssetBasedAssets(context, { ...fixture.services, assets: { ...fixture.services.assets, materializeVisual: async () => { throw Error("unadmitted_legacy_materialization"); } }, composition: { compose: async () => { throw Error("not_this_stage"); }, materialize: async request => {
      materializations++;
      if (request.source.kind !== "task-resource") throw Error("wrong_source_kind");
      return { artifact: artifact(`art_${String(materializations).padStart(26, "0")}`, "image", String(materializations)), path: `media/source${materializations}.png`, size: 90, probe: null, source_receipt: request.source.ref };
    } } }, signal);
    expect(fixture.calls.speech).toEqual([]);
    expect(fixture.calls.compose).toEqual([]);
    expect(materializations).toBe(2);
    expect(produced.inventory.filter(item => item.operation === "materialized").every(item => item.source_receipt)).toBe(true);
    expect(produced.storyboard?.frames.map(frame => [frame.duration, frame.audio_path, frame.video_segment_path])).toEqual([[1, null, null], [2, null, null]]);
    const work = assetBasedAuthoredWork(produced);
    expect(work.shots.map(shot => [shot.id, shot.duration_frames])).toEqual([["first", 30], ["second", 60]]);
    expect(work.brief.output).toEqual(context.input.authoring?.output);
    expect(work.audio_tracks).toEqual([]);
    expect(parseAssetBasedProducedContext(produced, { taskId })).toEqual(produced);
  });
  it("materializes independent music in the asset producer without narration", async () => {
    const fixture = productionFixture(), original = initializedContext();
    const music = original.input.assets[0]!.resource;
    const context = assetBasedContextSchema.parse({ ...original, input: { ...original.input, speech: null, animation: { mode: "none" }, bgm: { mode: "loop", music, volume: 0.3 }, authoring: { schema_version: 1, narration: false, visual_kind: "image" } } });
    let index = 0;
    const produced = await produceAssetBasedAssets(context, { ...fixture.services, composition: { compose: async () => { throw Error("not_this_stage"); }, materialize: async request => {
      index++;
      if (request.source.kind !== "task-resource") throw Error("wrong_source");
      return { artifact: artifact(`art_${String(index).padStart(26, "0")}`, request.kind, String(index)), path: `assets/source${index}.${request.kind === "audio" ? "wav" : "png"}`, size: 99, probe: request.kind === "audio" ? audioProbe(2) : null, source_receipt: request.source.ref };
    } } }, signal);
    const work = assetBasedAuthoredWork(produced);
    expect(fixture.calls.speech).toEqual([]); expect(index).toBe(3);
    expect(work.audio_tracks).toEqual([expect.objectContaining({ id: "music", role: "music", locked: true })]);
    expect(work.audio_tracks[0]!.clips.every(clip => clip.gain === 0.3 && clip.source_in_frame === 0)).toBe(true);
    expect(parseAssetBasedProducedContext(produced, { taskId })).toEqual(produced);
  });
  it("produces ordered narration, animation, independent source tracks, and tail continuity", async () => {
    const fixture = productionFixture();
    const context = await produceAssetBasedAssets(
      assetBasedContextSchema.parse({ ...initializedContext(), input: { ...initializedContext().input, authoring: { schema_version: 1, narration: true, visual_kind: "video", output: { schema_version: 1, width: 640, height: 360, fps: { numerator: 30, denominator: 1 }, duration_frames: 270, duration_tolerance_frames: 0 }, shots: [{ id: "shot_0", visual_kind: "video", duration_frames: 150 }, { id: "shot_1", visual_kind: "video", duration_frames: 120 }] } } }),
      { ...fixture.services, composition: { compose: async () => { throw Error("not_this_stage"); }, materialize: async request => {
        if (request.source.kind !== "task-resource") throw Error("unexpected_source");
        const output = await fixture.services.assets.materializeVisual({ task_id: taskId, frame_index: fixture.calls.materialize.length, resource: request.source.ref, kind: request.kind as "image", output: { id: `art_${String(fixture.calls.materialize.length).padStart(24,"0")}ma`, kind: "image", task_id: taskId, schema_version: 1 } }, signal);
        return { ...output, probe: null, source_receipt: request.source.ref };
      } } },
      signal,
    );

    expect(fixture.calls.speech).toHaveLength(3);
    expect(fixture.calls.speech[0]).toMatchObject({
      format: "wav",
      selection: SPEECH_SELECTION,
      workflow_key: "frame.0.speech.0",
    });
    expect(fixture.calls.concatAudio).toHaveLength(1);
    expect(fixture.calls.materialize).toHaveLength(2);
    expect(fixture.calls.animate).toHaveLength(2);
    expect(fixture.calls.compose).toEqual([]);
    expect(fixture.calls.tail).toHaveLength(2);
    expect(fixture.calls.animate[0]).toMatchObject({
      driving_audio: { kind: "audio" },
      duration_seconds: 5,
      parameters: { motion_strength: 0.5 },
      reference: { kind: "image" },
    });
    expect(fixture.calls.animate[1]).toMatchObject({
      reference: { id: "art_000000000000000000000000tl", kind: "image" },
    });
    expect(context.storyboard?.frames).toMatchObject([
      {
        audio_path: "media/art_000000000000000000000000ac.mp3",
        duration: 5,
        media_type: "video",
        video_path: "media/art_000000000000000000000000av.mp4",
        video_segment_path: null,
      },
      {
        audio_path: "speech/art_00000000000000000000000003.mp3",
        duration: 4,
        media_type: "video",
        video_path: "media/art_000000000000000000000001av.mp4",
        video_segment_path: null,
      },
    ]);
    expect(context.storyboard?.total_duration).toBeCloseTo(9);
    expect(context.tail_frame?.id).toBe("art_000000000000000000000001tl");
    expect(context.progress).toEqual({ completed_work: 7, total_work: 9 });
    expect(context.inventory.map((item) => item.operation)).toEqual([
      "speech", "speech", "speech_concat", "materialized", "animated", "tail",
      "speech", "materialized", "animated", "tail",
    ]);
    const work = assetBasedAuthoredWork(context);
    const secondVideo = work.artifacts.find(item => typeof item.content === "object" && "id" in item.content && item.content.id === "art_000000000000000000000001av")!;
    const tailDependency = secondVideo.dependencies.map(ref => work.artifacts.find(item => item.id === ref.id && item.revision === ref.revision)).find(item => item && typeof item.content === "object" && "id" in item.content && item.content.id === "art_000000000000000000000000tl")!;
    expect(tailDependency.dependencies).toHaveLength(1);
    expect(work.artifacts.find(item => item.id === tailDependency.dependencies[0]!.id)?.content).toMatchObject({ id: "art_000000000000000000000000av" });
    for (const operation of ["animated", "tail", "speech_concat"]) {
      const changed = structuredClone(context);
      changed.inventory.find(item => item.operation === operation)!.generation_inputs = [];
      expect(() => parseAssetBasedProducedContext(changed, { taskId })).toThrow();
    }
    expect(Object.isFrozen(context)).toBe(true);
  });

  it("propagates cancellation and rejects cross-task published artifacts", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(produceAssetBasedAssets(
      initializedContext(),
      productionFixture().services,
      controller.signal,
    )).rejects.toEqual({
      code: "TASK_CANCELLED",
      message: "Pipeline execution cancelled",
      retryable: false,
    });

    await expect(produceAssetBasedAssets(
      initializedContext(),
      productionFixture({ foreignSpeech: true }).services,
      signal,
    )).rejects.toEqual({
      code: "WORKFLOW_FAILED",
      message: "AssetBased production failed",
      retryable: false,
    });
  });
});

it("keeps the first local image still and animates only the selected second image with exact driving dependencies",async()=>{
 const original=initializedContext(),fixture=productionFixture();
 const context=assetBasedContextSchema.parse({...original,scenes:original.scenes.map((scene,index)=>index===1?{...scene,asset:original.input.assets[1]}:scene),script:original.script.map((scene,index)=>index===1?{...scene,asset_reference:resource(2).id}:scene),input:{...original.input,authoring:{schema_version:1,narration:true,visual_kind:"image",output:{schema_version:1,width:640,height:360,fps:{numerator:30,denominator:1},duration_frames:270,duration_tolerance_frames:0},shots:[{id:"still",visual_kind:"image",source:resource(1),duration_frames:150},{id:"motion",visual_kind:"video",source:resource(2),duration_frames:120,animation:{mode:"provider",selection:{...SPEECH_SELECTION,model_id:"exact-motion"},parameters:{use_narration_audio_as_driving_audio:true},reference:"source"}}]}}});
 let n=0;
 const produced=await produceAssetBasedAssets(context,{...fixture.services,composition:{compose:async()=>{throw Error("not_final");},materialize:async request=>{
  if(request.source.kind!=="task-resource")throw Error("unexpected_source");
  const frame=n++;const output=await fixture.services.assets.materializeVisual({task_id:taskId,frame_index:frame,resource:request.source.ref,kind:"image",output:{schema_version:1,task_id:taskId,kind:"image",id:`art_${String(frame).padStart(24,"0")}ma`}},signal);
  return {...output,probe:null,source_receipt:request.source.ref};
 }}},signal);
 expect(fixture.calls.animate).toHaveLength(1);expect(fixture.calls.tail).toHaveLength(1);
 const material=produced.inventory.find(item=>item.frame_index===1&&item.operation==="materialized")!;
 const speech=produced.inventory.find(item=>item.frame_index===1&&item.operation==="speech")!;
 expect(fixture.calls.animate[0]).toMatchObject({reference:material.artifact,driving_audio:speech.artifact,selection:{model_id:"exact-motion"}});
 const work=assetBasedAuthoredWork(produced),visual=work.artifacts.find(item=>item.id===work.shots[1]!.selected_visual!.id)!;
 expect(work.shots.map(shot=>shot.visual_motion?.kind)).toEqual(["still","native_video"]);
 expect(visual.dependencies.map(ref=>work.artifacts.find(item=>item.id===ref.id&&item.revision===ref.revision)?.content)).toEqual([material.artifact,speech.artifact]);
});

it.each(["supported","locked-unsupported","optional-unsupported","explicit-narration","locked-audio","explicit-silence"])("uses retained asset narration voice before any production effect: %s",async mode=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js"),{buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets}=await import("@onepix/application"),{createHash}=await import("node:crypto");
 const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),document=creationFixture(),base=initializedContext();
 document.brief.title=base.title!;document.brief.objective=base.input.intent;document.shots=document.shots.slice(0,2);document.timeline.clips=document.timeline.clips.slice(0,2);document.brief.output.duration_frames=300;
 document.shots.forEach((shot,index)=>{shot.id=`shot_${index}`;shot.duration_frames=150;shot.continuity={visuals:[],voice_pin_id:"narrator"};});document.timeline.clips.forEach((clip,index)=>{clip.shot_id=`shot_${index}`;clip.start_frame=index*150;clip.duration_frames=150;});
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[{id:"narrator",selection:SPEECH_SELECTION,voice_id:"pinned_voice",speed:0.85,locked:mode!=="optional-unsupported"}]};
 if(mode==="locked-audio"){document.artifacts.push({id:"locked_audio",revision:0,kind:"audio",digest:"d".repeat(64),dependencies:[],content:artifact(`art_${"d".repeat(26)}`,"audio","d")});document.audio_tracks.push({id:"narration_original",role:"narration",locked:true,clips:[{id:"locked_clip",artifact:{id:"locked_audio",revision:0},start_frame:0,duration_frames:150,source_in_frame:0,gain:1}]});}
 const prepared=structuredClone(document);if(mode==="explicit-narration"||mode==="explicit-silence"){document.revision++;document.shots[0]!.narration={schema_version:1,parts:mode==="explicit-silence"?[]:["Updated first.","Updated second."]};}
 const policy=defaultProductionPhasePolicy(),request_digest=hash("request"),canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"asset-based" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:true,shots:document.shots.map((shot,index)=>({id:shot.id,text:base.scenes[index]!.narrations.join(" "),narration:{schema_version:1 as const,parts:base.scenes[index]!.narrations},duration_frames:150}))};
 const plan=buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:hash("allowance"),feedback_event_ids:mode==="explicit-narration"||mode==="explicit-silence"?["actual_user_narration"]:[]},hash);
 const rawContext=assetBasedContextSchema.parse({...base,input:{...base.input,animation:{mode:"none"},authoring:{schema_version:1,narration:true,visual_kind:"image",output:document.brief.output,shots:document.shots.map(shot=>({id:shot.id,visual_kind:"image",duration_frames:150}))}},production_plan:plan,production_preparation:{schema_version:1,phase_id:"phase",request_digest,status:"unavailable",reason:"fixture",draft:prepared,draft_ref:resource(1),assessment_ref:resource(1)}}),context=(await import("../src/production-plan.js")).applyProductionPlan("asset-based",rawContext,plan),fixture=productionFixture();
 const services={...fixture.services,capabilities:{resolve:async()=>({adapter:{id:"fixture",version:"1.0.0"},execution:"direct",media_kind:"audio",registry_identity:null,runninghub_eligible:false,selection:SPEECH_SELECTION,supports_cancel:false,speech_configuration:{voice_ids:mode!=="locked-unsupported"&&mode!=="optional-unsupported"?["pinned_voice"]:["other"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}})},composition:{compose:async()=>{throw Error("not_this_stage");},materialize:async()=>({artifact:artifact(`art_${"a".repeat(26)}`,"image","a"),path:"media/source.png",size:90,probe:null,source_receipt:resource(1)})}};
 if(mode==="locked-unsupported"){await expect(produceAssetBasedAssets(context,services as AssetBasedProductionServices,signal)).rejects.toThrow();expect(fixture.calls.speech).toEqual([]);expect(fixture.calls.concatAudio).toEqual([]);}
 else{const result=await produceAssetBasedAssets(context,services as AssetBasedProductionServices,signal);
 expect(fixture.calls.speech.map(call=>(call as {text:string}).text)).toEqual(mode==="locked-audio"||mode==="explicit-silence"?["Third."]:mode==="explicit-narration"?["Updated first.","Updated second.","Third."]:["First.","Second.","Third."]);
 expect(fixture.calls.concatAudio).toHaveLength(mode==="locked-audio"||mode==="explicit-silence"?0:1);
 expect(fixture.calls.speech[0]).toMatchObject({selection:SPEECH_SELECTION,voice:mode!=="optional-unsupported"?"pinned_voice":context.input.speech!.voice_id,speed:mode!=="optional-unsupported"?0.85:context.input.speech!.speed});expect(result.continuity_results).toContainEqual(expect.objectContaining({shot_id:mode==="locked-audio"||mode==="explicit-silence"?"shot_1":"shot_0",pin_id:"narrator",status:mode!=="optional-unsupported"?"applied":"unsupported"}));}
});

it("retains genuine speech provenance through the Asset producer checkpoint",async()=>{
 const fixture=productionFixture(),base=initializedContext(),original=fixture.services.assets.synthesizeSpeech;
 const proof={kind:"provider-observation" as const,id:"observed_original_speech",terminal_digest:"a".repeat(64)};
 const concatCalls:unknown[]=[];
 const services={...fixture.services,media:{...fixture.services.media,concatAudio:async(job:Parameters<typeof fixture.services.media.concatAudio>[0],sig:AbortSignal,production?:unknown)=>{concatCalls.push(production);return fixture.services.media.concatAudio(job,sig);}},composition:{compose:async()=>{throw Error("not_this_stage");},materialize:async()=>({artifact:artifact(`art_${"a".repeat(26)}`,"image","a"),path:"media/source.png",size:90,probe:null,source_receipt:resource(1)})},assets:{...fixture.services.assets,synthesizeSpeech:async(...args:Parameters<typeof original>)=>({...await original(...args),generation_proof:proof})}};
 const result=await produceAssetBasedAssets({...base,input:{...base.input,animation:{mode:"none"}}},services,signal);
 expect(result.inventory.filter(item=>item.operation==="speech").map(item=>item.generation_proof)).toEqual([proof,proof,proof]);
 expect(concatCalls).toEqual([{frame_index:0,inputs:result.inventory.filter(item=>item.operation==="speech"&&item.frame_index===0).map(item=>({artifact:item.artifact,proof}))}]);
});

it("uses the visual prompt and preserves genuine provider video identity through animation and tail inputs",async()=>{
 const fixture=productionFixture(),base=initializedContext(),animation=fixture.services.assets.animate;
 const services={...fixture.services,composition:{compose:async()=>{throw Error("not_this_stage");},materialize:async()=>({artifact:artifact(`art_${"a".repeat(26)}`,"image","a"),path:"media/source.png",size:90,probe:null,source_receipt:resource(1)})},assets:{...fixture.services.assets,animate:async(...args:Parameters<typeof animation>)=>{const actual=await animation(...args),id=`art_${String(args[0].frame_index+1).padStart(24,"0")}pv`;return {...actual,artifact:{...actual.artifact,id},path:`media/${id}.mp4` as const};}}};
 const context=assetBasedContextSchema.parse({...base,storyboard:{...base.storyboard,frames:base.storyboard!.frames.map(frame=>({...frame,image_prompt:"Original visual scene"}))}});
 const result=await produceAssetBasedAssets(context,services,signal);
 expect(fixture.calls.animate[0]).toMatchObject({prompt:"Original visual scene",reference_source_receipt:resource(1)});
 expect(result.inventory.find(item=>item.operation==="animated")?.artifact.id).toBe("art_000000000000000000000001pv");
 expect(fixture.calls.tail[0]).toMatchObject({video:{id:"art_000000000000000000000001pv"}});
});

it("admits whole Asset narration only for the original automatic clock and preserves explicit or feedback timing", async () => {
  const { buildProductionPlan, canonicalCreationValue, DefaultProductionPhaseService, defaultProductionPhasePolicy, productionPhaseTargets } = await import("@onepix/application");
  const { pipelineProductionDraft } = await import("../src/production-phase.js");
  const { createHash } = await import("node:crypto");
  const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  const original = structuredClone(initializedContext());
  original.input.animation = { mode: "none" };
  original.input.target_duration_seconds = 15;
  original.input.assets[1]!.kind = "video";
  original.analyzed_assets[1]!.kind = "video";
  original.scenes[1]!.asset = original.input.assets[1]!;
  original.script[1]!.asset_reference = original.input.assets[1]!.resource.id;
  original.storyboard!.frames[1]!.media_type = "video";
  const context = assetBasedContextSchema.parse({ ...original, inventory: [
    { artifact: artifact(`art_${"a".repeat(26)}`, "image", "a"), frame_index: 0, operation: "materialized", path: "media/still.png", size_bytes: 90 },
    { artifact: artifact(`art_${"b".repeat(26)}`, "video", "b"), frame_index: 1, operation: "materialized", path: "media/native.mp4", size_bytes: 100, probe: videoProbe(1) },
    ...[0, 1].map(index => ({ artifact: artifact(`art_${String(index + 1).repeat(26)}`, "audio", String(index + 1)), frame_index: index, operation: "speech", path: `speech/${index}.wav`, size_bytes: 100, probe: audioProbe(1.75) })),
  ] });
  const canonical = pipelineProductionDraft("asset-based", context);
  const draft = assetBasedAuthoredWork(context);
  draft.audio_tracks = [];
  draft.shots.forEach((shot, index) => { shot.duration_frames = index ? 30 : 420; });
  draft.timeline.clips.forEach((clip, index) => { clip.start_frame = index ? 420 : 0; clip.duration_frames = index ? 30 : 420; });
  const request_digest = hash("original automatic clock"), policy = defaultProductionPhasePolicy();
  const prepared = await new DefaultProductionPhaseService({ prepare: async () => ({ schema_version: 1, phase_id: "automatic_phase", request_digest, status: "ready", draft, draft_ref: resource(1), assessment_ref: resource(1), receipt_ref: resource(1), proxy: artifact(`art_${"c".repeat(26)}`, "video", "c"), owner_id: "automatic_owner", missing_audio: "Narration is generated after preparation", clock_evidence: { schema_version: 1, sources: [{ shot_id: "shot_1", timing: { schema_version: 1, stream_index: 0, duration_ticks: "30", time_base: { numerator: 1, denominator: 30 } } }] } }), reconcile: async () => undefined }).prepare(canonical, signal);
  const seal = (current: typeof draft, feedback_event_ids: string[]) => buildProductionPlan({ phase_id: prepared.phase_id, request_digest, checkpoint_digest: hash("checkpoint"), canonical, prepared: draft, current, policy, target_seal: { schema_version: 1, selector: policy.automatic_repair.target_selector, request_digest, policy_digest: hash(policy), draft_digest: hash(draft), targets: productionPhaseTargets(draft) }, parent_allowance_digest: hash("allowance"), feedback_event_ids }, hash);
  const input = assetBasedContextSchema.parse({ ...context, production_preparation: prepared, production_plan: seal(draft, []) });
  expect(assetBasedAuthoredWork(input).audio_tracks[0]!.clips[1]).toMatchObject({ start_frame: 397, duration_frames: 53, source_in_frame: 0 });
  for (const mode of ["missing-evidence", "explicit-output", "explicit-shots", "feedback-clock", "feedback-trim"]) {
    const changed = structuredClone(input);
    if (mode === "missing-evidence") Reflect.deleteProperty(changed.production_preparation!, "clock_evidence");
    if (mode === "explicit-output") changed.input.authoring = { schema_version: 1, narration: true, visual_kind: "image", output: draft.brief.output };
    if (mode === "explicit-shots") changed.input.authoring = { schema_version: 1, narration: true, visual_kind: "image", shots: draft.shots.map((shot, index) => ({ id: shot.id, visual_kind: index ? "video" : "image", duration_frames: shot.duration_frames })) };
    if (mode.startsWith("feedback")) {
      const current = structuredClone(draft); current.revision++;
      if (mode === "feedback-clock") {
        current.shots[0]!.duration_frames++; current.shots[1]!.duration_frames--;
        current.timeline.clips[0]!.duration_frames++; current.timeline.clips[1]!.start_frame++; current.timeline.clips[1]!.duration_frames--;
      } else current.timeline.clips[1]!.source_in_frame = 1;
      changed.production_plan = seal(current, ["original_user_feedback"]);
    }
    expect(() => assetBasedAuthoredWork(assetBasedContextSchema.parse(changed)), mode).toThrow("Narration exceeds authored output");
  }
});

it("submits pinned art guidance during animation while retaining the original first-frame and driving audio",async()=>{
 const {buildResolvedStylePlan}=await import("@onepix/application");
 const {stylePlanInputFixture,stylePlanDigest}=await import("../../application/test/style-plan-fixture.js");
 const fixture=productionFixture(),base=initializedContext(),input=stylePlanInputFixture();
 const style=buildResolvedStylePlan({...input,task_id:taskId,shots:[{id:"shot_0",kind:"video",existing:false,locked:false},{id:"shot_1",kind:"video",existing:false,locked:false}]},stylePlanDigest);
 const context=assetBasedContextSchema.parse({...base,resolved_style_plan:style});
 await produceAssetBasedAssets(context,{...fixture.services,composition:{compose:async()=>{throw Error("unused");},materialize:async()=>({artifact:artifact(`art_${"a".repeat(26)}`,"image","a"),path:"media/source.png",size:90,probe:null,source_receipt:resource(1)})}},signal);
 expect(fixture.calls.animate[0]).toMatchObject({prompt:expect.stringContaining("watercolor"),driving_audio:expect.any(Object),reference:expect.any(Object)});
 expect(fixture.calls.animate[1]).toMatchObject({prompt:expect.stringContaining("soft side light")});
});
