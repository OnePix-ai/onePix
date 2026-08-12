export interface AgentCreationGatePhase {
  readonly command: string;
  readonly exitCode: number;
}

export interface AgentCreationGateResult {
  readonly local_status: "LOCAL_PASS" | "LOCAL_FAIL";
  readonly phases: readonly AgentCreationGatePhase[];
  readonly schema_version: 1;
}

export interface AgentCreationGateOptions {
  readonly run?: (command: string) => Promise<number>;
  readonly repositoryRoot?: string;
}

export const AGENT_CREATION_GATE_COMMANDS: readonly string[];

export function runAgentCreationGate(
  options?: AgentCreationGateOptions,
): Promise<AgentCreationGateResult>;
