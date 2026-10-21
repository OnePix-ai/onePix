import {createHash} from "node:crypto";
import {z} from "zod";
import {readHistoricalCreation,taskSessionIdSchema} from "@onepix/domain";
import {readCreateOnlyAtomicJsonBytes} from "./atomic-json.js";
import {AgentStoreError,canonicalAgentJson,getExistingAgentRecordNamespaceReference,recordFileName} from "./agent-record-file.js";
const namespace="creation-sessions-v1";
/** A read-only data adapter. It never writes V2 fields into a V1 authority or returns execution state. */
export class FileHistoricalCreationStore {
 private readonly root:string;
 constructor(root:string){this.root=root;}
 async get(rawId:string){
  const id=taskSessionIdSchema.parse(rawId),directory=await getExistingAgentRecordNamespaceReference(this.root,namespace);if(!directory)return undefined;
  const original=await readCreateOnlyAtomicJsonBytes(directory.path,recordFileName(id),raw=>{
   const envelope=z.object({schema_version:z.literal(1),digest:z.string().regex(/^[a-f0-9]{64}$/u),record:z.unknown()}).strict().parse(raw);
   if(createHash("sha256").update(canonicalAgentJson(envelope.record)).digest("hex")!==envelope.digest)throw new AgentStoreError("historical_record_digest_mismatch");
   const record=z.object({schema_version:z.literal(1),session:z.object({task_session_id:taskSessionIdSchema}).passthrough(),document:z.unknown()}).passthrough().parse(envelope.record);
   if(record.session.task_session_id!==id)throw new AgentStoreError("record_identifier_mismatch");return record;
  },directory.identity);
  await getExistingAgentRecordNamespaceReference(this.root,namespace,directory.identity);
  return original?readHistoricalCreation(original.bytes):undefined;
 }
}
