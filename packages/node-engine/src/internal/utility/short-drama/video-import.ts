import {artifactRefSchema} from "@onepix/domain";
import type {ArtifactStore,DramaVideoPorts} from "@onepix/application";
import type {TaskResourceStore} from "@onepix/persistence";
import type {NativeProductionFiles} from "./files.js";
interface Options {files:Pick<NativeProductionFiles,"resolveRecord">;artifacts:Pick<ArtifactStore,"withVerifiedSource">;resources:Pick<TaskResourceStore,"importProductionMedia">;authorize(signal:AbortSignal):Promise<void>;}
/** Copies exact owned bytes through the existing native resource owner; no raw path, new generation or independent source grant. */
export function createNativeProductionVideoImporter(options:Options):DramaVideoPorts["materializeVideo"]{
 return async(raw,signal)=>{
  signal.throwIfAborted();await options.authorize(signal);const artifact=artifactRefSchema.parse(raw);if(artifact.kind!=="video"||!options.artifacts.withVerifiedSource)throw Error("production_video_original_reader_required");
  const record=await options.files.resolveRecord(artifact,signal,512*1024*1024),resource=await options.artifacts.withVerifiedSource(record,source=>options.resources.importProductionMedia({task_id:artifact.task_id,kind:"video",media_type:"video/mp4",byte_count:record.size,expected_digest:artifact.digest,display_name:`source-${artifact.id}.mp4`,purpose:"storage",source,admit:()=>options.authorize(signal)},signal),signal);
  if(resource.task_id!==artifact.task_id||resource.digest!==artifact.digest)throw Error("production_video_import_changed");signal.throwIfAborted();return{artifact,resource,media_type:"video/mp4",byte_count:record.size};
 };
}
