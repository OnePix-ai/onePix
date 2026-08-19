import { describe, expect, it } from "vitest";

import {
  ipcChannels,
  ipcContract,
  providerVoiceCatalogResultSchema,
  utilityCommandSchema,
  utilityEventSchema,
} from "@onepix/contracts";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const MODEL_ID = "eleven_multilingual_v2";

describe("provider voice catalog boundaries", () => {
  it("accepts only exact Utility list and refresh commands", () => {
    for (const type of ["provider.voice-list", "provider.voice-refresh"] as const) {
      const command = {
        model_id: MODEL_ID,
        profile_id: PROFILE_ID,
        request_id: "provider_request_01j00000000000000000000000",
        schema_version: 1,
        timestamp: "2026-08-19T00:00:00.000Z",
        type,
      };
      expect(utilityCommandSchema.parse(command)).toEqual(command);
      expect(() => utilityCommandSchema.parse({ ...command, provider_id: "elevenlabs" }))
        .toThrow();
    }
  });

  it("keeps safe voice data closed on Utility events", () => {
    const event = {
      catalog: null,
      custom_voice_id_allowed: false,
      model_id: MODEL_ID,
      profile_id: PROFILE_ID,
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-08-19T00:00:00.000Z",
      type: "provider.voices-listed",
    };
    expect(utilityEventSchema.parse(event)).toEqual(event);
    expect(() => utilityEventSchema.parse({ ...event, endpoint: "https://secret" }))
      .toThrow();
  });

  it("defines strict profile-and-model-only IPC requests", () => {
    expect(ipcChannels.providerVoiceList).toBe("provider:voice-list");
    expect(ipcChannels.providerVoiceRefresh).toBe("provider:voice-refresh");
    const request = { model_id: MODEL_ID, profile_id: PROFILE_ID };
    expect(ipcContract[ipcChannels.providerVoiceList].request.parse(request)).toEqual(request);
    expect(ipcContract[ipcChannels.providerVoiceRefresh].request.parse(request)).toEqual(request);
    expect(() => ipcContract[ipcChannels.providerVoiceRefresh].request.parse({
      ...request,
      raw_voices: [],
    })).toThrow();
  });

  it("clones and freezes one nullable safe catalog result", () => {
    const value = providerVoiceCatalogResultSchema.parse({
      catalog: null,
      custom_voice_id_allowed: true,
    });
    expect(value).toEqual({ catalog: null, custom_voice_id_allowed: true });
    expect(Object.isFrozen(value)).toBe(true);
  });
});
