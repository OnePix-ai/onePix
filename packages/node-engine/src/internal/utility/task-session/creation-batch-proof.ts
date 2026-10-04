import {batchCreateInputSchema,createBatchChildRequest,createStandardInput,canonicalCreationValue} from "@onepix/application";
import {pipelineRequestSchema,type PipelineRequestV1} from "@onepix/domain";
/** Reconstruct only from the immutable approved configuration, never current defaults. */
export function assertCreationBatchChildRequest(parentRequest:unknown,index:number,childRequest:PipelineRequestV1):void {
 const parent=parentRequest as {kind?:unknown;input?:unknown};
 if(parent?.kind!=="batch")throw Error("approved_batch_parent_missing");
 const batch=batchCreateInputSchema.parse(parent.input),topic=batch.topics[index];
 if(!Number.isSafeInteger(index)||index<0||topic===undefined||!batch.configuration.template)throw Error("approved_batch_derivation_unproven");
 const expected=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:createStandardInput(createBatchChildRequest(batch.configuration,topic,batch.title_prefix),{defaultTemplate:batch.configuration.template})});
 if(canonicalCreationValue(expected)!==canonicalCreationValue(childRequest))throw Error("approved_batch_child_request_mismatch");
}
