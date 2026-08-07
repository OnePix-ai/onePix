import {
  agentSessionIdSchema,
  agentTraceLinkSchema,
  type AgentTraceLinkV1,
} from "@onepix/agent-contracts";
import type { AgentTraceStore } from "@onepix/agent-planning";

import {
  AgentStoreError,
  canonicalAgentJson,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const namespace = "agent-traces";

function parseSessionId(value: unknown): string {
  const parsed = agentSessionIdSchema.safeParse(value);
  if (!parsed.success) throw new AgentStoreError("invalid_identifier");
  return parsed.data;
}

export class FileAgentTraceStore implements AgentTraceStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async get(agentSessionId: string): Promise<AgentTraceLinkV1 | undefined> {
    const id = parseSessionId(agentSessionId);
    return readAgentRecord(
      this.root,
      namespace,
      id,
      (value) => agentTraceLinkSchema.parse(value),
      (event) => event.agent_session_id,
    );
  }

  async append(rawEvent: AgentTraceLinkV1): Promise<void> {
    const event = agentTraceLinkSchema.parse(rawEvent);
    await withAgentRecordLease(
      this.root,
      namespace,
      event.agent_session_id,
      async () => {
        const current = await this.get(event.agent_session_id);
        if (current !== undefined) {
          if (canonicalAgentJson(current) === canonicalAgentJson(event)) return;
          throw new AgentStoreError("immutable_trace_conflict");
        }
        await writeAgentRecord(
          this.root,
          namespace,
          event.agent_session_id,
          event,
        );
      },
    );
  }
}
