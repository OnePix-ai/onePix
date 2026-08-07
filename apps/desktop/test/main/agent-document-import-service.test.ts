import {
  link,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  InMemoryDocumentStore,
  type DocumentStore,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  AgentDocumentGrantReader,
  AgentDocumentImportService,
} from "../../src/main/agent-document-import-service.js";

const scope = "project:launch" as const;
const documentId = `doc_${"b".repeat(32)}`;

describe("AgentDocumentImportService", () => {
  let now: number;
  let root: string;
  let selectedPaths: string[];
  let documents: InMemoryDocumentStore;

  beforeEach(async () => {
    now = 1_786_000_000_000;
    root = await realpath(await mkdtemp(join(tmpdir(), "onepix-agent-document-")));
    const source = join(root, "brief.md");
    await writeFile(source, "First paragraph.\n\nSecond paragraph.");
    selectedPaths = [source];
    documents = new InMemoryDocumentStore();
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
    vi.restoreAllMocks();
  });

  function harness(overrides: { documents?: InMemoryDocumentStore } = {}) {
    const reader = new AgentDocumentGrantReader({
      dialog: {
        showOpenDialog: async () => ({
          canceled: selectedPaths.length === 0,
          filePaths: selectedPaths,
        }),
      },
      nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
      now: () => now,
    });
    return {
      reader,
      service: new AgentDocumentImportService({
        documents: overrides.documents ?? documents,
        nextDocumentId: () => documentId,
        reader,
      }),
    };
  }

  test("imports a selected pinned file as chunk records without exposing its path", async () => {
    const { service } = harness();
    const result = await service.importSelectedDocument({ scope });

    expect(result).toMatchObject({
      display_label: "brief.md",
      document_id: documentId,
      scope,
    });
    expect(result?.chunks).toHaveLength(2);
    await expect(documents.list({ limit: 10, scopes: [scope] })).resolves.toEqual(
      result?.chunks.map((chunk) => ({
        content: chunk.content,
        content_sha256: chunk.content_sha256,
        display_label: chunk.label,
        document_id: result.document_id,
        id: chunk.chunk_id,
        schema_version: 1,
        scope,
        source_sha256: result.source_sha256,
      })),
    );
    expect(JSON.stringify(result)).not.toContain(root);
    expect(JSON.stringify(result)).not.toContain(selectedPaths[0]);
  });

  test("returns undefined on cancellation and rejects links, URLs, and caller paths", async () => {
    selectedPaths = [];
    await expect(harness().service.importSelectedDocument({ scope })).resolves.toBeUndefined();

    const source = join(root, "source.txt");
    await writeFile(source, "trusted");
    const linked = join(root, "linked.txt");
    await symlink(source, linked);
    selectedPaths = [linked];
    await expect(harness().service.importSelectedDocument({ scope }))
      .rejects.toThrow("invalid_resource_grant");

    const hard = join(root, "hard.txt");
    await link(source, hard);
    selectedPaths = [source];
    await expect(harness().service.importSelectedDocument({ scope }))
      .rejects.toThrow("invalid_resource_grant");

    selectedPaths = ["https://example.invalid/notes.txt"];
    await expect(harness().service.importSelectedDocument({ scope }))
      .rejects.toThrow("invalid_resource_grant");

    selectedPaths = [source];
    await expect(harness().service.importSelectedDocument({ scope, path: source } as never))
      .rejects.toThrow("invalid_import_request");
  });

  test("consumes opaque grants once and rejects expired or forged handles", async () => {
    const { reader, service } = harness();
    const grant = await reader.select();
    expect(grant).toBeDefined();
    await expect(service.importGrant(grant!, { scope })).resolves.toMatchObject({ document_id: documentId });
    await expect(service.importGrant(grant!, { scope })).rejects.toThrow("invalid_resource_grant");
    await expect(service.importGrant(Object.freeze({ grant_id: grant!.grant_id }), { scope }))
      .rejects.toThrow("invalid_resource_grant");

    const stale = await reader.select();
    now += 30_000;
    await expect(service.importGrant(stale!, { scope })).rejects.toThrow("invalid_resource_grant");
  });

  test("rejects a selected file replaced after its no-follow handle is pinned", async () => {
    const { reader, service } = harness();
    const grant = await reader.select();
    const selected = selectedPaths[0]!;
    await rename(selected, `${selected}.original`);
    await writeFile(selected, "replacement");

    await expect(service.importGrant(grant!, { scope }))
      .rejects.toThrow("invalid_resource_grant");
  });

  test("rolls back already-written chunks when a later store write fails", async () => {
    const stored = new Map<string, RetrievalDocumentV1>();
    let puts = 0;
    const store: DocumentStore = {
      clearScope: vi.fn(async () => 0),
      delete: vi.fn(async (id: string) => stored.delete(id)),
      get: vi.fn(async (id: string) => stored.get(id)),
      list: vi.fn(async () => []),
      put: vi.fn(async (document: RetrievalDocumentV1) => {
        puts += 1;
        stored.set(document.id, document);
        if (puts === 2) throw new Error("fixture ambiguous write failure");
      }),
    };
    const { reader } = harness();
    const service = new AgentDocumentImportService({
      documents: store,
      nextDocumentId: () => documentId,
      reader,
    });

    await expect(service.importSelectedDocument({ scope })).rejects.toThrow("document_import_failed");
    expect(stored.size).toBe(0);
    expect(store.delete).toHaveBeenCalledTimes(2);
  });
});
