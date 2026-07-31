import { WorkflowTaskBindingStore } from "../workflow/task-bindings.js";

type TaskOperation = "cancel" | "collect";

interface TaskRecord {
  readonly external_task_ref: string;
  readonly task_id: string;
  readonly terminal: Promise<void>;
  readonly resolveTerminal: () => void;
  claim: { readonly operation: TaskOperation; readonly token: object } | undefined;
}

export interface ComfyUiTaskClaim {
  readonly external_task_ref: string;
  readonly operation: TaskOperation;
  readonly task_id: string;
  readonly token: object;
}

export class ComfyUiTaskStateStore {
  readonly #records = new Map<string, TaskRecord>();

  register(input: { readonly external_task_ref: string; readonly task_id: string }): Promise<void> {
    if (this.#records.has(input.external_task_ref)) throw new TypeError("ComfyUI task state already exists");
    let resolveTerminal: (() => void) | undefined;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    this.#records.set(input.external_task_ref, {
      external_task_ref: input.external_task_ref,
      task_id: input.task_id,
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

  claim(
    input: { readonly external_task_ref: string; readonly task_id: string },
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
    this.#records.delete(record.external_task_ref);
    record.resolveTerminal();
    return true;
  }

  #matching(input: { readonly external_task_ref: string; readonly task_id: string }): TaskRecord | undefined {
    const record = this.#records.get(input.external_task_ref);
    return record?.task_id === input.task_id ? record : undefined;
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
