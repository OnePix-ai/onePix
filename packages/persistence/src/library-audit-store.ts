import {
  snapshotLibraryAuditEventInput,
  type LibraryAuditEventV1,
  type LibraryAuditStore,
} from "@onepix/library-management";

import {
  AgentStoreError,
  listAgentRecords,
  readAgentRecord,
  withAgentRecordLease,
  writeAgentRecord,
} from "./agent-record-file.js";

const AUDIT_NAMESPACE = "managed-library-audit";
const IDENTIFIER = /^[a-z][a-z0-9._-]{0,127}$/u;

function parseIdentifier(value: unknown): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    throw new AgentStoreError("invalid_identifier");
  }
  return value;
}

function parseLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new AgentStoreError("invalid_audit_limit");
  }
  return Math.min(value, 200);
}

function parseEvent(value: unknown): LibraryAuditEventV1 {
  try {
    return snapshotLibraryAuditEventInput(value);
  } catch {
    throw new AgentStoreError("invalid_library_audit");
  }
}

export class FileLibraryAuditStore implements LibraryAuditStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async append(rawEvent: LibraryAuditEventV1): Promise<void> {
    const event = parseEvent(rawEvent);
    await withAgentRecordLease(this.root, AUDIT_NAMESPACE, event.event_id, async () => {
      if (await this.get(event.event_id) !== undefined) {
        throw new AgentStoreError("immutable_audit_conflict");
      }
      await writeAgentRecord(this.root, AUDIT_NAMESPACE, event.event_id, event);
    });
  }

  async list(rawRecordId: string, rawLimit: number): Promise<readonly LibraryAuditEventV1[]> {
    const recordId = parseIdentifier(rawRecordId);
    const limit = parseLimit(rawLimit);
    const events = await listAgentRecords(
      this.root,
      AUDIT_NAMESPACE,
      parseEvent,
      (event) => event.event_id,
    );
    return Object.freeze(events
      .filter((event) => event.record_id === recordId)
      .sort((left, right) =>
        right.timestamp.localeCompare(left.timestamp) || right.event_id.localeCompare(left.event_id)
      )
      .slice(0, limit));
  }

  private async get(eventId: string): Promise<LibraryAuditEventV1 | undefined> {
    return readAgentRecord(
      this.root,
      AUDIT_NAMESPACE,
      eventId,
      parseEvent,
      (event) => event.event_id,
    );
  }
}
