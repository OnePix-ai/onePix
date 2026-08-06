export interface M9GatePhase {
  readonly command: string;
  readonly exitCode: number;
}

export interface M9GateResult {
  readonly local_status: "LOCAL_PASS" | "LOCAL_FAIL";
  readonly phases: readonly M9GatePhase[];
  readonly schema_version: 1;
}

export interface M9GateOptions {
  readonly run?: (command: string) => Promise<number>;
  readonly repositoryRoot?: string;
}

export const M9_GATE_COMMANDS: readonly string[];

export function runM9Gate(options?: M9GateOptions): Promise<M9GateResult>;
