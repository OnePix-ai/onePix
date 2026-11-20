import { describe, expect, it } from "vitest";
import * as adapters from "@onepix/provider-adapters";
const api = adapters as unknown as Record<string, any>;
const modelId = "wavespeed-ai/longcat-avatar-1.5/multi";
const accepted = {
  code: 200,
  message: "success",
  data: {
    id: "pred_multi_01",
    model: modelId,
    status: "created",
    urls: {
      get: "https://api.wavespeed.ai/api/v3/predictions/pred_multi_01/result"
    }
  }
};
describe("WaveSpeed official multi protocol", () => {
  it("provides a disabled fixed catalog in primary then fallback order", () => {
    expect(typeof api.waveSpeedTemplate).toBe("function");
    const template = api.waveSpeedTemplate();
    expect(template.profile_defaults.enabled).toBe(false);
    expect(template.profile_defaults.models.map((m: any) => m.model_id)).toEqual([modelId, "wavespeed-ai/infinitetalk/multi"]);
    expect(template.profile_defaults.endpoint.origin).toBe("https://api.wavespeed.ai");
    expect(template.profile_defaults.models.every((m: any) => m.production_capabilities === undefined)).toBe(true);
  });
  it("accepts minimal created receipt without outputs and rejects wrong envelopes", () => {
    expect(typeof api.waveSpeedAcceptedResponseSchema?.parse).toBe("function");
    expect(api.waveSpeedAcceptedResponseSchema.parse(accepted).data.id).toBe("pred_multi_01");
    expect(() => api.waveSpeedAcceptedResponseSchema.parse({
      ...accepted,
      code: 500
    })).toThrow();
    expect(() => api.waveSpeedAcceptedResponseSchema.parse({
      ...accepted,
      data: {
        ...accepted.data,
        id: "../evil"
      }
    })).toThrow();
  });
  it("accepts a job whose reported backend and optional timing fields differ from the catalog", () => {
    expect(api.waveSpeedPollResponseSchema.parse({ code: 200, data: {
      id: "original-job", model: "runtime-backend-09", status: "completed",
      timings: { queue: 1 }, outputs: ["https://static.wavespeed.ai/video.mp4"]
    }}).data.id).toBe("original-job");
  });
  it("validates local duration but exposes no fictional fps or unsupported wire fields", () => {
    expect(typeof api.waveSpeedParameterValidator).toBe("function");
    const v = api.waveSpeedParameterValidator(modelId);
    expect(v.parse({
      duration_seconds: 8
    })).toEqual({
      duration_seconds: 8,
      order: "meanwhile",
      resolution: "480p"
    });
    for (const parameters of [{
      duration_seconds: 65
    }, {
      duration_seconds: 8,
      fps: 25
    }, {
      duration_seconds: 8,
      order: "left_right"
    }, {}]) expect(() => v.parse(parameters)).toThrow();
    expect(api.waveSpeedParameterValidator("wavespeed-ai/infinitetalk/multi").parse({
      duration_seconds: 120
    }).duration_seconds).toBe(120);
  });
  it("accepts five terminal statuses while retaining task business errors", () => {
    expect(typeof api.waveSpeedPollResponseSchema?.parse).toBe("function");
    for (const status of ["completed", "failed", "cancelled", "timeout", "deleted", "processing", "new-intermediate-state"]) {
      const parsed = api.waveSpeedPollResponseSchema.parse({
        code: 200,
        data: {
          id: "pred_multi_01",
          model: modelId,
          status,
          code: 1402,
          error: "mock",
          outputs: []
        }
      });
      expect(parsed.data.status).toBe(status);
      expect(parsed.data.code).toBe(1402);
    }
  });
});
