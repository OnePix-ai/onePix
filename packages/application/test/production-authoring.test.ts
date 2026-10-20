import {expect,it} from "vitest";
import {resolveProductionAuthoringBindings} from "../src/creation/production-authoring.js";
import {productionAuthoringFixture} from "./production-authoring-fixture.js";
import {productionFixture,digest,json} from "./production-snapshot-fixture.js";
it("resolves declared angles to actual immutable generated view identities without inventing future digests",async()=>{
 const f=productionFixture(),result=await resolveProductionAuthoringBindings(productionAuthoringFixture(),f.packages,f.screenplay.value);
 expect(result.performances[0]!.views.map(row=>row.view_id)).toEqual(["A_front","B_front"]);expect(result.layouts[0]!.scene.view_id).toBe("room_front");expect(result.instances[0]!.view_set.digest).toBe(digest(f.packages[0]!.package.view_set));expect(result.characters[0]!.voice).toEqual(f.characters[0]!.voice);
});
it("refuses changed definitions, missing real angles and ambiguous retained candidates",async()=>{
 const f=productionFixture(),input=productionAuthoringFixture(),changed=structuredClone(f.packages);changed[0]!.definition.description="Different identity";await expect(resolveProductionAuthoringBindings(input,changed,f.screenplay.value)).rejects.toThrow("drama_asset_definition_changed");
 const absent=structuredClone(f.packages);absent[0]!.package.view_set.views=absent[0]!.package.view_set.views.filter(row=>row.angle!=="front");await expect(resolveProductionAuthoringBindings(input,absent,f.screenplay.value)).rejects.toThrow();
 const ambiguous=structuredClone(f.packages),view=ambiguous[0]!.package.view_set.views[0]!;ambiguous[0]!.package.view_set.views.push({...view,id:"another_front"});ambiguous[0]!.reference=json(ambiguous[0]!.package);await expect(resolveProductionAuthoringBindings(input,ambiguous,f.screenplay.value)).rejects.toThrow("asset_view_set_mismatch");
});
