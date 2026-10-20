import {expect,it,vi} from "vitest";
import type {FullPipelineCompositionPort} from "@onepix/pipelines";
import {artifactRefSchema,relativeArtifactPathSchema,resourceRefSchema,taskIdSchema} from "@onepix/domain";
import {buildResolvedStylePlan} from "@onepix/application";
import {stylePlanInputFixture,stylePlanDigest} from "../../../../packages/application/test/style-plan-fixture.js";
import {createDeferredFullPipelineCompositionPort} from "../../../../packages/node-engine/src/internal/utility/composition/deferred-full-pipeline-port.js";

it("forwards only the original late-bound local final timing owner",async()=>{
 let host:FullPipelineCompositionPort|undefined;const port=createDeferredFullPipelineCompositionPort(()=>host),request={task_id:"task_timing",pipeline_id:"standard" as const,context:{original:true}},signal=new AbortController().signal;
 expect(()=>port.resolveFinalTiming(request,signal)).toThrow(/not initialized/u);
 const resolve=vi.fn(async()=>undefined);host={compose:async()=>{throw Error("Unrelated effect");},resolveFinalTiming:resolve};
 expect(await port.resolveFinalTiming(request,signal)).toBeUndefined();expect(resolve).toHaveBeenCalledExactlyOnceWith(request,signal);
});

it("retains style planning and actual request evidence across late production host initialization",async()=>{
 let host:FullPipelineCompositionPort|undefined;
 const port=createDeferredFullPipelineCompositionPort(()=>host),input=stylePlanInputFixture(),plan=buildResolvedStylePlan(input,stylePlanDigest),signal=new AbortController().signal;
 const request={task_id:taskIdSchema.parse(input.task_id),pipeline_id:"standard" as const,context:{original:true},shots:input.shots};
 expect(()=>port.resolveStylePlan(request,signal)).toThrow(/not initialized/u);
 const resolve=vi.fn(async()=>plan),receipt=resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:input.task_id,digest:"c".repeat(64)}),record=vi.fn(async()=>receipt);
 host={compose:async()=>{throw Error("Unrelated composition must not run");},resolveStylePlan:resolve,recordStyleExecution:record};
 expect(await port.resolveStylePlan(request,signal)).toBe(plan);expect(resolve).toHaveBeenCalledExactlyOnceWith(request,signal);
 const submitted={task_id:request.task_id,shot_id:input.shots[0]!.id,plan_digest:plan.digest,request_kind:"image" as const,request:{prompt:"Original actual request"},artifact:artifactRefSchema.parse({schema_version:1,id:`art_${"a".repeat(26)}`,task_id:input.task_id,digest:"d".repeat(64),kind:"image"}),publication:{path:relativeArtifactPathSchema.parse("frames/0/image.png"),size:10}};
 expect(await port.recordStyleExecution(submitted,signal)).toBe(receipt);expect(record).toHaveBeenCalledExactlyOnceWith(submitted,signal);
});
