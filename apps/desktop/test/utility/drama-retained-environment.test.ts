import {expect,it} from "vitest";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
import {resolveNativeDramaCapabilities} from "../../../../packages/node-engine/src/internal/utility/short-drama/capabilities.js";
const signal=new AbortController().signal;
it("retains exact production semantics for cold readonly evidence without constructing provider ports",async()=>{
 const {retainDramaEnvironment,readDramaEnvironment}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/environment.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");
 await retainDramaEnvironment(options,admission,options.lease,signal);const restored=await readDramaEnvironment(options,admission,signal);expect(restored.snapshot).toEqual(options.lease.snapshot);expect(resolveNativeDramaCapabilities(admission.request.input as never,restored)).toEqual(resolveNativeDramaCapabilities(admission.request.input as never,options.lease));expect(()=>restored.resolveImage({provider_id:"p",profile_id:"x",model_id:"y"})).toThrow("drama_evidence_readonly");expect(f.f.f.submits()).toBe(0);expect(f.requests).toHaveLength(0);
 const record=(await options.artifacts.list(admission.task_id)).find(row=>row.path==="production/stages/environment.json")!;f.f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(readDramaEnvironment(options,admission,signal)).rejects.toThrow();
});
