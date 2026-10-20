import {z} from "zod";
import {createHash} from "node:crypto";
import {imagePreviewSchema} from "@onepix/media";
import {resourceRefSchema} from "@onepix/domain";
import type {ArtifactStore,CreationAssetAnalysisInput,CreationMaterializationProof} from "@onepix/application";
import type {TaskResourceStore} from "@onepix/persistence";
import type {StandardMediaService} from "../standard/media-service.js";
export const comparisonPreviewsSchema=z.array(z.object({preview:imagePreviewSchema,resource:resourceRefSchema}).strict()).max(3);
interface Options {resources:TaskResourceStore;artifacts:Pick<ArtifactStore,"get"|"list">;media:Pick<StandardMediaService,"imagePreview">;}
/** Decode each reference under the same pixel limits as the primary before dispatching any model call. */
export async function prepareAnalysisComparisons(options:Options,taskId:string,input:CreationAssetAnalysisInput,source:CreationMaterializationProof,admit:()=>Promise<void>,signal:AbortSignal){
 const results=[];
 for(const [index,row] of source.comparisons.entries()){
  if(!row.proof.media_type.startsWith("image/"))throw Error("analysis_comparison_media_unavailable");
  const id=createHash("sha256").update(`${taskId}:${input.authorization_digest}:${row.proof.target.digest}:${index}`).digest("hex").slice(0,26);
  const preview=await options.media.imagePreview({kind:"imagePreview",operation:"decode_bounded_image",image:row.proof.target,output:{schema_version:1,task_id:taskId,id:`art_${id}`,kind:"image"}},signal,admit),bytes=await options.artifacts.get(taskId,preview.path);
  if(!bytes||createHash("sha256").update(bytes).digest("hex")!==preview.artifact.digest)throw Error("analysis_comparison_preview_changed");
  const resource=await options.resources.putDerivedMedia(taskId,{bytes,mediaType:"image/png",displayName:`comparison-${index+1}.png`},admit,signal);results.push({preview,resource});
 }
 return comparisonPreviewsSchema.parse(results);
}
export async function verifyAnalysisComparisons(options:Pick<Options,"resources"|"artifacts">,source:CreationMaterializationProof,raw:z.infer<typeof comparisonPreviewsSchema>,signal:AbortSignal){
 const rows=comparisonPreviewsSchema.parse(raw);if(rows.length!==source.comparisons.length)throw Error("analysis_comparison_proof_missing");
 for(const [index,{preview,resource}] of rows.entries()){
  const target=source.comparisons[index]!.proof.target,bytes=await options.resources.resolve(resource,signal),record=(await options.artifacts.list(resource.task_id)).find(row=>row.path===preview.path),artifact=await options.artifacts.get(resource.task_id,preview.path);
  if(preview.source_digest!==target.digest||resource.task_id!==target.task_id||preview.artifact.task_id!==target.task_id||preview.artifact.digest!==resource.digest||record?.sha256!==resource.digest||record.size!==bytes.size||bytes.mediaType!=="image/png"||!artifact||!Buffer.from(artifact).equals(Buffer.from(bytes.bytes)))throw Error("analysis_comparison_preview_changed");
 }
}
