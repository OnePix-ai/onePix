import { createHash } from "node:crypto";
import { canonicalCreationValue, type ArtifactStore, type CreationSessionStore } from "@onepix/application";
import { artifactRefSchema } from "@onepix/domain";
import { FileCreationResearchStore, FileWorkspaceOwnerStore } from "@onepix/persistence";
/** Read-only imported-source authority. Imports never impersonate generation runs/checkpoints. */
export async function resolveCreationResearchArtifact(options:{root:string;sessions:CreationSessionStore;artifacts:Pick<ArtifactStore,"get">},sessionId:string,rawRef:unknown){
 const ref=artifactRefSchema.parse(rawRef),store=new FileCreationResearchStore(options.root,{now:()=>new Date()});
 if(!/^art_[a-f0-9]{26}$/u.test(ref.id))return undefined;
 const imported=await store.getImport(ref.task_id,`import_${ref.id.slice(4)}`);
 if(!imported)return undefined;
 const state=await options.sessions.get(sessionId),workspace=await new FileWorkspaceOwnerStore(options.root).get(sessionId),ledger=await store.get(imported.grant_id);
 const action=ledger?.operations.find(value=>value.operation_id===imported.operation_id);
 if(!state||!workspace||!ledger||!action||!imported.media||imported.task_session_id!==sessionId||ledger.grant.task_session_id!==sessionId||imported.work_id!==state.document.id||workspace.task_id!==ref.task_id||ledger.grant.work_id!==imported.work_id||ledger.grant.scope!==state.session.scope||ledger.grant.project_id!==state.session.project_id||imported.scope!==state.session.scope||imported.project_id!==state.session.project_id||action.input_digest!==imported.input_digest||action.tool_id!==`browser.${imported.source.kind}`||canonicalCreationValue(imported.media.artifact)!==canonicalCreationValue(ref))throw Error("research_import_artifact_owner_mismatch");
 const bytes=await options.artifacts.get(ref.task_id,imported.media.record.path);
 if(!bytes||bytes.byteLength!==imported.byte_count||createHash("sha256").update(bytes).digest("hex")!==ref.digest)throw Error("research_import_artifact_digest_mismatch");
 return imported;
}
