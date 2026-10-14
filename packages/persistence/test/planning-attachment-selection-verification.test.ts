import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  agentGoalRequestSchema,
  type PlanningAttachmentOwnerV1,
  type PlanningAttachmentSelectionV1,
} from "@onepix/agent-contracts";
import type { RetrievalDocumentV1 } from "@onepix/retrieval";
import { expect, test, vi } from "vitest";
import {
  installCleanupNativeEvidence,
  runCleanupOwnerOperation,
} from "../../../tests/support/configuration-cleanup-native-evidence.js";
import { canonicalAgentJson, recordFileName, writeAgentRecord } from "../src/agent-record-file.js";
import { FileDocumentStore } from "../src/file-document-store.js";
import { FilePlanningAttachmentStore } from "../src/planning-attachment-store.js";

const namespace = "planning-attachments-v1";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function request(operation: string, goal = "Use the original attachment facts") {
  return {
    kind: "agent_plan" as const, schema_version: 1 as const, plan_operation_id: operation,
    workspace: { display_title: "Original", output_policy: "global" as const },
    request: agentGoalRequestSchema.parse({
      schema_version: 1, goal,
      budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 1000, max_tool_calls: 1 },
      capability_requirements: [], constraints: {}, context_scopes: [], desired_artifact_kinds: ["video"],
      prompt_version: "1.0.0", skill_set_version: "1.0.0",
    }),
  };
}
async function fixture(path: string, receiptCount = 2) {
  const root = join(path, "store");
  const store = new FilePlanningAttachmentStore(root);
  const documents = new FileDocumentStore(root);
  const owner: PlanningAttachmentOwnerV1 = {
    schema_version: 1, owner_id: "selection_owner", owner_token: "a".repeat(64),
    scope: { kind: "global" }, workspace_digest: "b".repeat(64), created_at: "2026-09-30T00:00:00Z",
  };
  await store.createOwner(owner);
  const chunks: RetrievalDocumentV1[] = [];
  const receipts: PlanningAttachmentSelectionV1["receipts"] = [];
  for (let index = 0; index < receiptCount; index++) {
    const operation = `import_${index}`;
    const document = `original_${index}`;
    const imported: RetrievalDocumentV1[] = [1, 2].map(part => {
      const content = `Original ${index} part ${part}: 独立验证`;
      return {
        schema_version: 1, id: `${document}.chunk-${String(part).padStart(4, "0")}`, document_id: document,
        display_label: `Original ${index} part ${part}`, source_sha256: hash(document),
        content, content_sha256: hash(content), scope: "user:global",
      };
    });
    await store.reserveImport(owner, operation, { kind: "project_file", request_digest: hash(operation) });
    for (const chunk of imported) await documents.put(chunk);
    const receipt = await store.commitImport(owner, operation, {
      document_id: document, display_label: `Original ${index}`, source_sha256: hash(document),
      scope: "user:global", chunks: imported.map(chunk => ({
        chunk_id: chunk.id, content_digest: chunk.content_sha256, byte_length: Buffer.byteLength(chunk.content),
        display_label: chunk.display_label!,
      })),
    }, documents);
    receipts.push({ operation_id: operation, receipt_digest: receipt.receipt_digest });
    chunks.push(...imported);
  }
  const selection = await store.admitSelection(owner, "original_plan", request("original_plan"), receipts, documents);
  return { root, store, documents, owner, chunks, selection };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Evidence = Awaited<ReturnType<typeof installCleanupNativeEvidence>>;
type Method = "getOwner" | "getSelection" | "lookupImport" | "verifyImport" | "documents.get";
type Row = { method: Method; identity: string; phase: "begin" | "end"; ms: number; outcome?: "resolved" | "rejected" };
type Hook = (value: RetrievalDocumentV1 | undefined, id: string, visit: number) => Promise<RetrievalDocumentV1 | undefined>;

/** Spies always call the original methods. Times are inclusive observations, not performance gates. */
async function measured<T>(h: Evidence, f: Fixture, label: string, operation: () => Promise<T>, hook?: Hook) {
  const rows: Row[] = [];
  const visits = new Map<string, number>();
  const bytes: { id: string; visit: number; byte_length: number; actual_sha256: string }[] = [];
  const began = performance.now();
  async function call<R>(method: Method, identity: string, original: () => Promise<R>): Promise<R> {
    rows.push({ method, identity, phase: "begin", ms: performance.now() - began });
    try {
      const value = await original();
      rows.push({ method, identity, phase: "end", ms: performance.now() - began, outcome: "resolved" });
      return value;
    } catch (error) {
      rows.push({ method, identity, phase: "end", ms: performance.now() - began, outcome: "rejected" });
      throw error;
    }
  }
  const getOwner = f.store.getOwner.bind(f.store);
  const getSelection = f.store.getSelection.bind(f.store);
  const lookupImport = f.store.lookupImport.bind(f.store);
  const verifyImport = f.store.verifyImport.bind(f.store);
  const get = f.documents.get.bind(f.documents);
  const spies = [
    vi.spyOn(f.store, "getOwner").mockImplementation(id => call("getOwner", id, () => getOwner(id))),
    vi.spyOn(f.store, "getSelection").mockImplementation((owner, plan) => call("getSelection", plan, () => getSelection(owner, plan))),
    vi.spyOn(f.store, "lookupImport").mockImplementation((owner, op) => call("lookupImport", op, () => lookupImport(owner, op))),
    vi.spyOn(f.store, "verifyImport").mockImplementation((owner, op, documents) => call("verifyImport", op, () => verifyImport(owner, op, documents))),
    vi.spyOn(f.documents, "get").mockImplementation(id => call("documents.get", id, async () => {
      const value = await get(id);
      const visit = (visits.get(id) ?? 0) + 1;
      visits.set(id, visit);
      if (value) bytes.push({ id, visit, byte_length: Buffer.byteLength(value.content), actual_sha256: hash(value.content) });
      return hook ? hook(value, id, visit) : value;
    })),
  ];
  try {
    const value = await operation();
    return { value, rows, bytes };
  } finally {
    spies.forEach(spy => spy.mockRestore());
    const methods: Method[] = ["getOwner", "getSelection", "lookupImport", "verifyImport", "documents.get"];
    await h.record({ event: "selection_verification_callthrough", label, elapsed_ms: performance.now() - began,
      timing_semantics: "inclusive overlapping original call intervals; no latency threshold",
      counts: Object.fromEntries(methods.map(method => [method, rows.filter(row => row.method === method && row.phase === "begin").length])),
      rows, bytes,
    });
  }
}
function calls(rows: Row[], method: Method) {
  return rows.filter(row => row.method === method && row.phase === "begin");
}
async function owned(name: string, operation: (h: Evidence) => Promise<void>) {
  const h = await installCleanupNativeEvidence(name);
  await runCleanupOwnerOperation(h, () => operation(h), { deadline_ms: 20_000 });
}
function assertFinalReads(f: Fixture, rows: Row[]) {
  const lastChunk = rows.findLastIndex(row => row.method === "documents.get" && row.phase === "end");
  const final = rows.slice(lastChunk + 1);
  expect(calls(final, "getOwner").some(row => row.identity === f.owner.owner_id)).toBe(true);
  expect(calls(final, "getSelection").some(row => row.identity === f.selection.plan_operation_id)).toBe(true);
  for (const chosen of f.selection.receipts) {
    expect(calls(final, "lookupImport").some(row => row.identity === chosen.operation_id)).toBe(true);
  }
}

test("verifySelection uses two fresh whole-selection sweeps, final record checks and no cross-call cache", async () => {
  await owned("selection-two-fresh-sweeps", async h => {
    const f = await fixture(h.path);
    const ids = f.chunks.map(chunk => chunk.id);
    // Every invocation is measured separately; fixture construction is outside these counts.
    for (const label of ["first", "second"]) {
      const actual = await measured(h, f, label, () => f.store.verifySelection(f.selection, f.documents));
      expect(calls(actual.rows, "documents.get").map(row => row.identity)).toEqual([...ids, ...ids]);
      expect(actual.value.map(proof => proof.chunk_id)).toEqual(ids);
      expect(calls(actual.rows, "verifyImport")).toHaveLength(0);
      expect(calls(actual.rows, "lookupImport")).toHaveLength(4 * f.selection.receipts.length);
      expect(calls(actual.rows, "getOwner")).toHaveLength(4 * f.selection.receipts.length + 3);
      expect(calls(actual.rows, "getSelection")).toHaveLength(3);
      for (const chunk of f.chunks) {
        expect(actual.bytes.filter(row => row.id === chunk.id)).toEqual([1, 2].map(visit => ({
          id: chunk.id, visit, byte_length: Buffer.byteLength(chunk.content), actual_sha256: hash(chunk.content),
        })));
      }
      assertFinalReads(f, actual.rows);
    }
  });
});

test("zero-receipt selections still reread owner and selection through both boundaries", async () => {
  await owned("selection-zero-receipts", async h => {
    const f = await fixture(h.path, 0);
    const actual = await measured(h, f, "empty", () => f.store.verifySelection(f.selection, f.documents));
    expect(actual.value).toEqual([]);
    expect(calls(actual.rows, "documents.get")).toHaveLength(0);
    expect(calls(actual.rows, "lookupImport")).toHaveLength(0);
    expect(calls(actual.rows, "getOwner")).toHaveLength(3);
    expect(calls(actual.rows, "getSelection")).toHaveLength(3);
  });
});

test("a chunk changed after the first full sweep is actually reread and refused in the second", async () => {
  await owned("selection-second-sweep-bytes", async h => {
    const f = await fixture(h.path);
    let changed = false;
    const first = f.chunks[0]!;
    const last = f.chunks.at(-1)!;
    await expect(measured(h, f, "between-sweeps", () => f.store.verifySelection(f.selection, f.documents), async (value, id, visit) => {
      if (id === last.id && visit === 1) {
        changed = true;
        const content = "Changed persisted original chunk";
        await f.documents.put({ ...first, content, content_sha256: hash(content) });
      }
      return value;
    })).rejects.toThrow("planning_attachment_source_changed");
    expect(changed).toBe(true);
    expect((await f.documents.get(first.id))?.content).toBe("Changed persisted original chunk");
  });
});

const chunkChanges: [string, (value: RetrievalDocumentV1) => RetrievalDocumentV1][] = [
  ["bytes-with-same-length-and-stale-hash", value => ({ ...value, content: value.content.replace("Original", "Tampered") })],
  ["byte-length", value => ({ ...value, content: `${value.content}尾` })],
  ["content-digest", value => ({ ...value, content_sha256: "f".repeat(64) })],
  ["document", value => ({ ...value, document_id: "another_original" })],
  ["scope", value => ({ ...value, scope: "project:foreign" })],
  ["source", value => ({ ...value, source_sha256: "f".repeat(64) })],
  ["label", value => ({ ...value, display_label: "Another label" })],
  ["id", value => ({ ...value, id: "another_original.chunk-1" })],
];
test.each(chunkChanges)("the second fresh chunk read checks %s at the DocumentStore port", async (name, change) => {
  await owned(`selection-second-chunk-${name}`, async h => {
    const f = await fixture(h.path, 1);
    let injected = false;
    await expect(measured(h, f, name, () => f.store.verifySelection(f.selection, f.documents), async (value, id, visit) => {
      if (value && id === f.chunks[0]!.id && visit === 2) {
        injected = true;
        // The real stored read completed. This narrowly adversarial port return is not persisted or claimed as storage evidence.
        return change(value);
      }
      return value;
    })).rejects.toThrow("planning_attachment_source_changed");
    expect(injected).toBe(true);
  });
});

test.each(["owner", "selection", "first-import", "last-import", "first-import-companion"] as const)(
  "refuses %s changed inside the final chunk await, including earlier selected imports", async kind => {
    await owned(`selection-final-await-${kind}`, async h => {
      const f = await fixture(h.path);
      const originalImports = await Promise.all(f.selection.receipts.map(chosen => f.store.lookupImport(f.owner, chosen.operation_id)));
      let changed = false;
      await expect(measured(h, f, kind, () => f.store.verifySelection(f.selection, f.documents), async (value, id, visit) => {
        if (id !== f.chunks.at(-1)!.id || visit !== 2) return value;
        changed = true;
        if (kind === "owner") {
          await writeAgentRecord(f.root, namespace, `owner:${f.owner.owner_id}`, { ...f.owner, workspace_digest: "e".repeat(64) });
        } else if (kind === "selection") {
          const { selection_digest: _digest, ...plain } = f.selection;
          const next = { ...plain, receipts: [] };
          await writeAgentRecord(f.root, namespace, `selection:${f.owner.owner_id}:${f.selection.plan_operation_id}`,
            { ...next, selection_digest: hash(canonicalAgentJson(next)) });
        } else {
          const index = kind === "last-import" ? f.selection.receipts.length - 1 : 0;
          const operation = f.selection.receipts[index]!.operation_id;
          const key = `import:${f.owner.owner_id}:${operation}`;
          if (kind === "first-import-companion") {
            // Unknown original publication evidence must remain on disk; no repair/removal.
            await writeFile(join(f.root, namespace, `.${recordFileName(key)}.selection-test-pending`), "unknown publication", { flag: "wx" });
          } else {
            const original = originalImports[index]!;
            await writeAgentRecord(f.root, namespace, key, { ...original,
              input: { ...original.input, request_digest: "e".repeat(64) },
            });
          }
        }
        return value;
      })).rejects.toThrow(/planning_attachment_(source_changed|selection_conflict|control_unknown|owner_denied)/u);
      expect(changed).toBe(true);
    });
  },
);

test("public verifyImport retains independent two-pass verification and admitSelection keeps its original request binding", async () => {
  await owned("selection-public-contract", async h => {
    const f = await fixture(h.path, 1);
    const operation = f.selection.receipts[0]!.operation_id;
    const ids = f.chunks.map(chunk => chunk.id);
    const actual = await measured(h, f, "public-import", () => f.store.verifyImport(f.owner, operation, f.documents));
    expect(calls(actual.rows, "documents.get").map(row => row.identity)).toEqual([...ids, ...ids]);
    expect(calls(actual.rows, "lookupImport")).toHaveLength(2);
    expect(calls(actual.rows, "getOwner")).toHaveLength(4);
    expect(actual.value.receipt_digest).toBe(f.selection.receipts[0]!.receipt_digest);
    expect(await f.store.admitSelection(f.owner, "original_plan", request("original_plan"), f.selection.receipts, f.documents)).toEqual(f.selection);
    await expect(f.store.admitSelection(f.owner, "original_plan", request("original_plan", "Changed goal"), f.selection.receipts, f.documents))
      .rejects.toThrow("planning_attachment_selection_conflict");
    await expect(measured(h, f, "public-import-changed-second-pass", () => f.store.verifyImport(f.owner, operation, f.documents), async (value, id, visit) =>
      value && id === ids[0] && visit === 2 ? { ...value, content: value.content.replace("Original", "Tampered") } : value,
    )).rejects.toThrow("planning_attachment_source_changed");
  });
});
