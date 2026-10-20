import {dramaPresentationFixture} from "./drama-presentation-host-fixture.js";
import {expect,it} from "vitest";
import {shortDramaContextSchema} from "@onepix/pipelines";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
const signal=new AbortController().signal;
it("the native task factory uses the original admission and shared asset/speech owners from the existing recipe",async()=>{
 const {createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission;if("kind"in admission.request)throw Error("pipeline");
 const presentation=await dramaPresentationFixture(f.f.input.template);
 const standardTaskServices={create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets}}})};
 const factory=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,standardTaskServices:standardTaskServices as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>presentation,options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never}),created=factory.create(options.lease),context=shortDramaContextSchema.parse(await created.definition.createContext(admission.request.input as never,{taskId:admission.task_id} as never));
 const runtime={} as never;expect(created.definition.id).toBe("short-drama");await created.services.drama.preflight(context,signal,runtime);expect(asset.submits()).toBe(0);expect(f.requests).toHaveLength(0);
 context.screenplay=await created.services.drama.resolveScreenplay(context,signal,runtime);context.assets=await created.services.drama.prepareAssets(context,signal,runtime);context.dialogue=await created.services.drama.synthesizeDialogue(context,signal,runtime);context.storyboards=await created.services.drama.planStoryboards(context,signal,runtime);expect(asset.submits()).toBe(10);expect(f.requests).toHaveLength(2);
 await created.services.drama.planStoryboards(context,signal,runtime);expect(asset.submits()).toBe(10);expect(f.requests).toHaveLength(2);await expect(created.services.drama.preflight({...context,task_id:"task_xxxxxxxxxxxxxxxxxxxxxxxxxx"},signal,runtime)).rejects.toThrow("drama_service_original_admission");
});
it("refuses an unbound composition recipe before any paid asset, voice or board call",async()=>{
 const {createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission;if("kind"in admission.request)throw Error("pipeline");
 const factory=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,standardTaskServices:{create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets}}})} as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>({style:{kind:"style",scope:{kind:"global"},id:"controlled-rendering-style",revision:1,digest:"b".repeat(64)},recipes:[]}),options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never}),created=factory.create(options.lease),context=shortDramaContextSchema.parse(await created.definition.createContext(admission.request.input as never,{taskId:admission.task_id} as never));
 await expect(created.services.drama.preflight(context,signal,{} as never)).rejects.toThrow("drama_presentation_original_recipe");expect(asset.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});
