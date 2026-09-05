import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, type Stats } from "node:fs";
import {
  lstat,
  open,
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
const MAX_ACTIVE_CURSOR_SNAPSHOTS = 32;
const MAX_CURSOR_SEQUENCE = 2n ** 128n;
const MAX_TEXT_PREVIEW_BYTES = 65_536;
const DEFAULT_MAX_CONCURRENT_DIRECTORY_SCANS = 4;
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

export interface ProjectDirectoryScanLimiter {
  reserve(): () => void;
}

export function createProjectDirectoryScanLimiter(
  maxConcurrentDirectoryScans = DEFAULT_MAX_CONCURRENT_DIRECTORY_SCANS,
): ProjectDirectoryScanLimiter {
  const limit = boundedDirectoryScanLimit(maxConcurrentDirectoryScans);
  let activeDirectoryScans = 0;
  return Object.freeze({
    reserve(): () => void {
      if (activeDirectoryScans >= limit) throw unavailable();
      activeDirectoryScans += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        activeDirectoryScans -= 1;
      };
    },
  });
}

const processDirectoryScanLimiter = createProjectDirectoryScanLimiter();

interface ResourceImportPort {
  import(
    taskId: string,
    source: TaskResourceImportSource,
    signal?: AbortSignal,
  ): Promise<ResourceRef>;
}

interface AgentDocumentIngestionPort {
  deleteIfOwned(ownership: AgentDocumentOwnership): Promise<boolean>;
  ingest(input: {
    readonly bytes: Uint8Array;
    readonly display_name: string;
    readonly scope: `project:${string}` | "user:global";
  }): Promise<ProjectAgentReference>;
}

export type AgentDocumentOwnership = object;

export interface ProjectAgentReference {
  readonly ownership: AgentDocumentOwnership;
  readonly view: AgentDocumentViewV1;
}

interface ProjectFileServiceDependencies {
  readonly agentDocuments: AgentDocumentIngestionPort;
  readonly beforeDirectoryOpen?: () => void;
  readonly beforeDirectoryEnumeration?: (handle: FileHandle) => Promise<void>;
  readonly directoryScanLimiter?: ProjectDirectoryScanLimiter;
  readonly enumerateDirectory?: (path: string) => Promise<BoundDirectoryEnumeration>;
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
  readonly remaining: readonly ScannedEntry[];
  readonly parent: DirectoryGrant;
  readonly root: RootGrant;
}

interface DirectoryGrant {
  readonly identity: DirectoryIdentity;
  readonly relativePath: string | null;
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

interface OpenedDirectory {
  readonly close: () => Promise<void>;
  readonly handle: FileHandle;
  readonly path: string;
}

export class ProjectFileService {
  readonly #agentDocuments: AgentDocumentIngestionPort;
  readonly #beforeDirectoryOpen: (() => void) | undefined;
  readonly #beforeDirectoryEnumeration: ((handle: FileHandle) => Promise<void>) | undefined;
  readonly #cursors = new Map<string, CursorGrant>();
  #cursorKey: Buffer | undefined;
  #cursorSequence = 0n;
  readonly #directoryScanLimiter: ProjectDirectoryScanLimiter;
  readonly #enumerateDirectory: (path: string) => Promise<BoundDirectoryEnumeration>;
  readonly #globalWorkspaceRoot: string;
  readonly #nextCursorId: () => string;
  readonly #nextNodeId: () => string;
  readonly #indexedNodeCounts = new Map<string, number>();
  readonly #nodes = new Map<string, NodeGrant>();
  readonly #nodeIdsByPath = new Map<string, string>();
  readonly #previewProtocol: ProjectPreviewProtocol;
  readonly #projects: ProjectRepository;
  readonly #resources: ResourceImportPort;
  readonly #scopeRevisions = new Map<string, string>();
  readonly #shell: { openPath(path: string): Promise<string> };
  readonly #usedNodeIds = new Set<string>();

  constructor(dependencies: ProjectFileServiceDependencies) {
    this.#agentDocuments = dependencies.agentDocuments;
    this.#beforeDirectoryOpen = dependencies.beforeDirectoryOpen;
    this.#beforeDirectoryEnumeration = dependencies.beforeDirectoryEnumeration;
    this.#directoryScanLimiter = dependencies.directoryScanLimiter ?? processDirectoryScanLimiter;
    this.#enumerateDirectory = dependencies.enumerateDirectory ?? enumerateBoundDirectory;
    this.#globalWorkspaceRoot = validateRootInput(dependencies.globalWorkspaceRoot);
    this.#nextCursorId = dependencies.nextCursorId ?? (() => opaqueId("project_cursor"));
    this.#nextNodeId = dependencies.nextNodeId ?? (() => opaqueId("project_node"));
    this.#previewProtocol = dependencies.previewProtocol;
    this.#projects = dependencies.projects;
    this.#resources = dependencies.resources;
    this.#shell = dependencies.shell;
  }

  async deleteAgentReferenceIfOwned(ownership: AgentDocumentOwnership): Promise<void> {
    try {
      await this.#agentDocuments.deleteIfOwned(ownership);
    } catch {
      throw unavailable();
    }
  }

  async list(request: ProjectFileListRequest): Promise<ProjectFilePageV1> {
    try {
      const parsed = parseListRequest(request);
      const release = this.#directoryScanLimiter.reserve();
      try {
        const root = await this.#resolveRoot(parsed.scope);
        this.#synchronizeScope(
          root,
          parsed.parent_node_id === null && parsed.cursor === null,
        );
        if (parsed.cursor !== null) return await this.#continuePage(parsed, root);
        let parent: DirectoryGrant = Object.freeze({
          identity: root.identity,
          relativePath: null,
        });
        if (parsed.parent_node_id !== null) {
          const parentNode = this.#resolveNode(parsed.scope, parsed.parent_node_id, root);
          if (parentNode.kind !== "directory") throw invalidNode();
          await this.#assertDirectory(parentNode, root);
          parent = Object.freeze({
            identity: parentNode.identity as DirectoryIdentity,
            relativePath: parentNode.relativePath,
          });
        }
        const entries = await this.#scan(root, parent);
        const finalRoot = await this.#resolveRoot(parsed.scope);
        if (!sameRoot(root, finalRoot)) throw unavailable();
        return this.#page(root, parent, entries);
      } finally {
        release();
      }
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
        await assertSupportedMedia(
          opened.handle,
          opened.identity.size,
          mediaType,
        );
        await this.#assertOpenIdentity(opened, node);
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

  async referenceForAgent(request: ProjectFileRequest): Promise<ProjectAgentReference> {
    let created: ProjectAgentReference | undefined;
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
        const sourceDigest = createHash("sha256").update(bytes).digest("hex");
        await this.#assertOpenIdentity(opened, node);
        const expectedScope = parsed.scope.kind === "global"
          ? "user:global" as const
          : `project:${parsed.scope.project_id}` as const;
        const result = await this.#agentDocuments.ingest({
          bytes,
          display_name: node.label,
          scope: expectedScope,
        });
        created = result;
        await this.#assertOpenIdentity(opened, node);
        const view = agentDocumentViewSchema.parse(result.view);
        const scopeMatches = parsed.scope.kind === "global"
          ? view.scope.kind === "user" && view.scope.id === "global"
          : view.scope.kind === "project" && view.scope.id === parsed.scope.project_id;
        if (
          !scopeMatches ||
          view.display_label !== node.label ||
          view.source_sha256 !== sourceDigest
        ) {
          throw unavailable();
        }
        created = Object.freeze({ ownership: result.ownership, view });
      } finally {
        await opened.close();
      }
      return created;
    } catch (error) {
      if (created !== undefined) {
        await this.#agentDocuments.deleteIfOwned(created.ownership).catch(() => undefined);
      }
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

  #synchronizeScope(root: RootGrant, allowFreshRoot = false): void {
    const revisionKey = rootRevisionKey(root);
    const current = this.#scopeRevisions.get(root.scopeKey);
    if (current !== undefined && current !== revisionKey) {
      const previousRevision = Number(current.slice(0, current.indexOf(":")));
      this.#dropScope(root.scopeKey);
      this.#previewProtocol.invalidateScope(root.scope);
      if (root.revision !== previousRevision) {
        if (allowFreshRoot && root.revision > previousRevision) {
          this.#scopeRevisions.set(root.scopeKey, revisionKey);
          return;
        }
        throw invalidNode();
      }
      throw unavailable();
    }
    this.#scopeRevisions.set(root.scopeKey, revisionKey);
  }

  #dropScope(key: string): void {
    for (const [id, node] of this.#nodes) {
      if (node.root.scopeKey === key) {
        this.#nodes.delete(id);
        this.#nodeIdsByPath.delete(nodePathKey(node.root, node.relativePath));
      }
    }
    for (const [id, cursor] of this.#cursors) {
      if (cursor.root.scopeKey === key) this.#cursors.delete(id);
    }
    for (const indexedKey of this.#indexedNodeCounts.keys()) {
      if (indexedKey.startsWith(`${key}\0`)) this.#indexedNodeCounts.delete(indexedKey);
    }
    this.#scopeRevisions.delete(key);
  }

  async #scan(root: RootGrant, parent: DirectoryGrant): Promise<readonly ScannedEntry[]> {
    let directory: OpenedDirectory | undefined;
    try {
      const directoryPath = parent.relativePath === null
        ? root.canonical
        : confinedTarget(root.canonical, parent.relativePath);
      directory = await this.#openDirectory(directoryPath, parent, root);
      const scanned: ScannedEntry[] = [];
      await this.#beforeDirectoryEnumeration?.(directory.handle);
      const enumerated = await this.#enumerateDirectory(directoryPath);
      if (!sameDirectory(parent.identity, enumerated.identity)) throw unavailable();
      const candidates: string[] = [];
      let prospectiveDistinct = this.#indexedNodeCount(root);
      for (const name of enumerated.names) {
        if (isPrivate(name)) continue;
        const relativePath = parent.relativePath === null
          ? name
          : `${parent.relativePath}/${name}`;
        if (!this.#nodeIdsByPath.has(nodePathKey(root, relativePath))) {
          prospectiveDistinct += 1;
          if (prospectiveDistinct > MAX_INDEXED_NODES_PER_PROJECT) throw scanLimit();
        }
        candidates.push(name);
      }
      await this.#assertOpenDirectory(directory, parent, root);
      for (const name of candidates) {
        const candidate = join(directoryPath, name);
        let metadata: Stats;
        try {
          metadata = await lstat(candidate);
          if (metadata.isSymbolicLink()) continue;
          if (!metadata.isDirectory() && (!metadata.isFile() || metadata.nlink !== 1)) continue;
          if ((await realpath(candidate)) !== candidate) continue;
          assertConfined(root.canonical, candidate);
        } catch {
          continue;
        } finally {
          await this.#assertOpenDirectory(directory, parent, root);
        }
        const relativePath = parent.relativePath === null
          ? name
          : `${parent.relativePath}/${name}`;
        if (metadata.isDirectory()) {
          scanned.push(Object.freeze({
            identity: directoryIdentity(metadata),
            kind: "directory",
            label: name,
            relativePath,
          }));
        } else {
          const mediaType = resourceMediaType(extname(name).toLowerCase());
          scanned.push(Object.freeze({
            identity: fileIdentity(metadata),
            kind: "file",
            label: name,
            ...(mediaType === undefined ? {} : { mediaType }),
            relativePath,
            size: metadata.size,
          }));
        }
      }
      await this.#assertOpenDirectory(directory, parent, root);
      return Object.freeze(scanned.sort(compareEntries));
    } finally {
      await directory?.close();
    }
  }

  #page(
    root: RootGrant,
    parent: DirectoryGrant,
    entries: readonly ScannedEntry[],
  ): ProjectFilePageV1 {
    const selected = entries.slice(0, MAX_PAGE_SIZE);
    const remaining = entries.slice(MAX_PAGE_SIZE);
    if (
      remaining.length > 0 &&
      this.#cursors.size >= MAX_ACTIVE_CURSOR_SNAPSHOTS
    ) {
      throw unavailable();
    }
    const items = selected.map((entry) => this.#grantNode(root, entry));
    let cursor: string | null = null;
    if (remaining.length > 0) {
      cursor = this.#nextUniqueCursorId();
      this.#cursors.set(cursor, Object.freeze({
        cursorId: cursor,
        parent,
        remaining: Object.freeze(remaining),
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
    await this.#assertDirectoryGrant(cursor.parent, root);
    return this.#page(root, cursor.parent, cursor.remaining);
  }

  #grantNode(root: RootGrant, entry: ScannedEntry): ProjectFileNodeV1 {
    const pathKey = nodePathKey(root, entry.relativePath);
    const existingId = this.#nodeIdsByPath.get(pathKey);
    if (existingId !== undefined) {
      const existing = this.#nodes.get(existingId);
      if (
        existing === undefined ||
        existing.kind !== entry.kind ||
        !sameEntryIdentity(existing, entry)
      ) {
        throw unavailable();
      }
      return nodeView(existing);
    }
    if (this.#indexedNodeCount(root) >= MAX_INDEXED_NODES_PER_PROJECT) throw scanLimit();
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
    this.#nodeIdsByPath.set(pathKey, nodeId);
    this.#indexedNodeCounts.set(indexedRootKey(root), this.#indexedNodeCount(root) + 1);
    this.#usedNodeIds.add(nodeId);
    return nodeView(grant);
  }

  #indexedNodeCount(root: RootGrant): number {
    return this.#indexedNodeCounts.get(indexedRootKey(root)) ?? 0;
  }

  async #openDirectory(
    path: string,
    parent: DirectoryGrant,
    root: RootGrant,
  ): Promise<OpenedDirectory> {
    let handle: FileHandle | undefined;
    try {
      this.#beforeDirectoryOpen?.();
      handle = await open(path, constants.O_RDONLY | directoryFlag() | noFollowFlag());
      const opened = await handle.stat();
      if (!opened.isDirectory() || !sameDirectory(parent.identity, opened)) throw unavailable();
      const result = {
        close: async () => {
          await handle?.close().catch(() => undefined);
          handle = undefined;
        },
        handle,
        path,
      };
      await this.#assertOpenDirectory(result, parent, root);
      return result;
    } catch {
      await handle?.close().catch(() => undefined);
      throw unavailable();
    }
  }

  async #assertOpenDirectory(
    opened: { readonly handle: FileHandle; readonly path: string },
    parent: DirectoryGrant,
    root: RootGrant,
  ): Promise<void> {
    const [handleMetadata, pathMetadata, currentRoot] = await Promise.all([
      opened.handle.stat(),
      lstat(opened.path),
      this.#resolveRoot(root.scope),
    ]);
    if (
      !handleMetadata.isDirectory() ||
      pathMetadata.isSymbolicLink() ||
      !pathMetadata.isDirectory() ||
      !sameDirectory(parent.identity, handleMetadata) ||
      !sameDirectory(parent.identity, pathMetadata) ||
      !sameRoot(root, currentRoot) ||
      (await realpath(opened.path)) !== opened.path
    ) {
      throw unavailable();
    }
  }

  async #assertDirectoryGrant(parent: DirectoryGrant, root: RootGrant): Promise<void> {
    const path = parent.relativePath === null
      ? root.canonical
      : confinedTarget(root.canonical, parent.relativePath);
    const opened = await this.#openDirectory(path, parent, root);
    await opened.close();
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
    if (this.#cursorKey === undefined) {
      let candidate: string;
      try {
        candidate = this.#nextCursorId();
      } catch {
        throw unavailable();
      }
      if (!CURSOR_ID.test(candidate)) throw unavailable();
      this.#cursorKey = createHash("sha256")
        .update(candidate)
        .digest()
        .subarray(0, 16);
    }
    if (this.#cursorSequence >= MAX_CURSOR_SEQUENCE) throw unavailable();
    // AES maps the non-repeating 128-bit counter bijectively to an opaque block,
    // so spent capabilities cannot recur without retaining their IDs.
    const counter = Buffer.from(
      this.#cursorSequence.toString(16).padStart(32, "0"),
      "hex",
    );
    this.#cursorSequence += 1n;
    const cipher = createCipheriv("aes-128-ecb", this.#cursorKey, null);
    cipher.setAutoPadding(false);
    const encrypted = Buffer.concat([cipher.update(counter), cipher.final()]);
    const token = BigInt(`0x${encrypted.toString("hex")}`)
      .toString(32)
      .padStart(26, "0");
    const id = `project_cursor_${token}`;
    if (!CURSOR_ID.test(id) || this.#cursors.has(id)) throw unavailable();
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

function isPrivate(name: string): boolean {
  return name.startsWith(".") || PRIVATE_NAMES.has(name) ||
    containsLabelControl(name) || /[/\\]/u.test(name) ||
    name.normalize("NFC") !== name;
}

function containsUnsafeTextControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (
      (code >= 0x7f && code <= 0x9f) ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
    ) {
      return true;
    }
  }
  return false;
}

function containsLabelControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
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

function sameEntryIdentity(node: NodeGrant, entry: ScannedEntry): boolean {
  return node.kind === "directory"
    ? sameDirectory(node.identity as DirectoryIdentity, entry.identity as DirectoryIdentity)
    : sameFile(node.identity as ProjectFileIdentity, entry.identity as ProjectFileIdentity);
}

function nodeView(node: NodeGrant): ProjectFileNodeV1 {
  return {
    expandable: node.kind === "directory",
    kind: node.kind,
    label: node.label,
    ...(node.mediaType === undefined ? {} : { media_type: node.mediaType }),
    node_id: node.nodeId,
    relative_path: node.relativePath,
    schema_version: 1,
    ...(node.size === undefined ? {} : { size: node.size }),
  };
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

async function assertSupportedMedia(
  handle: FileHandle,
  size: number,
  mediaType: string,
): Promise<void> {
  if (!Number.isSafeInteger(size) || size <= 0) throw unavailable();
  const signature = new Uint8Array(Math.min(16, size));
  const { bytesRead } = await handle.read(signature, 0, signature.byteLength, 0);
  if (bytesRead !== signature.byteLength || !validMediaSignature(signature, mediaType)) {
    throw unavailable();
  }
}

function validMediaSignature(bytes: Uint8Array, mediaType: string): boolean {
  switch (mediaType) {
    case "image/gif":
      return bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6));
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/png":
      return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10]
        .every((value, index) => bytes[index] === value);
    case "image/webp":
      return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
    case "video/mp4":
    case "video/quicktime":
      return bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp";
    case "video/webm":
    case "video/x-matroska":
      return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 &&
        bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "video/x-msvideo":
      return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "AVI ";
    case "audio/aac":
      return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0;
    case "audio/flac":
      return bytes.length >= 4 && ascii(bytes, 0, 4) === "fLaC";
    case "audio/mp4":
      return bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp";
    case "audio/mpeg":
      return bytes.length >= 3 && (
        ascii(bytes, 0, 3) === "ID3" ||
        (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
      );
    case "audio/ogg":
      return bytes.length >= 4 && ascii(bytes, 0, 4) === "OggS";
    case "audio/wav":
      return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE";
    default:
      return false;
  }
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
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

function nodePathKey(root: RootGrant, relativePath: string): string {
  return `${root.scopeKey}\0${root.revision}\0${relativePath}`;
}

function indexedRootKey(root: RootGrant): string {
  return `${root.scopeKey}\0${root.revision}\0${root.canonical}\0${String(root.identity.dev)}\0${String(root.identity.ino)}`;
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

function directoryFlag(): number {
  return typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0;
}

interface BoundDirectoryEnumeration {
  readonly identity: DirectoryIdentity;
  readonly names: readonly string[];
}

function boundedDirectoryScanLimit(candidate: number): number {
  if (!Number.isSafeInteger(candidate) || candidate < 1 || candidate > 32) {
    throw new TypeError("Invalid directory scan limit");
  }
  return candidate;
}

async function enumerateBoundDirectory(path: string): Promise<BoundDirectoryEnumeration> {
  const script = [
    "const fs=require('node:fs');",
    "const first=fs.statSync('.');",
    "fs.writeSync(1,JSON.stringify({dev:String(first.dev),ino:String(first.ino)})+'\\n');",
    "const directory=fs.opendirSync('.');let count=0;let entry;",
    "while((entry=directory.readSync())!==null){",
    "if(++count>5000){directory.closeSync();process.exit(76);}",
    "fs.writeSync(1,JSON.stringify(entry.name)+'\\n');}",
    "directory.closeSync();",
    "const second=fs.statSync('.');",
    "if(first.dev!==second.dev||first.ino!==second.ino)process.exit(75);",
  ].join("");
  const output = await new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["-e", script],
      {
        cwd: path,
        encoding: "utf8",
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        maxBuffer: 2 * 1_024 * 1_024,
        timeout: 30_000,
      },
      (error, stdout) => {
        if (error === null) resolve(stdout);
        else if (typeof error === "object" && error !== null && "code" in error && error.code === 76) {
          reject(scanLimit());
        } else {
          reject(error);
        }
      },
    );
  });
  const lines = output.endsWith("\n") ? output.slice(0, -1).split("\n") : [];
  const value: unknown = JSON.parse(lines.shift() ?? "null");
  if (!plainExactObject(value, ["dev", "ino"])) throw unavailable();
  const record = value as Record<string, unknown>;
  const dev = typeof record.dev === "string" && /^\d+$/u.test(record.dev)
    ? Number(record.dev)
    : Number.NaN;
  const ino = typeof record.ino === "string" && /^\d+$/u.test(record.ino)
    ? Number(record.ino)
    : Number.NaN;
  const names: unknown[] = lines.map((line) => JSON.parse(line));
  if (
    !Number.isSafeInteger(dev) ||
    !Number.isSafeInteger(ino) ||
    names.length > MAX_INDEXED_NODES_PER_PROJECT ||
    !names.every((name) => typeof name === "string")
  ) {
    throw unavailable();
  }
  return Object.freeze({
    identity: Object.freeze({ dev, ino }),
    names: Object.freeze(names as string[]),
  });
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
