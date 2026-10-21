import { describe, expect, it, vi } from "vitest";
import { createStandardInput, type PipelineStepRuntime } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";
import { createStandardDefinition, finalize, pipelineCheckpointSchema, PipelineRunner, postProduction, standardContextSchema, standardOutputSchema, type StandardContextV1, type StandardServices } from "../src/index.js";
const TASK_ID="task_standard",COMPLETED_AT="2026-07-26T10:11:12.000Z",CREATED_AT="2026-07-26T09:10:11.000Z";
const PROVIDER_TRACE={provider_snapshot_id:`provider_snapshot_${"b".repeat(64)}` as const,provider_snapshot_sha256:"b".repeat(64)};
const finalizedStateFailure={code:"WORKFLOW_FAILED",message:"Standard finalized state is invalid",retryable:false};
const template=templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)});
const ref=(id:number)=>resourceRefSchema.parse({schema_version:1,task_id:TASK_ID,id:`res_${String(id).padStart(26,"0")}`,digest:"b".repeat(64)});
const artifact=(id:number,kind:"audio"|"image"|"video")=>artifactRefSchema.parse({schema_version:1,task_id:TASK_ID,id:`art_${String(id).padStart(26,"0")}`,digest:id.toString(16).padStart(64,"0"),kind});
function canonicalProbe(duration:number,channels=2):NormalizedProbe{return{format:{duration,format_name:"mov,mp4,m4a,3gp,3g2,mj2"},streams:[{codec_type:"audio",codec_name:"aac",sample_rate:48000,channels},{codec_type:"video",codec_name:"h264",pixel_format:"yuv420p",r_frame_rate:"30/1",width:1080,height:1920}]};}
function producedContext(options:{mode?:"none"|"loop"|"truncate";frameCount?:number;fps?:number}={}):StandardContextV1{
 const frameCount=options.frameCount??2,mode=options.mode??"loop",fps=options.fps??30,duration=frameCount*(frameCount+1)/2;
 const selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"speech"};
 const input=createStandardInput({schema_version:2,mode:"fixed",title:"Task 7",text:Array.from({length:frameCount},(_,i)=>`Narration ${i}`).join("\n"),split_mode:"line",text_selection:selection,visual:{mode:"none"},speech:{mode:"direct",selection},bgm:{mode,music:mode==="none"?null:ref(1),volume:0.375},authoring:{schema_version:1,narration:true,visual_kind:"graphic",output:{schema_version:1,width:1080,height:1920,fps:{numerator:fps,denominator:1},duration_frames:duration*fps,duration_tolerance_frames:0},shots:Array.from({length:frameCount},(_,i)=>({id:`shot_${i}`,visual_kind:"graphic",duration_frames:(i+1)*fps}))}},{defaultTemplate:template});
 const frames=Array.from({length:frameCount},(_,i)=>({index:i,narration:`Narration ${i}`,created_at:CREATED_AT,duration:i+1,audio_path:`frames/${i}/speech.wav`,composed_image_path:`frames/${i}/composed.png`,image_path:null,image_prompt:null,media_type:null,video_path:null,video_segment_path:null}));
 const inventory=frames.flatMap(frame=>[{artifact:artifact(10+frame.index,"audio"),frame_index:frame.index,operation:"speech",path:frame.audio_path,size_bytes:100,probe:canonicalProbe(frame.duration)},{artifact:artifact(30+frame.index,"image"),frame_index:frame.index,operation:"composed",path:frame.composed_image_path,size_bytes:200}]);
 const count=frameCount*2+Number(mode!=="none");
 return standardContextSchema.parse({schema_version:1,task_id:TASK_ID,input,template:{bundle:template,canvas:{width:1080,height:1920},category:"static",compatible_resource_fields:[],default_parameters:{},frame_template:"fixture.frame",media_workflow:null,visual_prompt_prefix:""},template_category:"static",title:"Task 7",narrations:frames.map(frame=>frame.narration),visual_prompts:frames.map(()=>null),provider_snapshot:PROVIDER_TRACE,workspace_path:`workspaces/${TASK_ID}`,warnings:[],final_probe:null,final_video:null,progress:{completed_work:count,total_work:count},inventory:[...inventory,...(mode==="none"?[]:[{artifact:artifact(80,"audio"),operation:"music",frame_index:null,path:"audio/music.wav",size_bytes:100,source_receipt:ref(2),probe:canonicalProbe(0.5)}])],storyboard:{title:"Task 7",frames,total_duration:duration,config:{api_video_params:{},frame_template:"fixture.frame",max_image_prompt_words:60,min_image_prompt_words:30,max_narration_words:0,min_narration_words:0,media_height:1920,media_width:1080,media_workflow:null,n_storyboard:frameCount,ref_audio:null,task_id:TASK_ID,template_params:null,tts_inference_mode:"direct",tts_speed:1.2,tts_workflow:null,video_fps:fps,voice_id:"zh-CN-YunjianNeural"}}});
}
function createHarness(context:StandardContextV1,options:{finalProbe?:NormalizedProbe}={}){
 const progress:number[]=[],compositions:unknown[]=[];const unused=async():Promise<never>=>{throw Error("old_segment_concat_or_template_called");};
 const services:StandardServices={clock:{now:()=>new Date(COMPLETED_AT)},workspace:{prepare:unused},templates:{describe:unused},capabilities:{resolve:unused},content:{narrations:unused,title:unused,visualPrompts:unused},assets:{generateImage:unused,generateVideo:unused,publishStatic:unused,render:unused,synthesizeSpeech:unused,submitWorkflow:unused,collectWorkflow:unused,cancelWorkflow:unused},media:{probe:unused,segment:unused,concat:unused,mixBgm:unused},persistence:{saveMetadata:async()=>{},saveStoryboard:async()=>{}},composition:{verifyPublication:async()=>{},compose:async request=>{
  compositions.push(request);const output=request.document.brief.output,final=artifact(900,"video");
  const probe=canonicalProbe(output.duration_frames*output.fps.denominator/output.fps.numerator);
  return{artifact:final,path:`media/${final.id}.mp4`,size:1200,probe:options.finalProbe??{...probe,streams:probe.streams.map(stream=>stream.codec_type==="video"?{...stream,r_frame_rate:`${output.fps.numerator}/${output.fps.denominator}`}:stream)},owner_id:"pipeline_original",receipt_ref:ref(3),work_ref:ref(4)};
 }}};
 const runtime:PipelineStepRuntime={taskId:TASK_ID,emitProgress:async value=>{progress.push(value);},externalTaskRef:()=>undefined,registerExternalTaskRef:async()=>{}};
 return{services,runtime,progress,compositions,context};
}
async function runPostProduction(context:StandardContextV1,options:{finalProbe?:NormalizedProbe}={}){const h=createHarness(context,options);return{...h,result:await postProduction(context,h.services,new AbortController().signal,h.runtime)};}
const withContextState=(context:StandardContextV1,overrides:Readonly<Record<string,unknown>>)=>standardContextSchema.parse({...context,...overrides});
const withStoryboardState=(context:StandardContextV1,overrides:Readonly<Record<string,unknown>>)=>standardContextSchema.parse({...context,storyboard:{...context.storyboard,...overrides}});
async function expectFinalizePreconditionFailure(context:StandardContextV1){const h=createHarness(producedContext()),saveMetadata=vi.fn(async()=>{}),saveStoryboard=vi.fn(async()=>{});await expect(finalize(context,{...h.services,persistence:{saveMetadata,saveStoryboard}},new AbortController().signal,{clock:h.services.clock,taskId:TASK_ID})).rejects.toMatchObject({code:"WORKFLOW_FAILED"});expect(saveMetadata).not.toHaveBeenCalled();expect(saveStoryboard).not.toHaveBeenCalled();}
describe("Standard common post-production",()=>{
 it.each(["none","loop","truncate"] as const)("preserves independent original audio and %s music in one common work",async mode=>{
  const context=producedContext({mode}),before=structuredClone(context),h=await runPostProduction(context);
  expect(context).toEqual(before);expect(h.compositions).toHaveLength(1);expect(h.progress).toEqual([1]);
  expect(h.result.composition?.document.audio_tracks.map(track=>track.role)).toEqual(mode==="none"?["narration"]:["narration","music"]);
  expect(h.result.composition?.document.audio_tracks.every(track=>track.locked)).toBe(true);
  if(mode!=="none")expect(h.result.composition?.document.audio_tracks[1]?.clips).toHaveLength(mode==="loop"?6:1);
  expect(h.result.inventory.map(item=>item.operation)).not.toContain("segment");expect(h.result.inventory.map(item=>item.operation)).not.toContain("concat");
 });
 it("preserves the authored rational clock through the verified final probe",async()=>{const h=await runPostProduction(producedContext({fps:24}));expect(h.result.final_probe?.streams.find(stream=>stream.codec_type==="video")?.r_frame_rate).toBe("24/1");});
 it("rejects wrong canvas before finalization",async()=>{const probe=canonicalProbe(3);probe.streams=probe.streams.map(stream=>stream.codec_type==="video"?{...stream,width:640}:stream);await expect(runPostProduction(producedContext(),{finalProbe:probe})).rejects.toMatchObject({code:"WORKFLOW_FAILED"});});
 it.each(["source owner","source path","missing source","inventory order","duration","progress"])("rejects malformed %s before common effects",async kind=>{
  const context=structuredClone(producedContext());
  if(kind==="source owner")context.inventory[0]!.artifact=artifactRefSchema.parse({...context.inventory[0]!.artifact,task_id:"task_other"});
  if(kind==="source path")context.inventory[0]!.path="tampered.wav";
  if(kind==="missing source")context.inventory.splice(1,1);
  if(kind==="inventory order")context.inventory.reverse();
  if(kind==="duration")context.storyboard!.frames[0]!.duration=99;
  if(kind==="progress")context.progress.completed_work=0;
  const h=createHarness(context);await expect(postProduction(context,h.services,new AbortController().signal,h.runtime)).rejects.toMatchObject({code:"WORKFLOW_FAILED"});expect(h.compositions).toEqual([]);
 });
});
describe("Standard finalize", () => {
  it.each([
    ["authored work identity", (context: StandardContextV1) => withContextState(context, { composition: { ...context.composition!, document: { ...context.composition!.document, brief: { ...context.composition!.document.brief, title: "changed" } } } })],
    ["receipt task identity", (context: StandardContextV1) => withContextState(context, { composition: { ...context.composition!, receipt_ref: { ...context.composition!.receipt_ref, task_id: "task_other" } } })],
    [
      "final relative path",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "final"
              ? { ...item, path: "media/tampered-final.mp4" }
              : item
          ),
        }),
    ],
    [
      "Task 6 inventory prefix",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.filter(({ operation }) =>
            operation !== "composed"
          ),
        }),
    ],
    [
      "final publication size",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "final" ? { ...item, size_bytes: 0 } : item
          ),
        }),
    ],
    [
      "final probe timeline",
      (context: StandardContextV1) =>
        withContextState(context, {
          final_probe: canonicalProbe(4, 2),
        }),
    ],
    [
      "final probe channels",
      (context: StandardContextV1) =>
        withContextState(context, {
          final_probe: canonicalProbe(3, 1),
        }),
    ],
    [
      "post-production progress",
      (context: StandardContextV1) =>
        withContextState(context, {
          progress: { completed_work: 99, total_work: 99 },
        }),
    ],
    [
      "full final artifact identity",
      (context: StandardContextV1) =>
        withContextState(context, {
          final_video: {
            ...context.final_video!,
            digest: "e".repeat(64),
          },
        }),
    ],
  ])("rejects a malformed post-produced checkpoint: %s", async (_label, mutate) => {
    const post = await runPostProduction(producedContext());
    await expectFinalizePreconditionFailure(mutate(post.result));
  });

  it("buildResult rejects an output-shaped object instead of parsing it as context", async () => {
    const post = await runPostProduction(producedContext());
    const finalized = await finalize(
      post.result,
      post.services,
      new AbortController().signal,
      { clock: post.services.clock, taskId: TASK_ID },
    );
    const definition = createStandardDefinition();
    const output = standardOutputSchema.parse(
      await definition.buildResult(finalized),
    );

    await expect(definition.buildResult(output as never)).rejects.toEqual(
      finalizedStateFailure,
    );
  });

  it.each([
    [
      "completed final path",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          final_video_path: "media/tampered-output.mp4",
        }),
    ],
    [
      "completed duration evidence",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          total_duration: context.storyboard!.total_duration + 1,
        }),
    ],
    [
      "completed warning record",
      (context: StandardContextV1) =>
        withContextState(context, {
          warnings: [{
            code: "PERSISTENCE_WARNING",
            message: "Task metadata could not be saved",
            retryable: false,
            target: "metadata",
          }],
        }),
    ],
  ])("buildResult rejects malformed finalized state: %s", async (_label, mutate) => {
    const post = await runPostProduction(producedContext());
    const finalized = await finalize(
      post.result,
      post.services,
      new AbortController().signal,
      { clock: post.services.clock, taskId: TASK_ID },
    );

    await expect(
      createStandardDefinition().buildResult(mutate(finalized)),
    ).rejects.toEqual(finalizedStateFailure);
  });

  it("merges Provider snapshot trace into metadata config without replacing storyboard config", async () => {
    const post = await runPostProduction(producedContext());
    const metadata = vi.fn(async (
      _taskId: string,
      _value: unknown,
      _signal: AbortSignal,
    ) => undefined);
    const services: StandardServices = {
      ...post.services,
      persistence: {
        saveMetadata: metadata,
        saveStoryboard: async () => undefined,
      },
    };

    await finalize(
      post.result,
      services,
      new AbortController().signal,
      { clock: { now: () => new Date(COMPLETED_AT) }, taskId: TASK_ID },
    );

    expect(metadata).toHaveBeenCalledOnce();
    expect(metadata.mock.calls[0]?.[1]).toMatchObject({
      config: {
        ...post.result.storyboard!.config,
        ...PROVIDER_TRACE,
      },
    });
  });

  it.each([
    [false, false, []],
    [true, false, ["metadata"]],
    [false, true, ["storyboard"]],
    [true, true, ["metadata", "storyboard"]],
  ] as const)(
    "preserves final success when metadata failure=%s and Storyboard failure=%s",
    async (metadataFails, storyboardFails, warningTargets) => {
      const post = await runPostProduction(producedContext());
      const writes: string[] = [];
      const metadata = vi.fn(async () => {
        writes.push("metadata");
        if (metadataFails) {
          throw new Error(
            "metadata disk full /private/tasks bearer metadata-secret",
          );
        }
      });
      const storyboard = vi.fn(async () => {
        writes.push("storyboard");
        if (storyboardFails) {
          throw new Error(
            "storyboard disk full C:\\private\\tasks storyboard-secret",
          );
        }
      });
      const services: StandardServices = {
        ...post.services,
        persistence: {
          saveMetadata: metadata,
          saveStoryboard: storyboard,
        },
      };
      const outputContext = await finalize(
        post.result,
        services,
        new AbortController().signal,
        { clock: { now: () => new Date(COMPLETED_AT) }, taskId: TASK_ID },
      );
      const output = await createStandardDefinition().buildResult(outputContext);

      expect(writes).toEqual(["metadata", "storyboard"]);
      expect(output.warnings.map(({ target }) => target))
        .toEqual(warningTargets);
      expect(output.final_video).toEqual(post.result.final_video);
      expect(output).toMatchObject({
        duration_seconds: 3,
        frame_count: 2,
        media_summary: post.result.final_probe,
        size_bytes: 1_200,
      });
      expect(output.storyboard).toMatchObject({
        completed_at: COMPLETED_AT,
        content_metadata: {
          author: null,
          cover_url: null,
          genre: null,
          publication_year: null,
          subtitle: null,
          summary: null,
          title: "Task 7",
        },
        final_video_path: `media/${post.result.final_video!.id}.mp4`,
        total_duration: 3,
      });
      expect(metadata).toHaveBeenCalledOnce();
      expect(storyboard).toHaveBeenCalledOnce();
      const serialized = JSON.stringify({
        output,
        progress: post.progress,
      });
      expect(serialized).not.toContain("disk full");
      expect(serialized).not.toContain("private");
      expect(serialized).not.toContain("secret");
    },
  );

  it("emits the exact deterministic warning records when both writes fail", async () => {
    const post = await runPostProduction(producedContext());
    const services: StandardServices = {
      ...post.services,
      persistence: {
        saveMetadata: async () => {
          throw new Error("raw metadata storage error");
        },
        saveStoryboard: async () => {
          throw new Error("raw storyboard storage error");
        },
      },
    };

    const context = await finalize(
      post.result,
      services,
      new AbortController().signal,
      { clock: { now: () => new Date(COMPLETED_AT) }, taskId: TASK_ID },
    );
    const output = await createStandardDefinition().buildResult(context);

    expect(output.warnings).toEqual([
      {
        code: "PERSISTENCE_WARNING",
        message: "Task metadata could not be saved",
        retryable: true,
        target: "metadata",
      },
      {
        code: "PERSISTENCE_WARNING",
        message: "Storyboard could not be saved",
        retryable: true,
        target: "storyboard",
      },
    ]);
    expect(output.final_video).toEqual(post.result.final_video);
    expect(JSON.stringify(output)).not.toContain("raw ");
  });

  it("keeps raw persistence errors out of terminal events and traces", async () => {
    const post = await runPostProduction(producedContext());
    const events: unknown[] = [];
    const traces: unknown[] = [];
    const checkpoint = pipelineCheckpointSchema.parse({
      completed_stage: "post_production",
      context: post.result,
      external_task_refs: {},
      next_stage: "finalize",
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      request_sha256: "f".repeat(64),
      original_request: {schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:post.result.input},
      schema_version: 1,
      task_id: TASK_ID,
      updated_at: COMPLETED_AT,
    });
    const runner = new PipelineRunner({
      checkpointStore: {
        load: async () => checkpoint,
        remove: async () => undefined,
        save: async () => undefined,
      },
      clock: { now: () => new Date(COMPLETED_AT) },
      pipelineEventSink: {
        emit: async (event) => {
          events.push(event);
        },
      },
      requestHasher: {
        hash: async () => "f".repeat(64),
      },
      sleeper: {
        sleep: async () => undefined,
      },
      traceSink: {
        emit: async (event) => {
          traces.push(event);
        },
      },
    });
    const result = await runner.resume({
      definition: createStandardDefinition({
        provider_snapshot: PROVIDER_TRACE,
      }),
      services: {
        ...post.services,
        persistence: {
          saveMetadata: async () => {
            throw new Error("raw metadata token at /private/metadata");
          },
          saveStoryboard: async () => {
            throw new Error("raw storyboard token at C:\\private\\storyboard");
          },
        },
      },
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    if (result.status !== "completed") throw Error("Expected completed pipeline");
    const output = standardOutputSchema.parse(result.output);
    expect(output.warnings.map(({ target }) => target))
      .toEqual(["metadata", "storyboard"]);
    const serialized = JSON.stringify({ events, traces });
    expect(serialized).not.toContain("raw ");
    expect(serialized).not.toContain("private");
    expect(serialized).not.toContain("token");
    expect(events.at(-1)).toMatchObject({
      output: { final_video: post.result.final_video },
      type: "pipeline.completed",
    });
  });
});

it.each(["empty streams", "audio only", "no mp4", "wrong audio codec", "wrong channels", "wrong sample rate", "wrong video codec", "wrong pixels", "wrong fps", "wrong duration"])("rejects %s in common final probe before persistence", async defect => {
 const probe=canonicalProbe(3);
 if(defect==="empty streams")probe.streams=[];
 if(defect==="audio only")probe.streams=probe.streams.filter(stream=>stream.codec_type==="audio");
 if(defect==="no mp4")probe.format.format_name="matroska,webm";
 if(defect==="wrong duration")probe.format.duration=3.2;
 probe.streams=probe.streams.map(stream=>stream.codec_type==="audio"?{...stream,...(defect==="wrong audio codec"?{codec_name:"opus"}:{}),...(defect==="wrong channels"?{channels:1}:{}),...(defect==="wrong sample rate"?{sample_rate:44100}:{})}:{...stream,...(defect==="wrong video codec"?{codec_name:"hevc"}:{}),...(defect==="wrong pixels"?{pixel_format:"yuv444p"}:{}),...(defect==="wrong fps"?{r_frame_rate:"24/1"}:{})});
 await expect(runPostProduction(producedContext(),{finalProbe:probe})).rejects.toMatchObject({code:"WORKFLOW_FAILED"});
});

it("verifies the original common receipt before any final metadata write", async () => {
 const post=await runPostProduction(producedContext());let writes=0,verified=0;
 const services={...post.services,composition:{...post.services.composition!,verifyPublication:async()=>{verified++;throw Error("receipt_changed");}},persistence:{saveMetadata:async()=>{writes++;},saveStoryboard:async()=>{writes++;}}};
 await expect(finalize(post.result,services,new AbortController().signal,{clock:services.clock,taskId:TASK_ID})).rejects.toMatchObject({code:"WORKFLOW_FAILED"});
 expect(verified).toBe(1);expect(writes).toBe(0);
});

it("accepts equivalent unreduced authored frame rates", async () => {
 const context=structuredClone(producedContext());context.input.authoring!.output!.fps={numerator:60,denominator:2};
 const result=await runPostProduction(context,{finalProbe:canonicalProbe(3)});
 expect(result.result.final_probe?.streams.find(stream=>stream.codec_type==="video")?.r_frame_rate).toBe("30/1");
});
it.each(["30/0", "garbage", "0/1"])("rejects invalid final rate %s", async rate => {
 const probe=canonicalProbe(3);probe.streams=probe.streams.map(stream=>stream.codec_type==="video"?{...stream,r_frame_rate:rate}:stream);
 await expect(runPostProduction(producedContext(),{finalProbe:probe})).rejects.toMatchObject({code:"WORKFLOW_FAILED"});
});
it("retains the native thumbnail identity through post-production and final publication verification",async()=>{
 const h=createHarness(producedContext()),compose=h.services.composition!.compose,thumbnail={artifact:artifact(901,"image"),path:"media/thumbnail.png",size:100,receipt_ref:ref(5)};let checked=false;h.services.composition!.compose=async(...args)=>({...await compose(...args),thumbnail});h.services.composition!.verifyPublication=async request=>{expect(request.publication.thumbnail).toEqual(thumbnail);checked=true;};const post=await postProduction(h.context,h.services,new AbortController().signal,h.runtime);expect(post.composition?.thumbnail).toEqual(thumbnail);await finalize(post,h.services,new AbortController().signal,{clock:h.services.clock,taskId:TASK_ID});expect(checked).toBe(true);
});
