import {
  agentActivityLabelSchema,
  type AgentActivityEventV1,
} from "@onepix/agent-contracts";

type WithoutActivityEnvelope<Event> = Event extends unknown
  ? Omit<Event, "schema_version" | "sequence" | "timestamp">
  : never;

export type AgentActivityRecordInput = WithoutActivityEnvelope<AgentActivityEventV1>;

export interface AgentActivitySink {
  record(input: AgentActivityRecordInput): Promise<void> | void;
}

export function agentActivityId(
  agentSessionId: string,
  kind: AgentActivityRecordInput["kind"],
  attempt = 1,
): string {
  return `${agentSessionId}.${kind}${attempt === 1 ? "" : `.${attempt}`}`;
}

export function projectAgentActivityLabel(value: string, fallback: string): string {
  const parsed = agentActivityLabelSchema.safeParse(value);
  return parsed.success ? parsed.data : agentActivityLabelSchema.parse(fallback);
}

export async function recordAgentActivity(
  sink: AgentActivitySink | undefined,
  input: AgentActivityRecordInput,
): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink.record(input);
  } catch {
    // Process visibility is diagnostic and must never replace the primary Agent result.
  }
}
