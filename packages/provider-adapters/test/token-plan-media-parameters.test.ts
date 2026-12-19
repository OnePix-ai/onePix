import { describe, expect, it } from "vitest";
import { dashScopeVideoParameterValidator } from "../src/dashscope/schemas.js";

import {
  TOKEN_PLAN_IMAGE_PATH,
  TOKEN_PLAN_TASK_PATH,
  TOKEN_PLAN_TTS_PATH,
  TOKEN_PLAN_VIDEO_PATH,
  tokenPlanImageParameterValidator,
  tokenPlanTtsParameterValidator,
  tokenPlanVideoParameterValidator,
} from "../src/index.js";

describe("Token Plan media parameter authority", () => {
  it("keeps 4K HDR exclusive to the Bailian HappyWan Prime model", () => {
    const authority = tokenPlanVideoParameterValidator("happywan");
    expect(authority.protocol).toBe("dashscope-video-happywan");
    expect(authority.input_roles).toEqual(["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"]);
    const defaults = {
      audio: true, duration: -1, output_format: "mp4", ratio: "adaptive",
      reference_task_type: "auto", resolution: "1080P", return_last_frame: false, watermark: false,
    };
    for (const id of ["happywan", "happywan-prime-us"]) {
      const validator = dashScopeVideoParameterValidator(id);
      expect(validator?.parse({})).toEqual(defaults);
      expect(validator?.parameter_schema).toEqual(authority.parameters.parameter_schema);
    }
    expect(dashScopeVideoParameterValidator("happywan-prime")?.parse({})).toEqual({ ...defaults, dynamic_range: "sdr" });
    const hdr = { resolution: "4K", ratio: "UHD", dynamic_range: "hdr" };
    expect(dashScopeVideoParameterValidator("happywan-prime")?.parse(hdr)).toMatchObject(hdr);
    expect(() => authority.parameters.parse(hdr)).toThrow();
    expect(authority.parameters.parse({ duration: 45, resolution: "480P", ratio: "21:9", output_format: "mov" }))
      .toMatchObject({ duration: 45, resolution: "480P", ratio: "21:9", output_format: "mov" });
    for (const invalid of [{ duration: 0 }, { duration: 1 }, { duration: 46 }, { duration: 2.5 }, { prompt_extend: true }, { negative_prompt: "old" }]) {
      expect(() => authority.parameters.parse(invalid)).toThrow();
    }
  });
  it("publishes only the reviewed fixed operation paths", () => {
    expect(TOKEN_PLAN_IMAGE_PATH).toBe(
      "/api/v1/services/aigc/multimodal-generation/generation",
    );
    expect(TOKEN_PLAN_VIDEO_PATH).toBe(
      "/api/v1/services/aigc/video-generation/video-synthesis",
    );
    expect(TOKEN_PLAN_TASK_PATH).toBe("/api/v1/tasks");
    expect(TOKEN_PLAN_TTS_PATH).toBe(
      "/api/v1/services/audio/tts/SpeechSynthesizer",
    );
  });

  it("closes image parameters by model", () => {
    expect(tokenPlanImageParameterValidator("qwen-image-3.0-pro").parse({}))
      .toEqual({ prompt_extend: true, watermark: false });
    expect(tokenPlanImageParameterValidator("wan2.7-image").parse({}))
      .toEqual({ thinking_mode: true, watermark: false });
    expect(tokenPlanImageParameterValidator("wan2.7-image-pro").parse({
      thinking_mode: false,
      watermark: true,
    })).toEqual({ thinking_mode: false, watermark: true });
    expect(() => tokenPlanImageParameterValidator("wan2.7-image").parse({
      arbitrary_url: "https://example.invalid",
    })).toThrow(TypeError);
    expect(() => tokenPlanImageParameterValidator("unknown")).toThrow(TypeError);
  });

  it("closes video parameters and preserves exact input-role policies", () => {
    const t2v = tokenPlanVideoParameterValidator("happyhorse-1.1-t2v");
    const i2v = tokenPlanVideoParameterValidator("happyhorse-1.1-i2v");
    const r2v = tokenPlanVideoParameterValidator("happyhorse-1.1-r2v");

    expect(t2v.input_roles).toEqual([]);
    expect(i2v.input_roles).toEqual(["first_frame"]);
    expect(r2v.input_roles).toEqual(["reference_image"]);
    expect(t2v.parameters.parse({})).toEqual({
      duration: 5,
      prompt_extend: true,
      ratio: "16:9",
      resolution: "1080P",
      watermark: false,
    });
    expect(i2v.parameters.parse({ duration: 10, resolution: "720P" }))
      .toMatchObject({ duration: 10, resolution: "720P" });
    expect(() => r2v.parameters.parse({ duration: Number.NaN })).toThrow();
    expect(() => t2v.parameters.parse({ ratio: "2:1" })).toThrow();
    expect(() => t2v.parameters.parse({ __proto__: { polluted: true } }))
      .toThrow();
  });

  it("derives dynamic video reference roles independently from provider modalities", () => {
    const videoOnly = tokenPlanVideoParameterValidator({
      capabilities: ["video"],
      input_modalities: ["text", "video"],
      model_id: "future-video-reference",
    });
    const imageAndVideo = tokenPlanVideoParameterValidator({
      capabilities: ["video"],
      input_modalities: ["text", "image", "video"],
      model_id: "future-multimodal-reference",
    });

    expect(videoOnly.input_roles).toEqual(["reference_video"]);
    expect(imageAndVideo.input_roles).toEqual([
      "reference_image",
      "reference_video",
    ]);
  });

  it("fixes the Personal-plan TTS wire format, rate, and voice", () => {
    const validator = tokenPlanTtsParameterValidator(
      "qwen-audio-3.0-tts-plus",
    );
    expect(validator.parse({})).toEqual({
      format: "mp3",
      sample_rate: 24_000,
      voice: "longanhuan_v3.6",
    });
    expect(() => validator.parse({ format: "wav" })).toThrow();
    expect(() => validator.parse({ sample_rate: 16_000 })).toThrow();
    expect(tokenPlanTtsParameterValidator("qwen-audio-tts").parse({}))
      .toMatchObject({ format: "mp3", sample_rate: 24_000 });
  });
});

it("aligns the current Wan3 string authority without expanding historical descriptors",()=>{
 const current=tokenPlanVideoParameterValidator("wan3.0-video");
 expect(current.protocol).toBe("token-plan-video-wan3");
 expect(current.input_roles).toEqual(["first_frame","last_frame","reference_image","reference_video","reference_audio"]);
 expect(current.parameters.parse({duration:30,audio:true})).toMatchObject({duration:30,audio:true});
 const retained=tokenPlanVideoParameterValidator({capabilities:["video"],input_modalities:["text"],model_id:"wan3.0-video"});
 expect(retained.protocol).toBe("token-plan-video-text");expect(retained.input_roles).toEqual([]);
 expect(()=>retained.parameters.parse({duration:30,audio:true})).toThrow();
});
