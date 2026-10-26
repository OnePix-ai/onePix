import { describe, expect, it } from "vitest";

import { createStandardInput } from "@onepix/application";
import { artifactRefSchema, templateBundleRefSchema } from "@onepix/domain";

import {
  splitFixedText,
  StandardProgress,
  standardArtifactInventoryItemSchema,
  standardContextSchema,
  standardOutputSchema,
} from "../src/index.js";

const taskId = "task_standard";
const textSelection = Object.freeze({
  model_id: "fixture-text",
  profile_id: "provider_profile_01k00000000000000000000001",
  provider_id: "deterministic",
});
const speechSelection = Object.freeze({
  model_id: "fixture-speech",
  profile_id: "provider_profile_01k00000000000000000000002",
  provider_id: "deterministic",
});
const visualSelection = Object.freeze({
  model_id: "fixture-visual",
  profile_id: "provider_profile_01k00000000000000000000003",
  provider_id: "deterministic",
});
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const templateDescriptor = {
  bundle: template,
  canvas: { height: 1920, width: 1080 },
  category: "image" as const,
  compatible_resource_fields: ["reference_audio"],
  default_parameters: { overlay: "frames/overlay.png" },
  frame_template: "template.1080x1920.default",
  media_workflow: "workflow.image.default",
  visual_prompt_prefix: "Cinematic: ",
};
const finalVideo = artifactRefSchema.parse({
  digest: "b".repeat(64),
  id: "art_0123456789abcdefghijklmnop",
  kind: "video",
  schema_version: 1,
  task_id: taskId,
});
const speech = artifactRefSchema.parse({
  digest: "c".repeat(64),
  id: "art_1123456789abcdefghijklmnop",
  kind: "audio",
  schema_version: 1,
  task_id: taskId,
});
const input = createStandardInput({
  schema_version: 2,
  mode: "fixed",
  speech: { mode: "direct", selection: speechSelection },
  text: "First.",
  text_selection: textSelection,
  visual: visualSelection,
}, { defaultTemplate: template });
const probe = {
  format: { duration: 1.25, format_name: "mp4" },
  streams: [
    { channels: 2, codec_name: "aac", codec_type: "audio", sample_rate: 48_000 },
    { codec_name: "h264", codec_type: "video", height: 1920, width: 1080 },
  ],
};

function contextFixture(
  inputValue = input,
  overrides: Record<string, unknown> = {},
) {
  return {
    schema_version: 1,
    input: inputValue,
    task_id: taskId,
    workspace_path: "workspaces/task_standard",
    title: null,
    narrations: ["First."],
    visual_prompts: [null],
    template_category: "image",
    storyboard: null,
    template: templateDescriptor,
    inventory: [],
    final_video: null,
    final_probe: null,
    warnings: [],
    progress: { completed_work: 0, total_work: 1 },
    provider_snapshot: null,
    ...overrides,
  };
}

function storyboardFixture() {
  return {
    config: {
      api_video_params: { quality: "reviewed", threshold: 0.5 },
      frame_template: "1080x1920/default.html",
      max_image_prompt_words: 60,
      max_narration_words: 20,
      media_height: 1920,
      media_width: 1080,
      media_workflow: "workflow.image-default",
      min_image_prompt_words: 30,
      min_narration_words: 5,
      n_storyboard: 1,
      ref_audio: "audio/reference.wav",
      task_id: taskId,
      template_params: { overlay: "frames/000/overlay.png" },
      tts_inference_mode: "local",
      tts_speed: 1.2,
      tts_workflow: null,
      video_fps: 30,
      voice_id: "zh-CN-YunjianNeural",
    },
    content_metadata: {
      cover_url: "https://example.test/cover.png",
      title: "Safe metadata",
    },
    final_video_path: "final/video.mp4",
    frames: [{
      audio_path: "frames/000/audio.wav",
      composed_image_path: "frames/000/composed.png",
      duration: 1.25,
      image_path: "frames/000/image.png",
      image_prompt: "A safe prompt",
      index: 0,
      media_type: "image",
      narration: "Safe narration",
      video_path: null,
      video_segment_path: "frames/000/segment.mp4",
    }],
    title: "Safe storyboard",
    total_duration: 1.25,
  };
}

function outputFixture(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: 1,
    task_id: taskId,
    pipeline: { id: "standard", version: "1.0.0" },
    final_video: finalVideo,
    storyboard: storyboardFixture(),
    duration_seconds: 1.25,
    size_bytes: 512,
    frame_count: 1,
    media_summary: probe,
    inventory: [
      { artifact: speech, frame_index: 0, operation: "speech", path: "frames/000/audio.wav", size_bytes: 12 },
      { artifact: finalVideo, frame_index: null, operation: "final", path: "final/video.mp4", size_bytes: 512 },
    ],
    warnings: [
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
    ],
    ...overrides,
  };
}

const unsafeStoryboardCases = [
  ["nested credential key", () => {
    const storyboard = storyboardFixture();
    return {
      ...storyboard,
      config: {
        ...storyboard.config,
        api_video_params: { provider: { api_key: "must-not-cross" } },
      },
    };
  }],
  ["signed URL", () => {
    const storyboard = storyboardFixture();
    return {
      ...storyboard,
      content_metadata: {
        ...storyboard.content_metadata,
        cover_url: "https://example.test/file?X-Amz-Signature=signed-value",
      },
    };
  }],
  ["userinfo URL", () => {
    const storyboard = storyboardFixture();
    return {
      ...storyboard,
      content_metadata: {
        ...storyboard.content_metadata,
        cover_url: "https://user:password@example.test/file",
      },
    };
  }],
  ["POSIX absolute path", () => {
    const storyboard = storyboardFixture();
    return {
      ...storyboard,
      config: { ...storyboard.config, ref_audio: "cache:/private/audio.wav" },
    };
  }],
  ["Windows absolute path", () => {
    const storyboard = storyboardFixture();
    return {
      ...storyboard,
      config: { ...storyboard.config, ref_audio: "open C:\\private\\audio.wav" },
    };
  }],
  ["UNC absolute path", () => {
    const storyboard = storyboardFixture();
    return {
      ...storyboard,
      config: { ...storyboard.config, ref_audio: "\\\\server\\share\\audio.wav" },
    };
  }],
] as const;

describe("Standard Pipeline contracts", () => {
  it("preserves exact fixed splitting compatibility", () => {
    expect(splitFixedText("  first\nline  \n \n second ", "paragraph"))
      .toEqual(["  first\nline  ", " second "]);
    expect(splitFixedText(" first \n\n second ", "line"))
      .toEqual(["first", "second"]);
    expect(splitFixedText("First.  第二句！ Last", "sentence"))
      .toEqual(["First.", "第二句！", "Last"]);
  });

  it("accepts only strict JSON-safe context with relative paths and bounded generated titles", () => {
    const context = contextFixture(input, { title: "Generated title" });
    expect(standardContextSchema.parse(context)).toEqual(context);
    expect(() => standardContextSchema.parse({ ...context, workspace_path: "/tmp/task" })).toThrow();
    expect(() => standardContextSchema.parse({ ...context, abort: new AbortController().signal })).toThrow();
    expect(() => standardContextSchema.parse({ ...context, callback: () => undefined })).toThrow();
    expect(() => standardContextSchema.parse({ ...context, title: "x".repeat(16) })).toThrow();
  });

  it("preserves an exact supplied title beyond the generated title limit", () => {
    const suppliedTitle = "Supplied title remains exactly unchanged";
    const suppliedInput = createStandardInput({
      schema_version: 2,
      mode: "fixed",
      speech: { mode: "direct", selection: speechSelection },
      text: "First.",
      text_selection: textSelection,
      title: suppliedTitle,
      visual: visualSelection,
    }, { defaultTemplate: template });
    const context = contextFixture(suppliedInput, { title: suppliedTitle });

    expect(standardContextSchema.parse(context).title).toBe(suppliedTitle);
    expect(() => standardContextSchema.parse({
      ...context,
      title: "Supplied title was changed",
    })).toThrow();
    expect(standardContextSchema.parse({ ...context, title: null }).title).toBeNull();
  });

  it("accepts 15-code-point generated titles and rejects 16-code-point or blank titles", () => {
    const exactGeneratedTitle = "\u{1F600}".repeat(15);
    const context = contextFixture(input, { title: exactGeneratedTitle });

    expect(standardContextSchema.parse(context).title).toBe(exactGeneratedTitle);
    expect(() => standardContextSchema.parse({
      ...context,
      title: `${exactGeneratedTitle}\u{1F600}`,
    })).toThrow();
    expect(() => standardContextSchema.parse({ ...context, title: " \n " })).toThrow();
    expect(standardContextSchema.parse({ ...context, title: null }).title).toBeNull();
  });

  it("accepts Standard-safe Storyboards in context and output", () => {
    const storyboard = storyboardFixture();

    expect(standardContextSchema.parse(
      contextFixture(input, { storyboard }),
    ).storyboard).toMatchObject(storyboard);
    expect(standardOutputSchema.parse(
      outputFixture({ storyboard }),
    ).storyboard).toMatchObject(storyboard);
  });

  it.each([
    ["narration", "Basic introduction", (storyboard: ReturnType<typeof storyboardFixture>) => ({
      ...storyboard,
      frames: [{ ...storyboard.frames[0]!, narration: "Basic introduction" }],
    })],
    ["title", "bearer instrument", (storyboard: ReturnType<typeof storyboardFixture>) => ({
      ...storyboard,
      title: "bearer instrument",
    })],
    ["visual prompt", "Basic visualization", (storyboard: ReturnType<typeof storyboardFixture>) => ({
      ...storyboard,
      frames: [{ ...storyboard.frames[0]!, image_prompt: "Basic visualization" }],
    })],
  ] as const)(
    "accepts ordinary credential-like prose in Storyboard %s: %s",
    (_field, _phrase, mutate) => {
      const storyboard = mutate(storyboardFixture());

      expect(standardContextSchema.parse(
        contextFixture(input, { storyboard }),
      ).storyboard).toMatchObject(storyboard);
    },
  );

  it.each(unsafeStoryboardCases)(
    "rejects a Standard-unsafe Storyboard in context: %s",
    (_label, makeStoryboard) => {
      expect(() => standardContextSchema.parse(
        contextFixture(input, { storyboard: makeStoryboard() }),
      )).toThrow();
    },
  );

  it.each(unsafeStoryboardCases)(
    "rejects a Standard-unsafe Storyboard in output: %s",
    (_label, makeStoryboard) => {
      expect(() => standardOutputSchema.parse(
        outputFixture({ storyboard: makeStoryboard() }),
      )).toThrow();
    },
  );

  it.each([
    ["speech", "audio", "image"],
    ["visual", "image", "audio"],
    ["visual", "video", "audio"],
    ["composed", "image", "video"],
    ["segment", "video", "image"],
    ["concat", "video", "audio"],
    ["final", "video", "image"],
  ] as const)(
    "requires %s inventory artifacts to use an allowed %s kind",
    (operation, validKind, invalidKind) => {
      const artifact = artifactRefSchema.parse({
        digest: "d".repeat(64),
        id: "art_2123456789abcdefghijklmnop",
        kind: validKind,
        schema_version: 1,
        task_id: taskId,
      });
      const item = {
        artifact,
        frame_index: operation === "concat" || operation === "final" ? null : 0,
        operation,
        path: operation === "speech" ? "frames/000/audio.wav" : `artifacts/${operation}.bin`,
        size_bytes: 12,
      };

      expect(standardArtifactInventoryItemSchema.parse(item)).toMatchObject(item);
      expect(() => standardArtifactInventoryItemSchema.parse({
        ...item,
        artifact: { ...artifact, kind: invalidKind },
      })).toThrow();
    },
  );

  it.each([
    ["context", () => standardContextSchema.parse(
      contextFixture(input, { final_video: { ...finalVideo, kind: "image" } }),
    )],
    ["output", () => standardOutputSchema.parse(
      outputFixture({ final_video: { ...finalVideo, kind: "image" } }),
    )],
  ] as const)("requires %s final video to use the video kind", (_boundary, parse) => {
    expect(parse).toThrow();
  });

  it("requires a unique, deterministic artifact inventory and fixed redacted warnings", () => {
    const base = outputFixture();
    const visual = artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_3123456789abcdefghijklmnop",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const speechItem = {
      artifact: speech,
      frame_index: 0,
      operation: "speech" as const,
      path: "frames/000/audio.wav",
      size_bytes: 12,
    };
    const visualItem = {
      artifact: visual,
      frame_index: 0,
      operation: "visual" as const,
      path: "frames/000/visual.png",
      size_bytes: 13,
    };
    expect(standardOutputSchema.parse(base)).toMatchObject(base);

    const duplicateIdItems = [
      speechItem,
      { ...visualItem, artifact: { ...visual, id: speech.id } },
    ];
    duplicateIdItems.forEach((item) => {
      expect(standardArtifactInventoryItemSchema.parse(item)).toMatchObject(item);
    });
    expect(() => standardOutputSchema.parse({
      ...base,
      inventory: duplicateIdItems,
    })).toThrow(/Artifact inventory IDs must be unique/u);

    const duplicatePathItems = [
      speechItem,
      { ...visualItem, path: speechItem.path },
    ];
    duplicatePathItems.forEach((item) => {
      expect(standardArtifactInventoryItemSchema.parse(item)).toMatchObject(item);
    });
    expect(() => standardOutputSchema.parse({
      ...base,
      inventory: duplicatePathItems,
    })).toThrow(/Artifact inventory paths must be unique/u);

    expect(() => standardOutputSchema.parse({
      ...base,
      inventory: [...base.inventory].reverse(),
    })).toThrow();
    expect(() => standardOutputSchema.parse({
      ...base,
      warnings: [{ ...base.warnings[0], message: "storage error: token=secret" }],
    })).toThrow();
  });

  it("allows the identical speech publication in different frames while rejecting conflicting or duplicate uses", () => {
    const base = outputFixture(), original = base.inventory.find(item => item.operation === "speech")!;
    const repeated = { ...structuredClone(original), frame_index: 1 };
    const inventory = [...base.inventory.filter(item => item.frame_index !== null), repeated, ...base.inventory.filter(item => item.frame_index === null)];
    expect(standardOutputSchema.parse({ ...base, frame_count: 2, inventory }).inventory).toEqual(inventory);
    for (const changed of [
      { ...repeated, frame_index: 0 },
      { ...repeated, path: "speech/conflicting.wav" },
      { ...repeated, size_bytes: repeated.size_bytes + 1 },
      { ...repeated, artifact: { ...repeated.artifact, digest: "f".repeat(64) } },
      { ...repeated, probe: { format: { format_name: "wav", duration: 0.2 }, streams: [{ codec_type: "audio", codec_name: "pcm_s16le", channels: 1, sample_rate: 16000 }] } },
      { ...repeated, operation: "music", frame_index: null },
      { ...repeated, source_receipt: { schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: taskId, digest: "f".repeat(64) } },
    ]) expect(() => standardOutputSchema.parse({ ...base, frame_count: 2,
      inventory: inventory.map(item => item === repeated ? changed : item),
    })).toThrow();
  });

  it("reports stage-relative completed work without exceeding the total", () => {
    const progress = new StandardProgress(3);
    expect([progress.complete(), progress.complete(), progress.complete(), progress.complete()])
      .toEqual([1 / 3, 2 / 3, 1, 1]);
    expect(() => new StandardProgress(0)).toThrow(new TypeError("Invalid work total"));
    expect(() => new StandardProgress(1.5)).toThrow(new TypeError("Invalid work total"));
  });
});

it("allows only complete explicitly authored pre-seal silent slots, retaining nonempty model narration contracts",async()=>{
 const silent=createStandardInput({schema_version:2,mode:"generate",n_scenes:3,narration_min_words:0,narration_max_words:0,text:"Visual source only",speech:null,visual:visualSelection,text_selection:textSelection,authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:"one",visual_kind:"image",duration_frames:30},{id:"two",visual_kind:"image",duration_frames:30},{id:"three",visual_kind:"image",duration_frames:30}]}},{defaultTemplate:template});
 const raw=contextFixture(silent,{narrations:["","",""],visual_prompts:[null,null,null]});expect(standardContextSchema.safeParse(raw).success).toBe(true);
 for(const value of [{...raw,narrations:["",""],visual_prompts:[null,null]},{...raw,narrations:["","unexpected",""]},{...raw,narrations:[""," ",""]},{...raw,input:{...silent,authoring:{...silent.authoring,narration:true},speech:{...input.speech}}}])expect(standardContextSchema.safeParse(value).success).toBe(false);
 const {standardNarrationArraySchema}=await import("../src/standard/safety.js");expect(standardNarrationArraySchema.safeParse([""]).success).toBe(false);
});
it("requires exact effective and document silence after sealing even when the original authoring disables narration",async()=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js"),{buildProductionPlan,defaultProductionPhasePolicy,productionPhaseTargets,canonicalCreationValue}=await import("@onepix/application"),{createHash}=await import("node:crypto"),hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),prepared=creationFixture();prepared.shots.forEach(shot=>{shot.narration={schema_version:1,parts:[]};});
 const silent=createStandardInput({schema_version:2,mode:"generate",n_scenes:prepared.shots.length,narration_min_words:0,narration_max_words:0,text:"Visual source only",speech:null,visual:visualSelection,text_selection:textSelection,authoring:{schema_version:1,narration:false,visual_kind:"image",output:prepared.brief.output,shots:prepared.shots.map(shot=>({id:shot.id,visual_kind:"image" as const,duration_frames:shot.duration_frames}))}},{defaultTemplate:template}),policy=defaultProductionPhasePolicy(),canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:"",narration:{schema_version:1 as const,parts:[]},duration_frames:shot.duration_frames}))};
 const plan=buildProductionPlan({phase_id:"silent_phase",request_digest:hash("request"),checkpoint_digest:hash("checkpoint"),canonical,prepared,current:prepared,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:hash("request"),policy_digest:hash(policy),draft_digest:hash(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:hash("allowance"),feedback_event_ids:[]},hash),raw=contextFixture(silent,{narrations:prepared.shots.map(()=>""),visual_prompts:prepared.shots.map(()=>null),production_plan:plan});
 expect(standardContextSchema.safeParse(raw).success).toBe(true);
 for(const field of ["effective","document"] as const){const changed=structuredClone(plan);delete changed[field].shots[0]!.narration;expect(standardContextSchema.safeParse({...raw,production_plan:changed}).success).toBe(false);}
});

it("aligns pre-seal silence to explicit authored shots rather than unused generation scene defaults",()=>{
 const silent=createStandardInput({schema_version:2,mode:"generate",text:"Visual source only",speech:null,visual:visualSelection,text_selection:textSelection,authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:"one",visual_kind:"image",duration_frames:30},{id:"two",visual_kind:"image",duration_frames:30},{id:"three",visual_kind:"image",duration_frames:30}]}},{defaultTemplate:template});
 expect(silent).toMatchObject({n_scenes:5});
 expect(standardContextSchema.safeParse(contextFixture(silent,{narrations:["","",""],visual_prompts:[null,null,null]})).success).toBe(true);
 expect(standardContextSchema.safeParse(contextFixture(silent,{narrations:["","","","",""],visual_prompts:[null,null,null,null,null]})).success).toBe(false);
});
