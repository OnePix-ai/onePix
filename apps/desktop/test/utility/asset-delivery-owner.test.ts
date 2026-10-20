import {expect,it} from "vitest";
import {NativeAssetDeliveryOwner} from "../../../../packages/node-engine/src/internal/utility/assets/delivery-owner.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
const signal=new AbortController().signal;
it("adopts native verified packages as an asset work without video fields and rejects altered terminal selections",async()=>{
 const f=await assetHostFixture(),host=f.context.services.assets,task=f.f.admission.task_id;await host.preflight(task,f.input,signal);const sources=await host.normalize(task,f.input,signal),packages=await host.prepare(task,f.input,sources,signal),output=await host.deliver(task,f.input,packages,signal),owner=new NativeAssetDeliveryOwner(f.nativeOptions);
 const document=await owner.verify(f.f.admission,output,signal);expect(document.work_kind).toBe("asset_preparation");if(document.work_kind!=="asset_preparation")throw Error("asset work");expect(document.packages).toEqual(output.packages);expect(document.artifacts.map(row=>row.id)).toEqual(packages.flatMap(pkg=>pkg.view_set.views.map(view=>view.id)));expect(document).not.toHaveProperty("timeline");expect(document.revision).toBe(1);
 await expect(owner.verify(f.f.admission,{...output,previews:output.previews.slice(0,2)},signal)).rejects.toThrow();expect(f.submits()).toBe(3);
});
it("rejects a complete forged package without its original retained native view node",async()=>{
 const f=await assetHostFixture(),host=f.context.services.assets,task=f.f.admission.task_id,sources=await host.normalize(task,f.input,signal),packages=await host.prepare(task,f.input,sources,signal),output=await host.deliver(task,f.input,packages,signal),owner=new NativeAssetDeliveryOwner(f.nativeOptions);f.records.delete(`production/asset-views/${packages[0]!.view_set.views[0]!.id}.json`);await expect(owner.verify(f.f.admission,output,signal)).rejects.toThrow("asset_delivery_original_view");expect(f.submits()).toBe(3);
});
