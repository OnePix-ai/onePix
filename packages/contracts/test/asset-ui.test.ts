import {expect,it} from "vitest";
import {summarizeAssetManifest} from "../src/index.js";
import {assetAdoptionFixture} from "../../application/test/asset-adoption-fixture.js";
it("three declared views remain unassessed and cannot claim reuse or model support",()=>{
 const fixture=assetAdoptionFixture(),entry=fixture.manifest.entries[0]!,manifest={...fixture.manifest,content:{kind:"subject",definition_entry_id:"definition",view_entry_ids:["front","side","back"],variant_entry_ids:[]},entries:[...fixture.manifest.entries,{...entry,id:"side",path:"side.png"},{...entry,id:"back",path:"back.png"}]};
 expect(summarizeAssetManifest(manifest)).toMatchObject({declared_views:3,assessment:"unassessed",views_complete:"unverified",adoptable:"unverified",consumer_support:"unknown",selected:"unknown"});
 expect(summarizeAssetManifest({...manifest,entries:[]})).toBeUndefined();
});
