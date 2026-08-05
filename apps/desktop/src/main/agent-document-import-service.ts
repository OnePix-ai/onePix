import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute, normalize } from "node:path";
import { types } from "node:util";

import {
  AgentDocumentIngestionError,
  MAX_AGENT_DOCUMENT_BYTES,
  ingestAgentDocument,
  snapshotDocumentScopeInput,
  type AgentDocumentImportInput,
  type DocumentStore,
  type IngestedAgentDocumentV1,
} from "@onepix/retrieval";

type MemoryScopeV1 = AgentDocumentImportInput["scope"];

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

export interface AgentDocumentImportRequest {
  readonly scope: MemoryScopeV1;
}

interface AgentDocumentImportServiceDependencies {
  readonly documents: DocumentStore;
  readonly nextDocumentId: () => string;
  readonly reader: AgentDocumentGrantReader;
}

export class AgentDocumentImportService {
  readonly #dependencies: AgentDocumentImportServiceDependencies;

  constructor(dependencies: AgentDocumentImportServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async importSelectedDocument(
    request: AgentDocumentImportRequest,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<IngestedAgentDocumentV1 | undefined> {
    const parsed = parseRequest(request);
    const grant = await this.#dependencies.reader.select(signal);
    if (grant === undefined) return undefined;
    return this.importGrant(grant, parsed, signal);
  }

  async importGrant(
    grant: AgentDocumentFileGrant,
    request: AgentDocumentImportRequest,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<IngestedAgentDocumentV1> {
    const parsed = parseRequest(request);
    let source: GrantedDocumentBytes;
    try {
      source = await this.#dependencies.reader.read(grant, signal);
    } finally {
      await this.#dependencies.reader.revoke(grant);
    }
    throwIfAborted(signal);
    const ingested = ingestAgentDocument({
      ...source,
      document_id: this.#dependencies.nextDocumentId(),
      scope: parsed.scope,
    });
    const stored: string[] = [];
    try {
      for (const chunk of ingested.chunks) {
        throwIfAborted(signal);
        if (await this.#dependencies.documents.get(chunk.chunk_id) !== undefined) {
          throw new AgentDocumentImportError("document_id_conflict");
        }
      }
      for (const chunk of ingested.chunks) {
        throwIfAborted(signal);
        stored.push(chunk.chunk_id);
        await this.#dependencies.documents.put({
          content: chunk.content,
          content_sha256: chunk.content_sha256,
          display_label: chunk.label,
          document_id: ingested.document_id,
          id: chunk.chunk_id,
          schema_version: 1,
          scope: ingested.scope,
          source_sha256: ingested.source_sha256,
        });
      }
      return ingested;
    } catch (error) {
      await Promise.allSettled(stored.map((id) => this.#dependencies.documents.delete(id)));
      if (signal.aborted) throw abortReason(signal);
      if (error instanceof AgentDocumentImportError && error.code === "document_id_conflict") {
        throw error;
      }
      throw new AgentDocumentImportError("document_import_failed");
    }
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

function parseRequest(value: unknown): AgentDocumentImportRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentDocumentImportError("invalid_import_request");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors);
  const scopeDescriptor = descriptors.scope;
  if (
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    keys.length !== 1 ||
    keys[0] !== "scope" ||
    scopeDescriptor === undefined ||
    !("value" in scopeDescriptor) ||
    !scopeDescriptor.enumerable
  ) {
    throw new AgentDocumentImportError("invalid_import_request");
  }
  try {
    return Object.freeze({ scope: snapshotDocumentScopeInput(scopeDescriptor.value) });
  } catch {
    throw new AgentDocumentImportError("invalid_import_request");
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortReason(signal);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}
