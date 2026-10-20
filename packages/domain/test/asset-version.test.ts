import { describe, expect, it } from "vitest";
import { assetVersionRefSchema, assetVersionManifestSchema } from "../src/asset-version.js";

const hash = "a".repeat(64);
const identity = { scope: { kind: "global" }, asset_id: "asset_cup", revision: 1 };
const image = { id: "front", path: "media/front.png", digest: hash, byte_count: 100, media_type: "image/png", role: "media", required: true, metadata: { kind: "image", width: 64, height: 64 } };
const manifest = () => ({ schema_version: 1, asset: identity, name: "杯子", content: { kind: "media", entry_id: "front" }, entries: [image], evidence: [] });

describe("scoped immutable asset versions", () => {
  it("requires a project identity while permitting global media without subject views", () => {
    expect(assetVersionRefSchema.safeParse({ ...identity, digest: hash }).success).toBe(true);
    expect(assetVersionRefSchema.safeParse({ ...identity, scope: { kind: "project" }, digest: hash }).success).toBe(false);
    expect(assetVersionManifestSchema.parse(manifest()).content.kind).toBe("media");
  });
  it.each(["../x.png", "/tmp/x.png", "C:/x.png", "media/../x.png", "media/CON.png", "media/a\\b.png", "media/a.png.", "asset-manifest.v1.json"])("rejects unsafe or self-referential entry path %s", path => {
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [{ ...image, path }] }).success).toBe(false);
  });
  it("rejects case and Unicode normalized path collisions and duplicate entry IDs", () => {
    for (const second of [{ ...image, id: "other", path: "MEDIA/FRONT.PNG" }, { ...image, path: "media/other.png" }]) {
      expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [image, second] }).success).toBe(false);
    }
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [{ ...image, path: "media/é.png" }, { ...image, id: "other", path: "media/é.png" }] }).success).toBe(false);
  });
  it("requires real subject definition and view entries and never makes them optional", () => {
    const subject = { ...manifest(), content: { kind: "subject", definition_entry_id: "definition", view_entry_ids: ["front"], variant_entry_ids: [] } };
    expect(assetVersionManifestSchema.safeParse(subject).success).toBe(false);
    const definition = { id: "definition", path: "definition.json", digest: hash, byte_count: 80, media_type: "application/json", role: "definition", required: true, metadata: { kind: "json" } };
    const valid = { ...subject, entries: [definition, { ...image, role: "view" }] };
    expect(assetVersionManifestSchema.safeParse(valid).success).toBe(true);
    expect(assetVersionManifestSchema.safeParse({ ...valid, entries: [definition, { ...image, role: "view", required: false }] }).success).toBe(false);
  });
  it("bounds media, JSON, closure size and file count", () => {
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [{ ...image, byte_count: 16 * 1024 * 1024 }] }).success).toBe(true);
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [{ ...image, byte_count: 16 * 1024 * 1024 + 1 }] }).success).toBe(false);
    const entries = Array.from({ length: 129 }, (_, n) => ({ ...image, id: `image_${n}`, path: `media/${n}.png` }));
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), content: { kind: "media", entry_id: "image_0" }, entries }).success).toBe(false);
    const json = { ...image, media_type: "application/json", metadata: { kind: "json" }, byte_count: 1_000_001 };
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [json] }).success).toBe(false);
  });
  it("rejects unmeasured media metadata, MIME mismatch and future publication receipts", () => {
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [{ ...image, media_type: "audio/wav" }] }).success).toBe(false);
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), entries: [{ ...image, metadata: { kind: "image", width: 0, height: 1 } }] }).success).toBe(false);
    expect(assetVersionManifestSchema.safeParse({ ...manifest(), publication_receipt: hash }).success).toBe(false);
  });
});
