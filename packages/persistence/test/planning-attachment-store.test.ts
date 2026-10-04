import { agentGoalRequestSchema } from "@onepix/agent-contracts";
import { expect, test } from "vitest";
import { join } from "node:path";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../tests/support/configuration-cleanup-native-evidence.js";
import { FileDocumentStore } from "../src/file-document-store.js";
import { sha256Utf8 } from "@onepix/retrieval";
import * as persistence from "@onepix/persistence";
function originalRequest(operation: string, text = "Original requested goal") {
  return {
    kind: "agent_plan" as const,
    schema_version: 1 as const,
    plan_operation_id: operation,
    workspace: {
      display_title: "Original",
      output_policy: "global" as const
    },
    request: agentGoalRequestSchema.parse({
      schema_version: 1,
      goal: text,
      budget: {
        max_approval_points: 0,
        max_cost_microunits: 0,
        max_time_ms: 1000,
        max_tool_calls: 1
      },
      capability_requirements: [],
      constraints: {},
      context_scopes: [],
      desired_artifact_kinds: ["video"],
      prompt_version: "1.0.0",
      skill_set_version: "1.0.0"
    })
  };
}
test("durably binds original import receipt and exact plan selection across restart while excluding foreign/unbound chunks", async () => {
  const harness = await installCleanupNativeEvidence("planning-attachment-store");
  await runCleanupOwnerOperation(harness, async () => {
    try {
      const Store = (persistence as unknown as {
        FilePlanningAttachmentStore: new (root: string) => any;
      }).FilePlanningAttachmentStore;
      expect(Store).toBeDefined();
      const root = join(harness.path, "store");
      const store = new Store(root);
      const owner = {
        schema_version: 1,
        owner_id: "planning_owner_original",
        owner_token: "a".repeat(64),
        scope: {
          kind: "global"
        },
        workspace_digest: "b".repeat(64),
        created_at: "2026-09-30T00:00:00Z"
      };
      await store.createOwner(owner);
      await store.reserveImport(owner, "import_original");
      expect(await new Store(root).reserveImport(owner, "import_original")).toBe(false);
      const documents = new FileDocumentStore(root),
        content = "A real admitted attachment fact.";
      const chunk = {
        schema_version: 1 as const,
        id: "original.chunk-0001",
        document_id: "original",
        display_label: "Original file",
        source_sha256: "c".repeat(64),
        content,
        content_sha256: await sha256Utf8(content),
        scope: "user:global" as const
      };
      await documents.put(chunk);
      await store.commitImport(owner, "import_original", {
        document_id: chunk.document_id,
        display_label: chunk.display_label,
        scope: chunk.scope,
        source_sha256: chunk.source_sha256,
        chunks: [{
          chunk_id: chunk.id,
          content_digest: chunk.content_sha256,
          byte_length: Buffer.byteLength(content),
          display_label: chunk.display_label
        }]
      }, documents);
      const receipt = await store.lookupImport(owner, "import_original");
      expect(receipt.status).toBe("committed");
      const selections = [{
        operation_id: "import_original",
        receipt_digest: receipt.receipt.receipt_digest
      }];
      const selection = await store.admitSelection(owner, "plan_original", originalRequest("plan_original"), selections, documents);
      expect(await new Store(root).verifySelection(selection, documents)).toEqual([expect.objectContaining({
        chunk_id: chunk.id,
        source_sha256: chunk.source_sha256,
        content_digest: chunk.content_sha256
      })]);
      const foreign = {
        ...owner,
        owner_id: "planning_owner_foreign",
        owner_token: "e".repeat(64)
      };
      await store.createOwner(foreign);
      await expect(store.admitSelection(foreign, "foreign_plan", originalRequest("foreign_plan"), selections, documents)).rejects.toThrow("planning_attachment_receipt_missing");
      await documents.put({
        ...chunk,
        content: "Same identity, different content!",
        content_sha256: await sha256Utf8("Same identity, different content!")
      });
      await expect(new Store(root).verifySelection(selection, documents)).rejects.toThrow("planning_attachment_source_changed");
      await expect(store.admitSelection(owner, "plan_original", originalRequest("plan_original", "Changed original"), [], documents)).rejects.toThrow("planning_attachment_selection_conflict");
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("retains exact per-chunk labels for a real subtitle attachment receipt across restart", async () => {
  const harness = await installCleanupNativeEvidence("planning-subtitle-receipt");
  await runCleanupOwnerOperation(harness, async () => {
    try {
      const {
        ingestAgentDocument
      } = await import("@onepix/retrieval");
      const root = join(harness.path, "store"),
        store = new persistence.FilePlanningAttachmentStore(root),
        documents = new FileDocumentStore(root);
      const owner = {
        schema_version: 1 as const,
        owner_id: "subtitle_owner",
        owner_token: "a".repeat(64),
        scope: {
          kind: "global" as const
        },
        workspace_digest: "b".repeat(64),
        created_at: "2026-09-30T00:00:00Z"
      };
      await store.createOwner(owner);
      await store.reserveImport(owner, "subtitle_import");
      const source = ingestAgentDocument({
        bytes: new TextEncoder().encode("1\n00:00:01,000 --> 00:00:03,000\nA subtitle fact.\n"),
        display_name: "original.srt",
        document_id: "subtitle_original",
        scope: "user:global"
      });
      for (const chunk of source.chunks) await documents.put({
        schema_version: 1,
        id: chunk.chunk_id,
        document_id: source.document_id,
        display_label: chunk.label,
        content: chunk.content,
        content_sha256: chunk.content_sha256,
        source_sha256: source.source_sha256,
        scope: source.scope
      });
      const receipt = await store.commitImport(owner, "subtitle_import", {
        document_id: source.document_id,
        display_label: source.display_label,
        source_sha256: source.source_sha256,
        scope: source.scope,
        chunks: source.chunks.map(chunk => ({
          chunk_id: chunk.chunk_id,
          content_digest: chunk.content_sha256,
          byte_length: Buffer.byteLength(chunk.content),
          display_label: chunk.label
        }))
      }, documents);
      const selection = await store.admitSelection(owner, "subtitle_plan", originalRequest("subtitle_plan"), [{
        operation_id: receipt.operation_id,
        receipt_digest: receipt.receipt_digest
      }], documents);
      expect(await new persistence.FilePlanningAttachmentStore(root).verifySelection(selection, documents)).toEqual([expect.objectContaining({
        display_label: source.chunks[0]!.label,
        chunk_id: source.chunks[0]!.chunk_id
      })]);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("recovers one immutable host workspace draft without a renderer token and keeps task domains distinct", async () => {
  const h = await installCleanupNativeEvidence("planning-draft-recovery");
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store"),
        store = new persistence.FilePlanningAttachmentStore(root);
      const binding = {
        scope: {
          kind: "global" as const
        },
        workspace_digest: "b".repeat(64)
      };
      let minted = 0;
      const fresh = (owner_id: string) => {
        minted++;
        return {
          schema_version: 1 as const,
          owner_id,
          owner_token: "a".repeat(64),
          ...binding,
          created_at: "2026-09-30T00:00:00Z"
        };
      };
      const runtime = store as typeof store & {
        getOrCreateDraft: (binding: unknown, next: (ownerId: string) => unknown) => Promise<any>;
      };
      const [first, concurrent] = await Promise.all([runtime.getOrCreateDraft(binding, fresh), runtime.getOrCreateDraft(binding, fresh)]);
      expect(concurrent).toEqual(first);
      expect(minted).toBe(1);
      const restarted = new persistence.FilePlanningAttachmentStore(root) as typeof runtime;
      expect(await restarted.getOrCreateDraft(binding, () => {
        throw Error("must not mint replacement");
      })).toEqual(first);
      const taskBinding = {
        ...binding,
        task_session_id: `task_session_${"a".repeat(26)}`
      };
      const task = await restarted.getOrCreateDraft(taskBinding, id => ({
        ...fresh(id),
        ...taskBinding
      }));
      expect(task.owner_id).not.toBe(first.owner_id);
      await expect(restarted.getOrCreateDraft(taskBinding, () => first)).resolves.toEqual(task);
      expect(minted).toBe(2);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("completes an original partial draft index without a replacement owner and refuses foreign binding", async () => {
  const h = await installCleanupNativeEvidence("planning-draft-partial");
  await runCleanupOwnerOperation(h, async () => {
    try {
      const {
        writeAgentRecord,
        canonicalAgentJson
      } = await import("../src/agent-record-file.js");
      const {
        createHash
      } = await import("node:crypto");
      const root = join(h.path, "store"),
        store = new persistence.FilePlanningAttachmentStore(root);
      const binding = {
        scope: {
          kind: "global" as const
        },
        workspace_digest: "b".repeat(64)
      };
      const bindingDigest = createHash("sha256").update(canonicalAgentJson({
        ...binding,
        domain: "standalone"
      })).digest("hex");
      const candidate = {
        schema_version: 1 as const,
        owner_id: `planning_draft_${bindingDigest}`,
        owner_token: "a".repeat(64),
        ...binding,
        created_at: "2026-09-30T00:00:00Z"
      };
      const key = `draft:${bindingDigest}`;
      await writeAgentRecord(root, "planning-attachments-v1", key, {
        schema_version: 1,
        binding,
        owner: candidate
      });
      const runtime = store as typeof store & {
        getOrCreateDraft: (binding: unknown, next: (ownerId: string) => unknown) => Promise<unknown>;
      };
      expect(await runtime.getOrCreateDraft(binding, () => {
        throw Error("must not mint replacement");
      })).toEqual(candidate);
      expect(await store.getOwner(candidate.owner_id)).toEqual(candidate);
      await writeAgentRecord(root, "planning-attachments-v1", `owner:${candidate.owner_id}`, {
        ...candidate,
        workspace_digest: "c".repeat(64)
      });
      await expect(runtime.getOrCreateDraft(binding, () => {
        throw Error("must not mint replacement");
      })).rejects.toThrow("planning_attachment_draft_conflict");
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("binds an original import action and source request before effects and refuses reuse for a changed source", async () => {
  const h = await installCleanupNativeEvidence("planning-import-input-binding");
  await runCleanupOwnerOperation(h, async () => {
    try {
      const store = new persistence.FilePlanningAttachmentStore(join(h.path, "store"));
      const owner = {
        schema_version: 1 as const,
        owner_id: "input_owner",
        owner_token: "a".repeat(64),
        scope: {
          kind: "global" as const
        },
        workspace_digest: "b".repeat(64),
        created_at: "2026-09-30T00:00:00Z"
      };
      await store.createOwner(owner);
      const input = {
        kind: "project_file",
        request_digest: "c".repeat(64)
      };
      const runtime = store as typeof store & {
        reserveImport: (owner: unknown, operation: string, input: unknown) => Promise<boolean>;
      };
      expect(await runtime.reserveImport(owner, "original_input", input)).toBe(true);
      await expect(runtime.reserveImport(owner, "original_input", {
        ...input,
        request_digest: "d".repeat(64)
      })).rejects.toThrow("planning_attachment_import_conflict");
      await expect(runtime.reserveImport(owner, "original_input", {
        kind: "file_picker",
        request_digest: "c".repeat(64)
      })).rejects.toThrow("planning_attachment_import_conflict");
      expect(await runtime.reserveImport(owner, "original_input", input)).toBe(false);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("refuses changed original import input after an awaited actual document proof read", async () => {
  const harness = await installCleanupNativeEvidence("planning-import-async-input");
  await runCleanupOwnerOperation(harness, async () => {
    try {
      const root = join(harness.path, "store");
      const store = new persistence.FilePlanningAttachmentStore(root);
      const documents = new FileDocumentStore(root);
      const owner = {
        schema_version: 1 as const,
        owner_id: "async_input_owner",
        owner_token: "a".repeat(64),
        scope: {
          kind: "global" as const
        },
        workspace_digest: "b".repeat(64),
        created_at: "2026-09-30T00:00:00Z"
      };
      await store.createOwner(owner);
      await store.reserveImport(owner, "original_import", {
        kind: "project_file",
        request_digest: "c".repeat(64)
      });
      const content = "Original exact file";
      const chunk = {
        schema_version: 1 as const,
        id: "original.chunk-0001",
        document_id: "original",
        display_label: "Original",
        source_sha256: "d".repeat(64),
        content,
        content_sha256: await sha256Utf8(content),
        scope: "user:global" as const
      };
      await documents.put(chunk);
      const {
        writeAgentRecord
      } = await import("../src/agent-record-file.js");
      const originalGet = documents.get.bind(documents);
      let changed = false;
      documents.get = async chunkId => {
        const actual = await originalGet(chunkId);
        if (!changed) {
          changed = true;
          await writeAgentRecord(root, "planning-attachments-v1", `import:${owner.owner_id}:original_import`, {
            schema_version: 1,
            owner_id: owner.owner_id,
            operation_id: "original_import",
            status: "pending",
            input: {
              kind: "project_file",
              request_digest: "e".repeat(64)
            }
          });
        }
        return actual;
      };
      await expect(store.commitImport(owner, "original_import", {
        document_id: chunk.document_id,
        display_label: chunk.display_label,
        scope: chunk.scope,
        source_sha256: chunk.source_sha256,
        chunks: [{
          chunk_id: chunk.id,
          content_digest: chunk.content_sha256,
          byte_length: Buffer.byteLength(content),
          display_label: chunk.display_label
        }]
      }, documents)).rejects.toThrow("planning_attachment_import_conflict");
      expect(await store.lookupImport(owner, "original_import")).toMatchObject({
        status: "pending",
        input: {
          request_digest: "e".repeat(64)
        }
      });
      expect(await originalGet(chunk.id)).toEqual(chunk);
    } finally {
      /* The enclosing owner fence performs the final original-child drain. */
    }
  }, {
    deadline_ms: 180_000
  });
});
