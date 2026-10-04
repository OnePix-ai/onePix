import {
  snapshotMemoryEntryInput,
  snapshotMemoryIdInput,
  snapshotMemoryQueryInput,
  snapshotMemoryScopeInput,
  type MemoryEntryV1,
  type MemoryStore,
} from "./store.js";

export class InMemoryMemoryStore implements MemoryStore {
  readonly #entries = new Map<string, MemoryEntryV1>();

  async put(entry: unknown): Promise<void> {
    const snapshot = snapshotMemoryEntryInput(entry);
    this.#entries.set(snapshot.id, snapshot);
  }

  async get(id: unknown): Promise<MemoryEntryV1 | undefined> {
    const parsedId = snapshotMemoryIdInput(id);
    const entry = this.#entries.get(parsedId);
    return entry === undefined ? undefined : snapshotMemoryEntryInput(entry);
  }

  async list(query: unknown): Promise<readonly MemoryEntryV1[]> {
    const parsed = snapshotMemoryQueryInput(query);
    const scopes = new Set(parsed.scopes);
    const entries = [...this.#entries.values()]
      .filter((entry) => scopes.has(entry.scope))
      .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
      .slice(0, parsed.limit)
      .map((entry) => snapshotMemoryEntryInput(entry));
    return Object.freeze(entries);
  }

  async delete(id: unknown): Promise<boolean> {
    return this.#entries.delete(snapshotMemoryIdInput(id));
  }

  async clearScope(scope: unknown): Promise<number> {
    const parsedScope = snapshotMemoryScopeInput(scope);
    let deleted = 0;
    for (const [id, entry] of this.#entries) {
      if (entry.scope === parsedScope && this.#entries.delete(id)) {
        deleted += 1;
      }
    }
    return deleted;
  }
}
