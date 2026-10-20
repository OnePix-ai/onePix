import { expect, it } from "vitest";
import { assetVersionManifestSchema } from "@onepix/domain";
import { validateAssetClosure } from "../src/assets/manifest.js";

const entry = { id: "audio", path: "media/voice.wav", digest: "a".repeat(64), byte_count: 100, media_type: "audio/wav", role: "media", required: true, metadata: { kind: "audio", sample_rate: 48000, samples: 115200, channels: 1 } };
const manifest = () => assetVersionManifestSchema.parse({ schema_version: 1, asset: { scope: { kind: "global" }, asset_id: "voice_a", revision: 1 }, name: "Voice A", content: { kind: "media", entry_id: "audio" }, entries: [entry], evidence: [] });

it("rejects incomplete mismatched and substituted file closures", () => {
  const exact = { id: entry.id, path: entry.path, digest: entry.digest, byte_count: entry.byte_count, media_type: entry.media_type };
  expect(() => validateAssetClosure(manifest(), [exact])).not.toThrow();
  for (const observations of [[], [exact, exact], [{ ...exact, digest: "b".repeat(64) }], [{ ...exact, byte_count: 99 }], [{ ...exact, path: "media/latest.wav" }], [{ ...exact, media_type: "audio/mpeg" }]]) {
    expect(() => validateAssetClosure(manifest(), observations)).toThrow();
  }
});
it("requires retained evidence in the actual closure rather than accepting a declaration", () => {
  expect(() => assetVersionManifestSchema.parse({ ...manifest(), evidence: [{ kind: "generation", entry_id: "missing", trust: "local-verified" }] })).toThrow();
});
