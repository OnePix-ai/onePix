import {expect,it} from "vitest";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
it("requires an immutable native final record before accepting a short-drama terminal event",async()=>{
 const {NativeDramaDeliveryOwner}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/delivery.js"),f=await dramaStoryboardHostFixture(),base=f.f.f.f,owner=new NativeDramaDeliveryOwner({...f.options,originalAdmission:async()=>base.f.admission,composition:()=>{throw Error("No publication without final record");}} as never);
 await expect(owner.verify(base.f.admission,{},new AbortController().signal)).rejects.toThrow("drama_delivery_final_record_missing");
});
