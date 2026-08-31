import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type {
  LibraryMaterializationPort,
  LibraryRecordRepository,
  LibrarySkillValidationPort,
  LibraryScopeV1,
  ManagedKnowledgeCollectionV1,
  ManagedKnowledgeDocumentV1,
  ManagedLibraryRecordV1,
  ManagedSkillRecordV2,
  PackagedLibraryCatalog,
} from "@onepix/library-management";
import {
  pipelineReferenceSchema,
  toolReferenceSchema,
  type ContractVersion,
} from "@onepix/domain";
import type {
  MemoryScopeV1,
  MemoryStore,
} from "@onepix/memory";
import {
  ingestAgentDocument,
  type DocumentStore,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";
import {
  DynamicSkillCatalog,
  SkillRegistry,
  skillKey,
  skillManifestSchema,
  verifyCompiledSkillBundleV2,
  type SkillBundleManifestV2,
  type SkillManifestV1,
  type VerifiedCompiledSkillBundleV2,
} from "@onepix/skills";
import { ToolRegistry } from "@onepix/tools";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import creativeBriefingResource from "../../../../../resources/knowledge/creative-briefing.v1.json" with { type: "json" };
import videoStorytellingResource from "../../../../../resources/knowledge/video-storytelling.v1.json" with { type: "json" };

const MAX_PACKAGED_KNOWLEDGE_BYTES = 64 * 1_024;
const PACKAGED_TIMESTAMP = "2026-08-12T00:00:00.000Z";
const packagedKnowledgeFiles = [
  "creative-briefing.v1.json",
  "video-storytelling.v1.json",
] as const;
const recordIdSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);
const utf8Encoder = new TextEncoder();

export const SKILL_VALIDATION_ISSUE_CODES = Object.freeze({
  activeDuplicateIdentity: "skill.active_duplicate_identity",
  invalidManifest: "skill.invalid_manifest",
  invalidRetrievalScope: "skill.invalid_retrieval_scope",
  unknownPipeline: "skill.unknown_pipeline",
  unknownTool: "skill.unknown_tool",
} as const);

const supportedManagedRetrievalScopes = new Set([
  "episodic",
  "global",
  "project",
  "run",
  "user",
]);

export interface UtilitySkillCatalogDependencies {
  readonly catalog: DynamicSkillCatalog;
  readonly commands: readonly {
    readonly id: string;
    readonly version: ContractVersion;
  }[];
  readonly packaged: readonly UtilityPackagedSkillDefinition[];
  readonly pipelines: readonly unknown[];
  readonly records: Pick<LibraryRecordRepository, "list">;
  readonly tools: ToolRegistry;
}

export interface UtilityPackagedSkillDefinition {
  readonly bundle?: VerifiedCompiledSkillBundleV2;
  readonly manifest?: unknown;
  readonly record_id: string;
}

interface CapturedPackagedSkillDefinition {
  readonly bundle?: VerifiedCompiledSkillBundleV2;
  readonly manifest: SkillManifestV1 | SkillBundleManifestV2;
  readonly manifestV1?: SkillManifestV1;
  readonly recordId: string;
}

function referenceKey(reference: { readonly id: string; readonly version: string }): string {
  return `${reference.id}@${reference.version}`;
}

function manifestValidationIssues(
  manifest: SkillManifestV1,
  tools: ToolRegistry,
  pipelineKeys: ReadonlySet<string>,
  commands: readonly { readonly id: string; readonly version: ContractVersion }[],
): readonly string[] {
  const issues: string[] = [];
  const hasUnknownTool = manifest.allowed_tools.some((tool) => {
    try {
      return tools.resolve(tool) === undefined;
    } catch {
      return true;
    }
  });
  if (hasUnknownTool) issues.push(SKILL_VALIDATION_ISSUE_CODES.unknownTool);
  if (
    manifest.pipeline !== undefined &&
    !pipelineKeys.has(referenceKey(manifest.pipeline))
  ) {
    issues.push(SKILL_VALIDATION_ISSUE_CODES.unknownPipeline);
  }
  if (
    manifest.retrieval_scopes?.some((scope) =>
      !supportedManagedRetrievalScopes.has(scope)
    ) === true
  ) {
    issues.push(SKILL_VALIDATION_ISSUE_CODES.invalidRetrievalScope);
  }
  if (!hasUnknownTool) {
    try {
      new SkillRegistry(tools, [manifest], commands);
    } catch {
      issues.push(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
    }
  }
  return Object.freeze([...new Set(issues)]);
}

function definitionManifest(record: ManagedSkillRecordV2): SkillManifestV1 | SkillBundleManifestV2 {
  return record.definition.kind === "manifest-v1"
    ? record.definition.manifest
    : record.definition.bundle.manifest;
}

async function verifiedBundle(record: ManagedSkillRecordV2): Promise<VerifiedCompiledSkillBundleV2 | undefined> {
  if (record.definition.kind !== "bundle-v2") return undefined;
  return verifyCompiledSkillBundleV2(record.definition.bundle, {
    async digest(bytes) {
      return createHash("sha256").update(bytes).digest("hex");
    },
  });
}

export class UtilitySkillCatalogService implements LibrarySkillValidationPort {
  readonly #catalog: DynamicSkillCatalog;
  readonly #commands: readonly {
    readonly id: string;
    readonly version: ContractVersion;
  }[];
  readonly #packagedBundles: readonly VerifiedCompiledSkillBundleV2[];
  readonly #packagedByReference: ReadonlyMap<string, CapturedPackagedSkillDefinition>;
  readonly #packagedManifests: readonly SkillManifestV1[];
  readonly #pipelineKeys: ReadonlySet<string>;
  readonly #records: Pick<LibraryRecordRepository, "list">;
  readonly #tools: ToolRegistry;

  constructor(dependencies: UtilitySkillCatalogDependencies) {
    if (
      !(dependencies.catalog instanceof DynamicSkillCatalog) ||
      !(dependencies.tools instanceof ToolRegistry) ||
      !Array.isArray(dependencies.commands) ||
      !Array.isArray(dependencies.packaged) ||
      !Array.isArray(dependencies.pipelines) ||
      dependencies.records === null ||
      typeof dependencies.records !== "object" ||
      typeof dependencies.records.list !== "function"
    ) {
      throw new Error("Invalid Utility Skill catalog configuration");
    }
    try {
      const commands = dependencies.commands.map((command) => Object.freeze(
        toolReferenceSchema.parse(command),
      ));
      if (
        commands.length === 0 ||
        commands.length > 64 ||
        new Set(commands.map(referenceKey)).size !== commands.length
      ) {
        throw new Error("invalid Agent command catalog");
      }
      const capturedCommands = Object.freeze(commands);
      const packagedDefinitions: readonly CapturedPackagedSkillDefinition[] = dependencies.packaged.map((definition) => {
        const recordId = recordIdSchema.parse(definition.record_id);
        const manifestV1 = definition.manifest === undefined
          ? undefined
          : skillManifestSchema.parse(definition.manifest);
        const bundle = definition.bundle;
        if (manifestV1 === undefined && bundle === undefined) {
          throw new Error("missing packaged Skill definition");
        }
        const manifest = manifestV1 ?? bundle!.manifest;
        if (
          bundle !== undefined &&
          (bundle.manifest.id !== manifest.id || bundle.manifest.version !== manifest.version)
        ) {
          throw new Error("mismatched packaged Skill definition");
        }
        return Object.freeze({
          ...(bundle === undefined ? {} : { bundle }),
          manifest,
          ...(manifestV1 === undefined ? {} : { manifestV1 }),
          recordId,
        });
      });
      const packagedManifests = packagedDefinitions.flatMap(({ manifestV1 }) =>
        manifestV1 === undefined ? [] : [manifestV1]);
      const packagedBundles = packagedDefinitions.flatMap(({ bundle }) =>
        bundle === undefined ? [] : [bundle]);
      new SkillRegistry(
        dependencies.tools,
        packagedManifests,
        capturedCommands,
        packagedBundles,
      );
      const pipelines = dependencies.pipelines.map((pipeline) => pipelineReferenceSchema.parse(pipeline));
      const pipelineKeys = new Set(pipelines.map(referenceKey));
      if (pipelineKeys.size !== pipelines.length) {
        throw new Error("duplicate Pipeline");
      }
      if (packagedManifests.some((manifest) =>
        manifestValidationIssues(
          manifest,
          dependencies.tools,
          pipelineKeys,
          capturedCommands,
        ).length > 0
      )) {
        throw new Error("invalid packaged Skill semantics");
      }
      const packagedByReference = new Map<string, CapturedPackagedSkillDefinition>();
      for (const definition of packagedDefinitions) {
        const { manifest, recordId } = definition;
        const key = referenceKey({ id: recordId, version: manifest.version });
        if (packagedByReference.has(key)) throw new Error("duplicate packaged Skill record");
        packagedByReference.set(key, definition);
      }
      this.#catalog = dependencies.catalog;
      this.#commands = capturedCommands;
      this.#packagedBundles = Object.freeze(packagedBundles);
      this.#packagedManifests = Object.freeze(packagedManifests);
      this.#packagedByReference = packagedByReference;
      this.#pipelineKeys = pipelineKeys;
      this.#records = dependencies.records;
      this.#tools = dependencies.tools;
      Object.freeze(this);
    } catch {
      throw new Error("Invalid Utility Skill catalog configuration");
    }
  }

  async validate(record: ManagedSkillRecordV2): Promise<readonly string[]> {
    if (
      record.definition.kind === "manifest-v1" &&
      !skillManifestSchema.safeParse(record.definition.manifest).success
    ) {
      return Object.freeze([SKILL_VALIDATION_ISSUE_CODES.invalidManifest]);
    }
    const manifest = definitionManifest(record);
    const issues = record.definition.kind === "manifest-v1"
      ? [...manifestValidationIssues(
        record.definition.manifest,
        this.#tools,
        this.#pipelineKeys,
        this.#commands,
      )]
      : [];
    if (record.definition.kind === "bundle-v2") {
      try {
        const bundle = await verifiedBundle(record);
        if (bundle === undefined) throw new Error("Missing V2 bundle");
        new SkillRegistry(this.#tools, [], this.#commands, [bundle]);
      } catch {
        return Object.freeze([SKILL_VALIDATION_ISSUE_CODES.invalidManifest]);
      }
    }
    if (record.packaged_ref !== undefined) {
      const packaged = this.#packagedByReference.get(referenceKey(record.packaged_ref));
      if (
        packaged === undefined ||
        manifest.id !== packaged.manifest.id
      ) {
        issues.push(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
      }
    }
    const candidateKey = skillKey(manifest);
    for (const current of await this.#records.list()) {
      if (
        current.kind !== "skill" ||
        current.origin === "packaged" ||
        current.status !== "active" ||
        current.id === record.id
      ) {
        continue;
      }
      if (current.definition.kind === "bundle-v2" && await verifiedBundle(current) === undefined) {
        throw new Error(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
      }
      if (skillKey(definitionManifest(current)) === candidateKey) {
        issues.push(SKILL_VALIDATION_ISSUE_CODES.activeDuplicateIdentity);
        break;
      }
    }
    return Object.freeze([...new Set(issues)]);
  }

  async activate(records: readonly ManagedSkillRecordV2[]): Promise<void> {
    if (!Array.isArray(records)) {
      throw new Error(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
    }
    const manifests = new Map(this.#packagedManifests.map((manifest) => [skillKey(manifest), manifest]));
    const runtimeBundles = new Map(
      this.#packagedBundles.map((bundle) => [skillKey(bundle.manifest), bundle]),
    );
    const activeLocalIdentities = new Set<string>();
    const localRecords = new Map<string, ManagedSkillRecordV2>();
    for (const record of await this.#records.list()) {
      if (record.kind === "skill" && record.origin !== "packaged") {
        localRecords.set(record.id, record);
      }
    }
    for (const record of records) {
      if (record.origin === "packaged") localRecords.delete(record.id);
      else localRecords.set(record.id, record);
    }
    const ordered = [...localRecords.values()]
      .sort((left, right) => compareText(left.id, right.id));
    for (const record of ordered) {
      const manifest = definitionManifest(record);
      const key = skillKey(manifest);
      if (record.status === "disabled") {
        const packaged = record.packaged_ref === undefined
          ? undefined
          : this.#packagedByReference.get(referenceKey(record.packaged_ref));
        if (record.packaged_ref !== undefined && packaged === undefined) {
          throw new Error(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
        }
        const replacedKey = packaged === undefined ? key : skillKey(packaged.manifest);
        manifests.delete(replacedKey);
        runtimeBundles.delete(replacedKey);
        continue;
      }
      if (record.status !== "active" || record.origin === "packaged") continue;
      if (activeLocalIdentities.has(key)) {
        throw new Error(SKILL_VALIDATION_ISSUE_CODES.activeDuplicateIdentity);
      }
      activeLocalIdentities.add(key);
      const issues = await this.validate(record);
      if (issues.length > 0) throw new Error(issues[0]);
      if (record.packaged_ref !== undefined) {
        const packaged = this.#packagedByReference.get(referenceKey(record.packaged_ref));
        if (packaged === undefined) {
          throw new Error(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
        }
        manifests.delete(skillKey(packaged.manifest));
        runtimeBundles.delete(skillKey(packaged.manifest));
      }
      if (record.definition.kind === "manifest-v1") {
        runtimeBundles.delete(key);
        manifests.set(key, record.definition.manifest);
      } else {
        try {
          const bundle = await verifiedBundle(record);
          if (bundle === undefined) throw new Error("Missing V2 bundle");
          manifests.delete(key);
          runtimeBundles.set(key, bundle);
        } catch {
          throw new Error(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
        }
      }
    }
    let replacement: SkillRegistry;
    try {
      replacement = new SkillRegistry(
        this.#tools,
        [...manifests.values()],
        this.#commands,
        [...runtimeBundles.values()],
      );
    } catch {
      throw new Error(SKILL_VALIDATION_ISSUE_CODES.invalidManifest);
    }
    this.#catalog.replace(replacement);
  }
}

function utf8ByteLimit(maximum: number): (value: string, context: z.RefinementCtx) => void {
  return (value, context) => {
    if (utf8Encoder.encode(value).byteLength > maximum) {
      context.addIssue({ code: "custom", message: "Text exceeds UTF-8 byte limit" });
    }
  };
}

const packagedKnowledgeDocumentSchema = z.object({
  content: z.string().trim().min(1).max(262_144),
  display_name: z.string().trim().min(1).max(192).superRefine(utf8ByteLimit(192)),
  document_id: recordIdSchema,
}).strict();

const packagedKnowledgeResourceSchema = z.object({
  collection_id: recordIdSchema,
  description: z.string().trim().min(1).max(1_024).superRefine(utf8ByteLimit(1_024)),
  display_name: z.string().trim().min(1).max(128).superRefine(utf8ByteLimit(128)),
  documents: z.array(packagedKnowledgeDocumentSchema).min(1).max(128),
  schema_version: z.literal(1),
  version: z.literal("1.0.0"),
}).strict().superRefine((resource, context) => {
  for (const [index, document] of resource.documents.entries()) {
    const match = /\.r(0|[1-9][0-9]*)$/u.exec(document.document_id);
    if (match !== null && Number.isSafeInteger(Number(match[1]))) {
      context.addIssue({
        code: "custom",
        message: "Packaged document identity overlaps local revision namespace",
        path: ["documents", index, "document_id"],
      });
    }
  }
});

type PackagedKnowledgeResourceV1 = z.infer<typeof packagedKnowledgeResourceSchema>;

interface MaterializedDocumentStore extends DocumentStore {
  deleteDocument(documentId: string): Promise<boolean>;
  deleteManagedDocumentProjections(recordId: string, revision?: number): Promise<boolean>;
  putManagedDocumentProjection(input: {
    readonly documents: readonly RetrievalDocumentV1[];
    readonly record_id: string;
    readonly revision: number;
    readonly scope: MemoryScopeV1;
  }): Promise<void>;
}

export interface UtilityLibraryMaterializationDependencies {
  readonly documents: MaterializedDocumentStore;
  readonly memory: MemoryStore;
  readonly packaged: PackagedLibraryCatalog;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sameScope(left: LibraryScopeV1, right: LibraryScopeV1): boolean {
  return left.kind === right.kind && (
    left.kind === "global" || (
      right.kind === "project" && left.project_id === right.project_id
    )
  );
}

function memoryScope(scope: LibraryScopeV1): MemoryScopeV1 {
  return scope.kind === "global" ? "user:global" : `project:${scope.project_id}`;
}

function resourceRecords(resource: PackagedKnowledgeResourceV1): readonly ManagedLibraryRecordV1[] {
  const shared = {
    created_at: PACKAGED_TIMESTAMP,
    origin: "packaged" as const,
    revision: 0,
    schema_version: 1 as const,
    scope: { kind: "global" as const },
    status: "active" as const,
    updated_at: PACKAGED_TIMESTAMP,
  };
  return deepFreeze([
    {
      ...shared,
      description: resource.description,
      display_name: resource.display_name,
      id: resource.collection_id,
      kind: "knowledge-collection" as const,
      version: resource.version,
    },
    ...resource.documents.map((document) => ({
      ...shared,
      collection_id: resource.collection_id,
      content: document.content,
      display_name: document.display_name,
      id: document.document_id,
      kind: "knowledge-document" as const,
    })),
  ]);
}

class ImmutablePackagedKnowledgeCatalog implements PackagedLibraryCatalog {
  readonly #records: ReadonlyMap<string, ManagedLibraryRecordV1>;
  readonly #sorted: readonly ManagedLibraryRecordV1[];

  constructor(records: readonly ManagedLibraryRecordV1[]) {
    const byId = new Map<string, ManagedLibraryRecordV1>();
    for (const record of records) {
      if (byId.has(record.id)) throw new Error("Invalid packaged Knowledge catalog");
      byId.set(record.id, deepFreeze(record));
    }
    this.#records = byId;
    this.#sorted = deepFreeze([...byId.values()].sort((left, right) =>
      compareText(left.kind, right.kind) || compareText(left.id, right.id)
    ));
    Object.freeze(this);
  }

  get(recordId: string): ManagedLibraryRecordV1 | undefined {
    return this.#records.get(recordId);
  }

  list(): readonly ManagedLibraryRecordV1[] {
    return this.#sorted;
  }
}

function parsePackagedResource(root: string, file: string): PackagedKnowledgeResourceV1 {
  try {
    const bytes = readFileSync(join(root, "knowledge", file));
    if (bytes.byteLength >= MAX_PACKAGED_KNOWLEDGE_BYTES) {
      throw new Error("oversized");
    }
    const parsed = parseWithoutDuplicateKeys(bytes.toString("utf8"), false);
    return packagedKnowledgeResourceSchema.parse(parsed);
  } catch {
    throw new Error("Invalid packaged Knowledge catalog");
  }
}

function catalogFromResources(
  resources: readonly PackagedKnowledgeResourceV1[],
): PackagedLibraryCatalog {
  return new ImmutablePackagedKnowledgeCatalog(resources.flatMap(resourceRecords));
}

export function loadPackagedKnowledgeCatalog(resourcesRoot: string): PackagedLibraryCatalog {
  return catalogFromResources(packagedKnowledgeFiles.map((file) =>
    parsePackagedResource(resourcesRoot, file)
  ));
}

export function loadBundledPackagedKnowledgeCatalog(): PackagedLibraryCatalog {
  try {
    return catalogFromResources([
      packagedKnowledgeResourceSchema.parse(creativeBriefingResource),
      packagedKnowledgeResourceSchema.parse(videoStorytellingResource),
    ]);
  } catch {
    throw new Error("Invalid packaged Knowledge catalog");
  }
}

function documentIdentity(record: ManagedKnowledgeDocumentV1): string {
  return record.origin === "packaged" ? record.id : `${record.id}.r${record.revision}`;
}

function ingestionDisplayName(displayName: string): string {
  return /\.(?:md|srt|txt|vtt)$/iu.test(displayName) ? displayName : `${displayName}.md`;
}

export class UtilityLibraryMaterializationService implements LibraryMaterializationPort {
  readonly #documents: MaterializedDocumentStore;
  readonly #memory: MemoryStore;
  readonly #packaged: PackagedLibraryCatalog;
  readonly #records = new Map<string, ManagedLibraryRecordV1>();

  constructor(dependencies: UtilityLibraryMaterializationDependencies) {
    this.#documents = dependencies.documents;
    this.#memory = dependencies.memory;
    this.#packaged = dependencies.packaged;
    for (const record of dependencies.packaged.list()) this.#records.set(record.id, record);
  }

  async materializePackagedDefaults(): Promise<void> {
    await this.materializeManagedRecords([]);
  }

  async materializeManagedRecords(localRecords: readonly ManagedLibraryRecordV1[]): Promise<void> {
    const known = [...this.#records.values(), ...this.#packaged.list(), ...localRecords];
    this.#records.clear();
    for (const record of this.#packaged.list()) this.#records.set(record.id, record);
    for (const record of [...localRecords].sort((left, right) => compareText(left.id, right.id))) {
      this.#records.set(record.id, record);
    }
    const documentIdentities = new Set(known
      .filter((record): record is ManagedKnowledgeDocumentV1 =>
        record.kind === "knowledge-document" && record.origin === "packaged"
      )
      .map(documentIdentity));
    for (const identity of [...documentIdentities].sort(compareText)) {
      await this.#documents.deleteDocument(identity);
    }
    const localRecordIds = new Set(localRecords.map(({ id }) => id));
    for (const id of [...localRecordIds].sort(compareText)) {
      await this.#documents.deleteManagedDocumentProjections(id);
    }
    const memoryIds = new Set(known
      .filter((record) => record.kind === "memory")
      .map(({ id }) => id));
    for (const id of [...memoryIds].sort(compareText)) await this.#memory.delete(id);
    for (const record of [...this.#records.values()].sort((left, right) => compareText(left.id, right.id))) {
      if (record.kind === "memory" && record.status === "active") {
        await this.#writeMemory(record);
      }
    }
    for (const record of [...this.#records.values()].sort((left, right) => compareText(left.id, right.id))) {
      if (record.kind === "knowledge-document" && record.status === "active") {
        await this.#reconcileDocument(record);
      }
    }
  }

  async apply(
    previous: ManagedLibraryRecordV1 | undefined,
    next: ManagedLibraryRecordV1,
  ): Promise<void> {
    const captured = this.#records.get(next.id);
    this.#records.set(next.id, next);
    try {
      if (previous !== undefined && previous.kind !== next.kind) {
        await this.#removeRecordEffects(previous);
      }
      if (next.kind === "memory") {
        if (next.status === "active") {
          await this.#writeMemory(next);
        } else {
          await this.#memory.delete(next.id);
        }
        return;
      }
      if (next.kind === "knowledge-document") {
        if (next.status === "active" && this.#collectionEnabled(next)) {
          await this.#writeDocument(next);
        }
        if (previous?.kind === "knowledge-document") {
          const priorIdentity = documentIdentity(previous);
          const nextIdentity = documentIdentity(next);
          if (
            priorIdentity !== nextIdentity ||
            next.status !== "active" ||
            !this.#collectionEnabled(next)
          ) {
            await this.#deleteDocumentProjection(previous);
          }
        }
        return;
      }
      if (next.kind === "knowledge-collection") {
        await this.#reconcileCollection(next);
      }
    } catch (error) {
      if (captured === undefined) this.#records.delete(next.id);
      else this.#records.set(next.id, captured);
      await this.#restoreRecordEffects(previous, next);
      throw error;
    }
  }

  async remove(previous: ManagedLibraryRecordV1): Promise<void> {
    const captured = this.#records.get(previous.id);
    const packagedFallback = this.#packaged.get(previous.id);
    if (packagedFallback === undefined) this.#records.delete(previous.id);
    else this.#records.set(previous.id, packagedFallback);
    try {
      await this.#removeRecordEffects(previous);
      if (packagedFallback !== undefined) {
        await this.#restorePreviousRecordEffects(packagedFallback);
      }
    } catch (error) {
      if (captured !== undefined) this.#records.set(previous.id, captured);
      await this.#restorePreviousRecordEffects(previous);
      throw error;
    }
  }

  #collectionEnabled(document: ManagedKnowledgeDocumentV1): boolean {
    const collection = this.#records.get(document.collection_id);
    return collection?.kind === "knowledge-collection" &&
      collection.status === "active" &&
      sameScope(collection.scope, document.scope);
  }

  async #removeRecordEffects(record: ManagedLibraryRecordV1): Promise<void> {
    if (record.kind === "memory") {
      await this.#memory.delete(record.id);
    } else if (record.kind === "knowledge-document") {
      await this.#deleteDocumentProjection(record);
    } else if (record.kind === "knowledge-collection") {
      await this.#reconcileCollection(record);
    }
  }

  async #restoreRecordEffects(
    previous: ManagedLibraryRecordV1 | undefined,
    next: ManagedLibraryRecordV1,
  ): Promise<void> {
    const operations: Array<() => Promise<unknown>> = [];
    if (next.kind === "memory") {
      operations.push(() => this.#memory.delete(next.id));
    } else if (next.kind === "knowledge-document") {
      operations.push(() => this.#deleteDocumentProjection(next));
    } else if (next.kind === "knowledge-collection") {
      operations.push(() => this.#reconcileCollection(next));
    }
    if (previous !== undefined) {
      operations.push(() => this.#restorePreviousRecordEffects(previous));
    }
    let failed = false;
    for (const operation of operations) {
      try {
        await operation();
      } catch {
        failed = true;
      }
    }
    if (failed) {
      throw new Error("Library materialization rollback failed");
    }
  }

  async #restorePreviousRecordEffects(previous: ManagedLibraryRecordV1): Promise<void> {
    if (previous.kind === "memory") {
      if (previous.status === "active") await this.#writeMemory(previous);
      else await this.#memory.delete(previous.id);
    } else if (previous.kind === "knowledge-document") {
      await this.#reconcileDocument(previous);
    } else if (previous.kind === "knowledge-collection") {
      await this.#reconcileCollection(previous);
    }
  }

  async #writeMemory(record: Extract<ManagedLibraryRecordV1, { readonly kind: "memory" }>): Promise<void> {
    await this.#memory.put({
      id: record.id,
      schema_version: 1,
      scope: memoryScope(record.scope),
      value: {
        content: record.content,
        name: record.name,
        origin: record.origin,
        revision: record.revision,
        updated_at: record.updated_at,
      },
    });
  }

  async #reconcileCollection(collection: ManagedKnowledgeCollectionV1): Promise<void> {
    const documents = [...this.#records.values()]
      .filter((record): record is ManagedKnowledgeDocumentV1 =>
        record.kind === "knowledge-document" &&
        record.collection_id === collection.id &&
        sameScope(record.scope, collection.scope)
      )
      .sort((left, right) => compareText(left.id, right.id));
    const enabled = this.#records.get(collection.id);
    const collectionEnabled = enabled?.kind === "knowledge-collection" &&
      enabled.status === "active" &&
      sameScope(enabled.scope, collection.scope);
    for (const document of documents) {
      if (collectionEnabled && document.status === "active") {
        await this.#writeDocument(document);
      } else {
        await this.#deleteDocumentProjection(document);
      }
    }
  }

  async #reconcileDocument(document: ManagedKnowledgeDocumentV1): Promise<void> {
    if (this.#collectionEnabled(document)) await this.#writeDocument(document);
    else await this.#deleteDocumentProjection(document);
  }

  async #writeDocument(record: ManagedKnowledgeDocumentV1): Promise<void> {
    const identity = documentIdentity(record);
    const ingested = ingestAgentDocument({
      bytes: utf8Encoder.encode(record.content),
      display_name: ingestionDisplayName(record.display_name),
      document_id: identity,
      scope: memoryScope(record.scope),
    });
    const documents = ingested.chunks.map((chunk): RetrievalDocumentV1 => ({
          content: chunk.content,
          content_sha256: chunk.content_sha256,
          display_label: chunk.label,
          document_id: ingested.document_id,
          id: chunk.chunk_id,
          schema_version: 1,
          scope: ingested.scope,
          source_sha256: ingested.source_sha256,
        }));
    try {
      if (record.origin === "packaged") {
        for (const document of documents) await this.#documents.put(document);
      } else {
        await this.#documents.putManagedDocumentProjection({
          documents,
          record_id: record.id,
          revision: record.revision,
          scope: ingested.scope,
        });
      }
    } catch (error) {
      await this.#deleteDocumentProjection(record).catch(() => false);
      throw error;
    }
  }

  async #deleteDocumentProjection(record: ManagedKnowledgeDocumentV1): Promise<boolean> {
    return record.origin === "packaged"
      ? this.#documents.deleteDocument(documentIdentity(record))
      : this.#documents.deleteManagedDocumentProjections(record.id, record.revision);
  }
}
