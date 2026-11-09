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

it("edits a selected identity into the next immutable revision and updates subject names", async () => {
 const fixture = assetAdoptionFixture({kind:"global"});
 const version = {...fixture.manifest.asset,digest:assetFixtureHash(fixture.manifest)};
 const result = await compileAssetScopeTransform({source:fixture.manifest,source_version:version,target_scope:version.scope,target_asset_id:version.asset_id,revision:version.revision+1,name:"Renamed cup",metadata:{description:"A ceramic cup",tags:["cup"]},definition_bytes:new Map([["definition",fixture.bytes.definition]])});
 expect(result.manifest.asset.revision).toBe(version.revision+1);
 expect(result.manifest.name).toBe("Renamed cup");
 expect(result.manifest.metadata).toEqual({description:"A ceramic cup",tags:["cup"]});
 expect(JSON.parse(new TextDecoder().decode(result.definition_overrides.get("definition"))).name).toBe("Renamed cup");
 expect(result.manifest.derived_from).toEqual(version);
 expect(fixture.manifest.name).toBe("Cup");
});

it("starts an independent global revision when promotion preserves the project asset ID", async () => {
 const fixture=assetAdoptionFixture({kind:"project",project_id:`project_${"a".repeat(26)}`});
 const source=assetVersionManifestSchema.parse({...fixture.manifest,asset:{...fixture.manifest.asset,revision:2}});
 const version={...source.asset,digest:assetFixtureHash(source)};
 const result=await compileAssetScopeTransform({source,source_version:version,target_scope:{kind:"global"},target_asset_id:source.asset.asset_id,definition_bytes:new Map([["definition",fixture.bytes.definition]])});
 expect(result.manifest.asset).toEqual({scope:{kind:"global"},asset_id:"cup",revision:1});
 expect(result.manifest.derived_from).toEqual(version);
 expect(JSON.parse(new TextDecoder().decode(result.definition_overrides.get("definition")))).toMatchObject({asset_id:"cup",scope:{kind:"global"}});
 expect(result.manifest.entries.find(entry=>entry.id==="front")).toEqual(source.entries.find(entry=>entry.id==="front"));
 expect(source.asset).toEqual({scope:fixture.manifest.asset.scope,asset_id:"cup",revision:2});
});

it("still requires the next revision for edits within the same scoped identity", async () => {
 const fixture=assetAdoptionFixture();
 await expect(compileAssetScopeTransform({source:fixture.manifest,source_version:fixture.publication.version,target_scope:{kind:"global"},target_asset_id:"cup",definition_bytes:new Map([["definition",fixture.bytes.definition]])})).rejects.toThrow("asset_scope_revision_conflict");
});
