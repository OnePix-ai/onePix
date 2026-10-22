import {createHash} from "node:crypto";
import {readdir} from "node:fs/promises";
import {canonicalAgentJson,getExistingAgentRecordNamespaceReference,recordFileName} from "./agent-record-file.js";
import {readOnlyCreateOnlyAtomicJson} from "./atomic-json.js";
/** Pure authority read: missing namespaces, stranded links and corrupt records never create, repair or quarantine anything. */
export async function readOnlyAssetRecord<T>(root:string,namespace:string,id:string,parse:(raw:unknown)=>T,key:(value:T)=>string):Promise<T|undefined>{
 const directory=await getExistingAgentRecordNamespaceReference(root,namespace);if(!directory)return undefined;const name=recordFileName(id);
 const fence=async()=>{if((await readdir(directory.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("creation_context_evidence_quarantined");};await fence();
 const value=await readOnlyCreateOnlyAtomicJson(directory.path,name,raw=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).sort().join("|")!=="digest|record|schema_version")throw Error("record_envelope_invalid");
  const envelope=raw as {schema_version:unknown;digest:unknown;record:unknown};if(envelope.schema_version!==1||typeof envelope.digest!=="string"||createHash("sha256").update(canonicalAgentJson(envelope.record)).digest("hex")!==envelope.digest)throw Error("record_digest_invalid");const result=parse(envelope.record);if(key(result)!==id)throw Error("record_identifier_mismatch");return result;
 },directory.identity,1024*1024);
 await getExistingAgentRecordNamespaceReference(root,namespace,directory.identity);await fence();return value;
}
