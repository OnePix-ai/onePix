import {createHash} from "node:crypto";
import {readFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {pipelineCheckpointSchema,resourceRefSchema,artifactRecordSchema,artifactRefSchema,type TaskId} from "@onepix/domain";
import {pipelineRunCompositionRecordSchema,pipelineRunCompositionPublicationSchema} from "@onepix/application";

/** Read only original durable files; absence is a polling result, never reconstructed state. */
export async function originalMediaCheckpoint(profile:string,taskId:TaskId){
 const data=join(profile,"home/.onepix/runtime-v1/data"),task=join(data,"tasks",taskId);
 const observedRun=JSON.parse(await readFile(join(task,"run.json"),"utf8"));
 if(["failed","cancelled","interrupted"].includes(observedRun.status))throw Error(`original_checkpoint_premise_failed:${observedRun.status}:${JSON.stringify(observedRun.error)}`);
 const checkpointBytes=await readFile(join(task,"checkpoint.json")).catch(error=>{if((error as NodeJS.ErrnoException).code==="ENOENT")return undefined;throw error;});
 if(!checkpointBytes)return undefined;
 const checkpoint=pipelineCheckpointSchema.parse(JSON.parse(checkpointBytes.toString()));
 if(checkpoint.task_id!==taskId||checkpoint.completed_stage!=="produce_assets"||checkpoint.next_stage!=="post_production")return undefined;
 const directory=join(data,"agent/pipeline-run-compositions-v1");
 const records=await Promise.all((await readdir(directory)).filter(name=>name.endsWith(".json")).map(async name=>{const bytes=await readFile(join(directory,name));return {name,sha256:hash(bytes),value:JSON.parse(bytes.toString()) as {record:unknown}};}));
 const owners=records.flatMap(row=>{const parsed=pipelineRunCompositionRecordSchema.safeParse(row.value.record);return parsed.success&&parsed.data.run.task_id===taskId&&parsed.data.phase.kind==="storyboard"?[{...row,record:parsed.data}]:[];});
 const owner=owners.at(-1);if(!owner)return undefined;
 const publication=records.flatMap(row=>{const parsed=pipelineRunCompositionPublicationSchema.safeParse(row.value.record);return parsed.success&&parsed.data.id===owner.record.id?[{...row,record:parsed.data}]:[];}).at(-1);
 if(!publication)return undefined;
 const resource=async(raw:unknown)=>{const ref=resourceRefSchema.parse(raw);if(ref.task_id!==taskId)throw Error("original_receipt_task_mismatch");const bytes=await readFile(join(task,"resources",`j${ref.digest.slice(0,58)}.json`));if(hash(bytes)!==ref.digest)throw Error("original_receipt_bytes_mismatch");return {ref,sha256:hash(bytes),value:JSON.parse(bytes.toString())};};
 const receipt=await resource(publication.record.receipt_ref),video=await resource(receipt.value.video_receipt);
 const artifact=artifactRefSchema.parse(video.value.artifact),record=artifactRecordSchema.parse(video.value.record);
 if(artifact.task_id!==taskId||record.task_id!==taskId||artifact.kind!=="video"||artifact.digest!==record.sha256)throw Error("original_successful_media_mismatch");
 const media=await readFile(join(task,record.path));if(hash(media)!==record.sha256||media.length!==record.size)throw Error("original_media_bytes_mismatch");
 const runBytes=await readFile(join(task,"run.json")),run=JSON.parse(runBytes.toString());
 if(run.status!=="running")return undefined;
 return {observed_at:new Date().toISOString(),checkpoint:{sha256:hash(checkpointBytes),value:checkpoint},run:{sha256:hash(runBytes),value:run},owner,publication,receipt,video,media:{path:record.path,bytes:media.length,sha256:hash(media)}};
}
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
