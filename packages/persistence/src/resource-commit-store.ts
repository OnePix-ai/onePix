import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { preflightSafeJsonValue } from "@onepix/agent-contracts";
import {
  isoDateTimeSchema, resourceActionSchema, resourceCommitReceiptSchema, resourceDefaultBindingSchema,
  resourceOperationIdSchema, resourceRevisionMetadataSchema, resourceRevisionRefSchema, resourceScopeSchema,
  resourceStateSchema, sameResourceIdentity, sameResourceRevision, sameResourceScope,
  sha256Schema, type ResourceDefaultBinding, type ResourceDefaultSlot, type ResourceIdentity,
  type ResourceRevisionMetadata,
} from "@onepix/domain";
import type { ResourceAccessContext, ResourceFailure, ResourceOwnedState, ResourceResult } from "@onepix/application";
import {
  ensureTaskDirectory, ensureTasksRoot, getExistingTaskDirectory, getExistingTasksRoot, readCreateOnlyAtomicJson, withDirectoryGuard,
  writeAtomicCanonicalJsonIfAbsent, type AtomicJsonCreateOnlyHooks,
} from "./atomic-json.js";
import { canonicalAgentJson, recordFileName } from "./agent-record-file.js";

export const RESOURCE_COMMIT_DIRECTORY = "resource-commits-v1";
const revision = z.number().int().safe().nonnegative();
export const resourceAccessContextSchema = z.object({
  actor: z.enum(["user", "agent", "system"]), task_scope: resourceScopeSchema, allow_global: z.boolean(), allow_global_write: z.boolean().optional(),
}).strict();
export const resourceCommitContextSchema = resourceAccessContextSchema.extend({
  operation_id: resourceOperationIdSchema, command_digest: sha256Schema, timestamp: isoDateTimeSchema,
}).strict();
const headerSchema = z.object({ metadata: resourceRevisionMetadataSchema, state: resourceStateSchema }).strict()
  .refine((value) => sameResourceRevision(value.metadata.ref, value.state.ref), "Header and state must name the same content");
const commitEnvelope = {
  schema_version: z.literal(1), catalog_revision: revision.min(1), previous_digest: sha256Schema.nullable(), digest: sha256Schema,
  actor: resourceAccessContextSchema.shape.actor, task_scope: resourceScopeSchema,
};
export const resourceCommitRecordSchema = z.object({
  ...commitEnvelope,
  primary: headerSchema.optional(), default_bindings: z.array(resourceDefaultBindingSchema).max(64), receipt: resourceCommitReceiptSchema,
}).strict().superRefine((value, ctx) => {
  if (value.catalog_revision !== value.receipt.catalog_revision || (value.catalog_revision === 1) !== (value.previous_digest === null)) ctx.addIssue({ code: "custom", message: "Invalid commit sequence binding" });
  if (canonicalAgentJson(value.default_bindings) !== canonicalAgentJson(value.receipt.default_bindings)) ctx.addIssue({ code: "custom", message: "Receipt defaults do not match commit" });
  if (value.primary) {
    if (!value.receipt.resource_ref || !sameResourceRevision(value.primary.metadata.ref, value.receipt.resource_ref) || value.primary.state.state_revision !== value.receipt.state_revision) ctx.addIssue({ code: "custom", message: "Receipt primary does not match commit" });
  } else if (value.receipt.resource_ref || value.receipt.action !== "set_default") ctx.addIssue({ code: "custom", message: "Commit primary is required" });
});
export type ResourceCommitRecord = z.infer<typeof resourceCommitRecordSchema>;

// A retired row still occupies its original position in the shared digest chain.
// Only its envelope is used. Its content and receipt are never published.
const retiredKind = z.literal("memory");
const retiredRef = resourceRevisionRefSchema.extend({ kind: retiredKind });
const retiredBindings = z.array(z.object({
  ...resourceDefaultBindingSchema.shape, kind: retiredKind, target: retiredRef.nullable(),
}).strict()).max(64);
const retiredCommitSchema = z.object({
  ...commitEnvelope,
  primary: z.object({
    metadata: z.object({ ref: retiredRef, dependencies: z.array(retiredRef).max(64), derived_from: retiredRef.optional() }),
    state: z.object({ ref: retiredRef, state_revision: revision, status: z.object({
      effective_ref: retiredRef.nullable(), validation: z.object({ ref: retiredRef }), projection: z.object({ ref: retiredRef }),
    }) }),
  }).strict().optional(),
  default_bindings: retiredBindings,
  receipt: z.object({
    schema_version: z.literal(1), catalog_revision: revision, operation_id: resourceOperationIdSchema,
    action: resourceActionSchema, resource_ref: retiredRef.optional(), state_revision: revision.optional(),
    default_bindings: retiredBindings,
  }),
}).strict().refine(({ primary, receipt, catalog_revision, default_bindings }) => {
  if (receipt.catalog_revision !== catalog_revision || canonicalAgentJson(default_bindings) !== canonicalAgentJson(receipt.default_bindings)) return false;
  if (!primary) return receipt.action === "set_default" && !receipt.resource_ref && receipt.state_revision === undefined && default_bindings.length > 0;
  const ref = canonicalAgentJson(primary.metadata.ref);
  return receipt.action !== "set_default" && receipt.resource_ref !== undefined && receipt.state_revision === primary.state.state_revision &&
    ref === canonicalAgentJson(primary.state.ref) && ref === canonicalAgentJson(receipt.resource_ref);
}, "Retired catalog record has an inconsistent receipt");

type RetiredCommit = Pick<ResourceCommitRecord, "catalog_revision" | "previous_digest" | "digest"> & {
  readonly receipt: Pick<ResourceCommitRecord["receipt"], "operation_id">;
  readonly retired: true;
};

export interface ResourceHeader { readonly metadata: ResourceRevisionMetadata; readonly state: ResourceOwnedState }
export interface ResourceSnapshot {
  readonly revision: number;
  readonly digest: string | null;
  readonly commits: readonly ResourceCommitRecord[];
  readonly current: ReadonlyMap<string, ResourceHeader>;
  readonly defaults: ReadonlyMap<string, ResourceDefaultBinding>;
  readonly operationIds: ReadonlySet<string>;
}

export class ResourceStoreFailure extends Error {
  readonly failure: ResourceFailure;
  constructor(code: ResourceFailure["code"], message: string, conflicts: readonly ResourceIdentity[] = [], defaults: readonly ResourceDefaultSlot[] = []) {
    super(message); this.name = "ResourceStoreFailure";
    this.failure = { code, message, conflicts, default_conflicts: defaults };
  }
}
export async function resourceResult<T>(run: () => Promise<T>): Promise<ResourceResult<T>> {
  try { return { status: "ok", value: await run() }; }
  catch (error) {
    return { status: "error", error: error instanceof ResourceStoreFailure ? error.failure : { code: "recovery_required", message: "Resource storage could not be verified", conflicts: [], default_conflicts: [] } };
  }
}
export function resourceSnapshotInput<T>(raw: unknown, schema: z.ZodType<T>): T {
  const safe = preflightSafeJsonValue(raw, { maxArrayItems: 8_192, maxDepth: 64, maxNodes: 65_536, maxObjectKeys: 1_024, maxSerializedBytes: 1_048_000, maxStringBytes: 786_432 });
  if (!safe.ok) throw new ResourceStoreFailure("validation_failed", "Resource input exceeds the supported JSON boundary");
  const result = schema.safeParse(safe.value);
  if (!result.success) throw new ResourceStoreFailure("validation_failed", "Resource input does not match its typed contract");
  return result.data;
}
export function resourceHash(value: unknown): string { return createHash("sha256").update(canonicalAgentJson(value), "utf8").digest("hex"); }
export function resourceIdentityKey(value: ResourceIdentity): string { return canonicalAgentJson({ id: value.id, kind: value.kind, scope: value.scope }); }
export function resourceDefaultKey(value: ResourceDefaultSlot): string { return canonicalAgentJson({ kind: value.kind, purpose: value.purpose, scope: value.scope }); }
export function resourceScopeAllowed(context: ResourceAccessContext, scope: ResourceIdentity["scope"]): boolean {
  return scope.kind === "global" ? context.allow_global : sameResourceScope(scope, context.task_scope);
}
export function requireResourceScope(context: ResourceAccessContext, scope: ResourceIdentity["scope"]): void {
  if (!resourceScopeAllowed(context, scope)) throw new ResourceStoreFailure("scope_denied", "Resource is outside the task scope");
}
export function requireResourceWriteScope(context: ResourceAccessContext, scope: ResourceIdentity["scope"]): void {
  requireResourceScope(context, scope);
  if (scope.kind === "global" && (context.allow_global_write === false || context.actor === "agent" && context.allow_global_write !== true)) throw new ResourceStoreFailure("scope_denied", "Global resource publication requires independent write authority");
}
export function resourceAccess(raw: ResourceAccessContext): ResourceAccessContext {
  // Public callers may pass the richer trusted commit context; it is not a model input.
  return resourceSnapshotInput({ actor: raw.actor, task_scope: raw.task_scope, allow_global: raw.allow_global, ...(raw.allow_global_write === undefined ? {} : { allow_global_write: raw.allow_global_write }) }, resourceAccessContextSchema);
}

function requireResourceNamespace(name: string) {
  if (![RESOURCE_COMMIT_DIRECTORY, "resource-style-revisions-v1", "resource-knowledge-revisions-v1", "resource-skill-revisions-v1"].includes(name)) throw new ResourceStoreFailure("validation_failed", "Unknown resource namespace");
}
export async function resourceDirectory(root: string, name: string) {
  requireResourceNamespace(name);
  const parent = await ensureTasksRoot(root);
  return ensureTaskDirectory(parent.path, name, parent);
}
async function existingResourceDirectory(root: string, name: string) {
  requireResourceNamespace(name);
  const parent = await getExistingTasksRoot(root);
  return parent === undefined ? undefined : getExistingTaskDirectory(parent.path, name, parent);
}
export async function readResourceRecord<T>(root: string, namespace: string, key: string, parse: (raw: unknown) => T): Promise<T | undefined> {
  const directory = await existingResourceDirectory(root, namespace);
  if (directory === undefined) return undefined;
  const name = recordFileName(key);
  if ((await readdir(directory.path)).some((entry) => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new ResourceStoreFailure("recovery_required", "Resource record has quarantined evidence");
  return readCreateOnlyAtomicJson(directory.path, name, parse, directory.identity);
}
export async function appendResourceRecord(root: string, namespace: string, key: string, record: unknown, hooks: AtomicJsonCreateOnlyHooks = {}) {
  const directory = await resourceDirectory(root, namespace);
  return writeAtomicCanonicalJsonIfAbsent(directory.path, recordFileName(key), record, directory.identity, hooks);
}

export function resourceCommitDigest(record: Omit<ResourceCommitRecord, "digest"> | ResourceCommitRecord): string {
  const { digest: _digest, ...value } = record as ResourceCommitRecord;
  return resourceHash(value);
}
function parseCommit(value: unknown): ResourceCommitRecord {
  const parsed = resourceCommitRecordSchema.parse(value);
  if (resourceCommitDigest(parsed) !== parsed.digest) throw new ResourceStoreFailure("recovery_required", "Resource commit digest does not match");
  return parsed;
}

function parseCatalogCommit(value: unknown): ResourceCommitRecord | RetiredCommit {
  const active = resourceCommitRecordSchema.safeParse(value);
  if (active.success) {
    if (resourceCommitDigest(active.data) !== active.data.digest) throw new ResourceStoreFailure("recovery_required", "Resource commit digest does not match");
    return active.data;
  }
  const retired = retiredCommitSchema.safeParse(value);
  if (!retired.success) throw active.error;
  const { digest, ...original } = value as z.infer<typeof retiredCommitSchema>;
  if (resourceHash(original) !== digest) throw new ResourceStoreFailure("recovery_required", "Resource commit digest does not match");
  const { catalog_revision, previous_digest, receipt: { operation_id } } = retired.data;
  return { catalog_revision, previous_digest, digest, receipt: { operation_id }, retired: true };
}

/** The append itself is authority. No mutable per-resource/default pointers are consulted. */
export class FileResourceCommitStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }

  async readSnapshot(): Promise<ResourceSnapshot> {
    const directory = await existingResourceDirectory(this.root, RESOURCE_COMMIT_DIRECTORY);
    if (directory === undefined) return { revision: 0, digest: null, commits: [], current: new Map(), defaults: new Map(), operationIds: new Set() };
    return withDirectoryGuard(directory.path, async guard => {
      const entries = await readdir(directory.path, { withFileTypes: true });
      if (entries.some((entry) => /^r[a-f0-9]{58}\.json.*\.bad$/u.test(entry.name))) throw new ResourceStoreFailure("recovery_required", "Resource catalog contains quarantined evidence");
      const entriesByRevision: (ResourceCommitRecord | RetiredCommit)[] = [];
      for (const entry of entries) {
        if (!/^r[a-f0-9]{58}\.json$/u.test(entry.name)) continue;
        if (!entry.isFile() || entry.isSymbolicLink()) throw new ResourceStoreFailure("recovery_required", "Resource catalog entry is not a regular record");
        const commit = await readCreateOnlyAtomicJson(directory.path, entry.name, parseCatalogCommit, directory.identity);
        if (!commit || recordFileName(`commit:${commit.catalog_revision}`) !== entry.name) throw new ResourceStoreFailure("recovery_required", "Resource catalog identity does not match");
        entriesByRevision.push(commit);
      }
      entriesByRevision.sort((a, b) => a.catalog_revision - b.catalog_revision);
      const commits: ResourceCommitRecord[] = [];
      const current = new Map<string, ResourceHeader>(); const defaults = new Map<string, ResourceDefaultBinding>(); const operations = new Set<string>();
      let previous: string | null = null;
      for (const [index, commit] of entriesByRevision.entries()) {
        if (commit.catalog_revision !== index + 1 || commit.previous_digest !== previous || operations.has(commit.receipt.operation_id)) throw new ResourceStoreFailure("recovery_required", "Resource commit sequence is inconsistent");
        operations.add(commit.receipt.operation_id); previous = commit.digest;
        if ("retired" in commit) continue;
        commits.push(commit);
        if (commit.primary) {
          const key = resourceIdentityKey(commit.primary.metadata.ref); const old = current.get(key);
          const next = commit.primary;
          if ((!old && (next.metadata.ref.revision !== 0 || next.state.state_revision !== 0)) || (old && (next.state.state_revision !== old.state.state_revision + 1 || next.metadata.ref.revision < old.metadata.ref.revision || next.metadata.ref.revision > old.metadata.ref.revision + 1))) throw new ResourceStoreFailure("recovery_required", "Resource history revisions are inconsistent");
          if (old && next.metadata.ref.revision === old.metadata.ref.revision && canonicalAgentJson(next.metadata) !== canonicalAgentJson(old.metadata)) throw new ResourceStoreFailure("recovery_required", "Immutable resource metadata changed");
          current.set(key, next);
        }
        for (const binding of commit.default_bindings) {
          const key = resourceDefaultKey(binding); const old = defaults.get(key);
          if (binding.revision !== (old ? old.revision + 1 : 0)) throw new ResourceStoreFailure("recovery_required", "Default history revisions are inconsistent");
          defaults.set(key, binding);
        }
      }
      await guard.assertStable(true);
      return { revision: entriesByRevision.length, digest: previous, commits, current, defaults, operationIds: operations };
    }, directory.identity);
  }

  async append(record: ResourceCommitRecord, hooks: AtomicJsonCreateOnlyHooks = {}): Promise<boolean> {
    const parsed = parseCommit(record);
    const result = await appendResourceRecord(this.root, RESOURCE_COMMIT_DIRECTORY, `commit:${parsed.catalog_revision}`, parsed, hooks);
    return result.status === "created";
  }
}

export function committedHeader(snapshot: ResourceSnapshot, ref: ResourceIdentity): ResourceHeader | undefined { return snapshot.current.get(resourceIdentityKey(ref)); }
export function historicalHeader(snapshot: ResourceSnapshot, ref: ResourceIdentity & { revision: number }): ResourceHeader | undefined {
  return snapshot.commits.find((commit) => commit.primary && sameResourceIdentity(commit.primary.metadata.ref, ref) && commit.primary.metadata.ref.revision === ref.revision)?.primary;
}
