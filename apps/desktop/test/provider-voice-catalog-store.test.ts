import { describe, expect, it } from "vitest";

import type { AtomicFileAdapter } from "../src/main/credential-service.js";
import { ProviderVoiceCatalogStore } from
  "../src/main/provider-voice-catalog-store.js";

const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";
const MODEL_ID = "eleven_multilingual_v2";

class MemoryAtomicFile implements AtomicFileAdapter {
  bytes: Uint8Array | undefined;
  writeAtomicCalls = 0;

  async readAtomic(): Promise<Uint8Array | undefined> {
    return this.bytes === undefined ? undefined : new Uint8Array(this.bytes);
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    this.writeAtomicCalls += 1;
    this.bytes = new Uint8Array(value);
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.bytes !== undefined) return false;
    this.bytes = new Uint8Array(value);
    return true;
  }
}

function record(
  profileId: string,
  voiceId: string,
  revision = 1,
): Record<string, unknown> {
  return {
    catalog: {
      model_id: MODEL_ID,
      profile_id: profileId,
      provider_id: "elevenlabs",
      revision,
      schema_version: 1,
      stale: false,
      voices: [{
        display_name: `Voice ${voiceId}`,
        locales: ["en-US"],
        model_id: MODEL_ID,
        profile_id: profileId,
        provider_id: "elevenlabs",
        verified: true,
        voice_id: voiceId,
      }],
    },
    custom_voice_id_allowed: false,
  };
}

describe("ProviderVoiceCatalogStore", () => {
  it("keeps two instances of one provider isolated by profile and model", async () => {
    const file = new MemoryAtomicFile();
    const store = new ProviderVoiceCatalogStore(file);

    await store.save(record(PROFILE_A, "voice-a"));
    await store.save(record(PROFILE_B, "voice-b"));

    expect((await store.load(PROFILE_A, MODEL_ID))?.catalog.voices[0]?.voice_id)
      .toBe("voice-a");
    expect((await store.load(PROFILE_B, MODEL_ID))?.catalog.voices[0]?.voice_id)
      .toBe("voice-b");
    expect(await store.load(PROFILE_A, "other-model")).toBeUndefined();
  });

  it("preserves the last valid catalog as stale without changing its revision", async () => {
    const file = new MemoryAtomicFile();
    const store = new ProviderVoiceCatalogStore(file);
    await store.save(record(PROFILE_A, "voice-a", 7));

    const stale = await store.markStale(PROFILE_A, MODEL_ID);

    expect(stale).toMatchObject({
      catalog: { revision: 7, stale: true },
      custom_voice_id_allowed: false,
    });
    expect((await store.load(PROFILE_A, MODEL_ID))?.catalog.voices[0]?.voice_id)
      .toBe("voice-a");
  });

  it("writes one canonical versioned safe file and isolates caller mutations", async () => {
    const file = new MemoryAtomicFile();
    const store = new ProviderVoiceCatalogStore(file);
    const source = record(PROFILE_A, "voice-a");

    const saved = await store.save(source);
    (source.catalog as { voices: Array<{ voice_id: string }> }).voices[0]!.voice_id =
      "mutated";

    expect(saved).not.toBe(source);
    expect(Object.isFrozen(saved)).toBe(true);
    expect(Object.isFrozen(saved.catalog.voices)).toBe(true);
    expect((await store.load(PROFILE_A, MODEL_ID))?.catalog.voices[0]?.voice_id)
      .toBe("voice-a");
    expect(JSON.parse(new TextDecoder().decode(file.bytes))).toEqual({
      catalogs: [record(PROFILE_A, "voice-a")],
      schema_version: 1,
    });
  });

  it("fails closed on corrupt or unsafe persisted data", async () => {
    const file = new MemoryAtomicFile();
    file.bytes = new TextEncoder().encode('{"schema_version":1,"catalogs":[{"secret":"x"}]}');
    const store = new ProviderVoiceCatalogStore(file);

    await expect(store.load(PROFILE_A, MODEL_ID)).rejects.toThrow(
      "Voice catalog persistence failed",
    );
    expect(file.bytes).toBeDefined();
  });

  it("rejects duplicate keys and oversized persisted JSON without rewriting it", async () => {
    for (const bytes of [
      new TextEncoder().encode(
        '{"schema_version":1,"schema_version":1,"catalogs":[]}',
      ),
      new TextEncoder().encode(
        JSON.stringify({
          catalogs: [],
          padding: "x".repeat(1_048_576),
          schema_version: 1,
        }),
      ),
    ]) {
      const file = new MemoryAtomicFile();
      file.bytes = bytes;
      const store = new ProviderVoiceCatalogStore(file);

      await expect(store.load(PROFILE_A, MODEL_ID)).rejects.toThrow(
        "Voice catalog persistence failed",
      );
      expect(file.writeAtomicCalls).toBe(0);
      expect(file.bytes).toBe(bytes);
    }
  });
});
