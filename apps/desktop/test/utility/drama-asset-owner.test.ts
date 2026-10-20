import {expect,it} from "vitest";
import {NativeAssetPreparationHost} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-services.js";
import {NativeDramaAssetOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/asset-owner.js";
import {dramaProductionHostFixture} from "./drama-production-host-fixture.js";
const signal=new AbortController().signal;
it("retains seven real reusable views and replays the original shared asset host without extra image calls",async()=>{
 const f=await dramaProductionHostFixture(),owner=new NativeDramaAssetOwner({...f.options,assets:new NativeAssetPreparationHost(f.f.hostOptions,f.f.lease as never)}),result=await owner.prepare(f.f.f.admission,signal);expect(result.packages.map(row=>row.package.view_set.views.length)).toEqual([3,3,1]);expect(f.f.submits()).toBe(7);expect(result.packages.every(row=>row.package.task_id===f.f.f.admission.task_id)).toBe(true);expect(await owner.prepare(f.f.f.admission,signal)).toEqual(result);expect(f.f.submits()).toBe(7);
 const view=result.packages[0]!.package.view_set.views[0]!,record=f.options.manifest.resolve(view.media)!;f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(owner.prepare(f.f.f.admission,signal)).rejects.toThrow();expect(f.f.submits()).toBe(7);
});
