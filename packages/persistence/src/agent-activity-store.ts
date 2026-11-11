import {
  MAX_AGENT_ACTIVITIES,
  agentActivityEventSchema,
  agentActivitySnapshotSchema,
  agentSessionIdSchema,
  type AgentActivityEventV1,
  type AgentActivitySnapshotV1,
} from "@onepix/agent-contracts";

import {
  AgentStoreError,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const namespace = "agent-activities";
const terminalStatuses = new Set(["completed", "failed", "interrupted", "skipped"]);

function parseSessionId(value: unknown): string {
  const parsed = agentSessionIdSchema.safeParse(value);
  if (!parsed.success) throw new AgentStoreError("invalid_identifier");
  return parsed.data;
}

function emptySnapshot(agentSessionId: string): AgentActivitySnapshotV1 {
  return agentActivitySnapshotSchema.parse({
    activities: [],
    agent_session_id: agentSessionId,
    last_sequence: 0,
    schema_version: 1,
  });
}

function replaceActivity(
  snapshot: AgentActivitySnapshotV1,
  event: AgentActivityEventV1,
): AgentActivitySnapshotV1 {
  const current = snapshot.activities.find(
    (activity) => activity.activity_id === event.activity_id,
  );
  if (event.sequence <= snapshot.last_sequence) {
    throw new AgentStoreError("stale_activity_sequence");
  }
  if (current !== undefined && terminalStatuses.has(current.status) && event.status === "running") {
    throw new AgentStoreError("terminal_activity_regression");
  }
  if (current === undefined && snapshot.activities.length >= MAX_AGENT_ACTIVITIES) {
    throw new AgentStoreError("activity_limit_exceeded");
  }
  return agentActivitySnapshotSchema.parse({
    activities: [
      ...snapshot.activities.filter(
        (activity) => activity.activity_id !== event.activity_id,
      ),
      event,
    ].sort((left, right) => left.sequence - right.sequence),
    agent_session_id: snapshot.agent_session_id,
    last_sequence: event.sequence,
    schema_version: 1,
  });
}

export class FileAgentActivityStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async get(agentSessionId: string): Promise<AgentActivitySnapshotV1 | undefined> {
    const id = parseSessionId(agentSessionId);
    return readAgentRecord(
      this.root,
      namespace,
      id,
      (value) => agentActivitySnapshotSchema.parse(value),
      (snapshot) => snapshot.agent_session_id,
    );
  }

  async append(rawEvent: AgentActivityEventV1): Promise<AgentActivitySnapshotV1> {
    const event = agentActivityEventSchema.parse(rawEvent);
    return withAgentRecordLease(
      this.root,
      namespace,
      event.agent_session_id,
      async () => {
        const current = await this.get(event.agent_session_id) ??
          emptySnapshot(event.agent_session_id);
        const next = replaceActivity(current, event);
        await writeAgentRecord(
          this.root,
          namespace,
          event.agent_session_id,
          next,
        );
        return next;
      },
    );
  }

  async interruptOpen(
    agentSessionId: string,
    timestamp: string,
  ): Promise<AgentActivitySnapshotV1 | undefined> {
    const id = parseSessionId(agentSessionId);
    return withAgentRecordLease(this.root, namespace, id, async () => {
      const current = await this.get(id);
      if (current === undefined) return undefined;
      let next = current;
      for (const activity of current.activities) {
        if (activity.kind === "memory_loading" || activity.status !== "running") continue;
        next = replaceActivity(next, agentActivityEventSchema.parse({
          ...activity,
          sequence: next.last_sequence + 1,
          status: "interrupted",
          timestamp,
        }));
      }
      if (next === current) return current;
      await writeAgentRecord(this.root, namespace, id, next);
      return next;
    });
  }
}
