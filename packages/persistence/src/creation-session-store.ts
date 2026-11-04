import {FileHistoricalCreationStore,readRetiredCreationSessionIdentity} from "./creation-history-store.js";
import { readdir } from "node:fs/promises";
import { creationDocumentSchema, taskSessionIdSchema, type TaskSessionId } from "@onepix/domain";
import {
  creationStateSchema,
  checkCreationCommitAdmission,
  type CreationCommitAdmission,
  type CreationStateV2,
  type CreationSessionStore,
} from "@onepix/application";
import {
  AgentStoreError,
  getExistingAgentRecordNamespaceReference,
  recordFileName,
  canonicalAgentJson,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";
const sessions = "creation-sessions-v2";
const documents = "creation-documents-v2";
function parseSnapshot(value: unknown) {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "document,task_session_id") {
    throw new AgentStoreError("invalid_document_snapshot");
  }
  const raw = value as {
    task_session_id: unknown;
    document: unknown;
  };
  return {
    task_session_id: taskSessionIdSchema.parse(raw.task_session_id),
    document: creationDocumentSchema.parse(raw.document)
  };
}
function checkRevision(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AgentStoreError("invalid_revision");
  }
}
export class FileCreationSessionStore implements CreationSessionStore {
  readonly root: string;
  private readonly ownedAdmission: (() => CreationCommitAdmission) | undefined;
  constructor(root: string, ownedAdmission?: () => CreationCommitAdmission) {
    this.root = root;
    this.ownedAdmission = ownedAdmission;
  }
  getHistorical(raw:TaskSessionId){return new FileHistoricalCreationStore(this.root).get(raw);}
  async get(raw: TaskSessionId) {
    const id = taskSessionIdSchema.parse(raw);
    const directory = await getExistingAgentRecordNamespaceReference(this.root, sessions);
    if (directory === undefined) {if(await this.getHistorical(id))throw new AgentStoreError("historical_creation_read_only");return undefined;}
    const prefix = recordFileName(id) + ".";
    if ((await readdir(directory.path)).some(name => name.startsWith(prefix) && name.endsWith(".bad"))) {
      throw new AgentStoreError("record_quarantined");
    }
    // Classify the same authenticated record that the active reader sees. Only
    // unrecognized invalid state may enter its existing corruption quarantine.
    const current=await readAgentRecord(this.root,sessions,id,value=>{
      const active=creationStateSchema.safeParse(value);
      if(active.success)return{kind:"active" as const,task_session_id:active.data.session.task_session_id,state:active.data};
      const retired=readRetiredCreationSessionIdentity(value);
      if(retired)return{kind:"historical" as const,task_session_id:retired.task_session_id};
      throw active.error;
    },record=>record.task_session_id,directory.identity);
    if(current?.kind==="historical"||!current&&await this.getHistorical(id))throw new AgentStoreError("historical_creation_read_only");return current?.state;
  }
  async getDocument(raw: TaskSessionId, revision: number) {
    const id = taskSessionIdSchema.parse(raw);
    checkRevision(revision);
    const state = await this.get(id);
    if (!state || revision > state.document.revision) {
      return undefined;
    }
    const snapshot = await readAgentRecord(this.root, documents, `${id}:${revision}`, parseSnapshot, snapshot => `${snapshot.task_session_id}:${snapshot.document.revision}`);
    if (!snapshot || snapshot.document.id !== state.document.id) {
      throw new AgentStoreError("missing_document_snapshot");
    }
    return snapshot.document;
  }
  async save(raw: CreationStateV2, expectedRevision: number | null, admission?: CreationCommitAdmission): Promise<boolean> {
    const originalAdmission = admission ?? this.ownedAdmission?.();
    const publication = originalAdmission ? {
      check: () => checkCreationCommitAdmission(originalAdmission),
      assertActive: () => { originalAdmission.signal.throwIfAborted(); originalAdmission.assertActive?.(); },
    } : undefined;
    const state = creationStateSchema.parse(raw);
    if (expectedRevision !== null) {
      checkRevision(expectedRevision);
    }
    const id = state.session.task_session_id;
    return withAgentRecordLease(this.root, sessions, id, async () => {
      const current = await this.get(id);
      if (expectedRevision === null) {
        if (current || state.revision !== 0) {
          return false;
        }
        if (state.document.revision !== 0) {
          throw new AgentStoreError("invalid_document_revision");
        }
      }
      else {
        if (current?.revision !== expectedRevision || state.revision !== expectedRevision + 1) {
          return false;
        }
      }
      if (current) {
        if (state.document.id !== current.document.id || state.session.scope !== current.session.scope || state.session.project_id !== current.session.project_id) {
          throw new AgentStoreError("record_identifier_mismatch");
        }
        const delta = state.document.revision - current.document.revision;
        if (delta !== 0 && delta !== 1) {
          throw new AgentStoreError("invalid_document_revision");
        }
        if (delta === 0 && canonicalAgentJson(state.document) !== canonicalAgentJson(current.document)) {
          throw new AgentStoreError("immutable_document_revision");
        }
        const committed = await this.getDocument(id, current.document.revision);
        if (canonicalAgentJson(committed) !== canonicalAgentJson(current.document)) {
          throw new AgentStoreError("immutable_document_revision");
        }
      }
      // Anything above the aggregate pointer is an uncommitted orphan and is replaceable.
      if (!current || state.document.revision > current.document.revision) {
        await writeAgentRecord(this.root, documents, `${id}:${state.document.revision}`, {
          task_session_id: id,
          document: state.document
        }, publication);
      }
      await writeAgentRecord(this.root, sessions, id, state, publication);
      return true;
    });
  }
}
