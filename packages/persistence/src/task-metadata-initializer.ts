import { canonicalCreationValue } from "@onepix/application";
import { pipelineRequestSchema,taskMetadataSchema,taskRunSchema,taskWorkspaceRecordSchema,type PipelineRequestV1,type ResourceScope,type TaskRunV1 } from "@onepix/domain";
import { getExistingTaskDirectory,readAtomicJson,readCreateOnlyAtomicJson,writeAtomicCanonicalJsonIfAbsent,writeAtomicJson,validateTasksRoot,StorageFailure } from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Guarded create-only initialization; the desktop original owner grants this operation. */
export class FileTaskMetadataInitializer {
 readonly #root:string;
 constructor(tasksRoot:string){this.#root=validateTasksRoot(tasksRoot);}
 async #owned(run:TaskRunV1,request:PipelineRequestV1,scope:ResourceScope){
  const directory=await getExistingTaskDirectory(this.#root,run.task_id);if(!directory)throw new StorageFailure();
  const current=await readAtomicJson(directory.path,"run.json",v=>taskRunSchema.parse(v),directory.identity),workspace=await readAtomicJson(directory.path,"workspace.json",v=>taskWorkspaceRecordSchema.parse(v),directory.identity);
  if(!current||!workspace||!same(current,run)||current.status!=="running"||request.pipeline_id!==run.pipeline_id||request.pipeline_version!==run.pipeline_version||workspace.task_id!==run.task_id||(workspace.project_id?scope.kind!=="project"||scope.project_id!==workspace.project_id:scope.kind!=="global"))throw new StorageFailure();
  return directory;
 }
 async initialize(raw:{run:TaskRunV1;request:PipelineRequestV1;scope:ResourceScope}){
  const run=taskRunSchema.parse(raw.run),request=pipelineRequestSchema.parse(raw.request);
  return withProcessTaskLock(this.#root,run.task_id,async()=>{
   const directory=await this.#owned(run,request,raw.scope);
   const expected=taskMetadataSchema.parse({task_id:run.task_id,created_at:run.created_at,input:request.input,status:"running"});
   let metadata=await readCreateOnlyAtomicJson(directory.path,"metadata.json",v=>taskMetadataSchema.parse(v),directory.identity);
   if(!metadata){await writeAtomicCanonicalJsonIfAbsent(directory.path,"metadata.json",expected,directory.identity);metadata=await readCreateOnlyAtomicJson(directory.path,"metadata.json",v=>taskMetadataSchema.parse(v),directory.identity);}
   if(!metadata||metadata.task_id!==run.task_id||metadata.created_at!==run.created_at||!same(metadata.input,request.input))throw new StorageFailure();
   return metadata;
  });
 }
 /** Caller must first verify original common publication; initialization never calls this overwrite path. */
 async finalize(raw:{run:TaskRunV1;request:PipelineRequestV1;scope:ResourceScope;result:unknown;completed_at:string}){
  const run=taskRunSchema.parse(raw.run),request=pipelineRequestSchema.parse(raw.request);
  return withProcessTaskLock(this.#root,run.task_id,async()=>{
   const directory=await this.#owned(run,request,raw.scope),metadata=await readCreateOnlyAtomicJson(directory.path,"metadata.json",v=>taskMetadataSchema.parse(v),directory.identity);
   if(!metadata||metadata.task_id!==run.task_id||metadata.created_at!==run.created_at||!same(metadata.input,request.input))throw new StorageFailure();
   if(metadata.status==="completed"){if(!same(metadata.result,raw.result))throw new StorageFailure();return metadata;}
   const completed=taskMetadataSchema.parse({...metadata,status:"completed",result:raw.result,completed_at:raw.completed_at});await writeAtomicJson(directory.path,"metadata.json",completed,directory.identity);return completed;
  });
 }
}
