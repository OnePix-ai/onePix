import {createHash} from "node:crypto";
import {z} from "zod";
import {historicalCreationDocumentV2ArchiveSchema,readHistoricalCreation,taskSessionIdSchema,videoCreationDocumentSchema} from "@onepix/domain";
import {creationProductionPhasePublicationSchema,creationStateSchema,productionPlanSchema} from "@onepix/application";
import {readOnlyAtomicJsonBytes} from "./atomic-json.js";
import {AgentStoreError,canonicalAgentJson,getExistingAgentRecordNamespaceReference,recordFileName} from "./agent-record-file.js";
// Any is local to this read-only decoder so safeExtend retains the state's
// cross-field checks. No retired state is exposed for execution.
const historicalDocumentDecoder=z.union([historicalCreationDocumentV2ArchiveSchema,videoCreationDocumentSchema]);
const historicalDocumentField=z.any().refine(value=>historicalDocumentDecoder.safeParse(value).success,"invalid_historical_document");
// A sealed plan retains its own original document. Preserve the complete plan
// and phase contracts, including their cross-field checks, at every typed level.
const historicalPlanDecoder=productionPlanSchema.safeExtend({document:historicalDocumentField});
const historicalPhaseDecoder=creationProductionPhasePublicationSchema.safeExtend({production:z.lazy(()=>historicalPlanDecoder).optional()});
const retiredStateDecoder=creationStateSchema.safeExtend({document:historicalDocumentField,production_phase:historicalPhaseDecoder.optional()}).refine(state=>
 historicalCreationDocumentV2ArchiveSchema.safeParse(state.document).success||historicalCreationDocumentV2ArchiveSchema.safeParse(state.production_phase?.production?.document).success,
 "historical_v1_performance_required");
/** Decode identity only; a retired state is never returned as execution state. */
export function readRetiredCreationSessionIdentity(value:unknown){
 const retired=retiredStateDecoder.safeParse(value);return retired.success?retired.data.session:undefined;
}
const envelopeSchema=z.object({schema_version:z.literal(1),digest:z.string().regex(/^[a-f0-9]{64}$/u),record:z.unknown()}).strict();
const identitySchema=z.object({schema_version:z.union([z.literal(1),z.literal(2)]),session:z.object({task_session_id:taskSessionIdSchema}).passthrough(),document:z.unknown()}).passthrough();
/** Original data projection only. Never writes, migrates, or returns execution state. */
export class FileHistoricalCreationStore {
 private readonly root:string;
 constructor(root:string){this.root=root;}
 private async read(namespace:"creation-sessions-v1"|"creation-sessions-v2",id:string){
  const directory=await getExistingAgentRecordNamespaceReference(this.root,namespace);if(!directory)return undefined;
  const original=await readOnlyAtomicJsonBytes(directory.path,recordFileName(id),raw=>{
   const envelope=envelopeSchema.parse(raw);
   if(createHash("sha256").update(canonicalAgentJson(envelope.record)).digest("hex")!==envelope.digest)throw new AgentStoreError("historical_record_digest_mismatch");
   const record=identitySchema.parse(envelope.record);
   if(record.schema_version!==(namespace==="creation-sessions-v1"?1:2))throw new AgentStoreError("historical_record_version_mismatch");
   if(record.session.task_session_id!==id)throw new AgentStoreError("record_identifier_mismatch");return envelope.record;
  },directory.identity);
  await getExistingAgentRecordNamespaceReference(this.root,namespace,directory.identity);
  return original;
 }
 async get(rawId:string){
  const id=taskSessionIdSchema.parse(rawId),current=await this.read("creation-sessions-v2",id);
  if(current){
   if(creationStateSchema.safeParse(current.value).success)return undefined;
   const retired=readRetiredCreationSessionIdentity(current.value);if(!retired)return undefined;
   const {task_session_id,scope,project_id}=retired;
   return {...readHistoricalCreation(current.bytes),session:{task_session_id,scope,...(project_id?{project_id}:{})}};
  }
  const original=await this.read("creation-sessions-v1",id);
  return original?readHistoricalCreation(original.bytes):undefined;
 }
}
