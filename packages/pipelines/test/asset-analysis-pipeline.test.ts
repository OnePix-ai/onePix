import {createHash} from "node:crypto";
import {artifactRefSchema,resourceRefSchema,DEFAULT_CREATION_ANALYSIS_LIMITS,type PipelineCheckpointV1} from "@onepix/domain";
import {canonicalCreationValue,creationAssetAnalysisInputSchema,type CreationAssetAnalysisPort} from "@onepix/application";
import {PipelineRunner} from "../src/runner.js";
import {expect,it} from "vitest";
import {createAssetAnalysisDefinition} from "../src/asset-analysis/definition.js";
import {validatePipelineDefinition} from "../src/definition.js";
it("provides an admitted analysis lifecycle that separates source materialization from analysis and verified result publication",()=>{
 const definition=createAssetAnalysisDefinition();
 expect(()=>validatePipelineDefinition(definition)).not.toThrow();
 expect(definition.id).toBe("asset.analysis");
 expect(definition.steps.map(step=>step.id)).toEqual(["setup_environment","analyze_assets","finalize"]);
});

it.each(["success","wrong-task","wrong-proof"] as const)("executes and verifies the exact analysis lifecycle: %s",async variant=>{
 const taskId="task_analysis",source={kind:"workspace-adoption" as const,origin:{id:`adoption_${"a".repeat(26)}`,receipt_digest:"a".repeat(64)},artifact:artifactRefSchema.parse({schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_source",kind:"image",digest:"b".repeat(64)})};
 const input=creationAssetAnalysisInputSchema.parse({comparisons:[],schema_version:2,source,mode:"vision",question:"Describe",authorization_digest:"c".repeat(64),limits:DEFAULT_CREATION_ANALYSIS_LIMITS,deadline:"2026-10-01T00:01:00Z"});
 const inputDigest=createHash("sha256").update(canonicalCreationValue(input)).digest("hex"),target=resourceRefSchema.parse({schema_version:1,task_id:taskId,id:`res_${"d".repeat(26)}`,digest:"b".repeat(64)});
 const proof={schema_version:2 as const,comparisons:[], source,target,task_session_id:`task_session_${"a".repeat(26)}`,work_id:"work1",role:"analysis-input" as const,byte_count:82,media_type:"image/png"};
 const output={schema_version:2 as const,task_id:taskId,result_ref:resourceRefSchema.parse({...target,id:`res_${"e".repeat(26)}`,digest:"e".repeat(64)}),input_digest:inputDigest};
 const calls:string[]=[],events:string[]=[];let checkpoint:PipelineCheckpointV1|undefined;
 const analysis:CreationAssetAnalysisPort={materialize:async()=>{calls.push("materialize");return variant==="wrong-task"?{...proof,target:resourceRefSchema.parse({...target,task_id:"task_other"})}:proof;},analyze:async()=>{calls.push("analyze");return output;},verify:async()=>{calls.push("verify");return {schema_version:2,task_id:taskId,input_digest:variant==="wrong-proof"?"f".repeat(64):inputDigest,source:proof,mode:"vision",provider_result_refs:[],description:"Observed",text:"Observed",basis:"model-derived",confidence:"unknown",coverage:{kind:"image",complete:true},diagnostics:[],adapter:{id:"fixture",version:"1.0.0"}};}};
 const runner=new PipelineRunner({clock:{now:()=>new Date("2026-10-01T00:00:00Z")},checkpointStore:{load:async()=>checkpoint,save:async value=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},pipelineEventSink:{emit:async event=>{events.push(event.type);}},traceSink:{emit:async()=>{}},requestHasher:{hash:async()=>"f".repeat(64)},sleeper:{sleep:async()=>{throw Error("no retry");}}});
 const execution=runner.run({taskId,input,definition:createAssetAnalysisDefinition(),services:{analysis},signal:new AbortController().signal});
 if(variant==="success"){const result=await execution;if(result.status!=="completed")throw Error("Expected completed pipeline");expect(result.output).toEqual(output);expect(events).toContain("pipeline.completed");expect(calls).toEqual(["materialize","analyze","verify"]);}
 else{await expect(execution).rejects.toThrow();expect(events).not.toContain("pipeline.completed");if(variant==="wrong-task")expect(calls).toEqual(["materialize"]);else expect(checkpoint).toBeDefined();}
});
