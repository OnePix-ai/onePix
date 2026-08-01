import {
  WorkflowTaskBindingStore,
  workflowTaskIdentityKey,
  type WorkflowTaskOwnership,
} from "../workflow/task-bindings.js";

export interface RunningHubTaskClaim extends WorkflowTaskOwnership {
  readonly token: object;
}

interface RunningHubTaskRecord {
  readonly identity_key: string;
  readonly ownership: WorkflowTaskOwnership;
  readonly reconciliation: boolean;
  readonly resolveTerminal: () => void;
  readonly terminal: Promise<void>;
  claim: object | undefined;
}

export class RunningHubTaskStateStore {
  readonly #records = new Map<string, RunningHubTaskRecord>();

  register(input: WorkflowTaskOwnership): Promise<void> {
    const identityKey = workflowTaskIdentityKey(input);
    if (this.#records.has(identityKey)) throw new TypeError("RunningHub task state already exists");
    let resolveTerminal: (() => void) | undefined;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    this.#records.set(identityKey, {
      identity_key: identityKey,
      ownership: input,
      reconciliation: false,
      terminal,
      resolveTerminal: resolveTerminal ?? (() => undefined),
      claim: undefined,
    });
    return terminal;
  }

  abandon(input: WorkflowTaskOwnership): void {
    const record = this.#matching(input);
    if (record === undefined) return;
    this.#records.delete(record.identity_key);
    record.resolveTerminal();
  }

  claim(input: WorkflowTaskOwnership): RunningHubTaskClaim | undefined {
    const record = this.#matching(input);
    if (record === undefined || record.claim !== undefined) return undefined;
    const token = {};
    record.claim = token;
    return Object.freeze({ ...input, token });
  }

  claimReconciliation(input: WorkflowTaskOwnership): RunningHubTaskClaim | undefined {
    const identityKey = workflowTaskIdentityKey(input);
    const existing = this.#records.get(identityKey);
    if (existing !== undefined) return undefined;
    let resolveTerminal: (() => void) | undefined;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    const token = {};
    this.#records.set(identityKey, {
      identity_key: identityKey,
      ownership: input,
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
      this.#records.delete(record.identity_key);
      record.resolveTerminal();
      return;
    }
    record.claim = undefined;
  }

  settle(claim: RunningHubTaskClaim): void {
    const record = this.#matching(claim);
    if (record?.claim !== claim.token) return;
    this.#records.delete(record.identity_key);
    record.resolveTerminal();
  }

  #matching(input: WorkflowTaskOwnership): RunningHubTaskRecord | undefined {
    const record = this.#records.get(workflowTaskIdentityKey(input));
    return record?.ownership.task_id === input.task_id ? record : undefined;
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
