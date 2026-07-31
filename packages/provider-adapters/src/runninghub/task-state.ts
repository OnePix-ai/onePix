import { WorkflowTaskBindingStore } from "../workflow/task-bindings.js";

export interface RunningHubTaskClaim {
  readonly external_task_ref: string;
  readonly task_id: string;
  readonly token: object;
}

interface RunningHubTaskRecord {
  readonly external_task_ref: string;
  readonly reconciliation: boolean;
  readonly resolveTerminal: () => void;
  readonly task_id: string;
  readonly terminal: Promise<void>;
  claim: object | undefined;
}

export class RunningHubTaskStateStore {
  readonly #records = new Map<string, RunningHubTaskRecord>();

  register(input: { readonly external_task_ref: string; readonly task_id: string }): Promise<void> {
    if (this.#records.has(input.external_task_ref)) throw new TypeError("RunningHub task state already exists");
    let resolveTerminal: (() => void) | undefined;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    this.#records.set(input.external_task_ref, {
      ...input,
      reconciliation: false,
      terminal,
      resolveTerminal: resolveTerminal ?? (() => undefined),
      claim: undefined,
    });
    return terminal;
  }

  abandon(input: { readonly external_task_ref: string; readonly task_id: string }): void {
    const record = this.#matching(input);
    if (record === undefined) return;
    this.#records.delete(record.external_task_ref);
    record.resolveTerminal();
  }

  claim(input: { readonly external_task_ref: string; readonly task_id: string }): RunningHubTaskClaim | undefined {
    const record = this.#matching(input);
    if (record === undefined || record.claim !== undefined) return undefined;
    const token = {};
    record.claim = token;
    return Object.freeze({ ...input, token });
  }

  claimReconciliation(input: { readonly external_task_ref: string; readonly task_id: string }): RunningHubTaskClaim | undefined {
    const existing = this.#records.get(input.external_task_ref);
    if (existing !== undefined) return undefined;
    let resolveTerminal: (() => void) | undefined;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    const token = {};
    this.#records.set(input.external_task_ref, {
      ...input,
      reconciliation: true,
      terminal,
      resolveTerminal: resolveTerminal ?? (() => undefined),
      claim: token,
    });
    return Object.freeze({ ...input, token });
  }

  release(claim: RunningHubTaskClaim): void {
    const record = this.#matching(claim);
    if (record?.claim !== claim.token) return;
    if (record.reconciliation) {
      this.#records.delete(record.external_task_ref);
      record.resolveTerminal();
      return;
    }
    record.claim = undefined;
  }

  settle(claim: RunningHubTaskClaim): void {
    const record = this.#matching(claim);
    if (record?.claim !== claim.token) return;
    this.#records.delete(record.external_task_ref);
    record.resolveTerminal();
  }

  #matching(input: { readonly external_task_ref: string; readonly task_id: string }): RunningHubTaskRecord | undefined {
    const record = this.#records.get(input.external_task_ref);
    return record?.task_id === input.task_id ? record : undefined;
  }
}

const taskStores = new WeakMap<WorkflowTaskBindingStore, RunningHubTaskStateStore>();

export function taskStateFor(bindings: WorkflowTaskBindingStore): RunningHubTaskStateStore {
  const existing = taskStores.get(bindings);
  if (existing !== undefined) return existing;
  const created = new RunningHubTaskStateStore();
  taskStores.set(bindings, created);
  return created;
}
