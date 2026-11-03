import { expect, it } from "vitest";
import { AssetAdoptionService, assetAdoptionAdmissionSchema } from "../src/assets/adoption-service.js";
import { assetAdoptionFixture, assetFixtureHash } from "./asset-adoption-fixture.js";
import { resourceRefSchema } from "@onepix/domain";

it.each(["source", "target"])("refuses adoption when the %s scope has no original grant", async denied => {
 const fixture = assetAdoptionFixture(); let writes = 0;
 const service = new AssetAdoptionService({ authority: { admit: async () => { throw Error(`asset_${denied}_scope_denied`); }, revalidate: async () => undefined }, store: { reject:async()=>{throw Error("unexpected rejection");}, load: async () => undefined, reserve: async () => { writes++; throw Error("unexpected"); }, recordEntry: async () => { writes++; throw Error("unexpected"); }, commit: async () => { throw Error("unexpected"); } }, source: { open: async () => fixture, read: async () => fixture.bytes.front }, target: { write: async () => { writes++; throw Error("unexpected"); }, verify: async () => undefined } });
 await expect(service.adopt(fixture.request, new AbortController().signal)).rejects.toThrow(`asset_${denied}_scope_denied`);
 expect(writes).toBe(0);
});
it("rejects a foreign target task reference rather than relabeling the source", async () => {
 const fixture = assetAdoptionFixture();
 const admission = assetAdoptionAdmissionSchema.parse({ schema_version: 1, request: fixture.request, request_digest: assetFixtureHash(fixture.request), source_authorization_digest: "e".repeat(64), target_admission_digest: "f".repeat(64), source_root: fixture.publication.root_binding });
 let committed = false;
 const service = new AssetAdoptionService({ authority: { admit: async () => admission, revalidate: async () => undefined }, store: { reject:async()=>{throw Error("unexpected rejection");}, load: async () => undefined, reserve: async () => ({ schema_version: 1, id: fixture.request.id, admission, entries: [] }), recordEntry: async () => { throw Error("unexpected"); }, commit: async () => { committed = true; throw Error("unexpected"); } }, source: { open: async () => fixture, read: async (_admission, entry) => fixture.bytes[entry.id as keyof typeof fixture.bytes] }, target: { write: async (_admission, entry) => resourceRefSchema.parse({ schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: fixture.publication.source_task_id, digest: entry.digest }), verify: async () => undefined } });
 await expect(service.adopt(fixture.request, new AbortController().signal)).rejects.toThrow("asset_adoption_target_mismatch");
 expect(committed).toBe(false);
});
