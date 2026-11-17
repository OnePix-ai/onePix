import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { FsArtifactStore, FileMaterialManagementStore } from "@onepix/persistence";
import { expect, it } from "vitest";
import { harness, imageBytes } from "../../../../packages/media/test/composition-fixture.js";
import { NativeManualMaterialService } from "../../../../packages/node-engine/src/internal/utility/assets/manual-materials.js";
import { createNativeAssetMediaInspector } from "../../../../packages/node-engine/src/internal/utility/assets/media-inspector.js";
import { publishFictionalSeriesReference } from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement-material.js";
import { publishedAssetFixture } from "../../../../packages/persistence/test/asset-publication-fixture.js";

it("publishes the exact fictional reference bytes globally and reuses the same publication after restart", async () => {
  const fixture = await publishedAssetFixture();
  const media = await harness();
  try {
    const createdAt = "2026-11-12T00:00:00.000Z";
    const clock = { now: () => new Date(createdAt) };
    const check = async () => undefined;
    const signal = new AbortController().signal;
    let service: NativeManualMaterialService;
    const openService = (artifacts: FsArtifactStore) => new NativeManualMaterialService({
      root: fixture.root,
      store: new FileMaterialManagementStore(fixture.root),
      artifacts,
      workspaces: fixture.workspaces,
      clock,
      verifyStaged: fixture.managedStorage.verifyStaged.bind(fixture.managedStorage),
      packages: fixture.managedStorage.packages,
      rootBinding: fixture.managedStorage.binding.bind(fixture.managedStorage),
      inspect: createNativeAssetMediaInspector({ artifacts, runtime: async () => media.runtime, utilityRoot: media.root }),
    });
    const bytes = imageBytes([27, 133, 209], 160, 90, true);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const request = { grant: "example-fictional-reference-grant", createdAt, bytes, digest, check };
    service = openService(fixture.artifacts);
    const saved = await publishFictionalSeriesReference({ ...request, materials: service, artifacts: fixture.artifacts }, signal);
    expect(saved).toMatchObject({ scope: { kind: "global" }, revision: 1 });
    const publication = await fixture.publications.findPublication(saved);
    const manifest = await fixture.managedStorage.packages.open(publication, signal);
    const entry = manifest.entries.find(row => row.id === "media");
    expect(entry).toMatchObject({
      digest, byte_count: bytes.length, media_type: "image/png", metadata: { kind: "image", width: 160, height: 90 },
    });
    if (!entry) throw Error("published PNG entry missing");
    expect(Buffer.from(await fixture.managedStorage.packages.readEntry(publication, entry, signal))).toEqual(Buffer.from(bytes));

    const restartedArtifacts = new FsArtifactStore(fixture.tasksRoot, clock);
    service = openService(restartedArtifacts);
    const retry = { ...request, materials: service, artifacts: restartedArtifacts };
    expect(await publishFictionalSeriesReference(retry, signal)).toEqual(saved);
    const changed = imageBytes([60, 150, 225], 160, 90, true);
    await expect(publishFictionalSeriesReference({
      ...retry, bytes: changed, digest: createHash("sha256").update(changed).digest("hex"),
    }, signal)).rejects.toThrow("series_supplement_reference_bytes");
    const catalog = await service.catalog.list({ kind: "global" });
    expect(catalog.entries.map(row => ({ version: row.version, selected: row.selected }))).toEqual([
      { version: saved, selected: true },
    ]);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
    await rm(media.root, { recursive: true, force: true });
  }
}, 120_000);
