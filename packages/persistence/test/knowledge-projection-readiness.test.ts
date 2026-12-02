import { mkdtemp, rm, readdir, readFile, writeFile, stat, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from "vitest";
import * as recordLeases from "../src/agent-record-lease.js";
import { unwrapResource } from "@onepix/application";
import { createDesktopCreationResourceSources } from "../../node-engine/src/internal/utility/resources/sources.js";
import { FileResourceAttachmentStore } from "../src/resource-attachment-store.js";

const access = { actor: "agent", task_scope: { kind: "global" }, allow_global: true } as const;
const policyKeys = { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) };
const namespace = "resource-knowledge-index-v1";
const nativeStartupDeadlineMs = 90_000;
const nativeStartupTestTimeoutMs = nativeStartupDeadlineMs + 10_000;
const nativeIndexDeadlineMs = 120_000;

describe.sequential("built-in knowledge index", () => {
  let root: string | undefined;
  let directory: string;
  let target: string;
  let originalHost: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  let startup: ReturnType<typeof createDesktopCreationResourceSources> | undefined;
  let records: string[];
  let leases: MockInstance<typeof recordLeases.acquireFixedRecordLease>;
  let peakKnowledgeReads = 0;
  const knowledgeLifetime = new AbortController();
  const leaseCount = () => leases.mock.calls.filter(([request]) => request.namespace === namespace).length;
  const start = (signal: AbortSignal, deferredKnowledgeSignal?: AbortSignal) => {
    startup = createDesktopCreationResourceSources({
      root: join(root!, "managed"), resourcesRoot: resolve("resources"), policyKeys,
      now: () => "2026-10-21T00:00:00Z", signal,
      ...(deferredKnowledgeSignal ? {deferredKnowledgeSignal} : {}),
    });
    return startup;
  };
  const indexRecords = async () => (await readdir(directory)).filter(name => name.endsWith(".json"));
  const initializeIndex = async (signal: AbortSignal) => {
    const cancel = () => knowledgeLifetime.abort(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    try { await originalHost.ensureKnowledge(); }
    finally { signal.removeEventListener("abort", cancel); }
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-index-ready-"));
    leases = vi.spyOn(recordLeases, "acquireFixedRecordLease");
    const readRange = FileResourceAttachmentStore.prototype.readRange;
    let knowledgeReads = 0;
    vi.spyOn(FileResourceAttachmentStore.prototype, "readRange").mockImplementation(async function (this: FileResourceAttachmentStore, context, ref, range) {
      if (ref.owner.kind !== "knowledge") return readRange.call(this, context, ref, range);
      peakKnowledgeReads = Math.max(peakKnowledgeReads, ++knowledgeReads);
      try { return await readRange.call(this, context, ref, range); }
      finally { knowledgeReads--; }
    });
    const startupScope = new AbortController();
    const startupSignal = AbortSignal.any([startupScope.signal, AbortSignal.timeout(nativeStartupDeadlineMs)]);
    originalHost = await start(startupSignal, knowledgeLifetime.signal);
    startupScope.abort(Error("Startup scope has ended"));
    directory = join(root, "managed", `knowledge-index-${policyKeys.knowledge}`, namespace);
  }, nativeStartupTestTimeoutMs);

  afterAll(async () => {
    knowledgeLifetime.abort();
    await originalHost?.settleKnowledge();
    if (startup) await Promise.allSettled([startup]);
    vi.restoreAllMocks();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("starts before indexing, then shares bounded index publication with the catalog", async ({ signal }) => {
    expect(leaseCount()).toBe(0);
    const knowledge = (await originalHost.inventory.headers("knowledge")).find(item => item.metadata.ref.id === "brief.outcome")!;
    const style = (await originalHost.inventory.headers("style")).find(item => item.metadata.ref.id === "onepix-neutral")!;
    expect(knowledge.state.status.validation.state).toBe("unverified");
    expect(style.state.status.effective_ref).toEqual(style.metadata.ref);

    const query = originalHost.catalog.list(access, {
      scope: access.task_scope, kinds: ["knowledge"], query: knowledge.metadata.name,
      lifecycle: "live", defaults_only: false, limit: 16,
    });
    const indexing = AbortSignal.any([signal, AbortSignal.timeout(nativeIndexDeadlineMs)]);
    const [result] = await Promise.all([query, initializeIndex(indexing), originalHost.ensureKnowledge()]);
    const resource = unwrapResource(result).items.find(item => item.ref.id === knowledge.metadata.ref.id);
    expect(resource?.status.projection.state).toBe("ready");
    expect(unwrapResource(await originalHost.knowledge.search(access, knowledge.metadata.ref, { query: "audience", limit: 8 })).items[0]?.citation.resource_ref).toEqual(knowledge.metadata.ref);

    const published = await indexRecords();
    const contents = await Promise.all(published.map(async name => JSON.parse(await readFile(join(directory, name), "utf8")).record));
    expect(contents.filter(record => record.manifest).length).toBeGreaterThan(32);
    expect(leaseCount()).toBe(Math.ceil(published.length / 32));
    expect(peakKnowledgeReads).toBeGreaterThan(1);
    expect(peakKnowledgeReads).toBeLessThanOrEqual(4);
  }, nativeIndexDeadlineMs + 10_000);

  describe.sequential("on restart", () => {
    beforeAll(async () => {
      await initializeIndex(AbortSignal.timeout(nativeIndexDeadlineMs));
      records = await indexRecords();
      target = join(directory, records[0]!);
    }, nativeIndexDeadlineMs + 10_000);

    it("reuses verified index bytes on restart", async ({ signal }) => {
      const before = await stat(target);
      leases.mockClear();
      await start(signal);
      expect((await stat(target)).mtimeMs).toBe(before.mtimeMs);
      expect(leaseCount()).toBeLessThanOrEqual(Math.ceil(records.length / 32));
    }, nativeStartupTestTimeoutMs);

    it("repairs damaged derived records and preserves original sources", async ({ signal }) => {
      const ref = (await originalHost.inventory.headers()).find(item => item.metadata.ref.id === "brief.outcome")!.metadata.ref;
      const content = unwrapResource(await originalHost.knowledge.readRevision(access, ref))!;
      expect(content.body.subtype).toBe("document");
      const sentinel = join(root!, "source.mp4");
      await writeFile(sentinel, "original source");
      await writeFile(target, "{broken");
      const restarted = await start(signal);
      const result = unwrapResource(await restarted.knowledge.search(access, ref, { query: "audience", limit: 8 }));
      expect(result.indexed).toBe(true);
      expect(result.items[0]?.citation.resource_ref).toEqual(ref);
      expect((await readdir(directory)).some(name => name.endsWith(".bad"))).toBe(true);
      expect(await readFile(sentinel, "utf8")).toBe("original source");
      expect(unwrapResource(await restarted.knowledge.readRevision(access, ref))).toEqual(content);
    }, nativeStartupTestTimeoutMs);

    it("isolates an unsafe projection without following or quarantining its symlink", async ({ signal }) => {
      const bytes = await readFile(target);
      const record = JSON.parse(bytes.toString("utf8")).record;
      const ref = record.manifest?.ref ?? record.ref;
      const quarantined = async () => (await readdir(directory)).filter(name => name.endsWith(".bad")).sort();
      const previousQuarantine = await quarantined();
      const sentinel = join(root!, "outside.txt");
      await writeFile(sentinel, "preserve");
      await unlink(target);
      await symlink(sentinel, target);

      const restarted = await start(signal);
      const failed = (await restarted.inventory.headers()).filter(item =>
        item.metadata.ref.kind === "knowledge" && item.state.status.validation.state === "failed");
      expect(failed.map(item => item.metadata.ref)).toEqual([ref]);
      expect(await readFile(sentinel, "utf8")).toBe("preserve");
      expect(await quarantined()).toEqual(previousQuarantine);
    }, nativeStartupTestTimeoutMs);
  });
});
