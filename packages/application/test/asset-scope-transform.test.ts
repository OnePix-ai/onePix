import { expect, it } from "vitest";
import { compileAssetScopeTransform } from "../src/assets/scope-transform.js";
import { assetAdoptionFixture, assetFixtureHash, assetFixtureByteHash } from "./asset-adoption-fixture.js";
import { assetVersionManifestSchema } from "@onepix/domain";

it("promotes only the selected asset closure under a new global identity without changing source bytes", async () => {
 const fixture = assetAdoptionFixture({ kind: "project", project_id: `project_${"a".repeat(26)}` });
 const source = assetVersionManifestSchema.parse({ ...fixture.manifest, entries: [...fixture.manifest.entries, { id: "unused_script", path: "private-script.json", digest: "0".repeat(64), byte_count: 100, media_type: "application/json", metadata: { kind: "json" }, role: "reproduction", required: false }] });
 const original = new TextDecoder().decode(fixture.bytes.definition);
 const result = await compileAssetScopeTransform({ source, source_version: { ...source.asset, digest: assetFixtureHash(source) }, target_scope: { kind: "global" }, target_asset_id: "global_cup", definition_bytes: new Map([["definition", fixture.bytes.definition]]) });
 expect(result.manifest.asset).toEqual({ scope: { kind: "global" }, asset_id: "global_cup", revision: 1 });
 expect(result.manifest.entries.map(entry => entry.id)).toEqual(["front", "definition"]);
 expect(result.manifest.derived_from).toEqual({ ...source.asset, digest: assetFixtureHash(source) });
 const changed = JSON.parse(new TextDecoder().decode(result.definition_overrides.get("definition")));
 expect(changed.asset_id).toBe("global_cup"); expect(changed.scope).toEqual({ kind: "global" });
 expect(changed.front).toEqual({ kind: "asset-entry", entry_id: "front" });
 expect(result.manifest.entries.find(entry => entry.id === "definition")?.digest).toBe(assetFixtureByteHash(result.definition_overrides.get("definition")!));
 expect(new TextDecoder().decode(fixture.bytes.definition)).toBe(original);
 expect(source.asset.scope.kind).toBe("project");
});
