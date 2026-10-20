import {expect,it} from "vitest";
import {assetHostFixture as setup} from "./asset-preparation-host-fixture.js";
const signal=new AbortController().signal;

it("runs the native cup recipe through original accounted image services and delivers JSON plus three named views",async()=>{
 const f=await setup(),host=f.context.services.assets,task=f.f.admission.task_id;await host.preflight(task,f.input,signal);const sources=await host.normalize(task,f.input,signal),packages=await host.prepare(task,f.input,sources,signal),output=await host.deliver(task,f.input,packages,signal);await host.verify(task,f.input,packages,output,signal);
 expect(f.context.definition.id).toBe("asset-preparation");expect(f.submits()).toBe(3);expect(f.requests.map(row=>(row as {inputs:unknown[]}).inputs.length)).toEqual([0,1,1]);expect(packages[0]!.view_set.views.map(view=>view.angle)).toEqual(["front","left","top"]);expect(output.previews).toHaveLength(3);expect(output.packages).toHaveLength(1);expect(JSON.stringify(output)).not.toContain("final_video");
 const again=await host.prepare(task,f.input,sources,signal);expect(again).toEqual(packages);expect(f.submits()).toBe(3);
});
it("rejects incomplete routes and changed original inputs before the first media call",async()=>{
 const f=await setup(),host=f.context.services.assets;await expect(host.preflight(f.f.admission.task_id,{...f.input,image:{...f.input.image!,route_id:"invented"}},signal)).rejects.toThrow();expect(f.submits()).toBe(0);
 await expect(host.preflight("task_foreign",f.input,signal)).rejects.toThrow();expect(f.submits()).toBe(0);
});
