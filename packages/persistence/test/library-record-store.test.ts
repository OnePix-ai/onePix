import { chmod, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FileLibraryApprovalStore,
  FileLibraryRecordRepository,
  recoverInterruptedAgentStoreWrites,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { recordFileName } from "../src/agent-record-file.js";
import { writeAgentRecord } from "../src/agent-record-file.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-library-records-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

const AT = "2026-08-12T10:00:00.000Z";
const DIGEST = "a".repeat(64);

function record(overrides: Record<string, unknown> = {}) {
  return {
    content: "Durable preference.",
    created_at: AT,
    id: "memory.preference",
    kind: "memory" as const,
    name: "Preference",
    origin: "human-created" as const,
    revision: 0,
    schema_version: 1 as const,
    scope: { kind: "global" as const },
    status: "active" as const,
    updated_at: AT,
    ...overrides,
  };
}

function approval(overrides: Record<string, unknown> = {}) {
  const candidate = record();
  return {
    approval_id: "approval.preference",
    command: {
      actor: "agent" as const,
      expected_revision: null,
      operation: "upsert" as const,
      record: candidate,
      record_id: candidate.id,
      schema_version: 1 as const,
    },
    command_digest: DIGEST,
    created_at: AT,
    expires_at: "2099-08-12T11:00:00.000Z",
    schema_version: 1 as const,
    ...overrides,
  };
}

function compiledWebResearchBundle() {
  const content = "---\nname: web-research\ndescription: Research public sources.\n---\n# Research\n";
  return {
    bundle_digest: "b".repeat(64),
    files: [{
      content,
      digest: "c".repeat(64),
      encoding: "utf8" as const,
      media_type: "text/markdown",
      path: "SKILL.md",
      size_bytes: new TextEncoder().encode(content).byteLength,
    }],
    manifest: {
      capabilities: ["research.web"],
      dependencies: { commands: [{ id: "web.search", version: "1.0.0" }], skills: [] },
      description: "Research public sources.",
      execution: {
        completion_artifact_kinds: ["research-dossier"],
        max_retries: 1,
        max_turns: 8,
        worker_role: "web-research-worker",
      },
      id: "web-research",
      permissions: {
        browser: false,
        credential_slots: [],
        network_hosts: [],
        scripts: false,
        workspace_prefixes: ["research/"],
      },
      schema_version: 2 as const,
      version: "1.0.0",
    },
    schema_version: 2 as const,
  };
}

function skillRecord(overrides: Record<string, unknown> = {}) {
  return {
    created_at: AT,
    definition: { bundle: compiledWebResearchBundle(), kind: "bundle-v2" as const },
    id: "skill.web-research",
    kind: "skill" as const,
    origin: "human-created" as const,
    revision: 0,
    schema_version: 1 as const,
    scope: { kind: "global" as const },
    status: "draft" as const,
    updated_at: AT,
    validation_issues: [],
    ...overrides,
  };
}

describe("FileLibraryRecordRepository", () => {
  test("persists a V2 Skill definition without losing bundle bytes", async () => {
    const repository = new FileLibraryRecordRepository(root);
    const value = skillRecord();

    await expect(repository.commit(value, null)).resolves.toBe(true);
    await expect(repository.get(value.id)).resolves.toEqual(value);
  });

  test("projects a persisted legacy Skill manifest to the canonical V1 definition", async () => {
    const { definition: _definition, ...legacyBase } = skillRecord();
    const legacy = {
      ...legacyBase,
      manifest: {
        allowed_tools: [],
        execution: {
          allowed_commands: [{ id: "library.read", version: "1.0.0" }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 1,
          max_turns: 8,
          worker_role: "library-notes-worker",
        },
        id: "library.notes",
        input_schema: { type: "object" },
        instructions: "Summarize the supplied library entry.",
        output_schema: { type: "object" },
        schema_version: 1,
        version: "1.0.0",
      },
    };
    await writeAgentRecord(root, "managed-libraries", legacy.id, legacy);

    await expect(new FileLibraryRecordRepository(root).get(legacy.id)).resolves.toMatchObject({
      definition: { kind: "manifest-v1", manifest: legacy.manifest },
    });
  });

  test("commits only exact revisions across repository instances", async () => {
    const first = new FileLibraryRecordRepository(root);
    const second = new FileLibraryRecordRepository(root);
    const initial = record();
    const next = record({ revision: 1, updated_at: "2026-08-12T10:01:00.000Z" });

    expect(await first.commit(initial, null)).toBe(true);
    const results = await Promise.all([
      first.commit(next, 0),
      second.commit(next, 0),
    ]);

    expect(results.sort()).toEqual([false, true]);
    await expect(first.get(initial.id)).resolves.toEqual(next);
  });

  test("rejects wrong create and update revisions without changing the record", async () => {
    const repository = new FileLibraryRecordRepository(root);
    const initial = record();

    expect(await repository.commit(record({ revision: 1 }), null)).toBe(false);
    expect(await repository.commit(initial, null)).toBe(true);
    expect(await repository.commit(record({ revision: 2 }), 0)).toBe(false);
    await expect(repository.get(initial.id)).resolves.toEqual(initial);
  });

  test("deletes only at the exact revision", async () => {
    const repository = new FileLibraryRecordRepository(root);
    const initial = record();
    await repository.commit(initial, null);

    expect(await repository.delete(initial.id, 1)).toBe(false);
    expect(await repository.delete(initial.id, 0)).toBe(true);
    expect(await repository.delete(initial.id, 0)).toBe(false);
  });

  test("lists records by kind then ID", async () => {
    const repository = new FileLibraryRecordRepository(root);
    const memory = record({ id: "memory.zebra" });
    const collection = {
      created_at: AT,
      description: "Guidance.",
      display_name: "Guidance",
      id: "knowledge.alpha",
      kind: "knowledge-collection" as const,
      origin: "human-created" as const,
      revision: 0,
      schema_version: 1 as const,
      scope: { kind: "global" as const },
      status: "active" as const,
      updated_at: AT,
      version: "1.0.0",
    };
    await repository.commit(memory, null);
    await repository.commit(collection, null);

    await expect(repository.list()).resolves.toEqual([collection, memory]);
  });

  test("fails closed and quarantines malformed records", async () => {
    const repository = new FileLibraryRecordRepository(root);
    const value = record();
    await repository.commit(value, null);
    const directory = join(root, "managed-libraries");
    const path = join(directory, recordFileName(value.id));
    await writeFile(path, "{\"record\":{}}\n", { mode: 0o600 });

    await expect(repository.get(value.id)).rejects.toThrow("record_quarantined");
    expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(true);
  });

  test("quarantines interrupted artifacts during recovery", async () => {
    const repository = new FileLibraryRecordRepository(root);
    await repository.commit(record(), null);
    const directory = join(root, "managed-libraries");
    await writeFile(join(directory, ".interrupted.tmp"), "partial", { mode: 0o600 });

    await expect(recoverInterruptedAgentStoreWrites(root)).resolves.toEqual({ quarantined: 1 });
    expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(true);
  });
});

describe("FileLibraryApprovalStore", () => {
  test("lists at most 100 persisted non-expired metadata summaries without candidate content", async () => {
    const first = new FileLibraryApprovalStore(root);
    await first.create(approval());
    await first.create(approval({
      approval_id: "approval.expired",
      expires_at: "2020-08-12T11:00:00.000Z",
    }));

    const restarted = new FileLibraryApprovalStore(root);
    await expect(restarted.list(100)).resolves.toEqual([{
      actor: "agent",
      approval_id: "approval.preference",
      created_at: AT,
      expected_revision: null,
      expires_at: "2099-08-12T11:00:00.000Z",
      operation: "upsert",
      record_id: "memory.preference",
      schema_version: 1,
    }]);
    await expect(restarted.list(0)).rejects.toThrow("invalid_limit");
    expect(JSON.stringify(await restarted.list(100))).not.toContain("Durable preference.");
  });

  test("persists the validated candidate and returns no expired approval", async () => {
    const store = new FileLibraryApprovalStore(root);
    const value = approval();
    await store.create(value);

    await expect(store.get(value.approval_id)).resolves.toEqual(value);
    const expired = approval({
      approval_id: "approval.expired",
      expires_at: "2020-08-12T11:00:00.000Z",
    });
    await store.create(expired);
    await expect(store.get(expired.approval_id)).resolves.toBeUndefined();
  });

  test("holds one approval lease while get reads metadata and a candidate", async () => {
    const first = new FileLibraryApprovalStore(root);
    const second = new FileLibraryApprovalStore(root);
    const value = approval({
      approval_id: "approval.revocable",
      command: {
        actor: "agent" as const,
        expected_revision: 0,
        operation: "delete" as const,
        record_id: "memory.preference",
        schema_version: 1 as const,
      },
    });
    await first.create(value);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const internal = first as unknown as {
      readMetadata(approvalId: string): Promise<unknown>;
    };
    const originalReadMetadata = internal.readMetadata.bind(first);
    let reads = 0;
    internal.readMetadata = async (approvalId) => {
      const metadata = await originalReadMetadata(approvalId);
      reads += 1;
      if (reads === 1) {
        entered.resolve();
        await release.promise;
      }
      return metadata;
    };
    const deleteEntered = Promise.withResolvers<void>();
    const deletingInternal = second as unknown as {
      readMetadata(approvalId: string): Promise<unknown>;
    };
    const originalDeletingMetadata = deletingInternal.readMetadata.bind(second);
    deletingInternal.readMetadata = async (approvalId) => {
      deleteEntered.resolve();
      return originalDeletingMetadata(approvalId);
    };

    const reading = first.get(value.approval_id);
    await entered.promise;
    const deleting = second.delete(value.approval_id);
    const deletionReachedRead = await Promise.race([
      deleteEntered.promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    release.resolve();

    await expect(reading).resolves.toEqual(value);
    await expect(deleting).resolves.toBe(true);
    expect(deletionReachedRead).toBe(false);
  });

  test("persists metadata without raw candidate content", async () => {
    const store = new FileLibraryApprovalStore(root);
    const value = approval();
    await store.create(value);
    const directory = join(root, "managed-library-approvals");
    const bytes = await Promise.all((await readdir(directory))
      .filter((name) => name.endsWith(".json"))
      .map((name) => readFile(join(directory, name), "utf8")));

    const metadata = bytes.find((value) => value.includes("\"approval_id\":\"approval.preference\""));
    expect(metadata).toBeDefined();
    expect(metadata).not.toContain("Durable preference.");
  });

  test("fails closed rather than reusing a candidate orphaned before approval metadata", async () => {
    const store = new FileLibraryApprovalStore(root);
    const original = approval();
    await store.create(original);
    await unlink(join(
      root,
      "managed-library-approvals",
      recordFileName(original.approval_id),
    ));
    const replacement = approval({ command: {
      actor: "agent" as const,
      expected_revision: 0,
      operation: "delete" as const,
      record_id: "memory.preference",
      schema_version: 1 as const,
    } });

    await expect(store.create(replacement)).rejects.toThrow("immutable_approval_conflict");
    await expect(store.delete(original.approval_id)).resolves.toBe(true);
    await expect(store.create(replacement)).resolves.toBeUndefined();
  });

  test("rejects an approval candidate that does not satisfy managed record validation", async () => {
    const store = new FileLibraryApprovalStore(root);
    const invalid = approval({ command: {
      ...approval().command,
      record: record({ origin: "packaged" }),
    } });

    await expect(store.create(invalid)).rejects.toThrow("invalid_library_approval");
  });
});
