import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  LibraryManagementService,
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedMemoryRecordSchema,
  managedSkillRecordSchema,
  type ManagedKnowledgeCollectionV1,
  type ManagedKnowledgeDocumentV1,
  type ManagedLibraryRecordV1,
  type ManagedSkillRecordV2,
  type PackagedLibraryCatalog,
} from "@onepix/library-management";
import {
  FileDocumentStore,
  FileLibraryApprovalStore,
  FileLibraryAuditStore,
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
import {
  compileSkillBundleV2,
  DynamicSkillCatalog,
  SkillRegistry,
  type SkillManifestV1,
} from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  SKILL_VALIDATION_ISSUE_CODES,
  UtilitySkillCatalogService,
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
const SUPPORTED_PIPELINES = [
  { id: "standard", version: "1.0.0" },
] as const;

const skillToolDefinition: ToolDefinition<{ prompt: string }, { text: string }> = {
  approval: "never",
  async execute(input) {
    return { text: input.prompt };
  },
  id: "content.generate",
  idempotency: "safe",
  inputSchema: z.object({ prompt: z.string() }).strict(),
  outputSchema: z.object({ text: z.string() }).strict(),
  sideEffect: "none",
  version: "1.0.0",
};

function skillManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    allowed_tools: [{ id: skillToolDefinition.id, version: skillToolDefinition.version }],
    execution: {
      allowed_commands: [{ id: skillToolDefinition.id, version: skillToolDefinition.version }],
      completion_artifact_kinds: ["generated-content"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "storyboard-worker",
    },
    id: "packaged.storyboard",
    input_schema: { type: "string" },
    instructions: "Plan a storyboard using reviewed local context.",
    output_schema: { type: "string" },
    pipeline: SUPPORTED_PIPELINES[0],
    retrieval_scopes: ["global", "project", "run", "user"],
    schema_version: 1,
    version: "1.0.0",
    ...overrides,
  };
}

function skillRecord(input: {
  readonly id: string;
  readonly manifest?: Record<string, unknown>;
  readonly status?: "active" | "disabled" | "draft" | "invalid";
}): ManagedSkillRecordV2 {
  const status = input.status ?? "draft";
  return managedSkillRecordSchema.parse({
    created_at: NOW,
    id: input.id,
    kind: "skill",
    definition: { kind: "manifest-v1", manifest: input.manifest ?? skillManifest({ id: input.id }) },
    origin: "human-created",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status,
    updated_at: NOW,
    validation_issues: status === "invalid" ? [SKILL_VALIDATION_ISSUE_CODES.invalidManifest] : [],
  });
}

function packagedSkillRecord(
  manifest: Record<string, unknown> = skillManifest(),
): ManagedSkillRecordV2 {
  return managedSkillRecordSchema.parse({
    created_at: NOW,
    id: `skill.${String(manifest.id).replaceAll(".", "-")}`,
    kind: "skill",
    definition: { kind: "manifest-v1", manifest },
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    updated_at: NOW,
    validation_issues: [],
  });
}

function v1Manifest(record: ManagedSkillRecordV2): SkillManifestV1 {
  if (record.definition.kind !== "manifest-v1") throw new Error("Expected a V1 Skill definition");
  return record.definition.manifest;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function compiledSkillBundle() {
  const manifest = {
    capabilities: ["research.web"],
    dependencies: { commands: [{ id: skillToolDefinition.id, version: skillToolDefinition.version }], skills: [] },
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
  };
  return compileSkillBundleV2({
    files: [{
      content: "---\nname: web-research\ndescription: Research public sources.\n---\n# Research\n",
      encoding: "utf8" as const,
      media_type: "text/markdown",
      path: "SKILL.md",
    }],
    manifest,
    schema_version: 2 as const,
  }, { async digest(bytes) { return sha256(bytes); } });
}

async function v2SkillRecord(): Promise<ManagedSkillRecordV2> {
  return managedSkillRecordSchema.parse({
    created_at: NOW,
    definition: { bundle: await compiledSkillBundle(), kind: "bundle-v2" },
    id: "skill.web-research",
    kind: "skill",
    origin: "human-created",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    updated_at: NOW,
    validation_issues: [],
  });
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

function skillCatalogFixture(
  packaged: readonly unknown[] = [skillManifest()],
  records: { list(): Promise<readonly ManagedLibraryRecordV1[]> } = {
    async list() {
      return Object.freeze([]);
    },
  },
) {
  const commands = [{ id: skillToolDefinition.id, version: skillToolDefinition.version }] as const;
  const tools = new ToolRegistry([skillToolDefinition]);
  const initial = new SkillRegistry(tools, packaged, commands);
  const catalog = new DynamicSkillCatalog(initial);
  const dependencies = {
    catalog,
    commands,
    packaged: packaged.map((manifest) => {
      const parsed = manifest as { readonly id: string };
      return {
        manifest,
        record_id: `skill.${parsed.id.replaceAll(".", "-")}`,
      };
    }),
    pipelines: SUPPORTED_PIPELINES,
    records,
    tools,
  };
  const skills = new UtilitySkillCatalogService(dependencies);
  return { catalog, commands, skills, tools };
}

describe("UtilitySkillCatalogService", () => {
  test("returns stable validation issue codes for unknown Tools, Pipelines, and retrieval scopes", async () => {
    const { skills } = skillCatalogFixture();

    await expect(skills.validate(skillRecord({
      id: "unknown-tool-skill",
      manifest: skillManifest({
        allowed_tools: [{ id: "missing.tool", version: "1.0.0" }],
        id: "unknown-tool-skill",
      }),
    }))).resolves.toEqual([SKILL_VALIDATION_ISSUE_CODES.unknownTool]);
    await expect(skills.validate(skillRecord({
      id: "unknown-pipeline-skill",
      manifest: skillManifest({
        id: "unknown-pipeline-skill",
        pipeline: { id: "missing-pipeline", version: "1.0.0" },
      }),
    }))).resolves.toEqual([SKILL_VALIDATION_ISSUE_CODES.unknownPipeline]);
    await expect(skills.validate(skillRecord({
      id: "invalid-scope-skill",
      manifest: skillManifest({
        id: "invalid-scope-skill",
        retrieval_scopes: ["project", "artifact"],
      }),
    }))).resolves.toEqual([SKILL_VALIDATION_ISSUE_CODES.invalidRetrievalScope]);
  });

  test("rejects Agent execution commands outside the captured approved catalog", async () => {
    const { commands, skills } = skillCatalogFixture();

    (commands as unknown as Array<{ id: string; version: "1.0.0" }>).splice(
      0,
      commands.length,
      { id: "shell.exec", version: "1.0.0" },
    );

    await expect(skills.validate(skillRecord({
      id: "captured-command-skill",
      manifest: skillManifest({ id: "captured-command-skill" }),
    }))).resolves.toEqual([]);

    await expect(skills.validate(skillRecord({
      id: "unknown-command-skill",
      manifest: skillManifest({
        execution: {
          allowed_commands: [{ id: "shell.exec", version: "1.0.0" }],
          completion_artifact_kinds: ["generated-content"],
          max_retries: 1,
          max_turns: 8,
          worker_role: "storyboard-worker",
        },
        id: "unknown-command-skill",
      }),
    }))).resolves.toEqual([SKILL_VALIDATION_ISSUE_CODES.invalidManifest]);
  });

  test("accepts the existing episodic retrieval scope for packaged and local overrides", async () => {
    const episodicManifest = skillManifest({ retrieval_scopes: ["episodic"] });
    const { skills } = skillCatalogFixture([episodicManifest]);
    const localOverride = skillRecord({
      id: "episodic-local-override",
      manifest: episodicManifest,
    });

    await expect(skills.validate(localOverride)).resolves.toEqual([]);
  });

  test.each([
    ["unknown Pipeline", skillManifest({
      pipeline: { id: "missing-pipeline", version: "1.0.0" },
    })],
    ["invalid retrieval scope", skillManifest({ retrieval_scopes: ["artifact"] })],
  ] as const)("fails closed when a packaged Skill contains an %s", (_label, packaged) => {
    expect(() => skillCatalogFixture([packaged])).toThrow(
      "Invalid Utility Skill catalog configuration",
    );
  });

  test("fails closed when a packaged Skill names an unknown Agent command", () => {
    const commands = [{ id: skillToolDefinition.id, version: skillToolDefinition.version }] as const;
    const tools = new ToolRegistry([skillToolDefinition]);
    const catalog = new DynamicSkillCatalog(new SkillRegistry(tools, [], commands));
    const packaged = skillManifest({
      execution: {
        allowed_commands: [{ id: "shell.exec", version: "1.0.0" }],
        completion_artifact_kinds: ["generated-content"],
        max_retries: 1,
        max_turns: 8,
        worker_role: "storyboard-worker",
      },
    });

    expect(() => new UtilitySkillCatalogService({
      catalog,
      commands,
      packaged: [{ manifest: packaged, record_id: "skill.packaged-storyboard" }],
      pipelines: SUPPORTED_PIPELINES,
      records: { async list() { return []; } },
      tools,
    })).toThrow("Invalid Utility Skill catalog configuration");
  });

  test("maps malformed manifest input to one generic stable issue", async () => {
    const { skills } = skillCatalogFixture();
    const malformed = {
      ...skillRecord({ id: "malformed-skill" }),
      definition: { kind: "manifest-v1", manifest: { id: "malformed-skill", instructions: "missing strict fields" } },
    } as unknown as ManagedSkillRecordV2;

    await expect(skills.validate(malformed)).resolves.toEqual([
      SKILL_VALIDATION_ISSUE_CODES.invalidManifest,
    ]);
  });

  test("reports a stable duplicate issue when another local record already owns the active identity", async () => {
    const active = skillRecord({
      id: "existing-active-record",
      manifest: skillManifest({ id: "duplicate.active" }),
      status: "active",
    });
    const { skills } = skillCatalogFixture([skillManifest()], {
      async list() {
        return Object.freeze([active]);
      },
    });
    const candidate = skillRecord({
      id: "candidate-draft-record",
      manifest: skillManifest({ id: "duplicate.active" }),
    });

    await expect(skills.validate(candidate)).resolves.toEqual([
      SKILL_VALIDATION_ISSUE_CODES.activeDuplicateIdentity,
    ]);
  });

  test("atomically replaces packaged Skills with active local overrides and excludes disabled overrides", async () => {
    const { catalog, skills } = skillCatalogFixture();
    const disabledOverride = skillRecord({
      id: "packaged-storyboard-disabled",
      manifest: skillManifest(),
      status: "disabled",
    });
    await skills.activate([disabledOverride]);
    expect(catalog.list()).toEqual([]);

    const override = skillRecord({
      id: "packaged-storyboard-override",
      manifest: skillManifest({
        instructions: "Use the locally reviewed override.",
      }),
      status: "active",
    });
    const disabledLocal = skillRecord({
      id: "disabled-local-skill",
      manifest: skillManifest({ id: "disabled.local" }),
      status: "disabled",
    });

    await skills.activate([disabledLocal, override]);

    expect(catalog.list()).toEqual([{ id: "packaged.storyboard", version: "1.0.0" }]);
    expect(catalog.resolve({ id: "packaged.storyboard", version: "1.0.0" }))
      .toMatchObject({ instructions: "Use the locally reviewed override." });
    expect(catalog.resolve({ id: "disabled.local", version: "1.0.0" })).toBeUndefined();
  });

  test("activates the verified V2 bundle bytes persisted with a Skill record", async () => {
    const { catalog, skills } = skillCatalogFixture();
    const record = await v2SkillRecord();
    if (record.definition.kind !== "bundle-v2") throw new Error("Expected a V2 Skill record");

    await skills.activate([record]);

    expect(catalog.resolveRuntime({ id: "web-research", version: "1.0.0" })).toMatchObject({
      bundle_digest: record.definition.bundle.bundle_digest,
      files: record.definition.bundle.files,
      source: "v2-bundle",
    });
  });

  test("hydrates disabled overrides from persisted local records when the activation callback contains only active records", async () => {
    const disabledOverride = skillRecord({
      id: "persisted-packaged-storyboard-disabled",
      manifest: skillManifest(),
      status: "disabled",
    });
    const { catalog, skills } = skillCatalogFixture([skillManifest()], {
      async list() {
        return Object.freeze([disabledOverride]);
      },
    });

    await skills.activate([]);

    expect(catalog.list()).toEqual([]);
  });

  test("replaces a packaged Skill version named by packaged_ref instead of leaving both versions active", async () => {
    const { catalog, skills } = skillCatalogFixture();
    const override = managedSkillRecordSchema.parse({
      ...skillRecord({
        id: "packaged-storyboard-version-override",
        manifest: skillManifest({ version: "1.1.0" }),
        status: "active",
      }),
      packaged_ref: { id: "skill.packaged-storyboard", version: "1.0.0" },
    });

    await skills.activate([override]);

    expect(catalog.list()).toEqual([{ id: "packaged.storyboard", version: "1.1.0" }]);
    expect(catalog.resolve({ id: "packaged.storyboard", version: "1.0.0" })).toBeUndefined();
  });

  test("restores a packaged Skill in the live catalog through the real management service", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-skill-restore-"));
    const packagedRecord = packagedSkillRecord();
    const records = new FileLibraryRecordRepository(root);
    const { catalog, skills } = skillCatalogFixture([v1Manifest(packagedRecord)], records);
    const packaged: PackagedLibraryCatalog = Object.freeze({
      get(recordId: string): ManagedLibraryRecordV1 | undefined {
        return recordId === packagedRecord.id ? packagedRecord : undefined;
      },
      list(): readonly ManagedLibraryRecordV1[] {
        return Object.freeze([packagedRecord]);
      },
    });
    let auditSequence = 0;
    const service = new LibraryManagementService({
      approvalLifetimeMs: 60_000,
      approvals: new FileLibraryApprovalStore(root),
      audit: new FileLibraryAuditStore(root),
      clock: { now: () => "2099-01-01T00:00:00.000Z" },
      digest: {
        async digest(value) {
          return createHash("sha256").update(JSON.stringify(value)).digest("hex");
        },
      },
      ids: {
        nextApprovalId: () => "unused-approval",
        nextAuditEventId: () => `restore-audit-${auditSequence += 1}`,
      },
      materialization: {
        async apply() {},
        async remove() {},
      },
      packaged,
      records,
      skills,
    });
    const packagedReference = {
      id: v1Manifest(packagedRecord).id,
      version: v1Manifest(packagedRecord).version,
    };

    await expect(service.mutate({
      actor: "human",
      expected_revision: 0,
      operation: "disable",
      record_id: packagedRecord.id,
      schema_version: 1,
    })).resolves.toMatchObject({ record: { status: "disabled" }, status: "applied" });
    expect(catalog.resolve(packagedReference)).toBeUndefined();

    await expect(service.mutate({
      actor: "human",
      expected_revision: 0,
      operation: "restore",
      record_id: packagedRecord.id,
      schema_version: 1,
    })).resolves.toMatchObject({ record: { origin: "packaged" }, status: "applied" });
    expect(catalog.resolve(packagedReference)).toMatchObject({
      id: v1Manifest(packagedRecord).id,
      version: v1Manifest(packagedRecord).version,
    });
    await expect(records.get(packagedRecord.id)).resolves.toBeUndefined();
  });

  test.each([
    ["valid draft", {}, "applied"],
    ["invalid draft", { pipeline: { id: "missing-pipeline", version: "1.0.0" } }, "invalid"],
  ] as const)("keeps the packaged Skill active while a %s override remains inactive", async (
    _label,
    manifestOverrides,
    expectedStatus,
  ) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-skill-draft-"));
    const packagedRecord = packagedSkillRecord();
    const records = new FileLibraryRecordRepository(root);
    const { catalog, skills } = skillCatalogFixture([v1Manifest(packagedRecord)], records);
    const packaged: PackagedLibraryCatalog = Object.freeze({
      get(recordId: string): ManagedLibraryRecordV1 | undefined {
        return recordId === packagedRecord.id ? packagedRecord : undefined;
      },
      list(): readonly ManagedLibraryRecordV1[] {
        return Object.freeze([packagedRecord]);
      },
    });
    let auditSequence = 0;
    const service = new LibraryManagementService({
      approvalLifetimeMs: 60_000,
      approvals: new FileLibraryApprovalStore(root),
      audit: new FileLibraryAuditStore(root),
      clock: { now: () => "2099-01-01T00:00:00.000Z" },
      digest: {
        async digest(value) {
          return createHash("sha256").update(JSON.stringify(value)).digest("hex");
        },
      },
      ids: {
        nextApprovalId: () => "unused-approval",
        nextAuditEventId: () => `draft-audit-${auditSequence += 1}`,
      },
      materialization: {
        async apply() {},
        async remove() {},
      },
      packaged,
      records,
      skills,
    });
    const draft = managedSkillRecordSchema.parse({
      ...skillRecord({
        id: packagedRecord.id,
        manifest: skillManifest({
          id: v1Manifest(packagedRecord).id,
          instructions: "Draft instructions that are not active yet.",
          ...manifestOverrides,
        }),
      }),
      origin: "human-created",
    });

    await expect(service.mutate({
      actor: "human",
      expected_revision: 0,
      operation: "upsert",
      record: draft,
      record_id: packagedRecord.id,
      schema_version: 1,
    })).resolves.toMatchObject({ status: expectedStatus });

    expect(catalog.resolve({
      id: v1Manifest(packagedRecord).id,
      version: v1Manifest(packagedRecord).version,
    })).toMatchObject({
      instructions: v1Manifest(packagedRecord).instructions,
    });
  });

  test("rejects duplicate active local identities without replacing the prior catalog", async () => {
    const { catalog, skills } = skillCatalogFixture();
    const first = skillRecord({
      id: "first-local-record",
      manifest: skillManifest({ id: "duplicate.local" }),
      status: "active",
    });
    const second = skillRecord({
      id: "second-local-record",
      manifest: skillManifest({ id: "duplicate.local" }),
      status: "active",
    });

    await expect(skills.activate([first, second])).rejects.toThrow(
      SKILL_VALIDATION_ISSUE_CODES.activeDuplicateIdentity,
    );
    expect(catalog.list()).toEqual([{ id: "packaged.storyboard", version: "1.0.0" }]);
  });

  test("retains the prior catalog when a replacement contains an invalid active Skill", async () => {
    const { catalog, skills } = skillCatalogFixture();
    const invalid = skillRecord({
      id: "invalid-active-record",
      manifest: skillManifest({
        allowed_tools: [{ id: "missing.tool", version: "1.0.0" }],
        id: "invalid.active",
      }),
      status: "active",
    });

    await expect(skills.activate([invalid])).rejects.toThrow(
      SKILL_VALIDATION_ISSUE_CODES.unknownTool,
    );
    expect(catalog.list()).toEqual([{ id: "packaged.storyboard", version: "1.0.0" }]);
  });

  test("revalidates Agent commands before activation and retains the prior catalog", async () => {
    const { catalog, skills } = skillCatalogFixture();
    const invalid = skillRecord({
      id: "unknown-command-active-record",
      manifest: skillManifest({
        execution: {
          allowed_commands: [{ id: "shell.exec", version: "1.0.0" }],
          completion_artifact_kinds: ["generated-content"],
          max_retries: 1,
          max_turns: 8,
          worker_role: "storyboard-worker",
        },
        id: "unknown.command.active",
      }),
      status: "active",
    });

    await expect(skills.activate([invalid])).rejects.toThrow(
      SKILL_VALIDATION_ISSUE_CODES.invalidManifest,
    );
    expect(catalog.list()).toEqual([{ id: "packaged.storyboard", version: "1.0.0" }]);
  });

  test("retains invalid drafts and applies Agent activation only after human approval", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-skill-activation-"));
    const { catalog, skills } = skillCatalogFixture();
    let approvalSequence = 0;
    let auditSequence = 0;
    const emptyPackaged: PackagedLibraryCatalog = Object.freeze({
      get(): ManagedLibraryRecordV1 | undefined {
        return undefined;
      },
      list(): readonly ManagedLibraryRecordV1[] {
        return Object.freeze([]);
      },
    });
    const service = new LibraryManagementService({
      approvalLifetimeMs: 60_000,
      approvals: new FileLibraryApprovalStore(root),
      audit: new FileLibraryAuditStore(root),
      clock: { now: () => "2099-01-01T00:00:00.000Z" },
      digest: {
        async digest(value) {
          return createHash("sha256").update(JSON.stringify(value)).digest("hex");
        },
      },
      ids: {
        nextApprovalId: () => `approval-${approvalSequence += 1}`,
        nextAuditEventId: () => `audit-${auditSequence += 1}`,
      },
      materialization: {
        async apply() {},
        async remove() {},
      },
      packaged: emptyPackaged,
      records: new FileLibraryRecordRepository(root),
      skills,
    });
    const invalidDraft = skillRecord({
      id: "invalid-draft-record",
      manifest: skillManifest({
        allowed_tools: [{ id: "missing.tool", version: "1.0.0" }],
        id: "invalid.draft",
      }),
    });

    await expect(service.mutate({
      actor: "human",
      expected_revision: null,
      operation: "upsert",
      record: invalidDraft,
      record_id: invalidDraft.id,
      schema_version: 1,
    })).resolves.toMatchObject({
      issues: [SKILL_VALIDATION_ISSUE_CODES.unknownTool],
      record: { status: "invalid" },
      status: "invalid",
    });
    await expect(service.get(invalidDraft.id)).resolves.toMatchObject({ status: "invalid" });

    const unknownCommandDraft = skillRecord({
      id: "unknown-command-draft-record",
      manifest: skillManifest({
        allowed_tools: [],
        execution: {
          allowed_commands: [{ id: "shell.exec", version: "1.0.0" }],
          completion_artifact_kinds: ["generated-content"],
          max_retries: 1,
          max_turns: 8,
          worker_role: "storyboard-worker",
        },
        id: "unknown.command.draft",
      }),
    });
    await expect(service.mutate({
      actor: "human",
      expected_revision: null,
      operation: "upsert",
      record: unknownCommandDraft,
      record_id: unknownCommandDraft.id,
      schema_version: 1,
    })).resolves.toMatchObject({
      issues: [SKILL_VALIDATION_ISSUE_CODES.invalidManifest],
      record: { status: "invalid" },
      status: "invalid",
    });

    const validDraft = skillRecord({
      id: "approved-local-record",
      manifest: skillManifest({ id: "approved.local" }),
    });
    await expect(service.mutate({
      actor: "human",
      expected_revision: null,
      operation: "upsert",
      record: validDraft,
      record_id: validDraft.id,
      schema_version: 1,
    })).resolves.toMatchObject({ record: { status: "draft" }, status: "applied" });
    const pending = await service.mutate({
      actor: "agent",
      expected_revision: 0,
      operation: "activate",
      record_id: validDraft.id,
      schema_version: 1,
    });
    expect(pending.status).toBe("approval_required");
    expect(catalog.resolve({ id: "approved.local", version: "1.0.0" })).toBeUndefined();
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");

    await expect(service.approve(pending.approval_id)).resolves.toMatchObject({
      record: { status: "active" },
      status: "applied",
    });
    expect(catalog.resolve({ id: "approved.local", version: "1.0.0" }))
      .toMatchObject({ instructions: "Plan a storyboard using reviewed local context." });
  });

  test("keeps Agent delete and activation pending until a human acts", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-library-agent-approval-"));
    const { catalog, skills } = skillCatalogFixture();
    let approvalSequence = 0;
    let auditSequence = 0;
    const emptyPackaged: PackagedLibraryCatalog = Object.freeze({
      get(): ManagedLibraryRecordV1 | undefined {
        return undefined;
      },
      list(): readonly ManagedLibraryRecordV1[] {
        return Object.freeze([]);
      },
    });
    const records = new FileLibraryRecordRepository(root);
    const service = new LibraryManagementService({
      approvalLifetimeMs: 60_000,
      approvals: new FileLibraryApprovalStore(root),
      audit: new FileLibraryAuditStore(root),
      clock: { now: () => "2099-01-01T00:00:00.000Z" },
      digest: {
        async digest(value) {
          return createHash("sha256").update(JSON.stringify(value)).digest("hex");
        },
      },
      ids: {
        nextApprovalId: () => `approval-${approvalSequence += 1}`,
        nextAuditEventId: () => `audit-${auditSequence += 1}`,
      },
      materialization: {
        async apply() {},
        async remove() {},
      },
      packaged: emptyPackaged,
      records,
      skills,
    });
    const draft = skillRecord({
      id: "agent-managed-skill",
      manifest: skillManifest({ id: "agent.managed" }),
    });
    await service.mutate({
      actor: "agent",
      expected_revision: null,
      operation: "upsert",
      record: { ...draft, origin: "agent-created" },
      record_id: draft.id,
      schema_version: 1,
    });

    const activation = await service.mutate({
      actor: "agent",
      expected_revision: 0,
      operation: "activate",
      record_id: draft.id,
      schema_version: 1,
    });
    expect(activation).toMatchObject({ status: "approval_required" });
    expect(await service.get(draft.id)).toMatchObject({ status: "draft" });
    expect(catalog.resolve({ id: "agent.managed", version: "1.0.0" })).toBeUndefined();

    const deletion = await service.mutate({
      actor: "agent",
      expected_revision: 0,
      operation: "delete",
      record_id: draft.id,
      schema_version: 1,
    });
    expect(deletion).toMatchObject({ status: "approval_required" });
    expect(await records.get(draft.id)).toMatchObject({ status: "draft" });

    await expect(service.mutate({
      actor: "agent",
      approval_id: "model-supplied-proof",
      expected_revision: 0,
      operation: "delete",
      record_id: draft.id,
      schema_version: 1,
    })).rejects.toMatchObject({ code: "approval_error" });
    expect(await records.get(draft.id)).toMatchObject({ status: "draft" });
  });
});
