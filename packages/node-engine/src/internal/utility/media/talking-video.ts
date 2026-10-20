import {onePixErrorRecordSchema} from "@onepix/domain";
import {videoGenerationRequestSchema,workflowSubmitRequestSchema,workflowSubmissionSchema,type VideoGenerationRequest,type WorkflowSubmitRequest} from "@onepix/model-ports";
import type {PipelineStepRuntime} from "@onepix/application";
import type {StandardServices,StandardCapabilityDescriptor} from "@onepix/pipelines";
const productionFailure=Object.freeze(onePixErrorRecordSchema.parse({code:"WORKFLOW_FAILED",message:"Provider workflow output is invalid",retryable:false}));
export async function collectOriginalWorkflow(
  key: string,
  request: ReturnType<typeof workflowSubmitRequestSchema.parse>,
  descriptor: Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>,
  standard: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
) {
  let externalRef = runtime.externalTaskRef(key);
  let register = false;
  if (externalRef === undefined) {
    const submission = workflowSubmissionSchema.parse(
      await standard.assets.submitWorkflow(request, signal),
    );
    if (
      submission.adapter.id !== descriptor.adapter.id ||
      submission.adapter.version !== descriptor.adapter.version
    ) {
      throw productionFailure;
    }
    externalRef = submission.external_task_ref;
    register = true;
  }
  try {
    if (register) await runtime.registerExternalTaskRef(key, externalRef);
    return await standard.assets.collectWorkflow({
      external_task_ref: externalRef,
      request,
    }, signal);
  } catch (error) {
    if (signal.aborted && descriptor.supports_cancel) {
      await standard.assets.cancelWorkflow({
        external_task_ref: externalRef,
        request,
      }, AbortSignal.timeout(5_000)).catch(() => undefined);
    }
    throw error;
  }
}

export async function invokeTalkingVideo(input:{kind:"direct";request:VideoGenerationRequest}|{kind:"workflow";key:string;request:WorkflowSubmitRequest;descriptor:Extract<StandardCapabilityDescriptor,{execution:"workflow"}>},standard:StandardServices,signal:AbortSignal,runtime:PipelineStepRuntime){
 signal.throwIfAborted();if(input.kind==="direct")return standard.assets.generateVideo(videoGenerationRequestSchema.parse(input.request),signal);
 return collectOriginalWorkflow(input.key,workflowSubmitRequestSchema.parse(input.request),input.descriptor,standard,signal,runtime);
}
