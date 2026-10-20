import {expect,it} from "vitest";
import {assetPackageSchema,type PipelineCheckpointV1} from "@onepix/domain";
import {AssetPreparationService} from "../../application/src/creation/asset-preparation.js";
import {assetFixture,preparationPorts,resource,taskId} from "../../application/test/asset-preparation-fixture.js";
import {assetPreparationPipelineOutputSchema} from "../src/asset-preparation/contracts.js";
import {createAssetPreparationDefinition} from "../src/asset-preparation/definition.js";
import {validatePipelineDefinition} from "../src/definition.js";
import {PipelineRunner,pipelineRunResultSchema} from "../src/runner.js";
it("registers exactly the asset preparation lifecycle without Standard video stages",()=>{
 const definition=createAssetPreparationDefinition();expect(()=>validatePipelineDefinition(definition)).not.toThrow();expect(definition.steps.map(step=>step.id)).toEqual(["setup_environment","normalize_sources","prepare_assets","finalize"]);
});
it.each(["success","missing-view","foreign-task","interrupted"] as const)("delivers real typed packages with original checkpoint recovery: %s",async variant=>{
 const f=preparationPorts(),asset=assetFixture(),input={schema_version:1,work:asset.work,plan:{schema_version:1,id:"prepare",revision:0,assets:[asset.asset],publish:false},width:1024,height:1024,projection:"orthographic",framing:"full-subject",style:asset.style};
 const packages=[await new AssetPreparationService(f.ports).prepare(asset,new AbortController().signal)],calls:string[]=[],events:string[]=[];let checkpoint:PipelineCheckpointV1|undefined,interrupted=variant==="interrupted";
 const output=assetPreparationPipelineOutputSchema.parse({schema_version:1,task_id:taskId,manifest:resource("asset_manifest"),packages:[resource(packages[0])],previews:packages[0]!.view_set.views.map(view=>view.media)});
 const services={assets:{preflight:async()=>{calls.push("preflight");},normalize:async()=>{calls.push("normalize");return asset.asset.sources;},prepare:async()=>{calls.push("prepare");if(variant==="missing-view")return [{...packages[0]!,view_set:{...packages[0]!.view_set,views:[]}}];return packages;},deliver:async()=>{calls.push("deliver");if(interrupted){interrupted=false;throw Error("delivery interrupted");}return variant==="foreign-task"?{...output,task_id:"task_foreign"}:output;},verify:async()=>{calls.push("verify");},afterCheckpoint:async()=>undefined}};
 const runner=new PipelineRunner({clock:{now:()=>new Date("2026-10-21T00:00:00Z")},checkpointStore:{load:async()=>checkpoint,save:async value=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},pipelineEventSink:{emit:async event=>{events.push(event.type);}},traceSink:{emit:async()=>{}},requestHasher:{hash:async()=>"f".repeat(64)},sleeper:{sleep:async()=>{throw Error("no automatic retries");}}});
 const request={taskId,input,definition:createAssetPreparationDefinition(),services,signal:new AbortController().signal};const execute=(resume=false)=>resume?runner.resume(request):runner.run(request);
 if(variant==="missing-view"||variant==="foreign-task"){await expect(execute()).rejects.toThrow();expect(events).not.toContain("pipeline.completed");return;}
 if(variant==="interrupted"){await expect(execute()).rejects.toThrow("delivery interrupted");expect(checkpoint?.next_stage).toBe("finalize");}
 const completed=await execute(variant==="interrupted");expect(pipelineRunResultSchema.safeParse(completed).success).toBe(true);if(completed.status!=="completed")throw Error("expected asset completion");expect(completed.output).toEqual(output);expect(completed.output).not.toHaveProperty("final_video");expect(calls.filter(call=>call==="prepare")).toHaveLength(1);expect(assetPackageSchema.safeParse(packages[0]).success).toBe(true);
});
it("retains the original provider snapshot identity in an asset checkpoint",async()=>{
 const f=assetFixture(),input={schema_version:1,work:f.work,plan:{schema_version:1,id:"prepare",revision:0,assets:[f.asset],publish:false},width:1024,height:1024,projection:"orthographic",framing:"full-subject",style:f.style},trace={provider_snapshot_id:`provider_snapshot_${"a".repeat(64)}`,provider_snapshot_sha256:"a".repeat(64)};
 const definition=createAssetPreparationDefinition({provider_snapshot:trace as never});expect((await definition.createContext(definition.inputSchema.parse(input),{taskId} as never)).provider_snapshot).toEqual(trace);
});
