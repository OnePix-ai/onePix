import {
  agentSessionIdSchema,
  agentSessionSchema,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import type { AgentSessionStore } from "@onepix/agent-planning";

import {
  AgentStoreError,
  listAgentRecords,
  listSourceAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const namespace = "agent-sessions";

function parseSessionId(value: unknown): string {
  const parsed = agentSessionIdSchema.safeParse(value);
  if (!parsed.success) throw new AgentStoreError("invalid_identifier");
  return parsed.data;
}

export class FileAgentSessionStore implements AgentSessionStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async get(agentSessionId: string): Promise<AgentSessionV1 | undefined> {
    const id = parseSessionId(agentSessionId);
    return readAgentRecord(
      this.root,
      namespace,
      id,
      (value) => agentSessionSchema.parse(value),
      (session) => session.agent_session_id,
    );
  }

  async listReadOnly():Promise<readonly AgentSessionV1[]> {
    return listSourceAgentRecords(this.root,namespace,value=>agentSessionSchema.parse(value),session=>session.agent_session_id);
  }

  async list(): Promise<readonly AgentSessionV1[]> {
    const sessions = await listAgentRecords(
      this.root,
      namespace,
      (value) => agentSessionSchema.parse(value),
      (session) => session.agent_session_id,
    );
    return Object.freeze([...sessions].sort((left, right) =>
      left.agent_session_id.localeCompare(right.agent_session_id)
    ));
  }

  async save(
    rawSession: AgentSessionV1,
    expectedRevision: number | null,
  ): Promise<boolean> {
    const session = agentSessionSchema.parse(rawSession);
    if (
      expectedRevision !== null &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    ) {
      throw new AgentStoreError("invalid_revision");
    }
    return withAgentRecordLease(
      this.root,
      namespace,
      session.agent_session_id,
      async () => {
        const current = await this.get(session.agent_session_id);
        if (expectedRevision === null) {
          if (current !== undefined || session.revision !== 0) return false;
        } else if (
          current === undefined ||
          current.revision !== expectedRevision ||
          session.revision !== expectedRevision + 1
        ) {
          return false;
        }
        await writeAgentRecord(
          this.root,
          namespace,
          session.agent_session_id,
          session,
        );
        return true;
      },
    );
  }
}
