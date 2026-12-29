import { z } from "zod";
import {
  createResourceOwnerSchemas, resourceCatalogQuerySchema, resourceDefaultChangeSchema,
  resourceHistoryCursorSchema, resourceHistoryPageSchema, resourceRevisionPublicationSchema,
  type ResourceAccessContext, type ResourceCatalogPort, type ResourceCatalogQuery,
  type ResourceCommitContext, type ResourceHistoryCursor, type ResourceOwnedCurrent,
  type ResourceOwnedRevision, type ResourceOwnerCommit, type ResourceOwnerRepository,
  type ResourceReceiptLookup, type ResourceRevisionPublicationPort,
} from "@onepix/application";
import {
  resourceCatalogCursorSchema, resourceCatalogPageSchema, resourceChangesCursorSchema,
  resourceChangesPageSchema, resourceCommitReceiptSchema, resourceDefaultSlotSchema,
  resourceDescriptorSchema, resourceIdentitySchema, resourceKindSchema, resourceOperationIdSchema,
  resourceRevisionRefSchema, resourceScopeSchema, resourceStateSchema, sameResourceIdentity, sameResourceRevision,
  sameResourceScope, sha256Schema, type ResourceChangesCursor, type ResourceCommitReceipt,
  type ResourceDefaultBinding, type ResourceDefaultSlot, type ResourceDescriptor,
  type ResourceIdentity, type ResourceRevisionRef, type ResourceScope,
} from "@onepix/domain";
import { canonicalAgentJson } from "./agent-record-file.js";
import {
  FileResourceCommitStore, ResourceStoreFailure, appendResourceRecord, committedHeader,
  historicalHeader, readResourceRecord, requireResourceScope, requireResourceWriteScope, resourceAccess,
  resourceCommitContextSchema, resourceCommitDigest, resourceDefaultKey, resourceHash,
  resourceIdentityKey, resourceResult, resourceScopeAllowed, resourceSnapshotInput,
  type ResourceCommitRecord, type ResourceHeader, type ResourceSnapshot,
} from "./resource-commit-store.js";

const revision = z.number().int().safe().nonnegative();
const historyRequest = z.object({ limit: z.number().int().min(1).max(64), cursor: resourceHistoryCursorSchema.optional() }).strict();
const changesRequest = z.object({ scope: resourceScopeSchema, after_revision: revision, limit: z.number().int().min(1).max(64), cursor: resourceChangesCursorSchema.optional() }).strict();
// Other owners validate immutable body types when publishing. References verify
// those exact bytes and shared metadata without interpreting another owner's body.
const referencedContentSchema = createResourceOwnerSchemas(z.unknown()).revision;
export function resourceContentDigest<T>(content: ResourceOwnedRevision<T>): string {
  const { digest: _digest, ...ref } = content.metadata.ref;
  return resourceHash({ metadata: { ...content.metadata, ref }, body: content.body });
}
export function resourceOwnerCommandDigest<T>(command: ResourceOwnerCommit<T>, context: Pick<ResourceAccessContext, "actor" | "task_scope">): string {
  return resourceHash({ command, actor: context.actor, task_scope: context.task_scope });
}
const contentKey = (ref: ResourceRevisionRef) => canonicalAgentJson(ref);
const contentNamespace = (kind: ResourceIdentity["kind"]) => `resource-${kind}-revisions-v1`;
const sameProvenance = (a: ResourceOwnedRevision<unknown>["metadata"], b: ResourceOwnedRevision<unknown>["metadata"]) =>
  a.origin === b.origin && a.created_at === b.created_at && canonicalAgentJson(a.derived_from ?? null) === canonicalAgentJson(b.derived_from ?? null);

function readyHeader(header: ResourceHeader, ref: ResourceRevisionRef): boolean {
  const status = header.state.status;
  return sameResourceRevision(header.metadata.ref, ref) &&
    sameResourceRevision(status.validation.ref, ref) && status.validation.state === "passed" &&
    sameResourceRevision(status.projection.ref, ref) && ["ready", "not_required"].includes(status.projection.state);
}
/** Availability changes do not erase readiness; later failed checks of that same ref do. */
function latestRevisionHeaders(snapshot: ResourceSnapshot, identity: ResourceIdentity): ResourceHeader[] {
  const seen = new Set<number>(); const headers: ResourceHeader[] = [];
  for (let index = snapshot.commits.length - 1; index >= 0; index--) {
    const header = snapshot.commits[index]!.primary;
    if (!header || !sameResourceIdentity(header.metadata.ref, identity) || seen.has(header.metadata.ref.revision)) continue;
    seen.add(header.metadata.ref.revision); headers.push(header);
  }
  return headers.sort((left, right) => right.metadata.ref.revision - left.metadata.ref.revision);
}

export interface FileResourceOwnerRepositoryOptions<T> {
  readonly root: string;
  readonly kind: ResourceIdentity["kind"];
  readonly body: z.ZodType<T>;
  /** Comes from the trusted builtin catalog; it protects textual IDs across scopes. */
  readonly isSystemId: (kind: ResourceIdentity["kind"], id: string) => boolean;
  readonly getSystem?: (identity: ResourceIdentity) => Promise<ResourceOwnedCurrent<T> | undefined>;
  /** Trusted cross-kind reader validates the referenced owner body before returning it. */
  readonly readSystemDependency?: (ref: ResourceRevisionRef) => Promise<ResourceOwnedCurrent<unknown> | undefined>;
  readonly readSystem?: (ref: ResourceRevisionRef) => Promise<ResourceOwnedCurrent<T> | undefined>;
  readonly hooks?: {
    readonly afterBody?: () => Promise<void>;
    readonly beforeAppend?: () => Promise<void>;
    readonly afterAppend?: () => Promise<void>;
  };
}

export class FileResourceOwnerRepository<T> implements ResourceOwnerRepository<T>, ResourceRevisionPublicationPort {
  readonly #options: FileResourceOwnerRepositoryOptions<T>;
  readonly #schemas: ReturnType<typeof createResourceOwnerSchemas<z.ZodType<T>>>;
  readonly #commits: FileResourceCommitStore;
  constructor(options: FileResourceOwnerRepositoryOptions<T>) {
    this.#options = { ...options, kind: resourceKindSchema.parse(options.kind), ...(options.hooks ? { hooks: { ...options.hooks } } : {}) };
    this.#schemas = createResourceOwnerSchemas(options.body);
    this.#commits = new FileResourceCommitStore(options.root);
  }

  get(rawContext: ResourceAccessContext, rawIdentity: ResourceIdentity) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const identity = resourceSnapshotInput(rawIdentity, resourceIdentitySchema);
      this.#scope(context, identity);
      if (this.#options.isSystemId(identity.kind, identity.id)) return this.#currentSystem(identity);
      const snapshot = await this.#commits.readSnapshot(); const header = committedHeader(snapshot, identity);
      if (!header) return undefined;
      return { content: await this.#content(header.metadata.ref), state: header.state };
    });
  }
  readPublication(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext), ref = resourceSnapshotInput(rawRef, resourceRevisionRefSchema);
      this.#scope(context, ref);
      if (this.#options.isSystemId(ref.kind, ref.id)) return undefined;
      const snapshot = await this.#commits.readSnapshot();
      // The first committed occurrence publishes the content. Later validation/trash actors
      // must not replace its original writer, and orphan body files have no such record.
      const original = snapshot.commits.find(commit => commit.primary && sameResourceRevision(commit.primary.metadata.ref, ref));
      if (!original) return undefined;
      const content = await this.#content(ref);
      if (canonicalAgentJson(content.metadata) !== canonicalAgentJson(original.primary!.metadata)) throw new ResourceStoreFailure("recovery_required", "Original publication metadata differs from its verified content");
      return resourceRevisionPublicationSchema.parse({
        schema_version: 1, ref: content.metadata.ref, actor: original.actor, task_scope: original.task_scope,
        operation_id: original.receipt.operation_id, command_digest: original.receipt.command_digest, committed_at: original.receipt.committed_at,
      });
    });
  }
  readRevision(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const ref = resourceSnapshotInput(rawRef, resourceRevisionRefSchema);
      this.#scope(context, ref);
      if (this.#options.isSystemId(ref.kind, ref.id)) return (await this.#system(ref))?.content;
      const snapshot = await this.#commits.readSnapshot(); const header = historicalHeader(snapshot, ref);
      if (!header) return undefined;
      if (!sameResourceRevision(header.metadata.ref, ref)) throw new ResourceStoreFailure("validation_failed", "Requested resource digest does not match its committed version");
      return this.#content(ref);
    });
  }
  readVersion(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const ref = resourceSnapshotInput(rawRef, resourceRevisionRefSchema);
      this.#scope(context, ref);
      if (this.#options.isSystemId(ref.kind, ref.id)) {
        const system = await this.#system(ref);
        return system ? { content: system.content, recorded_state: system.state } : undefined;
      }
      const snapshot = await this.#commits.readSnapshot();
      const header = latestRevisionHeaders(snapshot, ref).find(value => value.metadata.ref.revision === ref.revision);
      if (!header) return undefined;
      if (!sameResourceRevision(header.metadata.ref, ref)) throw new ResourceStoreFailure("validation_failed", "Requested resource digest does not match its committed version");
      return { content: await this.#content(ref), recorded_state: header.state };
    });
  }
  findUsableRevision(rawContext: ResourceAccessContext, rawIdentity: ResourceIdentity, rawExpectedStateRevision: number) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const identity = resourceSnapshotInput(rawIdentity, resourceIdentitySchema);
      const expectedStateRevision = resourceSnapshotInput(rawExpectedStateRevision, revision);
      this.#scope(context, identity);
      const snapshot = await this.#commits.readSnapshot(); const current = committedHeader(snapshot, identity);
      if (!current) return undefined;
      if (current.state.state_revision !== expectedStateRevision) throw new ResourceStoreFailure("revision_conflict", "Resource state changed before readiness resolution");
      if (current.state.status.lifecycle !== "live") return undefined;
      const usable = latestRevisionHeaders(snapshot, identity).find((header) => readyHeader(header, header.metadata.ref));
      if (!usable) return undefined;
      await this.#content(usable.metadata.ref);
      return usable.metadata.ref;
    });
  }
  history(rawContext: ResourceAccessContext, rawIdentity: ResourceIdentity, rawRequest: { readonly limit: number; readonly cursor?: ResourceHistoryCursor | undefined }) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const identity = resourceSnapshotInput(rawIdentity, resourceIdentitySchema); const request = resourceSnapshotInput(rawRequest, historyRequest);
      this.#scope(context, identity);
      if (this.#options.isSystemId(identity.kind, identity.id)) {
        const system = await this.#currentSystem(identity);
        if (!system) throw new ResourceStoreFailure("not_found", "System resource was not found");
        if (request.cursor) throw new ResourceStoreFailure("cursor_invalid", "System history has no continuation");
        return resourceHistoryPageSchema.parse({ schema_version: 1, identity, head_revision: system.content.metadata.ref.revision, offset: 0, total_count: 1, items: [system.content.metadata.ref] });
      }
      const snapshot = await this.#commits.readSnapshot(); const current = committedHeader(snapshot, identity);
      if (!current) throw new ResourceStoreFailure("not_found", "Resource was not found");
      const cursor = request.cursor;
      if (cursor && (!sameResourceIdentity(cursor.identity, identity) || cursor.head_revision !== current.metadata.ref.revision)) throw new ResourceStoreFailure("cursor_invalid", "Resource history changed; restart the history query");
      const refs = new Map<number, ResourceRevisionRef>();
      for (const entry of snapshot.commits) if (entry.primary && sameResourceIdentity(entry.primary.metadata.ref, identity)) refs.set(entry.primary.metadata.ref.revision, entry.primary.metadata.ref);
      const values = [...refs.values()].sort((a, b) => a.revision - b.revision); const offset = cursor?.offset ?? 0;
      if (offset >= values.length && cursor) throw new ResourceStoreFailure("cursor_invalid", "History cursor is outside its snapshot");
      const items = values.slice(offset, offset + request.limit); const end = offset + items.length;
      return resourceHistoryPageSchema.parse({ schema_version: 1, identity, head_revision: current.metadata.ref.revision, offset, total_count: values.length, items, ...(end < values.length ? { next_cursor: { schema_version: 1, identity, head_revision: current.metadata.ref.revision, offset: end } } : {}) });
    });
  }

  commit(rawContext: ResourceCommitContext, rawCommand: ResourceOwnerCommit<T>) {
    return resourceResult(async () => {
      const context = resourceSnapshotInput(rawContext, resourceCommitContextSchema);
      const command = resourceSnapshotInput(rawCommand, this.#schemas.commit) as ResourceOwnerCommit<T>;
      if (resourceOwnerCommandDigest(command, context) !== context.command_digest) throw new ResourceStoreFailure("operation_conflict", "Admitted resource command digest does not match");
      if (command.primary) this.#scope(context, command.primary.state.ref, true);
      for (const change of command.default_changes) {
        requireResourceWriteScope(context, change.slot.scope);
        if (change.slot.kind !== this.#options.kind) throw new ResourceStoreFailure("validation_failed", "Default kind must match the resource owner");
        if (change.target) this.#scope(context, change.target);
      }
      for (let attempt = 0; attempt < 32; attempt++) {
        const snapshot = await this.#commits.readSnapshot();
        const replay = this.#replay(snapshot, context);
        if (replay) return replay;
        const primary = command.primary; let header: ResourceHeader | undefined;
        if (primary) {
          const current = committedHeader(snapshot, primary.state.ref);
          if ((current?.metadata.ref.revision ?? null) !== primary.expected_revision || (current?.state.state_revision ?? null) !== primary.expected_state_revision) throw new ResourceStoreFailure("revision_conflict", "Resource revision changed; read the current content", [primary.state.ref]);
          if (primary.kind === "content") {
            if (primary.content.metadata.origin === "system" || (current && !sameProvenance(current.metadata, primary.content.metadata))) throw new ResourceStoreFailure("protected_resource", "Custom resource provenance cannot be replaced");
            if (resourceContentDigest(primary.content) !== primary.content.metadata.ref.digest) throw new ResourceStoreFailure("validation_failed", "Resource content digest does not match its bytes");
            header = { metadata: primary.content.metadata, state: primary.state };
            if (command.action === "clone" && !header.metadata.derived_from) throw new ResourceStoreFailure("validation_failed", "Clone requires an exact source version");
            await this.#validateReferences(snapshot, context, header);
          } else {
            if (!current || !sameResourceRevision(current.metadata.ref, primary.state.ref)) throw new ResourceStoreFailure("revision_conflict", "State update does not match the committed content");
            header = { metadata: current.metadata, state: primary.state };
          }
          await this.#validateState(snapshot, header);
        }
        const defaults = await this.#defaults(snapshot, context, command, header);
        if (header?.state.status.lifecycle === "trashed") this.#checkTrashReferences(snapshot, context, header, defaults);
        if (primary?.kind === "content") {
          const saved = await appendResourceRecord(this.#options.root, contentNamespace(this.#options.kind), contentKey(primary.content.metadata.ref), primary.content);
          if (saved.status === "exists") await this.#content(primary.content.metadata.ref);
          await this.#options.hooks?.afterBody?.();
        }
        const receipt = resourceCommitReceiptSchema.parse({
          schema_version: 1, catalog_revision: snapshot.revision + 1, operation_id: context.operation_id, command_digest: context.command_digest,
          action: command.action, default_bindings: defaults, committed_at: context.timestamp,
          ...(header ? { resource_ref: header.metadata.ref, state_revision: header.state.state_revision, result: { saved: true, live: header.state.status.lifecycle === "live", validation: header.state.status.validation.state, projection: header.state.status.projection.state, enabled: header.state.status.effective_ref !== null } } : { result: { saved: true } }),
        });
        const withoutDigest = { schema_version: 1 as const, catalog_revision: snapshot.revision + 1, previous_digest: snapshot.digest, actor: context.actor, task_scope: context.task_scope, ...(header ? { primary: header } : {}), default_bindings: defaults, receipt };
        const record: ResourceCommitRecord = { ...withoutDigest, digest: resourceCommitDigest(withoutDigest) };
        await this.#options.hooks?.beforeAppend?.();
        if (await this.#commits.append(record)) {
          await this.#options.hooks?.afterAppend?.();
          return receipt;
        }
      }
      throw new ResourceStoreFailure("revision_conflict", "Resource catalog changed repeatedly; retry from the current version");
    });
  }

  /** Original completion diagnostics are immutable commit evidence, never the current resource head. */
  async readValidationIssues(rawContext: ResourceAccessContext, rawReceipt: ResourceCommitReceipt): Promise<readonly string[] | undefined> {
    const context=resourceAccess(rawContext), receipt=resourceSnapshotInput(rawReceipt,resourceCommitReceiptSchema);
    if(!receipt.resource_ref||receipt.resource_ref.kind!==this.#options.kind)throw Error("resource_validation_original_receipt_mismatch");
    requireResourceScope(context,receipt.resource_ref.scope);
    const snapshot=await this.#commits.readSnapshot();
    const original=snapshot.commits.find(commit=>commit.receipt.operation_id===receipt.operation_id);
    if(!original)return undefined;
    if(!this.#visible(context,original)||canonicalAgentJson(original.receipt)!==canonicalAgentJson(receipt)||!original.primary)throw Error("resource_validation_original_receipt_mismatch");
    return [...original.primary.state.status.validation.issues];
  }

  async lookupOperation(rawContext: ResourceAccessContext, rawId: string, rawDigest: string): Promise<ResourceReceiptLookup> {
    const context = resourceAccess(rawContext); const id = resourceSnapshotInput(rawId, resourceOperationIdSchema); const digest = resourceSnapshotInput(rawDigest, sha256Schema);
    const snapshot = await this.#commits.readSnapshot(); const commit = snapshot.commits.find((entry) => entry.receipt.operation_id === id);
    if (!commit) return { status: snapshot.operationIds.has(id) ? "conflict" : "absent" };
    if (!this.#visible(context, commit) || commit.receipt.command_digest !== digest || commit.actor !== context.actor || !sameResourceScope(commit.task_scope, context.task_scope)) return { status: "conflict" };
    return { status: "committed", receipt: commit.receipt };
  }
  recover(rawContext: ResourceAccessContext) {
    return resourceResult(async () => { resourceAccess(rawContext); return { catalog_revision: (await this.#commits.readSnapshot()).revision }; });
  }

  #scope(context: ResourceAccessContext, identity: ResourceIdentity, write = false): void {
    (write ? requireResourceWriteScope : requireResourceScope)(context, identity.scope);
    if (identity.kind !== this.#options.kind) throw new ResourceStoreFailure("validation_failed", "Resource kind does not match its owner");
    if (write && this.#options.isSystemId(identity.kind, identity.id)) throw new ResourceStoreFailure("protected_resource", "System resource identity is read-only");
  }
  async #content(ref: ResourceRevisionRef): Promise<ResourceOwnedRevision<T>> {
    const value = await readResourceRecord(this.#options.root, contentNamespace(ref.kind), contentKey(ref), (raw) => this.#schemas.revision.parse(raw));
    if (!value || !sameResourceRevision(value.metadata.ref, ref) || resourceContentDigest(value) !== ref.digest) throw new ResourceStoreFailure("recovery_required", "Committed resource bytes could not be verified");
    return value;
  }
  async #currentSystem(identity: ResourceIdentity): Promise<ResourceOwnedCurrent<T> | undefined> {
    const raw = await this.#options.getSystem?.(identity);
    if (!raw) return undefined;
    const ref = resourceSnapshotInput(raw.content.metadata.ref, resourceRevisionRefSchema);
    if (!sameResourceIdentity(ref, identity)) throw new ResourceStoreFailure("validation_failed", "System identity does not match current lookup");
    return this.#validateSystem(raw, ref, this.#schemas.revision);
  }
  #validateSystem<U>(raw: ResourceOwnedCurrent<U>, ref: ResourceRevisionRef, schema: z.ZodType<ResourceOwnedRevision<U>>): ResourceOwnedCurrent<U> {
    const content = resourceSnapshotInput(raw.content, schema);
    if (ref.scope.kind !== "global" || content.metadata.origin !== "system" || !sameResourceRevision(content.metadata.ref, ref) || resourceContentDigest(content) !== ref.digest) throw new ResourceStoreFailure("validation_failed", "System content reference is invalid");
    const state = resourceSnapshotInput(raw.state, resourceStateSchema);
    if (!sameResourceRevision(state.ref, content.metadata.ref)) throw new ResourceStoreFailure("validation_failed", "System state does not match its content");
    return { content, state };
  }
  async #system(ref: ResourceRevisionRef): Promise<ResourceOwnedCurrent<T> | undefined> {
    const raw = await this.#options.readSystem?.(ref);
    if (!raw) return undefined;
    return this.#validateSystem(raw, ref, this.#schemas.revision);
  }

  #visible(context: ResourceAccessContext, commit: ResourceCommitRecord): boolean {
    return (!commit.primary || resourceScopeAllowed(context, commit.primary.metadata.ref.scope)) && commit.default_bindings.every((value) => resourceScopeAllowed(context, value.scope));
  }
  #replay(snapshot: ResourceSnapshot, context: ResourceCommitContext): ResourceCommitReceipt | undefined {
    const commit = snapshot.commits.find((entry) => entry.receipt.operation_id === context.operation_id);
    if (!commit) {
      if (snapshot.operationIds.has(context.operation_id)) throw new ResourceStoreFailure("operation_conflict", "Operation ID was already used for a different resource command");
      return undefined;
    }
    if (!this.#visible(context, commit) || commit.receipt.command_digest !== context.command_digest || commit.actor !== context.actor || !sameResourceScope(commit.task_scope, context.task_scope)) throw new ResourceStoreFailure("operation_conflict", "Operation ID was already used for a different resource command");
    return commit.receipt;
  }
  async #validateState(snapshot: ResourceSnapshot, header: ResourceHeader): Promise<void> {
    const status = header.state.status;
    for (const ref of [status.validation.ref, status.projection.ref, status.effective_ref]) {
      if (!ref || sameResourceRevision(ref, header.metadata.ref)) continue;
      const old = historicalHeader(snapshot, ref);
      if (!old || !sameResourceRevision(old.metadata.ref, ref)) throw new ResourceStoreFailure("validation_failed", "Status references an uncommitted resource version");
      await this.#content(ref);
    }
    if (status.effective_ref) {
      const effective = status.effective_ref;
      const previous = latestRevisionHeaders(snapshot, effective).find((value) => sameResourceRevision(value.metadata.ref, effective));
      const evidence = readyHeader(header, effective) || (!sameResourceRevision(header.metadata.ref, effective) && previous && readyHeader(previous, effective));
      if (!evidence) throw new ResourceStoreFailure("validation_failed", "Effective resource has no readiness evidence for its exact version");
    }
  }
  async #validateReferences(snapshot: ResourceSnapshot, context: ResourceAccessContext, header: ResourceHeader): Promise<void> {
    const metadata = header.metadata;
    const refs = [...metadata.dependencies, ...(metadata.derived_from ? [metadata.derived_from] : [])];
    for (const ref of refs) {
      requireResourceScope(context, ref.scope);
      if (ref.scope.kind !== "global" && !sameResourceScope(ref.scope, metadata.ref.scope)) throw new ResourceStoreFailure("scope_denied", "A resource cannot reference another project's private content");
      if (metadata.derived_from === ref && ref.kind !== metadata.ref.kind) throw new ResourceStoreFailure("validation_failed", "Derived content must have the same resource kind");
      const committed = historicalHeader(snapshot, ref);
      if (!committed) {
        if (this.#options.isSystemId(ref.kind, ref.id)) {
          if (ref.kind === this.#options.kind && await this.#system(ref)) continue;
          const system = await this.#options.readSystemDependency?.(ref);
          if (system) { this.#validateSystem(system, ref, referencedContentSchema); continue; }
        }
        throw new ResourceStoreFailure("validation_failed", "Resource reference is not committed");
      }
      if (!sameResourceRevision(committed.metadata.ref, ref)) throw new ResourceStoreFailure("validation_failed", "Resource reference digest does not match its committed version");
      const content = await readResourceRecord(this.#options.root, contentNamespace(ref.kind), contentKey(ref), (raw) => referencedContentSchema.parse(raw));
      if (!content || !sameResourceRevision(content.metadata.ref, ref) || resourceContentDigest(content) !== ref.digest) throw new ResourceStoreFailure("recovery_required", "Referenced resource bytes could not be verified");
    }
  }
  async #defaults(snapshot: ResourceSnapshot, context: ResourceCommitContext, command: ResourceOwnerCommit<T>, primary?: ResourceHeader): Promise<ResourceDefaultBinding[]> {
    const output: ResourceDefaultBinding[] = [];
    for (const raw of command.default_changes) {
      const change = resourceDefaultChangeSchema.parse(raw); const current = snapshot.defaults.get(resourceDefaultKey(change.slot));
      if ((current?.revision ?? null) !== change.expected_revision) throw new ResourceStoreFailure("revision_conflict", "Default binding changed; read the current default", [], [change.slot]);
      if (primary && !(current?.target && sameResourceIdentity(current.target, primary.metadata.ref)) && !(change.target && sameResourceIdentity(change.target, primary.metadata.ref))) throw new ResourceStoreFailure("validation_failed", "A primary commit may change only defaults related to that resource");
      if (change.target) {
        let target = primary && sameResourceIdentity(primary.metadata.ref, change.target) ? primary : committedHeader(snapshot, change.target);
        if (!target && this.#options.isSystemId(change.target.kind, change.target.id)) {
          const system = await this.#system(change.target); if (system) target = { metadata: system.content.metadata, state: system.state };
        }
        if (!target || !target.state.status.effective_ref || !sameResourceRevision(target.state.status.effective_ref, change.target) || target.state.status.lifecycle !== "live") throw new ResourceStoreFailure("validation_failed", "Default target is not an eligible exact resource version");
        if (!(primary && sameResourceRevision(primary.metadata.ref, change.target)) && !this.#options.isSystemId(change.target.kind, change.target.id)) await this.#content(change.target);
      }
      output.push({ schema_version: 1, ...change.slot, revision: (current?.revision ?? -1) + 1, target: change.target, updated_at: context.timestamp });
    }
    // A scoped descriptor includes global + one project's bindings, at most64.
    // Enforce the bound at admission so listing never drops an existing binding.
    const resulting = new Map(snapshot.defaults);
    for (const binding of output) resulting.set(resourceDefaultKey(binding), binding);
    const counts = new Map<string, number>();
    for (const binding of resulting.values()) {
      if (!binding.target) continue;
      const key = canonicalAgentJson({ scope: binding.scope, resource: resourceIdentityKey(binding.target) });
      const count = (counts.get(key) ?? 0) + 1;
      if (count > 32) throw new ResourceStoreFailure("unsupported_capability", "A resource supports at most 32 active default purposes in one scope; clear or rebind an existing purpose");
      counts.set(key, count);
    }
    return output;
  }
  #checkTrashReferences(snapshot: ResourceSnapshot, context: ResourceCommitContext, primary: ResourceHeader, changes: readonly ResourceDefaultBinding[]): void {
    const defaults = new Map(snapshot.defaults); for (const value of changes) defaults.set(resourceDefaultKey(value), value);
    const blockedDefaults = [...defaults.values()].filter((value) => value.target && sameResourceIdentity(value.target, primary.metadata.ref));
    const dependents = [...snapshot.current.values()].filter((value) => {
      if (value.state.status.lifecycle !== "live" || sameResourceIdentity(value.metadata.ref, primary.metadata.ref)) return false;
      const effective = value.state.status.effective_ref;
      const activeMetadata = effective ? historicalHeader(snapshot, effective)?.metadata : undefined;
      return [...value.metadata.dependencies, ...(activeMetadata?.dependencies ?? [])].some((ref) => sameResourceIdentity(ref, primary.metadata.ref));
    });
    if (blockedDefaults.length || dependents.length) throw new ResourceStoreFailure("dependency_conflict", "Resource is still referenced; explicitly clear or rebind permitted defaults and dependencies", dependents.filter((value) => resourceScopeAllowed(context, value.metadata.ref.scope)).map((value) => value.metadata.ref), blockedDefaults.filter((value) => resourceScopeAllowed(context, value.scope)).map((value) => ({ scope: value.scope, kind: value.kind, purpose: value.purpose })));
  }
}

type KnowledgeCatalogSummary = { readonly subtype: "collection" } | { readonly subtype: "document"; readonly collection: ResourceRevisionRef };
export interface FileResourceCatalogOptions {
  readonly root: string;
  readonly system?: () => Promise<readonly ResourceHeader[]>;
  /** Reads the exact immutable owner body; classification is applied before pagination. */
  readonly readKnowledge?: (context: ResourceAccessContext, ref: ResourceRevisionRef) => Promise<KnowledgeCatalogSummary>;
  readonly describe: (value: ResourceHeader & { readonly defaults: readonly ResourceDefaultBinding[] }, context: ResourceAccessContext, protection: { readonly system_protected: boolean }) => ResourceDescriptor;
}
export class FileResourceCatalog implements ResourceCatalogPort {
  readonly #options: FileResourceCatalogOptions;
  readonly #commits: FileResourceCommitStore;
  readonly #knowledge = new Map<string, Promise<KnowledgeCatalogSummary>>();
  constructor(options: FileResourceCatalogOptions) { this.#options = { ...options }; this.#commits = new FileResourceCommitStore(options.root); }

  /** Locate the original pending publication in the existing authoritative commit log. */
  findLatestSettingsEffect(rawContext: ResourceAccessContext, rawIdentity: ResourceIdentity) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const identity = resourceSnapshotInput(rawIdentity, resourceIdentitySchema);
      requireResourceScope(context, identity.scope);
      if (context.actor !== "user" || (identity.kind !== "skill" && identity.kind !== "style")) throw new ResourceStoreFailure("scope_denied", "Only human Skill or Style settings effects can be recovered");
      const snapshot = await this.#commits.readSnapshot();
      for (let index = snapshot.commits.length - 1; index >= 0; index--) {
        const commit = snapshot.commits[index]!;
        const primary = commit.primary;
        if (commit.actor !== "user" || !sameResourceScope(commit.task_scope, context.task_scope) || !primary || !sameResourceIdentity(primary.state.ref, identity)) continue;
        const receipt = commit.receipt;
        if (receipt.operation_id.startsWith("resource_operation_settle_")) continue;
        if (identity.kind === "skill" && receipt.action === "validate" && primary.state.status.validation.state === "pending" || identity.kind === "style" && receipt.action === "rebuild_projection" && primary.state.status.projection.state === "pending") return receipt;
      }
      return undefined;
    });
  }
  findSettingsEffectCompletion(rawContext: ResourceAccessContext, rawOriginal: ResourceCommitReceipt) {
    return resourceResult(async () => {
      const context=resourceAccess(rawContext),original=resourceSnapshotInput(rawOriginal,resourceCommitReceiptSchema);
      const ref=original.resource_ref;
      if(!ref||original.state_revision===undefined||(ref.kind!=="skill"&&ref.kind!=="style")||!(["validate","rebuild_projection"] as string[]).includes(original.action))throw new ResourceStoreFailure("validation_failed","Original effect receipt is invalid");
      requireResourceScope(context,ref.scope);
      const snapshot=await this.#commits.readSnapshot();
      for(const commit of snapshot.commits){
        if (commit.catalog_revision <= original.catalog_revision) continue;
        const primary=commit.primary,receipt=commit.receipt;
        if(commit.actor!=="user"||!sameResourceScope(commit.task_scope,context.task_scope)||!primary||!sameResourceRevision(primary.state.ref,ref)||receipt.action!==original.action||receipt.state_revision!==original.state_revision+1||!receipt.operation_id.startsWith("resource_operation_settle_"))continue;
        return receipt;
      }
      return undefined;
    });
  }

  list(rawContext: ResourceAccessContext, rawQuery: ResourceCatalogQuery) {
    return resourceResult(async () => (await this.#readGroups(rawContext, [[rawQuery]]))[0]!.page);
  }

  /** Resolve the first matching term of each discovery kind against the same
   * commit and system inventory. No state escapes to future requests. */
  listFirstByGroup(rawContext: ResourceAccessContext, rawGroups: readonly (readonly ResourceCatalogQuery[])[]) {
    return resourceResult(() => this.#readGroups(rawContext, rawGroups));
  }
  async #readGroups(rawContext: ResourceAccessContext, rawGroups: readonly (readonly ResourceCatalogQuery[])[]) {
    const context = resourceAccess(rawContext);
    const groups = resourceSnapshotInput(rawGroups, z.array(z.array(resourceCatalogQuerySchema).min(1).max(5)).min(1).max(3));
    for (const group of groups) for (const query of group) {
      requireResourceScope(context, query.scope);
      if (query.knowledge_collection) requireResourceScope(context, query.knowledge_collection.scope);
    }
    const snapshot = await this.#commits.readSnapshot();
    const system = await this.#systemInventory(snapshot);
    const result = [];
    for (const group of groups) {
      let index = 0;
      let page = await this.#queryPage(context, group[index]!, snapshot, system);
      while (!page.items.length && !page.next_cursor && index + 1 < group.length) {
        page = await this.#queryPage(context, group[++index]!, snapshot, system);
      }
      result.push({ index, page });
    }
    return result;
  }
  async #queryPage(context: ResourceAccessContext, query: ResourceCatalogQuery, snapshot: ResourceSnapshot,
    system: { headers: readonly ResourceHeader[]; keys: ReadonlySet<string>; digest: string }) {
    const { cursor, ...filter } = query;
    // Offsets issued before a retired row was hidden describe a different result set.
    const queryDigest = resourceHash(snapshot.operationIds.size > snapshot.commits.length ? { filter, resource_kinds: resourceKindSchema.options } : filter);
    if (cursor && (!sameResourceScope(cursor.scope, query.scope) || cursor.catalog_revision !== snapshot.revision || cursor.query_digest !== queryDigest || cursor.system_inventory_digest !== system.digest)) throw new ResourceStoreFailure("cursor_invalid", "Catalog snapshot or query changed; restart the query");
    const visible = (scope: ResourceScope) => (scope.kind === "global" || sameResourceScope(scope, query.scope)) && resourceScopeAllowed(context, scope);
    const queryText = query.query.normalize("NFKC").toLocaleLowerCase("und");
    let values = [...snapshot.current.values(), ...system.headers].filter((value) => {
      const ref = value.metadata.ref;
      return (ref.scope.kind === "global" || sameResourceScope(ref.scope, query.scope)) && resourceScopeAllowed(context, ref.scope) && (query.kinds.length === 0 || query.kinds.includes(ref.kind)) && (!query.style_type || ref.kind === "style" && (value.metadata.style_type ?? "preset") === query.style_type) && (query.origin === undefined || value.metadata.origin === query.origin) && (query.updated_after === undefined || Date.parse(value.metadata.updated_at) >= Date.parse(query.updated_after)) && (query.lifecycle === "all" || value.state.status.lifecycle === query.lifecycle) && (query.enabled === undefined || query.enabled === Boolean(value.state.status.effective_ref)) && (queryText === "" || `${value.metadata.name}\n${value.metadata.summary}\n${value.metadata.applicability.tags.join(" ")}`.normalize("NFKC").toLocaleLowerCase("und").includes(queryText));
    }).filter((value) => !query.defaults_only || [...snapshot.defaults.values()].some((binding) => visible(binding.scope) && binding.target && sameResourceIdentity(binding.target, value.metadata.ref))).sort((a, b) => resourceIdentityKey(a.metadata.ref).localeCompare(resourceIdentityKey(b.metadata.ref), "en"));
    if (query.knowledge_subtype || query.knowledge_collection) {
      const matching: ResourceHeader[] = [];
      for (const value of values) {
        if (value.metadata.ref.kind !== "knowledge") continue;
        const body = await this.#knowledgeSummary(context, value.metadata.ref);
        if (query.knowledge_subtype && body.subtype !== query.knowledge_subtype) continue;
        if (query.knowledge_collection && (body.subtype !== "document" || !sameResourceIdentity(body.collection, query.knowledge_collection))) continue;
        matching.push(value);
      }
      values = matching;
    }
    const offset = cursor?.offset ?? 0;
    if (cursor && offset >= values.length) throw new ResourceStoreFailure("cursor_invalid", "Catalog cursor is outside its snapshot");
    const items: ResourceDescriptor[] = [];
    for (const value of values.slice(offset, offset + query.limit)) {
      const defaults = [...snapshot.defaults.values()].filter((binding) => visible(binding.scope) && binding.target && sameResourceIdentity(binding.target, value.metadata.ref));
      const item = resourceSnapshotInput(this.#options.describe(structuredClone({ ...value, defaults }), structuredClone(context), { system_protected: system.keys.has(resourceIdentityKey(value.metadata.ref)) }), resourceDescriptorSchema);
      const { system_protected: _protected, allowed_operations: _allowed, restrictions: _restrictions, ...described } = item;
      const authoritative = { ...value.metadata, state_revision: value.state.state_revision, status: value.state.status, default_bindings: defaults };
      if (item.system_protected !== system.keys.has(resourceIdentityKey(value.metadata.ref)) || canonicalAgentJson(described) !== canonicalAgentJson(authoritative)) throw new ResourceStoreFailure("validation_failed", "Descriptor changed authoritative resource metadata, state or defaults");
      const proposed = this.#catalogPage(query.scope, queryDigest, system.digest, snapshot.revision, offset, values.length, [...items, item]);
      if (!resourceCatalogPageSchema.safeParse(proposed).success) {
        if (!items.length) throw new ResourceStoreFailure("validation_failed", "Resource descriptor exceeds the catalog page budget");
        break;
      }
      items.push(item);
    }
    return resourceCatalogPageSchema.parse(this.#catalogPage(query.scope, queryDigest, system.digest, snapshot.revision, offset, values.length, items));
  }
  #knowledgeSummary(context: ResourceAccessContext, ref: ResourceRevisionRef): Promise<KnowledgeCatalogSummary> {
    const key = contentKey(ref), cached = this.#knowledge.get(key);
    if (cached) {
      this.#knowledge.delete(key);
      this.#knowledge.set(key, cached);
      return cached;
    }
    const read = this.#options.readKnowledge;
    if (!read) throw new ResourceStoreFailure("unsupported_capability", "Knowledge catalog queries require an exact owner reader");
    // Keep only immutable classification, never source text or mutable availability.
    // The bound also limits entries retained across historical source revisions.
    const pending = read(structuredClone(context), structuredClone(ref)).then(body => body.subtype === "document" ? { subtype: "document" as const, collection: resourceRevisionRefSchema.parse(body.collection) } : { subtype: "collection" as const }).catch(failure => {
      if (this.#knowledge.get(key) === pending) this.#knowledge.delete(key);
      throw failure;
    });
    this.#knowledge.set(key, pending);
    if (this.#knowledge.size > 512) this.#knowledge.delete(this.#knowledge.keys().next().value!);
    return pending;
  }
  changes(rawContext: ResourceAccessContext, rawRequest: { readonly scope: ResourceScope; readonly after_revision: number; readonly limit: number; readonly cursor?: ResourceChangesCursor | undefined }) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext); const request = resourceSnapshotInput(rawRequest, changesRequest); requireResourceScope(context, request.scope);
      const snapshot = await this.#commits.readSnapshot(); const cursor = request.cursor;
      const system = await this.#systemInventory(snapshot);
      if (request.after_revision > snapshot.revision || (cursor && (!sameResourceScope(cursor.scope, request.scope) || cursor.after_revision !== request.after_revision || cursor.catalog_revision !== snapshot.revision || cursor.system_inventory_digest !== system.digest))) throw new ResourceStoreFailure("cursor_invalid", "Change cursor does not match the catalog snapshot");
      const items: Array<{ catalog_revision: number; operation_id: string; action: ResourceCommitReceipt["action"]; resource_ref?: ResourceRevisionRef; default_bindings: ResourceDefaultBinding[]; committed_at: string }> = [];
      let through = snapshot.revision;
      for (const commit of snapshot.commits) {
        if (commit.catalog_revision <= request.after_revision) continue;
        const visible = (scope: ResourceScope) => (scope.kind === "global" || sameResourceScope(scope, request.scope)) && resourceScopeAllowed(context, scope);
        const ref = commit.receipt.resource_ref;
        const bindings = commit.default_bindings.filter((value) => visible(value.scope));
        if ((ref && visible(ref.scope)) || (!ref && bindings.length > 0)) {
          const item = { catalog_revision: commit.catalog_revision, operation_id: commit.receipt.operation_id, action: commit.receipt.action, ...(ref ? { resource_ref: ref } : {}), default_bindings: bindings, committed_at: commit.receipt.committed_at };
          const nextItems = [...items, item];
          if (!resourceChangesPageSchema.safeParse(this.#changePage(request.scope, system.digest, request.after_revision, commit.catalog_revision, snapshot.revision, nextItems)).success) {
            if (!items.length) throw new ResourceStoreFailure("validation_failed", "Change entry exceeds the page byte budget");
            through = commit.catalog_revision - 1;
            break;
          }
          items.push(item);
        }
        if (items.length === request.limit) {
          through = commit.catalog_revision;
          break;
        }
      }
      return resourceChangesPageSchema.parse(this.#changePage(request.scope, system.digest, request.after_revision, through, snapshot.revision, items));
    });
  }
  getDefault(rawContext: ResourceAccessContext, rawSlot: ResourceDefaultSlot) {
    return resourceResult(async () => { const context = resourceAccess(rawContext); const slot = resourceSnapshotInput(rawSlot, resourceDefaultSlotSchema); requireResourceScope(context, slot.scope); return (await this.#commits.readSnapshot()).defaults.get(resourceDefaultKey(slot)); });
  }
  async #systemInventory(snapshot: ResourceSnapshot) {
    const schema = z.object({ metadata: referencedContentSchema.shape.metadata, state: resourceStateSchema }).strict();
    const headers = (await this.#options.system?.() ?? []).map(value => resourceSnapshotInput(value, schema));
    const keys = new Set<string>(), protectedIds = new Set<string>();
    for (const header of headers) {
      const ref = header.metadata.ref, key = resourceIdentityKey(ref);
      if (ref.scope.kind !== "global" || header.metadata.origin !== "system" || !sameResourceRevision(ref, header.state.ref) || keys.has(key)) throw new ResourceStoreFailure("validation_failed", "System inventory has duplicate or inconsistent headers");
      keys.add(key); protectedIds.add(`${ref.kind}:${ref.id}`);
    }
    if ([...snapshot.current.values()].some(value => protectedIds.has(`${value.metadata.ref.kind}:${value.metadata.ref.id}`))) throw new ResourceStoreFailure("protected_resource", "Custom resource shadows a protected system identity");
    headers.sort((a, b) => resourceIdentityKey(a.metadata.ref).localeCompare(resourceIdentityKey(b.metadata.ref), "en"));
    return { headers, keys, digest: resourceHash(headers) };
  }
  #catalogPage(scope: ResourceScope, query_digest: string, system_inventory_digest: string, catalog_revision: number, offset: number, total_count: number, items: ResourceDescriptor[]) {
    const end = offset + items.length;
    return { schema_version: 1, scope, query_digest, system_inventory_digest, catalog_revision, offset, total_count, items, ...(end < total_count ? { next_cursor: resourceCatalogCursorSchema.parse({ schema_version: 1, scope, query_digest, system_inventory_digest, catalog_revision, offset: end }) } : {}) };
  }
  #changePage(scope: ResourceScope, system_inventory_digest: string, after_revision: number, through_revision: number, catalog_revision: number, items: unknown[]) {
    return { schema_version: 1, scope, system_inventory_digest, after_revision, through_revision, catalog_revision, items, ...(through_revision < catalog_revision ? { next_cursor: { schema_version: 1, scope, system_inventory_digest, after_revision: through_revision, catalog_revision } } : {}) };
  }
}
