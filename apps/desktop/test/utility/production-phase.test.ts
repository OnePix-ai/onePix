import { expect,it } from "vitest";
import * as host from "../../src/utility/composition/production-phase.js";

it("requires the identical durable preparation checkpoint before source or render effects",async()=>{
 const effects:string[]=[];
 const options={checkpoints:{load:async()=>undefined},tasks:{loadRun:async()=>undefined},resources:{putJson:async()=>{effects.push("write");}},artifacts:{put:async()=>{effects.push("artifact");}}};
 const api=host as unknown as {DesktopProductionPhaseService:new(options:unknown)=>{prepare:(input:unknown,signal:AbortSignal)=>Promise<unknown>}};
 expect(api.DesktopProductionPhaseService).toBeTypeOf("function");
 await expect(new api.DesktopProductionPhaseService(options).prepare({task_id:"task_original"},new AbortController().signal)).rejects.toThrow(/checkpoint/u);
 expect(effects).toEqual([]);
});

it("resolves production only from the identical durable original prepare checkpoint before any host projection effect",async()=>{
 let calls=0;const options={checkpoints:{load:async()=>undefined},resolveProduction:async()=>{calls++;throw Error("must not resolve");}};
 const service=new host.DesktopProductionPhaseService(options as never);
 const api=service as unknown as {resolveProduction:(input:unknown,signal:AbortSignal)=>Promise<unknown>};expect(api.resolveProduction).toBeTypeOf("function");
 await expect(api.resolveProduction({task_id:"task_original",pipeline_id:"standard",context:{}},new AbortController().signal)).rejects.toThrow(/checkpoint/u);expect(calls).toBe(0);
});
