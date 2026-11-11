import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FileLibraryAuditStore } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { recordFileName } from "../src/agent-record-file.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-library-audit-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

function event(overrides: Record<string, unknown> = {}) {
  return {
    action: "upsert" as const,
    actor: "agent" as const,
    event_id: "audit.one",
    previous_digest: null,
    record_id: "knowledge.preference",
    result: "applied" as const,
    resulting_digest: "a".repeat(64),
    schema_version: 1 as const,
    timestamp: "2026-08-12T10:00:00.000Z",
    ...overrides,
  };
}

describe("FileLibraryAuditStore", () => {
  test("appends immutable events and rejects duplicate IDs", async () => {
    const store = new FileLibraryAuditStore(root);
    const first = event();
    await store.append(first);

    await expect(store.append(first)).rejects.toThrow("immutable_audit_conflict");
    await expect(store.append(event({ resulting_digest: "b".repeat(64) })))
      .rejects.toThrow("immutable_audit_conflict");
    await expect(store.list(first.record_id, 10)).resolves.toEqual([first]);
  });

  test("lists one record newest-first and limits results to 200", async () => {
    const store = new FileLibraryAuditStore(root);
    const earlier = event({ event_id: "audit.earlier", timestamp: "2026-08-12T09:00:00.000Z" });
    const later = event({ event_id: "audit.later", timestamp: "2026-08-12T11:00:00.000Z" });
    const other = event({ event_id: "audit.other", record_id: "knowledge.other" });
    await store.append(earlier);
    await store.append(other);
    await store.append(later);

    await expect(store.list("knowledge.preference", 999)).resolves.toEqual([later, earlier]);
  });

  test("fails closed and quarantines corrupt audit artifacts", async () => {
    const store = new FileLibraryAuditStore(root);
    const value = event();
    await store.append(value);
    const directory = join(root, "managed-library-audit");
    await writeFile(join(directory, recordFileName(value.event_id)), "{\"record\":{}}\n", { mode: 0o600 });

    await expect(store.list(value.record_id, 1)).rejects.toThrow("record_quarantined");
    expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(true);
  });
});
