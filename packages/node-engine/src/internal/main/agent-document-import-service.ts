import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute, normalize } from "node:path";
import { types } from "node:util";
import { planningAttachmentImportFailureCodeSchema } from "@onepix/agent-contracts";
import { ProjectFileServiceError } from "./project-file-service.js";

import {
  AgentDocumentIngestionError,
  MAX_AGENT_DOCUMENT_BYTES,
  ingestAgentDocument,
  type DocumentStore,
  type IngestedAgentDocumentV1,
} from "@onepix/retrieval";



import {z} from "zod";
import {snapshotPlanningAttachmentHostInput, planningOriginalHostRequestSchema, planningAttachmentOwnerReferenceSchema,planningAttachmentSelectionSchema,planningAttachmentImportInputSchema,type PlanningAttachmentImportInputV1, type PlanningAttachmentOwnerReferenceV1, type PlanningAttachmentOwnerV1, type PlanningAttachmentReceiptV1} from "@onepix/agent-contracts";
import {taskWorkspaceSelectionSchema,agentPlanningSubmittedRequestSchema,taskSessionGenerateRequestSchema} from "@onepix/contracts";
import {taskSessionIdSchema,sha256Schema,type ResourceScope, sameResourceScope} from "@onepix/domain";
import type {FilePlanningAttachmentStore} from "@onepix/persistence";

const draftRequestSchema=z.object({workspace:taskWorkspaceSelectionSchema,task_session_id:taskSessionIdSchema.optional(),owner:planningAttachmentOwnerReferenceSchema.optional()}).strict();
const importRequestSchema=z.object({owner:planningAttachmentOwnerReferenceSchema,operation_id:z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u)}).strict();
export type PlanningDraftRequest=z.infer<typeof draftRequestSchema>;
export type ImportedPlanningDocument=IngestedAgentDocumentV1 & {readonly receipt:PlanningAttachmentReceiptV1};
const DEFAULT_GRANT_TTL_MS = 30_000;
const grantIdPattern = /^agent_grant_[a-f0-9]{32}$/u;

export class AgentDocumentImportError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "AgentDocumentImportError";
  }
}

export interface AgentDocumentFileGrant {
  readonly grant_id: string;
}

interface OpenDialogResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

interface GrantReaderDependencies {
  readonly dialog: {
    showOpenDialog(options: {
      readonly filters: readonly [{
        readonly extensions: readonly ["txt", "md", "srt", "vtt"];
        readonly name: "Text and subtitles";
      }];
      readonly properties: readonly ["openFile"];
    }): Promise<OpenDialogResult>;
  };
  readonly nextGrantId: () => string;
  readonly now: () => number;
  readonly ttlMs?: number;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly nlink: number;
}

interface GrantState {
  readonly displayName: string;
  readonly expiresAt: number;
  readonly handle: FileHandle;
  readonly identity: FileIdentity;
  readonly path: string;
}

interface GrantedDocumentBytes {
  readonly bytes: Uint8Array;
  readonly display_name: string;
}

export class AgentDocumentGrantReader {
  readonly #dependencies: GrantReaderDependencies;
  readonly #grants = new WeakMap<AgentDocumentFileGrant, GrantState>();
  readonly #grantIds = new Set<string>();

  constructor(dependencies: GrantReaderDependencies) {
    if (
      !Number.isSafeInteger(dependencies.ttlMs ?? DEFAULT_GRANT_TTL_MS) ||
      (dependencies.ttlMs ?? DEFAULT_GRANT_TTL_MS) < 1 ||
      (dependencies.ttlMs ?? DEFAULT_GRANT_TTL_MS) > 300_000
    ) {
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    this.#dependencies = dependencies;
  }

  async select(
    signal: AbortSignal = new AbortController().signal,
  ): Promise<AgentDocumentFileGrant | undefined> {
    throwIfAborted(signal);
    let result: OpenDialogResult;
    try {
      result = await this.#dependencies.dialog.showOpenDialog({
        filters: [{
          extensions: ["txt", "md", "srt", "vtt"],
          name: "Text and subtitles",
        }],
        properties: ["openFile"],
      });
    } catch {
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    throwIfAborted(signal);
    if (result.canceled) {
      if (result.filePaths.length !== 0) {
        throw new AgentDocumentImportError("invalid_resource_grant");
      }
      return undefined;
    }
    if (result.filePaths.length !== 1) {
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    const state = await openGrantState(
      result.filePaths[0]!,
      this.#dependencies.now() + (this.#dependencies.ttlMs ?? DEFAULT_GRANT_TTL_MS),
    );
    try {
      const grantId = this.#dependencies.nextGrantId();
      if (!grantIdPattern.test(grantId) || this.#grantIds.has(grantId)) {
        throw new AgentDocumentImportError("invalid_resource_grant");
      }
      const grant = Object.freeze({ grant_id: grantId });
      this.#grants.set(grant, state);
      this.#grantIds.add(grantId);
      return grant;
    } catch (error) {
      await state.handle.close().catch(() => undefined);
      throw error instanceof AgentDocumentImportError
        ? error
        : new AgentDocumentImportError("invalid_resource_grant");
    }
  }

  async read(
    grant: AgentDocumentFileGrant,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<GrantedDocumentBytes> {
    if (
      grant === null ||
      typeof grant !== "object" ||
      types.isProxy(grant)
    ) {
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    const state = this.#grants.get(grant);
    if (state === undefined) {
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    this.#grants.delete(grant);
    this.#grantIds.delete(grant.grant_id);
    try {
      throwIfAborted(signal);
      if (this.#dependencies.now() >= state.expiresAt) {
        throw new AgentDocumentImportError("invalid_resource_grant");
      }
      await assertGrantIdentity(state);
      const opened = await state.handle.stat();
      if (opened.size > MAX_AGENT_DOCUMENT_BYTES) {
        throw new AgentDocumentIngestionError("document_too_large");
      }
      const bytes = await state.handle.readFile();
      throwIfAborted(signal);
      if (bytes.byteLength > MAX_AGENT_DOCUMENT_BYTES) {
        throw new AgentDocumentIngestionError("document_too_large");
      }
      await assertGrantIdentity(state);
      return Object.freeze({
        bytes: new Uint8Array(bytes),
        display_name: state.displayName,
      });
    } catch (error) {
      if (signal.aborted) throw abortReason(signal);
      if (error instanceof AgentDocumentIngestionError) throw error;
      throw new AgentDocumentImportError("invalid_resource_grant");
    } finally {
      await state.handle.close().catch(() => undefined);
    }
  }

  async revoke(grant: AgentDocumentFileGrant): Promise<void> {
    const state = this.#grants.get(grant);
    if (state === undefined) return;
    this.#grants.delete(grant);
    this.#grantIds.delete(grant.grant_id);
    await state.handle.close().catch(() => undefined);
  }
}

export type AgentDocumentImportRequest=z.infer<typeof importRequestSchema>;
export interface BoundPlanningProjectSource {
 readonly proof:string;
 readonly node_id:string;
 readonly scope:ResourceScope;
 read():Promise<GrantedDocumentBytes & {readonly scope:string}>;
}
export interface LazyPlanningProjectSource {
 readonly node_id:string;
 readonly scope:ResourceScope;
 bind():Promise<BoundPlanningProjectSource>;
}
interface AgentDocumentImportServiceDependencies {
  readonly documents: DocumentStore;
  readonly attachments: FilePlanningAttachmentStore;
  readonly nextDocumentId: () => string;
  readonly nextOwner: () => PlanningAttachmentOwnerReferenceV1;
  readonly now: () => string;
  /** Main resolves real project/task state for both fresh drafts and retained owner identity. */
  readonly resolveWorkspace: (request: PlanningDraftRequest | PlanningAttachmentOwnerV1,signal:AbortSignal) => Promise<Pick<PlanningAttachmentOwnerV1,"scope"|"workspace_digest"|"task_session_id">>;
  readonly reader: AgentDocumentGrantReader;
}

export class AgentDocumentImportService {
  readonly #dependencies: AgentDocumentImportServiceDependencies;
  constructor(dependencies: AgentDocumentImportServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async beginDraft(request: unknown, signal: AbortSignal = new AbortController().signal): Promise<PlanningAttachmentOwnerReferenceV1> {
    const parsed = parseSafe(request, draftRequestSchema),
      resolved = await this.#dependencies.resolveWorkspace(parsed, signal);
    throwIfAborted(signal);
    if (parsed.owner) {
      const owner = await this.#owner(parsed.owner, signal);
      if (!sameResourceScope(owner.scope, resolved.scope) || owner.workspace_digest !== resolved.workspace_digest || owner.task_session_id !== resolved.task_session_id) throw new AgentDocumentImportError("planning_attachment_owner_denied");
      return parsed.owner;
    }
    const owner = await this.#dependencies.attachments.getOrCreateDraft(resolved, ownerId => ({
      ...planningAttachmentOwnerReferenceSchema.parse(this.#dependencies.nextOwner()),
      owner_id: ownerId,
      ...resolved,
      schema_version: 1,
      created_at: this.#dependencies.now()
    }));
    await this.#owner(owner, signal);
    return {
      owner_id: owner.owner_id,
      owner_token: owner.owner_token
    };
  }

  async recoverPlanningControls(request: unknown, signal: AbortSignal = new AbortController().signal) {
    const owner = await this.beginDraft(request, signal);
    const controls = await this.#dependencies.attachments.recoverControls(owner, this.#dependencies.documents);
    const imports = [];
    for (const item of controls.imports) {
      if (item.status !== "committed") {
        imports.push(item);
        continue;
      }
      const receipt = await this.#dependencies.attachments.verifyImport(owner, item.operation_id, this.#dependencies.documents);
      imports.push({
        ...item,
        document: {
          document_id: receipt.document_id,
          display_label: receipt.display_label,
          source_sha256: receipt.source_sha256,
          scope: receipt.scope === "user:global" ? {
            kind: "user" as const,
            id: "global"
          } : {
            kind: "project" as const,
            id: receipt.scope.slice("project:".length)
          },
          attachment: {
            owner,
            operation_id: receipt.operation_id,
            receipt_digest: receipt.receipt_digest
          }
        }
      });
    }
    await this.#owner(owner, signal);
    return {
      owner,
      ...controls,
      imports
    };
  }

  async admitPlanningRequest(request: unknown, signal: AbortSignal = new AbortController().signal) {
    const schema = z.object({
      owner: planningAttachmentOwnerReferenceSchema,
      plan_operation_id: planningAttachmentSelectionSchema.shape.plan_operation_id,
      receipts: planningAttachmentSelectionSchema.shape.receipts,
      original_request: agentPlanningSubmittedRequestSchema
    }).strict();
    const parsed = schema.parse(snapshotPlanningAttachmentHostInput(request, "plan"));
    await this.beginDraft({
      workspace: parsed.original_request.workspace,
      ...(parsed.original_request.task_session_id ? {
        task_session_id: parsed.original_request.task_session_id
      } : {}),
      owner: parsed.owner
    }, signal);
    await this.#owner(parsed.owner, signal);
    const hostRequest = planningOriginalHostRequestSchema.parse({
      ...parsed.original_request,
      kind: "agent_plan",
      schema_version: 1,
      plan_operation_id: parsed.plan_operation_id
    });
    const selection = await this.#dependencies.attachments.admitSelection(parsed.owner, parsed.plan_operation_id, hostRequest, parsed.receipts, this.#dependencies.documents);
    await this.#owner(parsed.owner, signal);
    await this.#dependencies.attachments.verifySelection(selection, this.#dependencies.documents);
    return selection;
  }

  async admitTaskGenerateRequest(request: unknown, signal: AbortSignal) {
    const parsed = z.object({
      workspace: taskWorkspaceSelectionSchema,
      generate: taskSessionGenerateRequestSchema
    }).strict().parse(snapshotPlanningAttachmentHostInput(request, "plan"));
    const owner = await this.beginDraft({
      workspace: parsed.workspace,
      task_session_id: parsed.generate.task_session_id
    }, signal);
    const original = await this.#dependencies.attachments.getSelection(owner.owner_id, parsed.generate.idempotency_key);
    const hostRequest = planningOriginalHostRequestSchema.parse({
      kind: "task_session_generate",
      schema_version: 1,
      workspace: original?.host_request.workspace ?? parsed.workspace,
      generate: parsed.generate
    });
    const selection = await this.#dependencies.attachments.admitSelection(owner, parsed.generate.idempotency_key, hostRequest, [], this.#dependencies.documents);
    await this.#owner(owner, signal);
    await this.#dependencies.attachments.verifySelection(selection, this.#dependencies.documents);
    await this.#owner(owner, signal);
    return selection;
  }

  async #owner(ref: PlanningAttachmentOwnerReferenceV1, signal: AbortSignal) {
    const owner = await this.#dependencies.attachments.getOwner(ref.owner_id);
    if (!owner || owner.owner_token !== ref.owner_token) throw new AgentDocumentImportError("planning_attachment_owner_denied");
    const resolved = await this.#dependencies.resolveWorkspace(owner, signal);
    if (!sameResourceScope(owner.scope, resolved.scope) || owner.workspace_digest !== resolved.workspace_digest || owner.task_session_id !== resolved.task_session_id) throw new AgentDocumentImportError("planning_attachment_owner_denied");
    throwIfAborted(signal);
    return owner;
  }

  async #reserve(request: AgentDocumentImportRequest, signal: AbortSignal, input?: PlanningAttachmentImportInputV1) {
    const owner = await this.#owner(request.owner, signal);
    if (await this.#dependencies.attachments.reserveImport(request.owner, request.operation_id, input)) return {
      owner
    };
    const original = await this.#dependencies.attachments.lookupImport(request.owner, request.operation_id);
    if (original?.status === "failed") {
      await this.#owner(request.owner, signal);
      throw new AgentDocumentImportError(original.failure!.code);
    }
    if (original?.status === "cancelled") return {
      owner,
      cancelled: true
    };
    if (original?.status !== "committed") throw new AgentDocumentImportError("planning_attachment_import_unknown");
    const admitted = await this.#dependencies.attachments.verifyImport(request.owner, request.operation_id, this.#dependencies.documents);
    const chunks = [];
    for (const proof of admitted.chunks) {
      const chunk = await this.#dependencies.documents.get(proof.chunk_id);
      if (!chunk || chunk.document_id !== admitted.document_id || chunk.source_sha256 !== admitted.source_sha256 || chunk.display_label !== proof.display_label || chunk.scope !== admitted.scope || chunk.content_sha256 !== proof.content_digest || Buffer.byteLength(chunk.content) !== proof.byte_length || (await import("@onepix/retrieval").then(module => module.sha256Utf8(chunk.content))) !== proof.content_digest) throw new AgentDocumentImportError("planning_attachment_source_changed");
      chunks.push({
        schema_version: 1 as const,
        chunk_id: chunk.id,
        content: chunk.content,
        content_sha256: chunk.content_sha256,
        label: proof.display_label
      });
    }
    await this.#dependencies.attachments.verifyImport(request.owner, request.operation_id, this.#dependencies.documents);
    await this.#owner(request.owner, signal);
    return {
      owner,
      original: {
        schema_version: 1 as const,
        document_id: admitted.document_id,
        display_label: admitted.display_label,
        source_sha256: admitted.source_sha256,
        scope: admitted.scope as IngestedAgentDocumentV1["scope"],
        chunks,
        receipt: admitted
      }
    };
  }

  async importSelectedDocument(request: AgentDocumentImportRequest, signal: AbortSignal = new AbortController().signal): Promise<ImportedPlanningDocument | undefined> {
    const parsed = parseSafe(request, importRequestSchema),
      state = await this.#reserve(parsed, signal);
    if (state.original) return state.original;
    if (state.cancelled) return undefined;
    return this.#beforePublication(parsed, signal, async markAttempt => {
      const grant = await this.#dependencies.reader.select(signal);
      if (!grant) {
        markAttempt();
        await this.#dependencies.attachments.cancelImport(parsed.owner, parsed.operation_id);
        return undefined;
      }
      return this.#ingestGrant(grant, parsed, state.owner, signal, markAttempt);
    });
  }

  async importProjectDocument(request: AgentDocumentImportRequest, source: BoundPlanningProjectSource | LazyPlanningProjectSource, signal: AbortSignal = new AbortController().signal): Promise<ImportedPlanningDocument> {
    const parsed = parseSafe(request, importRequestSchema),
      owner = await this.#owner(parsed.owner, signal);
    if (source.scope.kind !== "global" && !sameResourceScope(source.scope, owner.scope)) throw new AgentDocumentImportError("planning_attachment_owner_denied");
    const requestDigest = createHash("sha256").update(canonicalCreationValue({
      owner_id: owner.owner_id,
      workspace_digest: owner.workspace_digest,
      scope: owner.scope,
      ...(owner.task_session_id ? {
        task_session_id: owner.task_session_id
      } : {}),
      source_node: source.node_id,
      source_scope: source.scope,
      action: "project_file"
    })).digest("hex");
    const previous = await this.#dependencies.attachments.lookupImport(parsed.owner, parsed.operation_id);
    let bound: BoundPlanningProjectSource | undefined;
    let input: PlanningAttachmentImportInputV1;
    if (previous) {
      input = previous.input;
      if (input.kind !== "project_file" || input.request_digest !== requestDigest || input.source_node !== source.node_id || canonicalCreationValue(input.source_scope) !== canonicalCreationValue(source.scope)) throw new AgentDocumentImportError("planning_attachment_import_conflict");
    } else {
      const controls = await this.#dependencies.attachments.recoverControls(parsed.owner, this.#dependencies.documents);
      if (controls.imports.some(original => original.status === "pending" || original.status === "unknown")) {
        throw new AgentDocumentImportError("planning_attachment_import_unknown");
      }
      await this.#owner(parsed.owner, signal);
      bound = "bind" in source ? await source.bind() : source;
      if (bound.node_id !== source.node_id || !sameResourceScope(bound.scope, source.scope)) throw new AgentDocumentImportError("planning_attachment_import_conflict");
      input = planningAttachmentImportInputSchema.parse({
        kind: "project_file",
        request_digest: requestDigest,
        source_node: source.node_id,
        source_scope: source.scope,
        source_proof: sha256Schema.parse(bound.proof)
      });
    }
    const state = await this.#reserve(parsed, signal, input);
    if (state.original) return state.original;
    if (state.cancelled || !bound) throw new AgentDocumentImportError("planning_attachment_import_unknown");
    return this.#beforePublication(parsed, signal, async markAttempt => {
      const bytes = await bound.read();
      if (bytes.scope !== (bound.scope.kind === "global" ? "user:global" : `project:${bound.scope.project_id}`)) throw new AgentDocumentImportError("planning_attachment_import_conflict");
      await this.#owner(parsed.owner, signal);
      return this.#ingestSource(bytes, parsed, state.owner, signal, markAttempt);
    });
  }

  async importGrant(grant: AgentDocumentFileGrant, request: AgentDocumentImportRequest, signal: AbortSignal = new AbortController().signal): Promise<ImportedPlanningDocument> {
    const parsed = parseSafe(request, importRequestSchema),
      state = await this.#reserve(parsed, signal);
    if (state.original || state.cancelled) {
      await this.#dependencies.reader.revoke(grant);
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    return this.#beforePublication(parsed, signal,
      markAttempt => this.#ingestGrant(grant, parsed, state.owner, signal, markAttempt));
  }

  async #beforePublication<T>(request: AgentDocumentImportRequest, signal: AbortSignal,
    operation: (markAttempt: () => void) => Promise<T>): Promise<T> {
    let publicationAttempted = false;
    try {
      return await operation(() => { publicationAttempted = true; });
    } catch (error) {
      const code = error instanceof AgentDocumentIngestionError || error instanceof AgentDocumentImportError
        ? error.code
        : error instanceof ProjectFileServiceError ? "project_file_unavailable" : undefined;
      const known = planningAttachmentImportFailureCodeSchema.safeParse(code);
      if (!publicationAttempted && !signal.aborted && known.success) {
        await this.#owner(request.owner, signal);
        await this.#dependencies.attachments.refuseImport(request.owner, request.operation_id, {
          schema_version: 1, code: known.data,
        });
        await this.#owner(request.owner, signal);
      }
      throw error;
    }
  }

  async #ingestGrant(
    grant: AgentDocumentFileGrant,
    request: AgentDocumentImportRequest,
    owner: PlanningAttachmentOwnerV1,
    signal: AbortSignal,
    markAttempt: () => void,
  ): Promise<ImportedPlanningDocument> {
    let source: GrantedDocumentBytes;
    try {
      source = await this.#dependencies.reader.read(grant, signal);
    } finally {
      await this.#dependencies.reader.revoke(grant);
    }
    return this.#ingestSource(source, request, owner, signal, markAttempt);
  }

  async #ingestSource(
    source: GrantedDocumentBytes,
    request: AgentDocumentImportRequest,
    owner: PlanningAttachmentOwnerV1,
    signal: AbortSignal,
    markAttempt: () => void,
  ): Promise<ImportedPlanningDocument> {
    throwIfAborted(signal);
    const ingested = ingestAgentDocument({
      ...source,
      document_id: this.#dependencies.nextDocumentId(),
      scope: owner.scope.kind === "global" ? "user:global" : `project:${owner.scope.project_id}`
    });
    for (const chunk of ingested.chunks) {
      throwIfAborted(signal);
      if ((await this.#dependencies.documents.get(chunk.chunk_id)) !== undefined) throw new AgentDocumentImportError("document_id_conflict");
    }
    // Even an unknown fence publication is an original attempt, never proof of an unstarted import.
    markAttempt();
    await this.#dependencies.attachments.beginImportPublication(request.owner, request.operation_id);
    // Failed/unknown publication is retained unbound under its original operation. Never rollback bytes on a broad catch.
    for (const chunk of ingested.chunks) {
      throwIfAborted(signal);
      await this.#dependencies.documents.put({
        content: chunk.content,
        content_sha256: chunk.content_sha256,
        display_label: chunk.label,
        document_id: ingested.document_id,
        id: chunk.chunk_id,
        schema_version: 1,
        scope: ingested.scope,
        source_sha256: ingested.source_sha256
      });
    }
    await this.#owner(request.owner, signal);
    const receipt = await this.#dependencies.attachments.commitImport(request.owner, request.operation_id, {
      document_id: ingested.document_id,
      display_label: ingested.display_label,
      scope: ingested.scope,
      source_sha256: ingested.source_sha256,
      chunks: ingested.chunks.map(chunk => ({
        chunk_id: chunk.chunk_id,
        content_digest: chunk.content_sha256,
        byte_length: Buffer.byteLength(chunk.content),
        display_label: chunk.label
      }))
    }, this.#dependencies.documents);
    await this.#owner(request.owner, signal);
    await this.#dependencies.attachments.verifyImport(request.owner, request.operation_id, this.#dependencies.documents);
    await this.#owner(request.owner, signal);
    return {
      ...ingested,
      receipt
    };
  }
}

async function openGrantState(path: string, expiresAt: number): Promise<GrantState> {
  if (
    typeof path !== "string" ||
    path.includes("\u0000") ||
    !isAbsolute(path) ||
    normalize(path) !== path ||
    !Number.isSafeInteger(expiresAt)
  ) {
    throw new AgentDocumentImportError("invalid_resource_grant");
  }
  let handle: FileHandle | undefined;
  try {
    const before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
      throw new AgentDocumentImportError("invalid_resource_grant");
    }
    handle = await open(
      path,
      constants.O_RDONLY |
        (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
    );
    const state: GrantState = {
      displayName: basename(path),
      expiresAt,
      handle,
      identity: { dev: before.dev, ino: before.ino, nlink: before.nlink },
      path,
    };
    await assertGrantIdentity(state);
    return state;
  } catch {
    await handle?.close().catch(() => undefined);
    throw new AgentDocumentImportError("invalid_resource_grant");
  }
}

async function assertGrantIdentity(state: GrantState): Promise<void> {
  const [opened, current] = await Promise.all([
    state.handle.stat(),
    lstat(state.path),
  ]);
  if (
    !opened.isFile() ||
    !current.isFile() ||
    current.isSymbolicLink() ||
    opened.nlink !== 1 ||
    current.nlink !== 1 ||
    opened.dev !== state.identity.dev ||
    opened.ino !== state.identity.ino ||
    current.dev !== state.identity.dev ||
    current.ino !== state.identity.ino
  ) {
    throw new AgentDocumentImportError("invalid_resource_grant");
  }
}

function parseSafe<T>(value:unknown,schema:z.ZodType<T>):T{
 const snapshot=snapshotPlanningAttachmentHostInput(value);
 const parsed=schema.safeParse(snapshot);if(!parsed.success)throw new AgentDocumentImportError("invalid_import_request");return parsed.data;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortReason(signal);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}
