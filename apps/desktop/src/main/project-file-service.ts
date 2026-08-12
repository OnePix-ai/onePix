import { createHash, randomBytes } from "node:crypto";
import { constants, type Dirent, type Stats } from "node:fs";
import {
  lstat,
  open,
  readdir,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative } from "node:path";

import {
  agentDocumentViewSchema,
  projectFilePageSchema,
  projectFilePreviewSchema,
  projectResourceValueSchema,
  workspaceFileScopeSchema,
  type AgentDocumentViewV1,
  type ProjectFileNodeV1,
  type ProjectFilePageV1,
  type ProjectFilePreviewV1,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { taskIdSchema, type ResourceRef } from "@onepix/domain";
import type {
  ProjectRepository,
  TaskResourceImportSource,
} from "@onepix/persistence";

import {
  ProjectPreviewProtocol,
  type ProjectFileIdentity,
  type ProjectPreviewMediaType,
} from "./project-preview-protocol.js";

const MAX_PAGE_SIZE = 200;
const MAX_INDEXED_NODES_PER_PROJECT = 5_000;
const MAX_TEXT_PREVIEW_BYTES = 65_536;
const PRIVATE_NAMES = new Set([".onepix", ".onepix.json"]);
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".yaml", ".yml"]);
const AGENT_EXTENSIONS = new Set([".md", ".srt", ".txt", ".vtt"]);
const NODE_ID = /^project_node_[a-z0-9]{26}$/u;
const CURSOR_ID = /^project_cursor_[a-z0-9]{26}$/u;
const MAX_AGENT_DOCUMENT_BYTES = 262_144;

type ErrorCode =
  | "PROJECT_FILE_INVALID_NODE"
  | "PROJECT_FILE_SCAN_LIMIT"
  | "PROJECT_FILE_UNAVAILABLE";

export class ProjectFileServiceError extends Error {
  constructor(readonly code: ErrorCode) {
    super("Project file operation failed");
    this.name = "ProjectFileServiceError";
  }
}

interface ResourceImportPort {
  import(
    taskId: string,
    source: TaskResourceImportSource,
    signal?: AbortSignal,
  ): Promise<ResourceRef>;
}

interface AgentDocumentIngestionPort {
  ingest(input: {
    readonly bytes: Uint8Array;
    readonly display_name: string;
    readonly scope: `project:${string}` | "user:global";
  }): Promise<AgentDocumentViewV1>;
}

interface ProjectFileServiceDependencies {
  readonly agentDocuments: AgentDocumentIngestionPort;
  readonly globalWorkspaceRoot: string;
  readonly nextCursorId?: () => string;
  readonly nextNodeId?: () => string;
  readonly previewProtocol: ProjectPreviewProtocol;
  readonly projects: ProjectRepository;
  readonly resources: ResourceImportPort;
  readonly shell: { openPath(path: string): Promise<string> };
}

export interface ProjectFileListRequest {
  readonly cursor: string | null;
  readonly parent_node_id: string | null;
  readonly scope: WorkspaceFileScopeV1;
}

export interface ProjectFileRequest {
  readonly node_id: string;
  readonly scope: WorkspaceFileScopeV1;
}

export interface ProjectFileReferenceRequest extends ProjectFileRequest {
  readonly task_id: string;
}

interface RootGrant {
  readonly canonical: string;
  readonly identity: DirectoryIdentity;
  readonly revision: number;
  readonly scope: WorkspaceFileScopeV1;
  readonly scopeKey: string;
}

interface DirectoryIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

interface NodeGrant {
  readonly identity: DirectoryIdentity | ProjectFileIdentity;
  readonly kind: "directory" | "file";
  readonly label: string;
  readonly mediaType?: string;
  readonly nodeId: string;
  readonly relativePath: string;
  readonly root: RootGrant;
  readonly size?: number;
}

interface CursorGrant {
  readonly cursorId: string;
  readonly lastSortKey: { readonly kind: ScannedEntry["kind"]; readonly label: string };
  readonly parentRelativePath: string | null;
  readonly root: RootGrant;
}

interface ScannedEntry {
  readonly identity: DirectoryIdentity | ProjectFileIdentity;
  readonly kind: "directory" | "file";
  readonly label: string;
  readonly mediaType?: string;
  readonly relativePath: string;
  readonly size?: number;
}

interface OpenedAuthorizedFile {
  readonly close: () => Promise<void>;
  readonly handle: FileHandle;
  readonly identity: ProjectFileIdentity;
  readonly path: string;
  readonly root: RootGrant;
}

export class ProjectFileService {
  readonly #agentDocuments: AgentDocumentIngestionPort;
  readonly #cursors = new Map<string, CursorGrant>();
  readonly #globalWorkspaceRoot: string;
  readonly #nextCursorId: () => string;
  readonly #nextNodeId: () => string;
  readonly #nodes = new Map<string, NodeGrant>();
  readonly #previewProtocol: ProjectPreviewProtocol;
  readonly #projects: ProjectRepository;
  readonly #resources: ResourceImportPort;
  readonly #scopeCounts = new Map<string, number>();
  readonly #scopeRevisions = new Map<string, string>();
  readonly #shell: { openPath(path: string): Promise<string> };
  readonly #usedCursorIds = new Set<string>();
  readonly #usedNodeIds = new Set<string>();

  constructor(dependencies: ProjectFileServiceDependencies) {
    this.#agentDocuments = dependencies.agentDocuments;
    this.#globalWorkspaceRoot = validateRootInput(dependencies.globalWorkspaceRoot);
    this.#nextCursorId = dependencies.nextCursorId ?? (() => opaqueId("project_cursor"));
    this.#nextNodeId = dependencies.nextNodeId ?? (() => opaqueId("project_node"));
    this.#previewProtocol = dependencies.previewProtocol;
    this.#projects = dependencies.projects;
    this.#resources = dependencies.resources;
    this.#shell = dependencies.shell;
  }

  async list(request: ProjectFileListRequest): Promise<ProjectFilePageV1> {
    try {
      const parsed = parseListRequest(request);
      const root = await this.#resolveRoot(parsed.scope);
      this.#synchronizeScope(root);
      if (parsed.cursor !== null) return await this.#continuePage(parsed, root);
      let parentRelativePath: string | null = null;
      if (parsed.parent_node_id !== null) {
        const parent = this.#resolveNode(parsed.scope, parsed.parent_node_id, root);
        if (parent.kind !== "directory") throw invalidNode();
        await this.#assertDirectory(parent, root);
        parentRelativePath = parent.relativePath;
      }
      const entries = await this.#scan(root, parentRelativePath);
      const finalRoot = await this.#resolveRoot(parsed.scope);
      if (!sameRoot(root, finalRoot)) throw unavailable();
      return this.#page(root, parentRelativePath, entries);
    } catch (error) {
      throw closed(error);
    }
  }

  async preview(request: ProjectFileRequest): Promise<ProjectFilePreviewV1> {
    try {
      const parsed = parseFileRequest(request);
      const root = await this.#resolveRoot(parsed.scope);
      this.#synchronizeScope(root);
      const node = this.#resolveNode(parsed.scope, parsed.node_id, root);
      if (node.kind !== "file") throw unavailable();
      const extension = extname(node.label).toLowerCase();
      const mediaType = previewMediaType(extension);
      if (TEXT_EXTENSIONS.has(extension)) {
        if (node.size === undefined || node.size > MAX_TEXT_PREVIEW_BYTES) {
          return projectFilePreviewSchema.parse({
            kind: "unsupported",
            label: node.label,
            node_id: node.nodeId,
            schema_version: 1,
          });
        }
        const opened = await this.#openNode(node, root, MAX_TEXT_PREVIEW_BYTES);
        try {
          const bytes = await readExact(opened.handle, opened.identity.size);
          await this.#assertOpenIdentity(opened, node);
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (containsUnsafeTextControl(text)) {
            return projectFilePreviewSchema.parse({
              kind: "unsupported",
              label: node.label,
              node_id: node.nodeId,
              schema_version: 1,
            });
          }
          return projectFilePreviewSchema.parse({
            kind: "text",
            label: node.label,
            node_id: node.nodeId,
            schema_version: 1,
            text,
          });
        } catch (error) {
          if (error instanceof ProjectFileServiceError) throw error;
          return projectFilePreviewSchema.parse({
            kind: "unsupported",
            label: node.label,
            node_id: node.nodeId,
            schema_version: 1,
          });
        } finally {
          await opened.close();
        }
      }
      if (mediaType === undefined || node.size === undefined || node.size <= 0) {
        return projectFilePreviewSchema.parse({
          kind: "unsupported",
          label: node.label,
          node_id: node.nodeId,
          schema_version: 1,
        });
      }
      const opened = await this.#openNode(node, root, maxPreviewBytes(mediaType));
      try {
        const digest = await hashFile(opened.handle, opened.identity.size);
        await this.#assertOpenIdentity(opened, node);
        return await this.#previewProtocol.grant({
          digest,
          identity: opened.identity,
          media_type: mediaType,
          node_id: node.nodeId,
          relative_path: node.relativePath,
          scope: root.scope,
          scope_revision: root.revision,
          size: opened.identity.size,
        });
      } finally {
        await opened.close();
      }
    } catch (error) {
      throw closed(error);
    }
  }

  async reference(request: ProjectFileReferenceRequest): Promise<{
    readonly display_name: string;
    readonly resource: ResourceRef;
  }> {
    try {
      const parsed = parseReferenceRequest(request);
      const root = await this.#resolveRoot(parsed.scope);
      this.#synchronizeScope(root);
      const node = this.#resolveNode(parsed.scope, parsed.node_id, root);
      if (node.kind !== "file") throw unavailable();
      const mediaType = resourceMediaType(extname(node.label).toLowerCase());
      if (mediaType === undefined) throw unavailable();
      const opened = await this.#openNode(node, root, Number.MAX_SAFE_INTEGER);
      try {
        const source: TaskResourceImportSource = {
          assertIdentity: () => this.#assertOpenIdentity(opened, node),
          displayName: node.label,
          handle: opened.handle,
          mediaType,
        };
        const resource = await this.#resources.import(parsed.task_id, source);
        await this.#assertOpenIdentity(opened, node);
        if (resource.task_id !== parsed.task_id) throw unavailable();
        return projectResourceValueSchema.parse({
          display_name: node.label,
          resource,
        });
      } finally {
        await opened.close();
      }
    } catch (error) {
      throw closed(error);
    }
  }

  async referenceForAgent(request: ProjectFileRequest): Promise<AgentDocumentViewV1> {
    try {
      const parsed = parseFileRequest(request);
      const root = await this.#resolveRoot(parsed.scope);
      this.#synchronizeScope(root);
      const node = this.#resolveNode(parsed.scope, parsed.node_id, root);
      if (
        node.kind !== "file" ||
        !AGENT_EXTENSIONS.has(extname(node.label).toLowerCase()) ||
        node.size === undefined ||
        node.size > MAX_AGENT_DOCUMENT_BYTES
      ) {
        throw unavailable();
      }
      const opened = await this.#openNode(node, root, MAX_AGENT_DOCUMENT_BYTES);
      try {
        const bytes = await readExact(opened.handle, opened.identity.size);
        await this.#assertOpenIdentity(opened, node);
        const expectedScope = parsed.scope.kind === "global"
          ? "user:global" as const
          : `project:${parsed.scope.project_id}` as const;
        const result = await this.#agentDocuments.ingest({
          bytes,
          display_name: node.label,
          scope: expectedScope,
        });
        await this.#assertOpenIdentity(opened, node);
        const view = agentDocumentViewSchema.parse(result);
        const scopeMatches = parsed.scope.kind === "global"
          ? view.scope.kind === "user" && view.scope.id === "global"
          : view.scope.kind === "project" && view.scope.id === parsed.scope.project_id;
        if (!scopeMatches) throw unavailable();
        return view;
      } finally {
        await opened.close();
      }
    } catch (error) {
      throw closed(error);
    }
  }

  async openFolder(scopeValue: WorkspaceFileScopeV1): Promise<void> {
    try {
      const scope = workspaceFileScopeSchema.parse(scopeValue);
      const root = await this.#resolveRoot(scope);
      this.#synchronizeScope(root);
      const result = await this.#shell.openPath(root.canonical);
      if (typeof result !== "string" || result.length !== 0) throw unavailable();
    } catch (error) {
      throw closed(error);
    }
  }

  invalidateScope(scopeValue: WorkspaceFileScopeV1): void {
    try {
      const scope = workspaceFileScopeSchema.parse(scopeValue);
      this.#dropScope(scopeKey(scope));
      this.#previewProtocol.invalidateScope(scope);
    } catch {
      throw invalidNode();
    }
  }

  async #resolveRoot(scope: WorkspaceFileScopeV1): Promise<RootGrant> {
    let rootPath: string;
    let revision: number;
    if (scope.kind === "global") {
      rootPath = this.#globalWorkspaceRoot;
      revision = 0;
    } else {
      const project = await this.#projects.get(scope.project_id);
      if (project === undefined) throw unavailable();
      rootPath = validateRootInput(project.root_path);
      revision = project.revision;
    }
    if (!Number.isSafeInteger(revision) || revision < 0) throw unavailable();
    const metadata = await lstat(rootPath);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw unavailable();
    const canonical = await realpath(rootPath);
    if (canonical !== rootPath) throw unavailable();
    return Object.freeze({
      canonical,
      identity: directoryIdentity(metadata),
      revision,
      scope,
      scopeKey: scopeKey(scope),
    });
  }

  #synchronizeScope(root: RootGrant): void {
    const revisionKey = rootRevisionKey(root);
    const current = this.#scopeRevisions.get(root.scopeKey);
    if (current !== undefined && current !== revisionKey) {
      this.#dropScope(root.scopeKey);
      this.#previewProtocol.invalidateScope(root.scope);
      if (root.revision !== Number(current.slice(0, current.indexOf(":")))) {
        throw invalidNode();
      }
      throw unavailable();
    }
    this.#scopeRevisions.set(root.scopeKey, revisionKey);
  }

  #dropScope(key: string): void {
    for (const [id, node] of this.#nodes) {
      if (node.root.scopeKey === key) this.#nodes.delete(id);
    }
    for (const [id, cursor] of this.#cursors) {
      if (cursor.root.scopeKey === key) this.#cursors.delete(id);
    }
    this.#scopeCounts.delete(key);
    this.#scopeRevisions.delete(key);
  }

  async #scan(root: RootGrant, parentRelativePath: string | null): Promise<readonly ScannedEntry[]> {
    const directoryPath = parentRelativePath === null
      ? root.canonical
      : confinedTarget(root.canonical, parentRelativePath);
    const entries = await readdir(directoryPath, { withFileTypes: true });
    const scanned: ScannedEntry[] = [];
    for (const entry of entries) {
      if (isPrivate(entry)) continue;
      const candidate = join(directoryPath, entry.name);
      let metadata: Stats;
      try {
        metadata = await lstat(candidate);
        if (metadata.isSymbolicLink()) continue;
        if (!metadata.isDirectory() && (!metadata.isFile() || metadata.nlink !== 1)) continue;
        if ((await realpath(candidate)) !== candidate) continue;
        assertConfined(root.canonical, candidate);
      } catch {
        continue;
      }
      const relativePath = parentRelativePath === null
        ? entry.name
        : `${parentRelativePath}/${entry.name}`;
      if (metadata.isDirectory()) {
        scanned.push(Object.freeze({
          identity: directoryIdentity(metadata),
          kind: "directory",
          label: entry.name,
          relativePath,
        }));
      } else {
        const mediaType = resourceMediaType(extname(entry.name).toLowerCase());
        scanned.push(Object.freeze({
          identity: fileIdentity(metadata),
          kind: "file",
          label: entry.name,
          ...(mediaType === undefined ? {} : { mediaType }),
          relativePath,
          size: metadata.size,
        }));
      }
    }
    return Object.freeze(scanned.sort(compareEntries));
  }

  #page(
    root: RootGrant,
    parentRelativePath: string | null,
    entries: readonly ScannedEntry[],
  ): ProjectFilePageV1 {
    const selected = entries.slice(0, MAX_PAGE_SIZE);
    const items = selected.map((entry) => this.#grantNode(root, entry));
    let cursor: string | null = null;
    const last = selected.at(-1);
    if (selected.length < entries.length && last !== undefined) {
      cursor = this.#nextUniqueCursorId();
      this.#cursors.set(cursor, Object.freeze({
        cursorId: cursor,
        lastSortKey: Object.freeze({ kind: last.kind, label: last.label }),
        parentRelativePath,
        root,
      }));
    }
    return projectFilePageSchema.parse({
      cursor,
      items,
      schema_version: 1,
      scope: root.scope,
      scope_revision: root.revision,
    });
  }

  async #continuePage(
    request: ProjectFileListRequest,
    root: RootGrant,
  ): Promise<ProjectFilePageV1> {
    if (request.parent_node_id !== null || request.cursor === null || !CURSOR_ID.test(request.cursor)) {
      throw invalidNode();
    }
    const cursor = this.#cursors.get(request.cursor);
    this.#cursors.delete(request.cursor);
    if (cursor === undefined || !sameRoot(cursor.root, root)) throw invalidNode();
    const entries = await this.#scan(root, cursor.parentRelativePath);
    const remaining = entries.filter((entry) =>
      compareEntries(entry, cursor.lastSortKey) > 0
    );
    const finalRoot = await this.#resolveRoot(request.scope);
    if (!sameRoot(root, finalRoot)) throw unavailable();
    return this.#page(root, cursor.parentRelativePath, remaining);
  }

  #grantNode(root: RootGrant, entry: ScannedEntry): ProjectFileNodeV1 {
    const count = this.#scopeCounts.get(root.scopeKey) ?? 0;
    if (count >= MAX_INDEXED_NODES_PER_PROJECT) throw scanLimit();
    const nodeId = this.#nextUniqueNodeId();
    const grant: NodeGrant = Object.freeze({
      identity: entry.identity,
      kind: entry.kind,
      label: entry.label,
      ...(entry.mediaType === undefined ? {} : { mediaType: entry.mediaType }),
      nodeId,
      relativePath: entry.relativePath,
      root,
      ...(entry.size === undefined ? {} : { size: entry.size }),
    });
    this.#nodes.set(nodeId, grant);
    this.#usedNodeIds.add(nodeId);
    this.#scopeCounts.set(root.scopeKey, count + 1);
    return {
      expandable: entry.kind === "directory",
      kind: entry.kind,
      label: entry.label,
      ...(entry.mediaType === undefined ? {} : { media_type: entry.mediaType }),
      node_id: nodeId,
      relative_path: entry.relativePath,
      schema_version: 1,
      ...(entry.size === undefined ? {} : { size: entry.size }),
    };
  }

  #resolveNode(scope: WorkspaceFileScopeV1, nodeId: string, root: RootGrant): NodeGrant {
    if (!NODE_ID.test(nodeId)) throw invalidNode();
    const node = this.#nodes.get(nodeId);
    if (node === undefined || scopeKey(scope) !== node.root.scopeKey || !sameRoot(node.root, root)) {
      throw invalidNode();
    }
    return node;
  }

  async #assertDirectory(node: NodeGrant, root: RootGrant): Promise<void> {
    const path = confinedTarget(root.canonical, node.relativePath);
    const metadata = await lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      !sameDirectory(node.identity as DirectoryIdentity, metadata) ||
      (await realpath(path)) !== path
    ) {
      throw unavailable();
    }
  }

  async #openNode(node: NodeGrant, root: RootGrant, maxBytes: number): Promise<OpenedAuthorizedFile> {
    const path = confinedTarget(root.canonical, node.relativePath);
    const before = await lstat(path);
    if (
      before.isSymbolicLink() ||
      !before.isFile() ||
      before.nlink !== 1 ||
      !Number.isSafeInteger(before.size) ||
      before.size < 0 ||
      before.size > maxBytes ||
      !sameFile(node.identity as ProjectFileIdentity, before) ||
      (await realpath(path)) !== path
    ) {
      throw unavailable();
    }
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, constants.O_RDONLY | noFollowFlag());
      const opened = fileIdentity(await handle.stat());
      if (!sameFile(opened, before)) throw unavailable();
      const result: OpenedAuthorizedFile = {
        close: async () => {
          await handle?.close().catch(() => undefined);
          handle = undefined;
        },
        handle,
        identity: opened,
        path,
        root,
      };
      await this.#assertOpenIdentity(result, node);
      return result;
    } catch {
      await handle?.close().catch(() => undefined);
      throw unavailable();
    }
  }

  async #assertOpenIdentity(opened: OpenedAuthorizedFile, node: NodeGrant): Promise<void> {
    const [handleMetadata, pathMetadata, currentRoot] = await Promise.all([
      opened.handle.stat(),
      lstat(opened.path),
      this.#resolveRoot(opened.root.scope),
    ]);
    if (
      pathMetadata.isSymbolicLink() ||
      !pathMetadata.isFile() ||
      pathMetadata.nlink !== 1 ||
      !handleMetadata.isFile() ||
      handleMetadata.nlink !== 1 ||
      !sameFile(opened.identity, handleMetadata) ||
      !sameFile(opened.identity, pathMetadata) ||
      !sameFile(opened.identity, node.identity as ProjectFileIdentity) ||
      !sameRoot(currentRoot, opened.root) ||
      (await realpath(opened.path)) !== opened.path
    ) {
      throw unavailable();
    }
  }

  #nextUniqueNodeId(): string {
    let id: string;
    try {
      id = this.#nextNodeId();
    } catch {
      throw unavailable();
    }
    if (!NODE_ID.test(id) || this.#usedNodeIds.has(id)) throw unavailable();
    return id;
  }

  #nextUniqueCursorId(): string {
    let id: string;
    try {
      id = this.#nextCursorId();
    } catch {
      throw unavailable();
    }
    if (!CURSOR_ID.test(id) || this.#usedCursorIds.has(id)) throw unavailable();
    this.#usedCursorIds.add(id);
    return id;
  }
}

function parseListRequest(value: unknown): ProjectFileListRequest {
  if (!plainExactObject(value, ["cursor", "parent_node_id", "scope"])) throw invalidNode();
  const raw = value as Record<string, unknown>;
  if (
    raw.cursor !== null && (typeof raw.cursor !== "string" || !CURSOR_ID.test(raw.cursor)) ||
    raw.parent_node_id !== null && (typeof raw.parent_node_id !== "string" || !NODE_ID.test(raw.parent_node_id))
  ) {
    throw invalidNode();
  }
  try {
    return Object.freeze({
      cursor: raw.cursor as string | null,
      parent_node_id: raw.parent_node_id as string | null,
      scope: workspaceFileScopeSchema.parse(raw.scope),
    });
  } catch {
    throw invalidNode();
  }
}

function parseFileRequest(value: unknown): ProjectFileRequest {
  if (!plainExactObject(value, ["node_id", "scope"])) throw invalidNode();
  const raw = value as Record<string, unknown>;
  if (typeof raw.node_id !== "string" || !NODE_ID.test(raw.node_id)) throw invalidNode();
  try {
    return Object.freeze({
      node_id: raw.node_id,
      scope: workspaceFileScopeSchema.parse(raw.scope),
    });
  } catch {
    throw invalidNode();
  }
}

function parseReferenceRequest(value: unknown): ProjectFileReferenceRequest {
  if (!plainExactObject(value, ["node_id", "scope", "task_id"])) throw invalidNode();
  const raw = value as Record<string, unknown>;
  if (typeof raw.node_id !== "string" || !NODE_ID.test(raw.node_id)) throw invalidNode();
  try {
    return Object.freeze({
      node_id: raw.node_id,
      scope: workspaceFileScopeSchema.parse(raw.scope),
      task_id: taskIdSchema.parse(raw.task_id),
    });
  } catch {
    throw invalidNode();
  }
}

function plainExactObject(value: unknown, keys: readonly string[]): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    return false;
  }
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.length === keys.length && ownKeys.every((key) =>
    typeof key === "string" && keys.includes(key)
  );
}

function isPrivate(entry: Dirent): boolean {
  return entry.name.startsWith(".") || PRIVATE_NAMES.has(entry.name) ||
    /[\u0000-\u001f\u007f/\\]/u.test(entry.name) ||
    entry.name.normalize("NFC") !== entry.name;
}

function containsUnsafeTextControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (
      code === 0x7f ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
    ) {
      return true;
    }
  }
  return false;
}

function compareEntries(
  left: Pick<ScannedEntry, "kind" | "label">,
  right: Pick<ScannedEntry, "kind" | "label">,
): number {
  if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
  return compareUnicode(left.label, right.label);
}

function compareUnicode(left: string, right: string): number {
  const leftPoints = [...left].map((value) => value.codePointAt(0)!);
  const rightPoints = [...right].map((value) => value.codePointAt(0)!);
  for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index += 1) {
    const difference = leftPoints[index]! - rightPoints[index]!;
    if (difference !== 0) return difference;
  }
  return leftPoints.length - rightPoints.length;
}

function previewMediaType(extension: string): ProjectPreviewMediaType | undefined {
  switch (extension) {
    case ".jpeg":
    case ".jpg": return "image/jpeg";
    case ".png": return "image/png";
    case ".webp": return "image/webp";
    case ".mp4": return "video/mp4";
    default: return undefined;
  }
}

function resourceMediaType(extension: string): string | undefined {
  const preview = previewMediaType(extension);
  if (preview !== undefined) return preview;
  switch (extension) {
    case ".aac": return "audio/aac";
    case ".flac": return "audio/flac";
    case ".gif": return "image/gif";
    case ".m4a": return "audio/mp4";
    case ".mkv": return "video/x-matroska";
    case ".mov": return "video/quicktime";
    case ".mp3": return "audio/mpeg";
    case ".ogg": return "audio/ogg";
    case ".wav": return "audio/wav";
    case ".webm": return "video/webm";
    default: return undefined;
  }
}

function maxPreviewBytes(mediaType: ProjectPreviewMediaType): number {
  return mediaType === "video/mp4" ? 128 * 1_024 * 1_024 : 20 * 1_024 * 1_024;
}

async function readExact(handle: FileHandle, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0) throw unavailable();
    offset += bytesRead;
  }
  return bytes;
}

async function hashFile(handle: FileHandle, size: number): Promise<string> {
  const hash = createHash("sha256");
  const chunk = new Uint8Array(Math.min(64 * 1_024, Math.max(1, size)));
  let offset = 0;
  while (offset < size) {
    const length = Math.min(chunk.byteLength, size - offset);
    const { bytesRead } = await handle.read(chunk, 0, length, offset);
    if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > length) throw unavailable();
    hash.update(chunk.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

function confinedTarget(root: string, relativePath: string): string {
  const target = join(root, ...relativePath.split("/"));
  assertConfined(root, target);
  return target;
}

function assertConfined(root: string, candidate: string): void {
  const confined = relative(root, candidate);
  if (confined === "" || confined.startsWith("..") || isAbsolute(confined)) throw unavailable();
}

function validateRootInput(value: string): string {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    !isAbsolute(value) ||
    normalize(value) !== value
  ) {
    throw unavailable();
  }
  return value;
}

function directoryIdentity(metadata: Stats): DirectoryIdentity {
  return Object.freeze({ dev: metadata.dev, ino: metadata.ino });
}

function fileIdentity(metadata: Stats): ProjectFileIdentity {
  return Object.freeze({
    dev: metadata.dev,
    ino: metadata.ino,
    nlink: metadata.nlink,
    size: metadata.size,
  });
}

function sameFile(
  left: ProjectFileIdentity,
  right: { readonly dev: number | bigint; readonly ino: number | bigint; readonly nlink: number; readonly size: number },
): boolean {
  return left.dev === right.dev && left.ino === right.ino &&
    left.nlink === right.nlink && left.size === right.size;
}

function sameDirectory(
  left: DirectoryIdentity,
  right: { readonly dev: number | bigint; readonly ino: number | bigint },
): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameRoot(left: RootGrant, right: RootGrant): boolean {
  return left.scopeKey === right.scopeKey && left.revision === right.revision &&
    left.canonical === right.canonical && sameDirectory(left.identity, right.identity);
}

function rootRevisionKey(root: RootGrant): string {
  return `${root.revision}:${root.canonical}:${String(root.identity.dev)}:${String(root.identity.ino)}`;
}

function scopeKey(scope: WorkspaceFileScopeV1): string {
  return scope.kind === "global" ? "global" : `project:${scope.project_id}`;
}

function opaqueId(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString("hex").slice(0, 26)}`;
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function invalidNode(): ProjectFileServiceError {
  return new ProjectFileServiceError("PROJECT_FILE_INVALID_NODE");
}

function scanLimit(): ProjectFileServiceError {
  return new ProjectFileServiceError("PROJECT_FILE_SCAN_LIMIT");
}

function unavailable(): ProjectFileServiceError {
  return new ProjectFileServiceError("PROJECT_FILE_UNAVAILABLE");
}

function closed(error: unknown): ProjectFileServiceError {
  return error instanceof ProjectFileServiceError ? error : unavailable();
}
