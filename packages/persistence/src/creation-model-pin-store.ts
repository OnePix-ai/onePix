import { readdir } from "node:fs/promises";
import { z } from "zod";
import { snapshotResourceOwnerInput } from "@onepix/application";
import { taskSessionIdSchema, sha256Schema } from "@onepix/domain";
import { agentRecordNamespaceReference, recordFileName, canonicalAgentJson, readAgentRecord, writeAgentRecord, withAgentRecordLease } from "./agent-record-file.js";

const namespace="creation-model-pins-v1";
const bindingSchema=z.object({task_session_id:taskSessionIdSchema,continuation_id:z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u),original_owner_digest:sha256Schema}).strict();
const envelopeSchema=bindingSchema.extend({schema_version:z.literal(1),created_at:z.iso.datetime(),model:z.json()}).strict();
export type CreationModelPinBinding=z.infer<typeof bindingSchema>;
export type CreationModelPin<T>=CreationModelPinBinding & {readonly schema_version:1;readonly created_at:string;readonly model:T};
const key=(binding:CreationModelPinBinding)=>canonicalAgentJson([binding.task_session_id,binding.continuation_id]);

/** Private immutable host evidence. The caller supplies the actual model validator;
 * this record never grants provider access or replaces original task authorization. */
export class FileCreationModelPinStore<T> {
  readonly #root:string;
  readonly #modelSchema:z.ZodType<T>;
  constructor(options:{readonly root:string;readonly modelSchema:z.ZodType<T>}) {
    if(typeof options.modelSchema?.parse!=="function")throw Error("creation_model_validator_required");
    this.#root=options.root;this.#modelSchema=options.modelSchema;
  }
  #parse(raw:unknown):CreationModelPin<T> {
    const value=snapshotResourceOwnerInput(raw,envelopeSchema);
    if(new TextEncoder().encode(canonicalAgentJson(value)).length>512*1024)throw Error("creation_model_pin_too_large");
    return {...value,model:this.#modelSchema.parse(value.model)};
  }
  async #read(binding:CreationModelPinBinding) {
    const identifier=key(binding),directory=await agentRecordNamespaceReference(this.#root,namespace),name=recordFileName(identifier);
    const fence=async()=>{if((await readdir(directory.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("creation_model_pin_quarantined");};
    await fence();
    const value=await readAgentRecord(this.#root,namespace,identifier,record=>this.#parse(record),key,directory.identity);
    // A concurrent reader may quarantine the original between the first fence and read.
    await fence();return value;
  }
  async get(raw:CreationModelPinBinding):Promise<CreationModelPin<T>|undefined> {
    const binding=snapshotResourceOwnerInput(raw,bindingSchema);
    const value=await this.#read(binding);
    if(value && value.original_owner_digest!==binding.original_owner_digest)throw Error("creation_model_pin_owner_mismatch");
    return value;
  }
  async save(raw:CreationModelPin<T>):Promise<CreationModelPin<T>> {
    const value=this.#parse(raw);
    // A validator may normalize data. Require its result to remain bounded JSON as well.
    const serialized=snapshotResourceOwnerInput(value,envelopeSchema);
    if(new TextEncoder().encode(canonicalAgentJson(serialized)).length>512*1024)throw Error("creation_model_pin_too_large");
    const binding=bindingSchema.parse({task_session_id:value.task_session_id,continuation_id:value.continuation_id,original_owner_digest:value.original_owner_digest});
    return withAgentRecordLease(this.#root,namespace,key(binding),async()=>{
      const previous=await this.#read(binding);
      if(previous){if(canonicalAgentJson(previous)!==canonicalAgentJson(serialized))throw Error("creation_model_pin_conflict");return previous;}
      await writeAgentRecord(this.#root,namespace,key(binding),serialized);
      return this.#parse(serialized);
    });
  }
}
