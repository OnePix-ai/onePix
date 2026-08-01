import {
  WorkflowTaskBindingStore,
  workflowTaskIdentityKey,
  type WorkflowTaskOwnership,
} from "../workflow/task-bindings.js";

type TaskOperation = "cancel" | "collect";

interface TaskRecord {
  readonly identity_key: string;
  readonly ownership: WorkflowTaskOwnership;
  readonly terminal: Promise<void>;
  readonly resolveTerminal: () => void;
  claim: { readonly operation: TaskOperation; readonly token: object } | undefined;
}

export interface ComfyUiTaskClaim extends WorkflowTaskOwnership {
  readonly operation: TaskOperation;
  readonly token: object;
}

export class ComfyUiTaskStateStore {
  readonly #records = new Map<string, TaskRecord>();

  register(input: WorkflowTaskOwnership): Promise<void> {
    const identityKey = workflowTaskIdentityKey(input);
    if (this.#records.has(identityKey)) throw new TypeError("ComfyUI task state already exists");
    let resolveTerminal: (() => void) | undefined;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    this.#records.set(identityKey, {
      identity_key: identityKey,
      ownership: input,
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

  claim(
    input: WorkflowTaskOwnership,
    operation: TaskOperation,
  ): ComfyUiTaskClaim | undefined {
    const record = this.#matching(input);
    if (record === undefined || record.claim !== undefined) return undefined;
    const token = {};
    record.claim = { operation, token };
    return Object.freeze({ ...input, operation, token });
  }

  release(claim: ComfyUiTaskClaim): void {
    const record = this.#matching(claim);
    if (record?.claim?.token === claim.token) record.claim = undefined;
  }

  settle(claim: ComfyUiTaskClaim): boolean {
    const record = this.#matching(claim);
    if (record?.claim?.token !== claim.token) return false;
    this.#records.delete(record.identity_key);
    record.resolveTerminal();
    return true;
  }

  #matching(input: WorkflowTaskOwnership): TaskRecord | undefined {
    const record = this.#records.get(workflowTaskIdentityKey(input));
    return record?.ownership.task_id === input.task_id ? record : undefined;
  }
}

const stores = new WeakMap<WorkflowTaskBindingStore, ComfyUiTaskStateStore>();

export function taskStateFor(bindings: WorkflowTaskBindingStore): ComfyUiTaskStateStore {
  const existing = stores.get(bindings);
  if (existing !== undefined) return existing;
  const created = new ComfyUiTaskStateStore();
  stores.set(bindings, created);
  return created;
}
