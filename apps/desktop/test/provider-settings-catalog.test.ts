import { describe, expect, it, vi } from "vitest";

import type {
  ProviderConfigSnapshotBody,
  ProviderProfileId,
  SafeProviderProfile,
} from "@onepix/model-ports";

import {
  upgradeBuiltInProviderCatalog,
} from "../src/main/provider-settings-catalog.js";

const LIMITS = {
  concurrency: 1,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 1,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 250,
  total_timeout_ms: 60_000,
} as const;

function profileId(suffix: string): ProviderProfileId {
  return `provider_profile_01j000000000000000000000${suffix}` as ProviderProfileId;
}

function comfyProfile(
  id = profileId("00"),
  options: { readonly enabled?: boolean; readonly verified?: boolean } = {},
): SafeProviderProfile {
  const adapter = { id: "comfyui", version: "1.0.0" } as const;
  return {
    adapter,
    credential_kind: "none",
    display_name: "Local ComfyUI",
    enabled: options.enabled ?? false,
    endpoint: {
      kind: "comfyui-local",
      origin: "http://127.0.0.1:8188",
      progress: "http",
      proxy: null,
    },
    limits: LIMITS,
    models: [{
      adapter,
      capabilities: ["workflow"],
      input_modalities: ["text", "image", "audio", "video"],
      model_id: "workflow-runtime",
      output_modalities: ["image", "audio", "video"],
      parameter_schema: {},
      provider_id: "comfyui.local",
      verified: options.verified ?? false,
      version: "1.0.0",
    }],
    profile_id: id,
    provider_id: "comfyui.local",
    result_origins: [],
  };
}

function edgeProfile(
  id = profileId("01"),
  enabled = false,
): SafeProviderProfile {
  const adapter = { id: "edge-speech", version: "1.0.0" } as const;
  return {
    adapter,
    credential_kind: "none",
    display_name: "Edge Speech",
    enabled,
    endpoint: {
      kind: "edge-speech",
      origin: "https://speech.platform.bing.com",
      proxy: null,
    },
    limits: LIMITS,
    models: [{
      adapter,
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: "edge-read-aloud",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "edge-speech",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: id,
    provider_id: "edge-speech",
    result_origins: [],
  };
}

function customSpeechProfile(id = profileId("02")): SafeProviderProfile {
  const adapter = { id: "custom-speech", version: "1.0.0" } as const;
  return {
    adapter,
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "Custom Speech",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://speech.example",
      proxy: null,
    },
    limits: LIMITS,
    models: [{
      adapter,
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: "custom-voice",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "custom-speech",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: id,
    provider_id: "custom-speech",
    result_origins: [],
  };
}

function body(
  profiles: readonly SafeProviderProfile[],
  defaults: ProviderConfigSnapshotBody["defaults"] = {},
): ProviderConfigSnapshotBody {
  return {
    defaults,
    profiles,
    revision: 7,
    schema_version: 3,
  };
}

describe("upgradeBuiltInProviderCatalog", () => {
  it("adds Edge and ComfyUI Speech once with frozen canonical output", () => {
    const nextProfileId = vi.fn(() => profileId("01"));

    const first = upgradeBuiltInProviderCatalog(
      body([comfyProfile()]),
      nextProfileId,
    );
    const second = upgradeBuiltInProviderCatalog(first.body, nextProfileId);

    expect(first.changed).toBe(true);
    expect(first.body.revision).toBe(8);
    expect(first.body.profiles.find((profile) =>
      profile.provider_id === "edge-speech"
    )).toMatchObject({
      credential_kind: "none",
      enabled: false,
      endpoint: {
        kind: "edge-speech",
        origin: "https://speech.platform.bing.com",
        proxy: null,
      },
      models: [{
        capabilities: ["speech"],
        model_id: "edge-read-aloud",
        verified: true,
      }],
      result_origins: [],
    });
    expect(first.body.profiles.find((profile) =>
      profile.provider_id === "comfyui.local"
    )?.models[0]?.capabilities).toEqual(["speech", "workflow"]);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.body)).toBe(true);
    expect(Object.isFrozen(first.body.profiles)).toBe(true);
    expect(Object.isFrozen(first.body.profiles[0]?.models[0]?.capabilities))
      .toBe(true);
    expect(second).toEqual({ body: first.body, changed: false });
    expect(JSON.stringify(second.body)).toBe(JSON.stringify(first.body));
    expect(nextProfileId).toHaveBeenCalledTimes(1);
  });

  it("preserves an existing Speech default while upgrading built-ins", () => {
    const custom = customSpeechProfile();
    const existingDefault = {
      model_id: custom.models[0]!.model_id,
      provider_id: custom.provider_id,
    };

    const upgraded = upgradeBuiltInProviderCatalog(
      body([comfyProfile(), custom], { speech: existingDefault }),
      () => profileId("03"),
    );

    expect(upgraded.body.defaults.speech).toEqual(existingDefault);
    expect(upgraded.body.profiles.find((profile) =>
      profile.provider_id === "custom-speech"
    )?.credential_ref).toBe(custom.credential_ref);
  });

  it("derives a default only for one enabled verified Speech model", () => {
    const upgradedComfy = upgradeBuiltInProviderCatalog(
      body([comfyProfile(profileId("00"), { enabled: true, verified: true })]),
      () => profileId("01"),
    );
    expect(upgradedComfy.body.defaults.speech).toEqual({
      model_id: "workflow-runtime",
      provider_id: "comfyui.local",
    });

    const upgradedEdge = upgradeBuiltInProviderCatalog(
      body([comfyProfile(), edgeProfile(profileId("01"), true)]),
      () => {
        throw new Error("Existing Edge must not allocate a profile ID");
      },
    );
    expect(upgradedEdge.body.defaults.speech).toEqual({
      model_id: "edge-read-aloud",
      provider_id: "edge-speech",
    });

    const ambiguous = upgradeBuiltInProviderCatalog(
      body([
        comfyProfile(),
        edgeProfile(profileId("01"), true),
        customSpeechProfile(profileId("02")),
      ]),
      () => {
        throw new Error("Existing Edge must not allocate a profile ID");
      },
    );
    expect(ambiguous.body.defaults.speech).toBeUndefined();
  });

  it("rejects ambiguous or malformed built-in identities", () => {
    const mismatchedEdge = {
      ...customSpeechProfile(),
      models: [{
        ...customSpeechProfile().models[0]!,
        provider_id: "edge-speech",
      }],
      provider_id: "edge-speech",
    } satisfies SafeProviderProfile;
    const malformedEdge = {
      ...edgeProfile(),
      models: [{ ...edgeProfile().models[0]!, model_id: "other-voice" }],
    } satisfies SafeProviderProfile;

    for (const candidate of [
      body([mismatchedEdge]),
      body([malformedEdge]),
      body([edgeProfile(profileId("01")), edgeProfile(profileId("02"))]),
      body([comfyProfile(profileId("01")), comfyProfile(profileId("02"))]),
    ]) {
      expect(() => upgradeBuiltInProviderCatalog(
        candidate,
        () => profileId("03"),
      )).toThrowError(new TypeError("Built-in provider catalog is invalid"));
    }
  });
});
