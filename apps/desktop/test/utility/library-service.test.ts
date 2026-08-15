import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedMemoryRecordSchema,
  type ManagedKnowledgeCollectionV1,
  type ManagedKnowledgeDocumentV1,
} from "@onepix/library-management";
import {
  FileDocumentStore,
  FileLibraryRecordRepository,
  FileMemoryStore,
} from "@onepix/persistence";
import {
  DeterministicTokenRetriever,
  citationForResult,
  verifyCitation,
  type DocumentListQueryV1,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { describe, expect, test } from "vitest";

import {
  UtilityLibraryMaterializationService,
  loadBundledPackagedKnowledgeCatalog,
  loadPackagedKnowledgeCatalog,
} from "../../src/utility/libraries/service.js";

const RESOURCES_ROOT = resolve("resources");
const KNOWLEDGE_FILES = [
  "creative-briefing.v1.json",
  "video-storytelling.v1.json",
] as const;
const REVIEWED_DIGESTS = {
  "creative-briefing.v1.json": "ff39ea441624337b77297288b38e25ce2146a92bc647297bd3e44e92c0ee7dfe",
  "video-storytelling.v1.json": "be6426477a252671ed90aeebd52f117564ccd95c87649948314098da8ec42123",
} as const;
const NOW = "2026-08-12T00:00:00.000Z";
const PROJECT_ID = `project_${"a".repeat(26)}`;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function copyKnowledgeResources(targetRoot: string): Promise<void> {
  await mkdir(join(targetRoot, "knowledge"), { recursive: true });
  for (const file of KNOWLEDGE_FILES) {
    await writeFile(
      join(targetRoot, "knowledge", file),
      await readFile(join(RESOURCES_ROOT, "knowledge", file)),
    );
  }
}

function localCollection(
  id: string,
  scope: { readonly kind: "global" } | { readonly kind: "project"; readonly project_id: string },
): ManagedKnowledgeCollectionV1 {
  return managedKnowledgeCollectionSchema.parse({
    created_at: NOW,
    description: "Local materialized Knowledge collection.",
    display_name: "Local collection",
    id,
    kind: "knowledge-collection",
    origin: "human-created",
    revision: 0,
    schema_version: 1,
    scope,
    status: "active",
    updated_at: NOW,
    version: "1.0.0",
  });
}

function localDocument(input: {
  readonly collectionId: string;
  readonly content: string;
  readonly id: string;
  readonly revision?: number;
  readonly scope: { readonly kind: "global" } | {
    readonly kind: "project";
    readonly project_id: string;
  };
}): ManagedKnowledgeDocumentV1 {
  return managedKnowledgeDocumentSchema.parse({
    collection_id: input.collectionId,
    content: input.content,
    created_at: NOW,
    display_name: `${input.id}.md`,
    id: input.id,
    kind: "knowledge-document",
    origin: "human-created",
    revision: input.revision ?? 0,
    schema_version: 1,
    scope: input.scope,
    status: "active",
    updated_at: NOW,
  });
}

class ObservedDocumentStore {
  readonly events: string[] = [];
  readonly #inner: FileDocumentStore;
  #failedDelete: string | undefined;
  #failedPut: string | undefined;

  constructor(root: string) {
    this.#inner = new FileDocumentStore(root);
  }

  async put(document: RetrievalDocumentV1): Promise<void> {
    this.events.push(`put:${document.document_id ?? document.id}`);
    if (this.#failedPut === document.document_id) {
      this.#failedPut = undefined;
      throw new Error("injected_put_failure");
    }
    await this.#inner.put(document);
  }

  get(id: string): Promise<RetrievalDocumentV1 | undefined> {
    return this.#inner.get(id);
  }

  list(query: DocumentListQueryV1): Promise<readonly RetrievalDocumentV1[]> {
    return this.#inner.list(query);
  }

  delete(id: string): Promise<boolean> {
    return this.#inner.delete(id);
  }

  clearScope(scope: Parameters<FileDocumentStore["clearScope"]>[0]): Promise<number> {
    return this.#inner.clearScope(scope);
  }

  async deleteDocument(documentId: string): Promise<boolean> {
    this.events.push(`delete:${documentId}`);
    if (this.#failedDelete === documentId) {
      this.#failedDelete = undefined;
      throw new Error("injected_delete_failure");
    }
    return this.#inner.deleteDocument(documentId);
  }

  async deleteManagedDocumentProjections(recordId: string, revision?: number): Promise<boolean> {
    const identity = revision === undefined ? recordId : `${recordId}.r${revision}`;
    this.events.push(`delete:${identity}`);
    if (this.#failedDelete === identity) {
      this.#failedDelete = undefined;
      throw new Error("injected_delete_failure");
    }
    return this.#inner.deleteManagedDocumentProjections(recordId, revision);
  }

  async putManagedDocumentProjection(
    input: Parameters<FileDocumentStore["putManagedDocumentProjection"]>[0],
  ): Promise<void> {
    const identity = `${input.record_id}.r${input.revision}`;
    this.events.push(`put:${identity}`);
    if (this.#failedPut === identity) {
      this.#failedPut = undefined;
      throw new Error("injected_put_failure");
    }
    await this.#inner.putManagedDocumentProjection(input);
  }

  failNextDelete(documentId: string): void {
    this.#failedDelete = documentId;
  }

  failNextPut(documentId: string): void {
    this.#failedPut = documentId;
  }
}

describe("packaged Knowledge resources", () => {
  test("provides the reviewed defaults without a runtime resources-directory read", () => {
    const catalog = loadBundledPackagedKnowledgeCatalog();

    expect(catalog.list().filter(({ kind }) => kind === "knowledge-collection")
      .map(({ id }) => id)).toEqual(["creative-briefing", "video-storytelling"]);
  });

  test("remain strict, duplicate-key-free, below 64 KiB, and digest reviewed bytes", async () => {
    for (const file of KNOWLEDGE_FILES) {
      const bytes = await readFile(join(RESOURCES_ROOT, "knowledge", file));
      const parsed = parseWithoutDuplicateKeys(bytes.toString("utf8"), false) as Record<string, unknown>;

      expect(bytes.byteLength).toBeLessThan(64 * 1_024);
      expect(sha256(bytes)).toBe(REVIEWED_DIGESTS[file]);
      expect(Object.keys(parsed).sort()).toEqual([
        "collection_id",
        "description",
        "display_name",
        "documents",
        "schema_version",
        "version",
      ]);
      expect(parsed.schema_version).toBe(1);
      expect(parsed.version).toBe("1.0.0");
      expect((parsed.documents as readonly Record<string, unknown>[]).length).toBeGreaterThan(0);
      for (const document of parsed.documents as readonly Record<string, unknown>[]) {
        expect(Object.keys(document).sort()).toEqual([
          "content",
          "display_name",
          "document_id",
        ]);
      }
    }
  });

  test("rejects a duplicate key before catalog projection", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-knowledge-duplicate-"));
    await copyKnowledgeResources(root);
    const target = join(root, "knowledge", KNOWLEDGE_FILES[0]);
    const source = await readFile(target, "utf8");
    await writeFile(target, source.replace(
      '"collection_id": "creative-briefing"',
      '"collection_id": "creative-briefing", "collection_id": "duplicate"',
    ));

    expect(() => loadPackagedKnowledgeCatalog(root)).toThrow(/Knowledge catalog/u);
  });

  test("rejects unknown resource fields at the strict boundary", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-knowledge-unknown-"));
    await copyKnowledgeResources(root);
    const target = join(root, "knowledge", KNOWLEDGE_FILES[0]);
    const parsed = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
    await writeFile(target, JSON.stringify({ ...parsed, provider_secret: "must-not-load" }));

    expect(() => loadPackagedKnowledgeCatalog(root)).toThrow(/Knowledge catalog/u);
  });

  test("rejects resource text that exceeds managed UTF-8 byte limits", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-knowledge-multibyte-"));
    await copyKnowledgeResources(root);
    const target = join(root, "knowledge", KNOWLEDGE_FILES[0]);
    const parsed = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
    await writeFile(target, JSON.stringify({ ...parsed, display_name: "界".repeat(43) }));

    expect(() => loadPackagedKnowledgeCatalog(root)).toThrow(/Knowledge catalog/u);
  });

  test("rejects packaged document IDs that overlap the local revision namespace", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-knowledge-identity-overlap-"));
    await copyKnowledgeResources(root);
    const target = join(root, "knowledge", KNOWLEDGE_FILES[0]);
    const parsed = JSON.parse(await readFile(target, "utf8")) as {
      documents: Array<Record<string, unknown>>;
    };
    parsed.documents[0]!.document_id = "brief.outcome.r1";
    await writeFile(target, JSON.stringify(parsed));

    expect(() => loadPackagedKnowledgeCatalog(root)).toThrow(/Knowledge catalog/u);
  });
});

describe("UtilityLibraryMaterializationService", () => {
  test("maps active Memory to exact global and project scopes without privileged fields", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-memory-"));
    const memory = new FileMemoryStore(root);
    const materializer = new UtilityLibraryMaterializationService({
      documents: new FileDocumentStore(root),
      memory,
      packaged: loadPackagedKnowledgeCatalog(RESOURCES_ROOT),
    });
    const globalRecord = managedMemoryRecordSchema.parse({
      content: "Use restrained typography.",
      created_at: NOW,
      id: "memory-global-style",
      kind: "memory",
      name: "Global style",
      origin: "human-created",
      revision: 0,
      schema_version: 1,
      scope: { kind: "global" },
      status: "active",
      updated_at: NOW,
    });
    const projectRecord = managedMemoryRecordSchema.parse({
      ...globalRecord,
      content: "Use the approved project palette.",
      id: "memory-project-style",
      name: "Project style",
      scope: { kind: "project", project_id: PROJECT_ID },
    });

    await materializer.apply(undefined, globalRecord);
    await materializer.apply(undefined, projectRecord);

    expect(await memory.list({ limit: 64, scopes: ["user:global"] })).toEqual([{
      id: globalRecord.id,
      schema_version: 1,
      scope: "user:global",
      value: {
        content: globalRecord.content,
        name: globalRecord.name,
        origin: globalRecord.origin,
        revision: globalRecord.revision,
        updated_at: globalRecord.updated_at,
      },
    }]);
    expect(await memory.list({ limit: 64, scopes: [`project:${PROJECT_ID}`] }))
      .toHaveLength(1);
    expect(JSON.stringify((await memory.get(globalRecord.id))?.value)).not.toMatch(
      /prompt|provider|credential|secret|audit/iu,
    );

    const updated = managedMemoryRecordSchema.parse({
      ...globalRecord,
      content: "Use restrained typography and generous whitespace.",
      revision: 1,
    });
    await materializer.apply(globalRecord, updated);
    expect((await memory.get(globalRecord.id))?.value).toMatchObject({
      content: updated.content,
      revision: 1,
    });

    await materializer.apply(projectRecord, { ...projectRecord, status: "disabled" });
    await materializer.remove(updated);
    expect(await memory.get(projectRecord.id)).toBeUndefined();
    expect(await memory.get(globalRecord.id)).toBeUndefined();
  });

  test("materializes deterministic scoped chunks, citations, revisions, disable, and restore", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-knowledge-"));
    const before = Object.fromEntries(await Promise.all(KNOWLEDGE_FILES.map(async (file) => [
      file,
      sha256(await readFile(join(RESOURCES_ROOT, "knowledge", file))),
    ])));
    const packaged = loadPackagedKnowledgeCatalog(RESOURCES_ROOT);
    const documents = new ObservedDocumentStore(root);
    const materializer = new UtilityLibraryMaterializationService({
      documents,
      memory: new FileMemoryStore(root),
      packaged,
    });
    await materializer.materializePackagedDefaults();
    const retriever = new DeterministicTokenRetriever(documents);

    const packagedResult = await retriever.retrieve({
      limit: 64,
      query: "briefcraftmarker",
      scopes: ["user:global"],
    });
    expect(packagedResult).toHaveLength(1);
    expect(() => verifyCitation(citationForResult(packagedResult[0]!), packagedResult)).not.toThrow();

    const local = localDocument({
      collectionId: "creative-briefing",
      content: "briefcraftmarker localcalibration audience promise",
      id: "local-creative-note",
      scope: { kind: "global" },
    });
    await materializer.apply(undefined, local);
    expect((await documents.list({ limit: 64, scopes: ["user:global"] }))
      .some(({ id }) => id === "local-creative-note.r0.chunk-0001")).toBe(true);

    const revised = managedKnowledgeDocumentSchema.parse({
      ...local,
      content: "briefcraftmarker revisedlocal audience promise",
      revision: 1,
    });
    documents.events.length = 0;
    await materializer.apply(local, revised);
    expect(documents.events).toEqual([
      "put:local-creative-note.r1",
      "delete:local-creative-note.r0",
    ]);
    expect(await documents.get("local-creative-note.r0.chunk-0001")).toBeUndefined();
    expect(await documents.get("local-creative-note.r1.chunk-0001")).toMatchObject({
      content: revised.content,
      document_id: "local-creative-note.r1",
    });

    const projectCollection = localCollection("project-creative-notes", {
      kind: "project",
      project_id: PROJECT_ID,
    });
    const projectDocument = localDocument({
      collectionId: projectCollection.id,
      content: "projectscopeonly projectmarker approved visual system",
      id: "project-creative-note",
      scope: projectCollection.scope,
    });
    await materializer.apply(undefined, projectCollection);
    await materializer.apply(undefined, projectDocument);
    await expect(retriever.retrieve({
      limit: 64,
      query: "projectmarker",
      scopes: ["user:global"],
    })).resolves.toEqual([]);
    await expect(retriever.retrieve({
      limit: 64,
      query: "projectmarker",
      scopes: [`project:${PROJECT_ID}`],
    })).resolves.toHaveLength(1);

    const packagedCollection = packaged.get("creative-briefing");
    expect(packagedCollection?.kind).toBe("knowledge-collection");
    const disabled = {
      ...(packagedCollection as ManagedKnowledgeCollectionV1),
      origin: "human-created" as const,
      revision: 0,
      status: "disabled" as const,
    };
    await materializer.apply(packagedCollection, disabled);
    await expect(retriever.retrieve({
      limit: 64,
      query: "briefcraftmarker",
      scopes: ["user:global"],
    })).resolves.toEqual([]);

    await materializer.remove(disabled);
    const restored = await retriever.retrieve({
      limit: 64,
      query: "briefcraftmarker",
      scopes: ["user:global"],
    });
    expect(restored.map(({ document_id }) => document_id).sort()).toEqual([
      "brief.outcome",
      "local-creative-note.r1",
    ]);

    await materializer.remove(revised);
    expect(await documents.get("local-creative-note.r1.chunk-0001")).toBeUndefined();
    expect(Object.isFrozen(packaged.list())).toBe(true);
    expect(Object.isFrozen(packaged.get("creative-briefing"))).toBe(true);
    const after = Object.fromEntries(await Promise.all(KNOWLEDGE_FILES.map(async (file) => [
      file,
      sha256(await readFile(join(RESOURCES_ROOT, "knowledge", file))),
    ])));
    expect(after).toEqual(before);
  }, 15_000);

  test("hydrates persisted projections before restoring packaged defaults after restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-restart-"));
    const packaged = loadBundledPackagedKnowledgeCatalog();
    const records = new FileLibraryRecordRepository(root);
    const packagedCollection = packaged.get("creative-briefing") as ManagedKnowledgeCollectionV1;
    const disabled = managedKnowledgeCollectionSchema.parse({
      ...packagedCollection,
      origin: "human-created",
      packaged_ref: { id: packagedCollection.id, version: packagedCollection.version },
      revision: 0,
      status: "disabled",
    });
    await records.commit(disabled, null);
    const firstDocuments = new FileDocumentStore(root);
    const first = new UtilityLibraryMaterializationService({
      documents: firstDocuments,
      memory: new FileMemoryStore(root),
      packaged,
    });
    await first.materializeManagedRecords(await records.list());
    await expect(new DeterministicTokenRetriever(firstDocuments).retrieve({
      limit: 64,
      query: "briefcraftmarker",
      scopes: ["user:global"],
    })).resolves.toEqual([]);

    const restartedDocuments = new FileDocumentStore(root);
    const restarted = new UtilityLibraryMaterializationService({
      documents: restartedDocuments,
      memory: new FileMemoryStore(root),
      packaged,
    });
    await restarted.materializeManagedRecords(await records.list());
    await expect(new DeterministicTokenRetriever(restartedDocuments).retrieve({
      limit: 64,
      query: "briefcraftmarker",
      scopes: ["user:global"],
    })).resolves.toEqual([]);
  });

  test("removes stale local revisions and previous-kind chunks while hydrating after a crash", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-crash-hydrate-"));
    const packaged = loadBundledPackagedKnowledgeCatalog();
    const documents = new FileDocumentStore(root);
    const first = new UtilityLibraryMaterializationService({
      documents,
      memory: new FileMemoryStore(root),
      packaged,
    });
    const revisionZero = localDocument({
      collectionId: "creative-briefing",
      content: "crashhydrate stale revision zero",
      id: "crash-hydrate-note",
      scope: { kind: "global" },
    });
    await first.apply(undefined, revisionZero);

    const revisionOne = managedKnowledgeDocumentSchema.parse({
      ...revisionZero,
      content: "crashhydrate current revision one",
      revision: 1,
    });
    const restarted = new UtilityLibraryMaterializationService({
      documents: new FileDocumentStore(root),
      memory: new FileMemoryStore(root),
      packaged,
    });
    await restarted.materializeManagedRecords([revisionOne]);
    expect(await documents.get("crash-hydrate-note.r0.chunk-0001")).toBeUndefined();
    expect(await documents.get("crash-hydrate-note.r1.chunk-0001")).toMatchObject({
      content: revisionOne.content,
    });
    const foreignContent = "Imported Agent document with the same base identifier.";
    await documents.put({
      content: foreignContent,
      content_sha256: sha256(new TextEncoder().encode(foreignContent)),
      display_label: "foreign-import.md",
      document_id: revisionOne.id,
      id: `${revisionOne.id}.chunk-0001`,
      schema_version: 1,
      scope: "user:global",
      source_sha256: sha256(new TextEncoder().encode(foreignContent)),
    });

    const memoryReplacement = managedMemoryRecordSchema.parse({
      content: "Replacement Memory after committed kind change.",
      created_at: NOW,
      id: revisionOne.id,
      kind: "memory",
      name: "Crash replacement",
      origin: "human-created",
      revision: 2,
      schema_version: 1,
      scope: { kind: "global" },
      status: "active",
      updated_at: NOW,
    });
    const restartedAfterKindChange = new UtilityLibraryMaterializationService({
      documents: new FileDocumentStore(root),
      memory: new FileMemoryStore(root),
      packaged,
    });
    await restartedAfterKindChange.materializeManagedRecords([memoryReplacement]);
    expect(await documents.get("crash-hydrate-note.r1.chunk-0001")).toBeUndefined();
    expect(await documents.get("crash-hydrate-note.chunk-0001")).toMatchObject({
      content: foreignContent,
    });
  }, 15_000);

  test("restores the prior revision and collection projection after transient delete failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-rollback-"));
    const packaged = loadBundledPackagedKnowledgeCatalog();
    const documents = new ObservedDocumentStore(root);
    const materializer = new UtilityLibraryMaterializationService({
      documents,
      memory: new FileMemoryStore(root),
      packaged,
    });
    await materializer.materializePackagedDefaults();
    const local = localDocument({
      collectionId: "creative-briefing",
      content: "rollbackmarker prior revision",
      id: "rollback-note",
      scope: { kind: "global" },
    });
    const revised = managedKnowledgeDocumentSchema.parse({
      ...local,
      content: "rollbackmarker replacement revision",
      revision: 1,
    });
    await materializer.apply(undefined, local);
    documents.failNextDelete("rollback-note.r0");
    await expect(materializer.apply(local, revised)).rejects.toThrow("injected_delete_failure");
    expect(await documents.get("rollback-note.r0.chunk-0001")).toMatchObject({
      content: local.content,
    });
    expect(await documents.get("rollback-note.r1.chunk-0001")).toBeUndefined();

    const collection = packaged.get("creative-briefing") as ManagedKnowledgeCollectionV1;
    const disabled = { ...collection, origin: "human-created" as const, status: "disabled" as const };
    documents.failNextDelete("brief.outcome");
    await expect(materializer.apply(collection, disabled)).rejects.toThrow("injected_delete_failure");
    expect((await documents.list({ limit: 64, scopes: ["user:global"] }))
      .filter(({ document_id }) => document_id?.startsWith("brief.")).map(({ document_id }) => document_id))
      .toEqual(["brief.constraints", "brief.outcome", "brief.tone"]);

    await materializer.apply(collection, disabled);
    documents.failNextPut("brief.outcome");
    await expect(materializer.apply(disabled, collection)).rejects.toThrow("injected_put_failure");
    expect((await documents.list({ limit: 64, scopes: ["user:global"] }))
      .filter(({ document_id }) => document_id?.startsWith("brief."))).toEqual([]);

    const localCollectionRecord = localCollection("rollback-collection", { kind: "global" });
    const localDocuments = ["rollback-a", "rollback-b"].map((id) => localDocument({
      collectionId: localCollectionRecord.id,
      content: `${id} collection removal rollback`,
      id,
      scope: { kind: "global" },
    }));
    await materializer.apply(undefined, localCollectionRecord);
    for (const document of localDocuments) await materializer.apply(undefined, document);
    documents.failNextDelete("rollback-b.r0");
    await expect(materializer.remove(localCollectionRecord)).rejects.toThrow("injected_delete_failure");
    expect(await documents.get("rollback-a.r0.chunk-0001")).toBeDefined();
    expect(await documents.get("rollback-b.r0.chunk-0001")).toBeDefined();
  }, 15_000);

  test("removes prior Knowledge chunks when a managed ID changes kind", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-kind-change-"));
    const documents = new FileDocumentStore(root);
    const memory = new FileMemoryStore(root);
    const materializer = new UtilityLibraryMaterializationService({
      documents,
      memory,
      packaged: loadBundledPackagedKnowledgeCatalog(),
    });
    const document = localDocument({
      collectionId: "creative-briefing",
      content: "kindchangemarker local Knowledge",
      id: "kind-change-record",
      scope: { kind: "global" },
    });
    await materializer.apply(undefined, document);
    const memoryRecord = managedMemoryRecordSchema.parse({
      content: "The replacement Memory value.",
      created_at: NOW,
      id: document.id,
      kind: "memory",
      name: "Replacement",
      origin: "human-created",
      revision: 1,
      schema_version: 1,
      scope: { kind: "global" },
      status: "active",
      updated_at: NOW,
    });

    await materializer.apply(document, memoryRecord);

    expect(await documents.get("kind-change-record.r0.chunk-0001")).toBeUndefined();
    expect(await memory.get(document.id)).toMatchObject({ scope: "user:global" });

    const packagedDocument = loadBundledPackagedKnowledgeCatalog().get("brief.outcome");
    expect(packagedDocument?.kind).toBe("knowledge-document");
    const collectionOverride = localCollection("brief.outcome", { kind: "global" });
    await materializer.apply(packagedDocument, collectionOverride);
    await materializer.remove(collectionOverride);
    expect(await documents.get("brief.outcome.chunk-0001")).toBeDefined();
  });
});
