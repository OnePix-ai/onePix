import { storageContractCommitPort } from "./fixtures/binding-commit-port.js";
import { } from "node:crypto";
import {
  link,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ProviderOperationError,


} from "@onepix/model-ports";
import {

  WorkflowTaskBindingStore,

  type WorkflowTaskBinding,
  type WorkflowTaskOwnership,
} from "@onepix/provider-adapters";
import {
  FsWorkflowTaskBindingPersistence,
  MAX_JSON_BYTES,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BINDINGS_FILE = "workflow-task-bindings.json";
const binding: WorkflowTaskBinding = {
  adapter: { id: "workflow-test", version: "1.0.0" },
  client_id: "client_01",
  external_task_ref: "remote-1",
  profile_id: "provider_profile_01j00000000000000000000000",
  snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  submitted_at: "2026-08-01T00:00:00.000Z",
  task_id: "task_01j00000000000000000000000",
  workflow_digest: "b".repeat(64),
};
const identityKey = JSON.stringify({
  adapter_id: "workflow-test",
  adapter_version: "1.0.0",
  external_task_ref: "remote-1",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  workflow_digest: "b".repeat(64),
});


function ownership(value: WorkflowTaskBinding): WorkflowTaskOwnership {
  return {
    adapter: value.adapter,
    external_task_ref: value.external_task_ref,
    profile_id: value.profile_id,
    snapshot_id: value.snapshot_id,
    task_id: value.task_id,
    workflow_digest: value.workflow_digest,
  };
}

function store(tasksRoot: string): WorkflowTaskBindingStore {
  return new WorkflowTaskBindingStore(
    new FsWorkflowTaskBindingPersistence(tasksRoot, storageContractCommitPort()),
  );
}

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

describe("FsWorkflowTaskBindingPersistence", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-workflow-bindings-")),
    );
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("refuses binding document writes without the installed commit lease port", async () => {
    const original = '{"bindings":[],"schema_version":2}\n';
    const path = join(tasksRoot, "workflow-task-bindings.json");
    await writeFile(path, original);
    const persistence = new FsWorkflowTaskBindingPersistence(tasksRoot);

    await expect(persistence.update(() => ({ bindings: ["foreign"], schema_version: 2 })))
      .rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("isolates identical workflow identities by exact profile through bind and complete", async () => {
    const first = {
      ...binding,
      profile_id: "provider_profile_01j00000000000000000000000",
    } satisfies WorkflowTaskBinding;
    const second = {
      ...binding,
      profile_id: "provider_profile_01j00000000000000000000001",
      task_id: "task_01j00000000000000000000001",
    } satisfies WorkflowTaskBinding;
    const firstOwnership = {
      ...ownership(first),
      profile_id: "provider_profile_01j00000000000000000000000",
    } satisfies WorkflowTaskOwnership;
    const secondOwnership = {
      ...ownership(second),
      profile_id: "provider_profile_01j00000000000000000000001",
    } satisfies WorkflowTaskOwnership;

    await store(tasksRoot).bind(first);
    await store(tasksRoot).bind(second);
    await expect(store(tasksRoot).complete(firstOwnership)).resolves.toEqual(first);
    await expect(store(tasksRoot).require(secondOwnership)).resolves.toEqual(second);
  });

  it("refuses lost commit admission and final synchronous authority without replacing the original", async () => {
    const path = join(tasksRoot, "workflow-task-bindings.json");
    const original = '{"bindings":[],"schema_version":2}\n';
    await writeFile(path, original);
    for (const failure of ["admission", "final"] as const) {
      let verifications = 0;
      let assertions = 0;
      const port = storageContractCommitPort({
        verify: async () => { if (++verifications === 3 && failure === "admission") throw Error("lost_original_owner"); },
        assertActive: () => { if (++assertions === 3 && failure === "final") throw Error("lost_document_lease"); },
      });
      await expect(new FsWorkflowTaskBindingPersistence(tasksRoot, port).update(() => ({ bindings: ["replacement"], schema_version: 2 })))
        .rejects.toMatchObject({ code: "STORAGE_FAILED" });
      expect(await readFile(path, "utf8")).toBe(original);
    }
  });


  it("persists the exact safe schema and removes only one composite identity", async () => {
    const other: WorkflowTaskBinding = {
      ...binding,
      adapter: { id: "runninghub", version: "1.0.0" },
      task_id: "task_01j00000000000000000000001",
    };
    await store(tasksRoot).bind(binding);
    await store(tasksRoot).bind(other);

    await expect(store(tasksRoot).complete(ownership(binding)))
      .resolves.toEqual(binding);
    await expect(store(tasksRoot).require(ownership(other)))
      .resolves.toEqual(other);

    const document = JSON.parse(
      await readFile(join(tasksRoot, BINDINGS_FILE), "utf8"),
    ) as { bindings: unknown[]; schema_version: number };
    expect(document.schema_version).toBe(3);
    expect(document.bindings).toHaveLength(1);
    expect(JSON.stringify(document)).not.toMatch(
      /api.?key|authorization|credential|provider-secret/iu,
    );
  });

  it("writes the canonical identity key and reloads it through a fresh instance", async () => {
    await store(tasksRoot).bind(binding);

    const document = JSON.parse(
      await readFile(join(tasksRoot, BINDINGS_FILE), "utf8"),
    ) as { bindings: Array<{ identity_key: string }> };
    expect(document.bindings[0]?.identity_key).toBe(identityKey);
    await expect(store(tasksRoot).require(ownership(binding)))
      .resolves.toEqual(binding);
  });

  it("rejects malformed, duplicate, unexpected, and identity-mismatched records", async () => {
    await store(tasksRoot).bind(binding);
    const path = join(tasksRoot, BINDINGS_FILE);
    const valid = JSON.parse(await readFile(path, "utf8")) as {
      bindings: Array<{ binding: Record<string, unknown>; identity_key: string }>;
      schema_version: 3;
    };
    const record = valid.bindings[0]!;
    const invalidDocuments: readonly unknown[] = [
      { ...valid, unexpected: true },
      { ...valid, bindings: [record, record] },
      { ...valid, bindings: [{ ...record, identity_key: "wrong" }] },
      {
        ...valid,
        bindings: [{
          ...record,
          binding: { ...record.binding, api_key: "provider-secret" },
        }],
      },
    ];

    for (const invalid of invalidDocuments) {
      await writeFile(path, `${JSON.stringify(invalid)}\n`, "utf8");
      const error = await captureFailure(
        store(tasksRoot).require(ownership(binding)),
      );
      expect(error).toBeInstanceOf(ProviderOperationError);
      expect(String(error)).not.toContain("provider-secret");
      expect(String(error)).not.toContain(tasksRoot);
    }

    await writeFile(path, "{provider-secret", "utf8");
    const malformed = await captureFailure(
      store(tasksRoot).require(ownership(binding)),
    );
    expect(malformed).toMatchObject({ code: "STORAGE_FAILED" });
    expect(String(malformed)).not.toContain("provider-secret");
  });

  it("bounds reads and rejects symlink or hard-link replacement", async () => {
    await store(tasksRoot).bind(binding);
    const path = join(tasksRoot, BINDINGS_FILE);
    const outside = join(tasksRoot, "outside.json");
    const outsideBytes = "provider-secret-content";

    await writeFile(path, Buffer.alloc(MAX_JSON_BYTES + 1, 0x61));
    expect(await captureFailure(store(tasksRoot).require(ownership(binding))))
      .toMatchObject({ code: "STORAGE_FAILED" });

    await writeFile(outside, outsideBytes, "utf8");
    await rm(path);
    await symlink(outside, path, "file");
    const symlinkFailure = await captureFailure(
      store(tasksRoot).require(ownership(binding)),
    );
    expect(symlinkFailure).toMatchObject({ code: "STORAGE_FAILED" });
    expect(String(symlinkFailure)).not.toContain(outsideBytes);

    await rm(path);
    await link(outside, path);
    const hardLinkFailure = await captureFailure(
      store(tasksRoot).complete(ownership(binding)),
    );
    expect(hardLinkFailure).toMatchObject({ code: "STORAGE_FAILED" });
    expect(await readFile(outside, "utf8")).toBe(outsideBytes);
  });

  it("serializes duplicate binds across fresh persistence instances", async () => {
    const results = await Promise.allSettled([
      store(tasksRoot).bind(binding),
      store(tasksRoot).bind({
        ...binding,
        task_id: "task_01j00000000000000000000001",
      }),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
  });


});
