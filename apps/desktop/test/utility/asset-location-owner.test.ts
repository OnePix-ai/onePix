import { expect, it } from "vitest";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { publishedAssetFixture } from "../../../../packages/persistence/test/asset-publication-fixture.js";
import { AssetLocationService } from "@onepix/application";
import { AssetLocationOwner } from "../../../../packages/node-engine/src/internal/utility/assets/location-owner.js";

it("verifies only the authorized managed closure and never changes the retained location", async () => {
 const test = await publishedAssetFixture();
 try {
  const signal = new AbortController().signal;
  const { version, publication_task_id } = test.publication;
  const location = await test.publications.loadLocation(version);
  let binding = location.binding;
  let authorized = true;
  const service = new AssetLocationService(new AssetLocationOwner({
   publications: test.publications,
   reader: test.managedStorage.packages,
   authorize: async () => {
    if (!authorized) throw Error("root_grant_denied");
    return binding;
   },
  }));

  await rename(test.scopeRoot, join(test.root, "moved"));
  await expect(service.verify(version, signal)).resolves.toEqual({ version, status: "available" });

  binding = { ...binding, identity: test.publication.root_binding.identity };
  await expect(service.verify(version, signal)).resolves.toEqual({ version, status: "root-unbound" });
  binding = location.binding;
  authorized = false;
  await expect(service.verify(version, signal)).rejects.toThrow("root_grant_denied");
  authorized = true;

  const entry = test.fixture.manifest.entries.find(row => row.id === "front")!;
  const file = join(test.tasksRoot, publication_task_id, entry.path);
  await writeFile(file, new Uint8Array([9, 9, 9]));
  await expect(service.verify(version, signal)).resolves.toEqual({ version, status: "changed" });
  await rm(file);
  await expect(service.verify(version, signal)).resolves.toEqual({ version, status: "missing" });
  await expect(test.publications.loadLocation(version)).resolves.toEqual(location);
  await expect(test.publications.findPublication(version)).resolves.toEqual(test.publication);
 } finally {
  await test.native.nativeSource.dispose();
  await rm(test.root, { recursive: true, force: true });
 }
});
