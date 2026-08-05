import {
  snapshotMemoryEntryInput,
  snapshotMemoryIdInput,
  snapshotMemoryQueryInput,
  snapshotMemoryScopeInput,
  type MemoryEntryV1,
  type MemoryStore,
} from "@onepix/memory";

import {
  AgentStoreError,
  deleteAgentRecord,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const namespace = "agent-memory";

function invalidBoundary<T>(operation: () => T, code: string): T {
  try {
    return operation();
  } catch {
    throw new AgentStoreError(code);
  }
}

export class FileMemoryStore implements MemoryStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async put(rawEntry: MemoryEntryV1): Promise<void> {
    const entry = invalidBoundary(() => snapshotMemoryEntryInput(rawEntry), "invalid_memory_record");
    await withAgentRecordLease(this.root, namespace, entry.id, () =>
      writeAgentRecord(this.root, namespace, entry.id, entry)
    );
  }

  async get(rawId: string): Promise<MemoryEntryV1 | undefined> {
    const id = invalidBoundary(() => snapshotMemoryIdInput(rawId), "invalid_identifier");
    return readAgentRecord(
      this.root,
      namespace,
      id,
      (value) => snapshotMemoryEntryInput(value),
      (entry) => entry.id,
    );
  }

  async list(rawQuery: Parameters<MemoryStore["list"]>[0]): Promise<readonly MemoryEntryV1[]> {
    const query = invalidBoundary(() => snapshotMemoryQueryInput(rawQuery), "invalid_memory_query");
    const scopes = new Set(query.scopes);
    return Object.freeze((await listAgentRecords(
      this.root,
      namespace,
      (value) => snapshotMemoryEntryInput(value),
      (entry) => entry.id,
    ))
      .filter((entry) => scopes.has(entry.scope))
      .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
      .slice(0, query.limit));
  }

  async delete(rawId: string): Promise<boolean> {
    const id = invalidBoundary(() => snapshotMemoryIdInput(rawId), "invalid_identifier");
    return deleteAgentRecord(this.root, namespace, id);
  }

  async clearScope(rawScope: Parameters<MemoryStore["clearScope"]>[0]): Promise<number> {
    const scope = invalidBoundary(() => snapshotMemoryScopeInput(rawScope), "invalid_memory_scope");
    const records = await listAgentRecords(
      this.root,
      namespace,
      (value) => snapshotMemoryEntryInput(value),
      (entry) => entry.id,
    );
    let deleted = 0;
    for (const entry of records) {
      if (entry.scope === scope && await deleteAgentRecord(this.root, namespace, entry.id)) {
        deleted += 1;
      }
    }
    return deleted;
  }
}
