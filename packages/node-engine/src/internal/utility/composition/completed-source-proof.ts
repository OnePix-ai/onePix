import {createHash} from "node:crypto";
import {canonicalCreationValue,standardInputSchema,assetBasedInputSchema,type PipelineRunCompositionRecord} from "@onepix/application";
import {resourceRefSchema,type ResourceRef} from "@onepix/domain";
import type {FilePipelineSourceStore,TaskResourceStore} from "@onepix/persistence";
import {compositionDigest} from "../media/creation-composition-authority.js";

const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Immutable JSON only. Callers separately establish current authority/bytes or historical ownership. */
export async function readCompositionProofJson(resources:Pick<TaskResourceStore,"resolve">,raw:ResourceRef,taskId:string,signal:AbortSignal):Promise<unknown>{
 signal.throwIfAborted();const ref=resourceRefSchema.parse(raw);
 if(ref.task_id!==taskId)throw Error("pipeline_source_receipt_invalid");
 const resolved=await resources.resolve(ref,signal);signal.throwIfAborted();
 if(!same(resolved.reference,ref)||resolved.mediaType!=="application/json"||resolved.bytes.length!==resolved.size||createHash("sha256").update(resolved.bytes).digest("hex")!==ref.digest)throw Error("pipeline_source_receipt_invalid");
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resolved.bytes)) as unknown;
}
/** A completed original task-resource video proof; this never opens its original media or workspace. */
export async function readCompletedSourceReceiptProof(options:{resources:Pick<TaskResourceStore,"resolve">;store:Pick<FilePipelineSourceStore,"get"|"publication">},ref:ResourceRef,expected:PipelineRunCompositionRecord["run"],signal:AbortSignal){
 const receipt=await readCompositionProofJson(options.resources,ref,expected.task_id,signal);
 if(!receipt||typeof receipt!=="object"||!("id"in receipt)||typeof receipt.id!=="string")throw Error("pipeline_source_receipt_invalid");
 const owner=await options.store.get(receipt.id),publication=await options.store.publication(receipt.id);
 if(!owner||!publication||!same(publication.source_receipt,ref)||publication.owner_digest!==compositionDigest(owner)||
  !same(receipt,{schema_version:1,kind:"pipeline-source",id:owner.id,owner_digest:compositionDigest(owner)})||
  owner.phase!=="storyboard"||owner.feedback_derivation||owner.production_plan||owner.logical_selection||owner.selection.kind!=="task-resource"||owner.source.kind!=="task-resource"||
  owner.intended.artifact.kind!=="video"||owner.run.origin.kind!=="creation"||!same(owner.run,expected)||!same(owner.source.ref,owner.selection.ref)||
  !["standard","asset-based"].includes(owner.run.pipeline_id)||owner.run.pipeline_version!=="1.0.0"||owner.request.pipeline_id!==owner.run.pipeline_id||owner.request.pipeline_version!==owner.run.pipeline_version||
  owner.selection.ref.task_id!==owner.run.task_id||owner.intended.artifact.task_id!==owner.run.task_id||owner.intended.artifact.digest!==owner.selection.ref.digest||
  owner.id!==`source_${compositionDigest([owner.run,"storyboard",owner.selection,"video"])}`||owner.intended.artifact.id!==`art_${compositionDigest(owner.id).slice(0,26)}`||
  owner.request_digest!==compositionDigest(owner.request)||owner.checkpoint_digest!==compositionDigest(owner.checkpoint)||!same(owner.checkpoint.original_request,owner.request)||
  owner.checkpoint.request_sha256!==owner.request_digest||!same(owner.checkpoint.context.input,owner.request.input)||
  owner.checkpoint.task_id!==owner.run.task_id||owner.checkpoint.pipeline_id!==owner.run.pipeline_id||owner.checkpoint.pipeline_version!==owner.run.pipeline_version||owner.checkpoint.completed_stage!=="initialize_storyboard"||owner.checkpoint.next_stage!=="prepare_production"||
  !same(publication.artifact,owner.intended.artifact)||publication.record.task_id!==expected.task_id||publication.record.kind!=="video"||publication.record.sha256!==owner.intended.artifact.digest||publication.record.size!==owner.source.size||publication.record.path!==owner.intended.path)throw Error("pipeline_source_completed_receipt_mismatch");
 const extension=owner.source.media_type==="video/mp4"?"mp4":owner.source.media_type==="video/quicktime"?"mov":undefined;
 if(!extension||owner.intended.path!==`assets/${owner.intended.artifact.id}.${extension}`)throw Error("pipeline_source_completed_receipt_mismatch");
 const input=owner.run.pipeline_id==="standard"?standardInputSchema.parse(owner.request.input):assetBasedInputSchema.parse(owner.request.input),selection=owner.selection;
 if(!input.authoring?.shots?.some(shot=>shot.visual_kind==="video"&&same(shot.source,selection.ref))&&!("assets"in input&&input.assets.some(asset=>asset.kind==="video"&&same(asset.resource,selection.ref))))throw Error("pipeline_source_not_originally_selected");
 signal.throwIfAborted();return{owner,publication};
}
