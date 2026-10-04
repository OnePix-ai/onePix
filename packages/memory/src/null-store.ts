import {
  snapshotMemoryEntryInput,
  snapshotMemoryIdInput,
  snapshotMemoryQueryInput,
  snapshotMemoryScopeInput,
  type MemoryEntryV1,
  type MemoryStore,
} from "./store.js";

export class NullMemoryStore implements MemoryStore {
  async put(entry: unknown): Promise<void> {
    snapshotMemoryEntryInput(entry);
  }

  async get(id: unknown): Promise<MemoryEntryV1 | undefined> {
    snapshotMemoryIdInput(id);
    return undefined;
  }

  async list(query: unknown): Promise<readonly MemoryEntryV1[]> {
    snapshotMemoryQueryInput(query);
    return Object.freeze([]);
  }

  async delete(id: unknown): Promise<boolean> {
    snapshotMemoryIdInput(id);
    return false;
  }

  async clearScope(scope: unknown): Promise<number> {
    snapshotMemoryScopeInput(scope);
    return 0;
  }
}
