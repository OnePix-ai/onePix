import {z} from "zod";
import {canonicalCreationValue} from "@onepix/application";
import {resourceRefSchema} from "@onepix/domain";
import {shortDramaPipelineOutputSchema,type ShortDramaPipelineOutputV1} from "@onepix/pipelines";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {DesktopCompositionHost} from "../composition/host.js";
import {NativeProductionStageStore} from "./records.js";
import type {VerifiedCompositionPublication} from "../media/composition-execution-service.js";
import {NativeProductionFiles} from "./files.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export const dramaFinalRecordSchema=z.object({output:shortDramaPipelineOutputSchema,composition:resourceRefSchema}).strict();
export function assertDramaDeliveryPublication(output:ShortDramaPipelineOutputV1,native:VerifiedCompositionPublication){
 if(!same(output.final_video,native.video.artifact)||!same(output.thumbnail,native.thumbnail.artifact)||!same(output.publication,native.receipt_ref)||
    !same(output.work,native.binding.work_ref)||!same(output.media_summary,native.video.probe))throw Error("drama_delivery_original_publication");
}
/** Terminal events are projections: only the immutable native final record and common publication establish delivery. */
export class NativeDramaDeliveryOwner {
 private readonly options:Pick<NativeDramaScreenplayOptions,"artifacts"|"resources"|"manifest"|"originalAdmission">&{composition():DesktopCompositionHost};
 constructor(options:NativeDramaDeliveryOwner["options"]){this.options=options;}
 async verify(admission:CreationAdmissionV2,raw:unknown,signal:AbortSignal){
  const options=this.options,record=await new NativeProductionStageStore({...options,admission}).read("final",signal);
  if(!record)throw Error("drama_delivery_final_record_missing");
  const final=dramaFinalRecordSchema.parse(record),output=shortDramaPipelineOutputSchema.parse(raw);
  if(!same(final.output,output)||output.task_id!==admission.task_id||"kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_delivery_original_output");
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{throw Error("drama_delivery_readonly");}}),publication=z.object({owner_id:z.string()}).passthrough().parse(await files.readJson(final.composition,signal)),verified=await options.composition().fullPipeline.readQualityPublication(publication.owner_id,signal),native=verified.publication;
  if(verified.owner.run.task_id!==admission.task_id||verified.owner.run.origin.kind!=="creation"||verified.owner.run.origin.operation_id!==admission.operation_id)throw Error("drama_delivery_original_publication");
  assertDramaDeliveryPublication(output,native);
  await files.readJson(output.assessment,signal);
  return output;
 }
}
