import { attachmentDocumentLimit, attachmentTextLimit, extractAttachmentText, isAttachmentDocument } from "./attachment-document.js";
import { creationFileByteLimit, videoSourceImportPolicy, type VideoSourceImportPurpose } from "@onepix/domain";
import {assetMediaKindForMime, assetMediaLimits, canonicalCreationValue, type ProductionMediaImportInputV1} from "@onepix/application";
import {summarizeAssetManifest} from "@onepix/contracts";
import type { NativeSourceClient, NativeSourceReader } from "../native-fs-guard/source-client.js";
import { videoTypeFromSignature, nativeFileIdentitySchema, type NativeFileIdentity } from "@onepix/domain";
import { workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, type Stats } from "node:fs";
import {
  lstat,
  open,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from "node:path";

import {
  agentDocumentViewSchema,
  MAX_HTML_PREVIEW_BYTES,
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
import { MAX_TASK_RESOURCE_BYTES } from "@onepix/persistence";

import {
  ProjectPreviewProtocol,
  type ProjectFileIdentity,
  type ProjectPreviewMediaType,
} from "./project-preview-protocol.js";
import { staticHtmlPreview } from "./static-html-preview.js";
import { createProjectBrowserSource, type ProjectBrowserSource } from "./project-browser-source.js";

export type { ProjectBrowserSource } from "./project-browser-source.js";

class SourcePathMissing extends Error {}
const MAX_PAGE_SIZE = 200;
const MAX_INDEXED_NODES_PER_PROJECT = 5_000;
const MAX_ACTIVE_CURSOR_SNAPSHOTS = 32;
const MAX_CURSOR_SEQUENCE = 2n ** 128n;
const MAX_TEXT_PREVIEW_BYTES = 65_536;
const DEFAULT_MAX_CONCURRENT_DIRECTORY_SCANS = 4;
const PRIVATE_NAMES = new Set([".onepix", ".onepix.json"]);
const TEXT_EXTENSIONS = new Set([".json", ".md", ".markdown", ".txt", ".yaml", ".yml"]);
const AGENT_EXTENSIONS = new Set([".md", ".srt", ".txt", ".vtt"]);
const NODE_ID = /^project_node_[a-z0-9]{26}$/u;
const CURSOR_ID = /^project_cursor_[a-z0-9]{26}$/u;
const MAX_AGENT_DOCUMENT_BYTES = 262_144;

type ErrorCode =
  | "PROJECT_FILE_INVALID_NODE"
  | "PROJECT_FILE_NOT_FOUND"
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
  putJson?(taskId:string,value:unknown,signal?:AbortSignal,admit?:()=>Promise<void>):Promise<ResourceRef>;
  importProductionMedia?(input:ProductionMediaImportInputV1,signal?:AbortSignal):Promise<ResourceRef>;
  importDocument?(taskId:string,source:TaskResourceImportSource,signal?:AbortSignal):Promise<ResourceRef>;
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
  readonly nativeSource: Pick<NativeSourceClient,"root"|"openFile"|"inspect"|"openMetadata">;
  readonly globalRootIdentity: NativeFileIdentity|undefined;
  readonly agentDocuments: AgentDocumentIngestionPort;
  readonly beforeDirectoryOpen?: () => void;
  readonly beforeDirectoryEnumeration?: (handle: FileHandle) => Promise<void>;
  readonly directoryScanLimiter?: ProjectDirectoryScanLimiter;
  readonly enumerateDirectory?: (path: string) => Promise<BoundDirectoryEnumeration>;
  readonly globalWorkspaceRoot: string;
  readonly privateAppRoot?: string;
  readonly documentRuntimeRoot?: string;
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
  readonly nativeIdentity: NativeFileIdentity;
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
  readonly nativeIdentity:NativeFileIdentity;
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
  readonly nativeIdentity:NativeFileIdentity;
  readonly identity: DirectoryIdentity;
  readonly relativePath: string | null;
}

interface ScannedEntry {
  readonly nativeIdentity:NativeFileIdentity;
  readonly identity: DirectoryIdentity | ProjectFileIdentity;
  readonly kind: "directory" | "file";
  readonly label: string;
  readonly mediaType?: string;
  readonly relativePath: string;
  readonly size?: number;
}

interface OpenedAuthorizedFile {
  readonly close: () => Promise<void>;
  readonly original: FileHandle;
  readonly handle: NativeSourceReader;
  readonly identity: ProjectFileIdentity;
  readonly path: string;
  readonly root: RootGrant;
}

interface OpenedDirectory {
  readonly native:Awaited<ReturnType<NativeSourceClient["openMetadata"]>>;
  readonly close: () => Promise<void>;
  readonly handle: FileHandle;
  readonly path: string;
}

export class ProjectFileService {
  readonly #nativeSource: ProjectFileServiceDependencies["nativeSource"];
  readonly #globalRootIdentity: NativeFileIdentity|undefined;
  readonly #agentDocuments: AgentDocumentIngestionPort;
  readonly #beforeDirectoryOpen: (() => void) | undefined;
  readonly #beforeDirectoryEnumeration: ((handle: FileHandle) => Promise<void>) | undefined;
  readonly #cursors = new Map<string, CursorGrant>();
  #cursorKey: Buffer | undefined;
  #cursorSequence = 0n;
  readonly #directoryScanLimiter: ProjectDirectoryScanLimiter;
  readonly #enumerateDirectory: (path: string) => Promise<BoundDirectoryEnumeration>;
  readonly #globalWorkspaceRoot: string;
  readonly #privateAppRoot: string | undefined;
  readonly #documentRuntimeRoot: string | undefined;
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
    this.#nativeSource = dependencies.nativeSource;
    this.#documentRuntimeRoot = dependencies.documentRuntimeRoot;
    this.#globalRootIdentity = dependencies.globalRootIdentity===undefined?undefined:nativeFileIdentitySchema.parse(dependencies.globalRootIdentity);
    this.#agentDocuments = dependencies.agentDocuments;
    this.#beforeDirectoryOpen = dependencies.beforeDirectoryOpen;
    this.#beforeDirectoryEnumeration = dependencies.beforeDirectoryEnumeration;
    this.#directoryScanLimiter = dependencies.directoryScanLimiter ?? processDirectoryScanLimiter;
    this.#enumerateDirectory = dependencies.enumerateDirectory ?? enumerateBoundDirectory;
    this.#globalWorkspaceRoot = validateRootInput(dependencies.globalWorkspaceRoot);
    this.#privateAppRoot = dependencies.privateAppRoot && validateRootInput(dependencies.privateAppRoot);
    this.#nextCursorId = dependencies.nextCursorId ?? (() => opaqueId("project_cursor"));
    this.#nextNodeId = dependencies.nextNodeId ?? (() => opaqueId("project_node"));
    this.#previewProtocol = dependencies.previewProtocol;
    this.#projects = dependencies.projects;
    this.#resources = dependencies.resources;
    this.#shell = dependencies.shell;
  }

  #assertProjectRoot(path: string) {
    if (this.#privateAppRoot && containsPath(this.#privateAppRoot, path) && !containsPath(this.#globalWorkspaceRoot, path)) {
      throw unavailable();
    }
  }

  async registerRoot(path: string): Promise<NativeFileIdentity> {
    this.#assertProjectRoot(await realpath(path));
    return this.#nativeSource.root(path);
  }

  async verifyRoot(path: string, identity: NativeFileIdentity): Promise<void> {
    this.#assertProjectRoot(await realpath(path));
    await this.#nativeSource.root(path, identity);
  }

  async deleteAgentReferenceIfOwned(ownership: AgentDocumentOwnership): Promise<void> {
    try {
      await this.#agentDocuments.deleteIfOwned(ownership);
    } catch {
      throw unavailable();
    }
  }

  async list(request: ProjectFileListRequest, access?: { readonly parent_path: string; readonly allowsPath: (path: string) => boolean }): Promise<ProjectFilePageV1> {
    try {
      const parsed = parseListRequest(request);
      const release = this.#directoryScanLimiter.reserve();
      try {
        const root = await this.#resolveRoot(parsed.scope);
        this.#synchronizeScope(
          root,
          parsed.parent_node_id === null && parsed.cursor === null,
        );
        if (parsed.cursor !== null) return await this.#continuePage(parsed, root, access);
        let parent: DirectoryGrant = Object.freeze({
          identity: root.identity,nativeIdentity:root.nativeIdentity,
          relativePath: null,
        });
        if (parsed.parent_node_id !== null) {
          const parentNode = this.#resolveNode(parsed.scope, parsed.parent_node_id, root);
          if (parentNode.kind !== "directory") throw invalidNode();
          await this.#assertDirectory(parentNode, root);
          parent = Object.freeze({
            identity: parentNode.identity as DirectoryIdentity,nativeIdentity:parentNode.nativeIdentity,
            relativePath: parentNode.relativePath,
          });
        }
        if (access && (parent.relativePath ?? "") !== access.parent_path) throw invalidNode();
        const entries = await this.#scan(root, parent);
        const finalRoot = await this.#resolveRoot(parsed.scope);
        if (!sameRoot(root, finalRoot)) throw unavailable();
        return this.#page(root, parent, access ? entries.filter(entry => access.allowsPath(entry.relativePath)) : entries);
      } finally {
        release();
      }
    } catch (error) {
      throw closed(error);
    }
  }

  /** Reopen the scoped directory for each CLI invocation; cursors describe a listing, not a process-held grant. */
  async listRelativePage(request: {
    readonly scope: WorkspaceFileScopeV1;
    readonly relative_path?: string | undefined;
    readonly cursor?: string | null | undefined;
    readonly limit?: number | undefined;
  }) {
    const scope = workspaceFileScopeSchema.parse(request.scope);
    const limit = request.limit ?? MAX_PAGE_SIZE;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) throw invalidNode();
    const path = request.relative_path === undefined ? undefined : workspaceRelativePathSchema.parse(request.relative_path);
    const selected = path === undefined ? undefined : await this.#relativeNode(scope, path);
    if (selected && selected.node.kind !== "directory") throw invalidNode();
    const root = selected?.root ?? await this.#resolveRoot(scope);
    this.#synchronizeScope(root);
    const parent = selected ? {
      identity: selected.node.identity,
      nativeIdentity: selected.node.nativeIdentity,
      relativePath: selected.node.relativePath,
    } : { identity: root.identity, nativeIdentity: root.nativeIdentity, relativePath: null };
    const release = this.#directoryScanLimiter.reserve();
    try {
      const entries = await this.#scan(root, parent);
      if (!sameRoot(root, await this.#resolveRoot(scope))) throw unavailable();
      const fingerprint = createHash("sha256").update(canonicalCreationValue([
        scope, root.nativeIdentity, root.revision, parent.nativeIdentity, parent.relativePath,
        entries.map(entry => [entry.relativePath, entry.kind, entry.nativeIdentity, entry.size ?? null]),
      ])).digest("hex");
      let offset = 0;
      if (request.cursor != null) {
        const cursor = /^([a-f0-9]{64}):([1-9][0-9]{0,3})$/u.exec(request.cursor);
        offset = Number(cursor?.[2]);
        if (!cursor || cursor[1] !== fingerprint || offset >= entries.length) {
          throw Object.assign(Error("project_file_listing_changed"), { code: "REVISION_CONFLICT" });
        }
      }
      const end = offset + limit;
      const items = entries.slice(offset, end).map(entry => {
        const { node_id: _nodeId, ...view } = this.#grantNode(root, entry);
        return view;
      });
      return {
        schema_version: 1 as const,
        scope,
        scope_revision: root.revision,
        items,
        cursor: end < entries.length ? `${fingerprint}:${end}` : null,
      };
    } finally {
      release();
    }
  }

  /** Main-only identity binding; this native path never crosses the renderer/Agent boundary. */
  async workspaceRoot(scopeValue: WorkspaceFileScopeV1) {
    try {
      const root = await this.#resolveRoot(workspaceFileScopeSchema.parse(scopeValue));
      this.#synchronizeScope(root);
      const parent = { identity: root.identity,nativeIdentity:root.nativeIdentity, relativePath: null };
      const opened = await this.#openDirectory(root.canonical, parent, root);
      try {
        await this.#assertOpenDirectory(opened, parent, root);
        return { canonical: root.canonical, root_identity: root.nativeIdentity, revision: root.revision };
      } finally { await opened.close(); }
    } catch (error) { throw closed(error); }
  }

  /** Verify exact spelling without issuing panel node grants. */
  async assertPermissionPathSpelling(scope: WorkspaceFileScopeV1, path: string, signal?: AbortSignal): Promise<void> {
    await this.workspacePathKind(scope, path, signal);
  }

  /** Main-only metadata for mutations and default output provisioning. */
  async workspacePathKind(scope: WorkspaceFileScopeV1, path: string, signal?: AbortSignal): Promise<"file" | "directory" | "missing"> {
    const release = this.#directoryScanLimiter.reserve();
    try {
      signal?.throwIfAborted();
      const segments = workspaceRelativePathSchema.parse(path).split("/");
      const root = await this.#resolveRoot(workspaceFileScopeSchema.parse(scope));
      let parent: DirectoryGrant = { identity: root.identity, nativeIdentity: root.nativeIdentity, relativePath: null };
      for (const [index, name] of segments.entries()) {
        signal?.throwIfAborted();
        const target = confinedTarget(root.canonical, segments.slice(0, index + 1).join("/"));
        try { await lstat(target); }
        catch (error) {
          if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
          await this.#assertDirectoryGrant(parent, root);
          signal?.throwIfAborted();
          return "missing";
        }
        const [entry] = await this.#scan(root, parent, { name, signal });
        signal?.throwIfAborted();
        if (!entry) throw unavailable();
        if (index === segments.length - 1) return entry.kind;
        if (entry.kind !== "directory") throw unavailable();
        parent = { identity: entry.identity, nativeIdentity: entry.nativeIdentity, relativePath: entry.relativePath };
      }
      throw invalidNode();
    } catch (error) {
      signal?.throwIfAborted();
      throw closed(error);
    } finally { release(); }
  }

  /** Relative discovery shares the panel's root, directory and opaque-node grants. */
  async resolveRelativeNode(scope: WorkspaceFileScopeV1, relativePath: string): Promise<ProjectFileNodeV1> {
    try {
      const { node } = await this.#relativeNode(scope, workspaceRelativePathSchema.parse(relativePath));
      return nodeView(node);
    } catch (error) { throw closed(error); }
  }

  async statRelative(request: { readonly scope: WorkspaceFileScopeV1; readonly relative_path: string; readonly max_bytes?: number; readonly signal?: AbortSignal }) {
    try {
      request.signal?.throwIfAborted();
      const maxBytes = request.max_bytes ?? 1073741824;
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > 1073741824) throw unavailable();
      const { root, node } = await this.#relativeNode(request.scope, request.relative_path, true);
      request.signal?.throwIfAborted();
      if (node.kind === "directory") {
        await this.#assertDirectory(node, root);
        return { schema_version: 1 as const, node: nodeView(node), sha256: null };
      }
      const opened = await this.#openNode(node, root, maxBytes, request.signal);
      try {
        const sha256 = await hashFile(opened.handle, opened.identity.size, maxBytes, request.signal);
        await this.#assertOpenIdentity(opened, node);
        return { schema_version: 1 as const, node: nodeView(node), sha256 };
      } finally { await opened.close(); }
    } catch (error) { throw closed(error); }
  }

  /** Main-only held-file observation. POSIX stat identity is not Windows FILE_ID_INFO. */
  async sourceStatus(request:{scope:WorkspaceFileScopeV1;relative_path:string;signal:AbortSignal}) {
    try {
      request.signal.throwIfAborted();
      const {root,node}=await this.#relativeNode(request.scope,request.relative_path,true);
      if(node.kind!=="file")return {status:"unresolved" as const};
      const opened=await this.#openNode(node,root,1073741824,request.signal);
      try {
        const sha256=await hashFile(opened.handle,opened.identity.size,1073741824,request.signal);
        await this.#assertOpenIdentity(opened,node);request.signal.throwIfAborted();
        const identity={kind:"native-file-id" as const,identity:opened.handle.identity};
        return {status:"present" as const,sha256,byte_count:opened.identity.size,identity};
      } finally {await opened.close();}
    } catch(error) {if(error instanceof SourcePathMissing)return {status:"missing" as const};throw closed(error);}
  }

  async readRelativeText(request: {
    readonly scope: WorkspaceFileScopeV1; readonly relative_path: string;
    readonly offset: number; readonly length: number; readonly max_bytes?: number; readonly signal?: AbortSignal;
  }) {
    try {
      if (!Number.isSafeInteger(request.offset) || request.offset < 0 ||
          !Number.isSafeInteger(request.length) || request.length < 1 ||
          request.length > MAX_AGENT_DOCUMENT_BYTES) throw unavailable();
      request.signal?.throwIfAborted();
      const maxBytes = request.max_bytes ?? 1073741824;
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > 1073741824) throw unavailable();
      const { root, node } = await this.#relativeNode(request.scope, request.relative_path, true);
      request.signal?.throwIfAborted();
      if (node.kind !== "file") throw unavailable();
      const opened = await this.#openNode(node, root, maxBytes, request.signal);
      try {
        if (request.offset > opened.identity.size) throw unavailable();
        // A byte budget ends before an incomplete code point. A tiny budget
        // still returns its first whole code point (at most four bytes).
        // Offsets inside a code point are rejected rather than realigned.
        const length = Math.min(request.length + 3, opened.identity.size - request.offset);
        const bytes = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          request.signal?.throwIfAborted();
          const result = await opened.handle.read(bytes, read, length - read, request.offset + read);
          if (result.bytesRead === 0) throw unavailable();
          read += result.bytesRead;
        }
        let byteLength = 0;
        while (byteLength < length && byteLength < request.length) {
          const first = bytes[byteLength]!;
          const width = first <= 0x7f ? 1 : first >= 0xc2 && first <= 0xdf ? 2 :
            first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
          if (!width || byteLength + width > length) throw unavailable();
          if (byteLength > 0 && byteLength + width > request.length) break;
          for (let index = 1; index < width; index++) {
            if ((bytes[byteLength + index]! & 0xc0) !== 0x80) throw unavailable();
          }
          byteLength += width;
        }
        // Preserve every code point, including a BOM at the start of any page.
        // The text must round-trip to the exact bytes covered by this digest.
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, byteLength));
        if (containsUnsafeTextControl(text)) throw unavailable();
        const sha256 = await hashFile(opened.handle, opened.identity.size, maxBytes, request.signal);
        await this.#assertOpenIdentity(opened, node);
        return { schema_version: 1 as const, text, offset: request.offset,
          byte_length: byteLength, total_bytes: opened.identity.size, sha256 };
      } finally { await opened.close(); }
    } catch (error) { throw closed(error); }
  }

  async searchRelative(request: {
    readonly scope: WorkspaceFileScopeV1; readonly relative_path: string;
    readonly query: string; readonly max_entries: number; readonly max_results: number;
    readonly allowsPath?: (path: string) => boolean;
    readonly canTraverse?: (path: string) => boolean;
  }) {
    try {
      if (typeof request.query !== "string" || request.query.length > 256 ||
          !Number.isSafeInteger(request.max_entries) || request.max_entries < 1 || request.max_entries > 5_000 ||
          !Number.isSafeInteger(request.max_results) || request.max_results < 1 || request.max_results > 200) throw unavailable();
      const scope = workspaceFileScopeSchema.parse(request.scope);
      const root = await this.#resolveRoot(scope);
      this.#synchronizeScope(root);
      let parent: DirectoryGrant = { identity: root.identity,nativeIdentity:root.nativeIdentity, relativePath: null };
      if (request.relative_path !== "") {
        const resolved = await this.#relativeNode(scope, request.relative_path, true);
        if (!sameRoot(root, resolved.root) || resolved.node.kind !== "directory") throw unavailable();
        parent = { identity: resolved.node.identity,nativeIdentity:resolved.node.nativeIdentity, relativePath: resolved.node.relativePath };
      }
      const queue = [parent];
      const matches: ProjectFileNodeV1[] = [];
      let visited = 0;
      let scanned = 0;
      let truncated = false;
      const release = this.#directoryScanLimiter.reserve();
      try {
        scan: while (queue.length > 0) {
          const directory = queue.shift()!;
          const entries = await this.#scan(root, directory);
          for (const entry of entries) {
            if (scanned >= request.max_entries || matches.length >= request.max_results) { truncated = true; break scan; }
            scanned += 1;
            if (request.allowsPath && !request.allowsPath(entry.relativePath)) {
              if (entry.kind === "directory" && request.canTraverse?.(entry.relativePath)) queue.push({ identity: entry.identity,nativeIdentity:entry.nativeIdentity, relativePath: entry.relativePath });
              continue;
            }
            visited += 1;
            const node = this.#grantNode(root, entry);
            if (entry.label.toLocaleLowerCase().includes(request.query.toLocaleLowerCase())) matches.push(node);
            if (entry.kind === "directory") queue.push({ identity: entry.identity,nativeIdentity:entry.nativeIdentity, relativePath: entry.relativePath });
          }
        }
        if (!sameRoot(root, await this.#resolveRoot(scope))) throw unavailable();
        return { schema_version: 1 as const, matches, visited, truncated };
      } finally { release(); }
    } catch (error) { throw closed(error); }
  }

  async #relativeNode(scopeValue: WorkspaceFileScopeV1, path: string, reportMissing=false): Promise<{ root: RootGrant; node: NodeGrant }> {
    if (typeof path !== "string" || path.length > 4096 || path.includes("\\") || path.includes("\0")) throw invalidNode();
    const segments = path.split("/");
    if (segments.length > 32 || segments.some((part) => part === "" || part === "." || part === ".." || isPrivate(part))) throw invalidNode();
    const scope = workspaceFileScopeSchema.parse(scopeValue);
    const root = await this.#resolveRoot(scope);
    this.#synchronizeScope(root);
    let parent: DirectoryGrant = { identity: root.identity,nativeIdentity:root.nativeIdentity, relativePath: null };
    let result: NodeGrant | undefined;
    const release = this.#directoryScanLimiter.reserve();
    try {
      for (const [index, segment] of segments.entries()) {
        const entries = await this.#scan(root, parent);
        const entry = entries.find((candidate) => candidate.label === segment);
        if (entry === undefined) {
          if(reportMissing){
            // #scan filters unsafe/unreadable entries. Only actual ENOENT under the same held parent is absence.
            try {await lstat(confinedTarget(root.canonical,segments.slice(0,index+1).join("/")));}
            catch(error){if(error&&typeof error==="object"&&"code" in error&&error.code==="ENOENT"){await this.#assertDirectoryGrant(parent,root);throw new SourcePathMissing();}throw error;}
          }
          throw unavailable();
        }
        const view = this.#grantNode(root, entry);
        result = this.#resolveNode(scope, view.node_id, root);
        if (index < segments.length - 1) {
          if (result.kind !== "directory") throw unavailable();
          parent = { identity: result.identity,nativeIdentity:result.nativeIdentity, relativePath: result.relativePath };
        }
      }
      if (result === undefined || !sameRoot(root, await this.#resolveRoot(scope))) throw unavailable();
      return { root, node: result };
    } finally { release(); }
  }

  /** Only the isolated browser host may consume these unsanitized responses. */
  async openBrowser(request: ProjectFileRequest): Promise<ProjectBrowserSource> {
    try {
      const parsed = parseFileRequest(request);
      const root = await this.#resolveRoot(parsed.scope);
      this.#synchronizeScope(root);
      const node = this.#resolveNode(parsed.scope, parsed.node_id, root);
      if (node.kind !== "file" || !/\.html?$/iu.test(node.label)) throw unavailable();
      const entry = workspaceRelativePathSchema.parse(node.relativePath);
      this.#assertProjectRoot(confinedTarget(root.canonical, entry));
      const initial = await this.#openNode(node, root, MAX_HTML_PREVIEW_BYTES);
      await initial.close();

      return createProjectBrowserSource(entry, async (relativePath, maximum, signal) => {
        workspaceRelativePathSchema.parse(relativePath);
        if (relativePath.split("/").some(isPrivate)) throw unavailable();
        this.#assertProjectRoot(confinedTarget(root.canonical, relativePath));
        const current = await this.#resolveRoot(root.scope, false);
        if (!sameRoot(current, root) || current.nativeIdentity !== root.nativeIdentity) throw unavailable();
        // Resolve linked resources directly under the pinned native root. Walking the
        // entire file tree for every image would also consume the panel's scan grants.
        const grant = relativePath === entry ? node : undefined;
        const file = await this.#openScopedFile(relativePath, root, maximum, signal, grant);
        return {
          size: file.identity.size,
          close: file.close,
          read: async (position, length, final) => {
            const bytes = await readExact(file.handle, length, position);
            if (final) await this.#assertOpenIdentity(file, grant);
            else await this.#assertOpenFileBinding(file, grant);
            return bytes;
          },
        };
      });
    } catch (error) { throw closed(error); }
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
      const html = extension === ".html" || extension === ".htm";
      if (html || TEXT_EXTENSIONS.has(extension)) {
        const assetManifest=node.label==="asset-manifest.v1.json"||node.label==="asset-transfer.v1.json";
        const maximum = html ? MAX_HTML_PREVIEW_BYTES : assetManifest ? 1_000_000 : MAX_TEXT_PREVIEW_BYTES;
        if (node.size === undefined || node.size > maximum) {
          return projectFilePreviewSchema.parse({
            kind: "unsupported",
            label: node.label,
            node_id: node.nodeId,
            schema_version: 1,
          });
        }
        const opened = await this.#openNode(node, root, maximum);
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
          if (html) {
            return projectFilePreviewSchema.parse({
              kind: "html",
              label: node.label,
              node_id: node.nodeId,
              schema_version: 1,
              html: staticHtmlPreview(text),
            });
          }
          return projectFilePreviewSchema.parse({
            kind: "text",
            label: node.label,
            node_id: node.nodeId,
            schema_version: 1,
            ...(assetManifest?(()=>{try{const parsed:unknown=JSON.parse(text),summary=summarizeAssetManifest(node.label==="asset-transfer.v1.json"&&parsed&&typeof parsed==="object"?Reflect.get(parsed,"manifest"):parsed);return summary?{asset_summary:summary}:{};}catch{return{};}})():{}),
            ...(text.length>MAX_TEXT_PREVIEW_BYTES?{truncated:true}:{}),
            text:text.slice(0,MAX_TEXT_PREVIEW_BYTES),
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
        const digest = await hashFile(opened.handle, opened.identity.size, maxPreviewBytes(mediaType));
        await this.#assertOpenIdentity(opened, node);
        return await this.#previewProtocol.grant({
          digest,
          identity: opened.identity,native_identity:opened.handle.identity,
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

  async reference(request: ProjectFileReferenceRequest, options?: { readonly expectedSha256: string; readonly maxBytes: number; readonly admit: () => Promise<void> } | { readonly purpose: VideoSourceImportPurpose }, signal?: AbortSignal): Promise<{
    readonly display_name: string;
    readonly resource: ResourceRef;
  }> {
    try {
      const boundary = options && "admit" in options ? options : undefined;
      const purpose = options && "purpose" in options ? options.purpose : undefined;
      const parsed = parseReferenceRequest(request);
      const root = await this.#resolveRoot(parsed.scope);
      this.#synchronizeScope(root);
      const node = this.#resolveNode(parsed.scope, parsed.node_id, root);
      if (node.kind !== "file") throw unavailable();
      const mediaType = resourceMediaType(extname(node.label).toLowerCase());
      if (mediaType === undefined) throw unavailable();
      const kind = assetMediaKindForMime(mediaType);
      const sourceLimit = purpose ? videoSourceFileLimit(node.label, purpose) : undefined;
      if (purpose && sourceLimit === undefined) throw unavailable();
      const maxBytes = boundary ? Math.min(boundary.maxBytes, assetMediaLimits[kind]) : sourceLimit ?? MAX_TASK_RESOURCE_BYTES;
      const opened = await this.#openNode(node, root, maxBytes, signal);
      try {
        if (boundary && opened.handle.sha256 !== boundary.expectedSha256) throw unavailable();
        await assertSupportedMedia(
          opened.handle,
          opened.identity.size,
          mediaType,
        );
        await this.#assertOpenIdentity(opened, node);
        const source: TaskResourceImportSource = {
          assertIdentity: () => this.#assertOpenIdentity(opened, node),
          ...(boundary ? { expectedDigest: boundary.expectedSha256, admit: boundary.admit } : {}),
          displayName: node.label,
          handle: opened.handle,
          mediaType,
        };
        let resource: ResourceRef;
        if (opened.identity.size > MAX_TASK_RESOURCE_BYTES) {
          if ((!boundary && !purpose) || (kind !== "video" && kind !== "audio" && kind !== "image") || !this.#resources.importProductionMedia) throw unavailable();
          resource = await this.#resources.importProductionMedia({
            task_id: parsed.task_id, kind, media_type: mediaType, byte_count: opened.identity.size,
            expected_digest: boundary?.expectedSha256 ?? opened.handle.sha256, display_name: node.label, purpose: "storage",
            // Native reads recheck the held path chain. Hash the whole source at admission boundaries.
            source: { read: (...args) => opened.handle.read(...args), stat: () => opened.handle.stat(), verify: () => this.#assertOpenFileBinding(opened, node) },
            admit: async () => { await this.#assertOpenIdentity(opened, node); await boundary?.admit(); },
          }, signal);
        } else {
          resource = await this.#resources.import(parsed.task_id, source, signal);
        }
        await this.#assertOpenIdentity(opened, node);
        if (resource.task_id !== parsed.task_id || (boundary && resource.digest !== boundary.expectedSha256)) throw unavailable();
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

  async #assertExternalAttachmentPath(path: string) {
    // Case-insensitive volumes can resolve a differently spelled project root.
    // Do not downgrade an ambiguous path to an external import.
    const fold = (value: string) => value.normalize("NFD").toLowerCase();
    const target = fold(path);
    const contains = (base: string) => containsPath(fold(base), target);
    if (contains(this.#globalWorkspaceRoot) || (this.#privateAppRoot && contains(this.#privateAppRoot)) ||
        (await this.#projects.list()).some(project => contains(project.root_path))) throw unavailable();
  }

  /** Workspace selections use the same grants as the file tree. An external
   * selection pins just the chosen file, never granting its parent or siblings. */
  async captureLocalAttachment(scope: WorkspaceFileScopeV1, path: string, signal: AbortSignal,
    authorize: (root: { root_identity: NativeFileIdentity; root_revision: number }) => Promise<void>,
    stage: (reader: Pick<NativeSourceReader,"read"|"size"|"sha256">) => Promise<void>) {
    signal.throwIfAborted();
    const root = await this.workspaceRoot(scope);
    if (!isAbsolute(path) || normalize(path) !== path || path.includes("\0") || /^[\\/]{2}/u.test(path)) throw unavailable();
    const canonical = await realpath(path);
    if (canonical !== path) throw unavailable();
    const inside = containsPath(root.canonical, canonical);
    const relativePath = inside ? relative(root.canonical, canonical).split(sep).join("/") : "";
    const segments = inside ? relativePath.split("/") : canonical.split(sep);
    if (segments.some(segment => segment.startsWith("."))) throw unavailable();
    if (!inside) await this.#assertExternalAttachmentPath(canonical);
    const metadata = await lstat(canonical);
    if (metadata.isDirectory() && !inside) throw Error("attachment_external_directory");
    if (!metadata.isDirectory()) {
      if (!metadata.isFile() || metadata.nlink !== 1 || !metadata.size) throw unavailable();
      const format = attachmentFormat(extname(path).toLowerCase());
      if (metadata.size > format.limit) throw Error("attachment_too_large");
    }
    if (inside) {
      const node_id = relativePath ? (await this.resolveRelativeNode(scope, relativePath)).node_id : null;
      return { kind: "workspace" as const, node_id };
    }
    const selected = { root_identity: root.root_identity, root_revision: root.revision };
    await authorize(selected);
    const label = basename(path), directory = dirname(path), extension = extname(label).toLowerCase();
    const format = attachmentFormat(extension);
    const nativeRoot = await this.#nativeSource.root(directory);
    const original = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const identity = fileIdentity(metadata);
      if (!sameFile(identity, await original.stat()) || await realpath(path) !== path) throw unavailable();
      const file = await this.#nativeSource.openFile({
        root: directory, rootIdentity: nativeRoot, relativePath: label, original, maxBytes: format.limit, signal,
      });
      try {
        const source = await this.#attachmentReader(file, extension, format.mediaType, signal);
        await stage(source);
        await file.verify();
        if (!sameFile(identity, await lstat(path)) || await realpath(path) !== path) throw unavailable();
        await this.#assertExternalAttachmentPath(path);
        const current = await this.workspaceRoot(scope);
        if (current.revision !== selected.root_revision || current.root_identity !== selected.root_identity) throw unavailable();
        return {
          display_name: label, kind: format.kind, media_type: format.mediaType,
          byte_count: source.size, digest: source.sha256, source_identity: file.identity,
          root_identity: selected.root_identity, root_revision: selected.root_revision,
        };
      } finally { await file.close(); }
    } finally { await original.close(); }
  }

  async #attachmentReader(file: NativeSourceReader, extension: string, mediaType: string, signal: AbortSignal) {
    if (isAttachmentDocument(extension)) return extractAttachmentText(this.#documentRuntimeRoot, extension, file, signal);
    if (mediaType === "text/plain") {
      const text = new TextDecoder("utf-8",{fatal:true}).decode(await readExact(file, file.size));
      if (text.includes("\0")) throw unavailable();
    } else await assertSupportedMedia(file, file.size, mediaType);
    return file;
  }

  /** Bounded native selection proof for the durable creation composer. No planning document is published. */
  async captureCreationFile(request:{scope:WorkspaceFileScopeV1;node_id:string|null},signal:AbortSignal=new AbortController().signal,authorize?:(source:{scope:WorkspaceFileScopeV1;relative_path:string;root_identity:NativeFileIdentity;root_revision:number})=>Promise<void>){
    if(request.node_id===null&&!plainExactObject(request,["node_id","scope"]))throw invalidNode();
    const parsed=request.node_id===null?{scope:workspaceFileScopeSchema.parse(request.scope),node_id:null}:parseFileRequest(request),root=await this.#resolveRoot(parsed.scope);this.#synchronizeScope(root);
    const node=parsed.node_id===null?this.#creationRootNode(root):this.#resolveNode(parsed.scope,parsed.node_id,root),extension=extname(node.label).toLowerCase();
    if(node.kind==="directory"){
      await authorize?.({scope:root.scope,relative_path:node.relativePath,root_identity:root.nativeIdentity,root_revision:root.revision});
      await this.#assertDirectory(node,root);signal.throwIfAborted();
      const descriptor=creationDirectoryDescriptor(node.relativePath,root.nativeIdentity,root.revision,node.nativeIdentity),bytes=Buffer.from(`${canonicalCreationValue(descriptor)}\n`);
      return {digest:createHash("sha256").update(bytes).digest("hex"),display_name:node.label,kind:"directory" as const,scope:root.scope,relative_path:node.relativePath,root_identity:root.nativeIdentity,root_revision:root.revision,source_identity:node.nativeIdentity,media_type:"application/json",byte_count:bytes.length};
    }
    if(node.kind!=="file")throw unavailable();
    const {kind,mediaType,limit}=attachmentFormat(extension);
    await authorize?.({scope:root.scope,relative_path:node.relativePath,root_identity:root.nativeIdentity,root_revision:root.revision});
    const opened=await this.#openNode(node,root,limit,signal);
    try{
      signal.throwIfAborted();
      const source=await this.#attachmentReader(opened.handle,extension,mediaType,signal);
      const digest=await hashFile(source,source.size,limit,signal);
      await this.#assertOpenIdentity(opened,node);signal.throwIfAborted();
      return {digest,display_name:node.label,kind,scope:root.scope,relative_path:node.relativePath,root_identity:root.nativeIdentity,root_revision:root.revision,source_identity:node.nativeIdentity,media_type:mediaType,byte_count:source.size,
        ...(isAttachmentDocument(extension)?{source_digest:opened.handle.sha256}:{})};
    }finally{await opened.close();}
  }

  /** Reopen only the exact selected native file, then publish a task-owned immutable copy. */
  async materializeCreationFile(capture:import("@onepix/persistence").CreationFileCapture,taskId:string,admit:()=>Promise<void>,signal:AbortSignal){
    signal.throwIfAborted();await admit();
    const resolved=capture.relative_path===""?await this.#resolveRoot(capture.reference.scope):undefined;
    const {root,node}=resolved?{root:resolved,node:this.#creationRootNode(resolved)}:await this.#relativeNode(capture.reference.scope,capture.relative_path);
    if(root.nativeIdentity!==capture.root_identity||root.revision!==capture.root_revision||node.nativeIdentity!==capture.source_identity||node.label!==capture.reference.display_name)throw unavailable();
    if(capture.reference.kind==="directory"){
      if(node.kind!=="directory"||!this.#resources.putJson)throw unavailable();
      await this.#assertDirectory(node,root);signal.throwIfAborted();await admit();
      const resource=await this.#resources.putJson(taskId,creationDirectoryDescriptor(node.relativePath,root.nativeIdentity,root.revision,node.nativeIdentity),signal,admit);
      await this.#assertDirectory(node,root);signal.throwIfAborted();await admit();
      if(resource.task_id!==taskId||resource.digest!==capture.reference.digest)throw unavailable();
      return resource;
    }
    if(node.kind!=="file")throw unavailable();
    if (capture.byte_count > MAX_TASK_RESOURCE_BYTES) {
      if (capture.reference.kind === "text" || capture.byte_count > creationFileByteLimit(capture.media_type)) throw unavailable();
      const imported = await this.reference({scope:root.scope, node_id:node.nodeId, task_id:taskId}, {
        expectedSha256:capture.reference.digest, maxBytes:capture.byte_count, admit,
      }, signal);
      return imported.resource;
    }
    const extension=extname(node.label).toLowerCase();
    const opened=await this.#openNode(node,root,attachmentFormat(extension).limit,signal);
    try{
      if(capture.source_digest && opened.handle.sha256!==capture.source_digest)throw unavailable();
      const handle=isAttachmentDocument(extension)?await extractAttachmentText(this.#documentRuntimeRoot,extension,opened.handle,signal):opened.handle;
      if(handle.size!==capture.byte_count || handle.sha256!==capture.reference.digest)throw unavailable();
      const source:TaskResourceImportSource={assertIdentity:()=>this.#assertOpenIdentity(opened,node),expectedDigest:capture.reference.digest,admit,displayName:node.label,handle,mediaType:capture.media_type};
      const resource=capture.reference.kind==="text"?await this.#resources.importDocument?.(taskId,source,signal):await this.#resources.import(taskId,source,signal);
      if(!resource||resource.task_id!==taskId||resource.digest!==capture.reference.digest)throw unavailable();
      await this.#assertOpenIdentity(opened,node);signal.throwIfAborted();await admit();return resource;
    }finally{await opened.close();}
  }

  /** Canonical JSON is a bounded owned resource, not a preview/media reference or a source permission. */
  async referenceJson(request:ProjectFileReferenceRequest,boundary:{readonly expectedSha256:string;readonly maxBytes:number;readonly admit:()=>Promise<void>}):Promise<{readonly display_name:string;readonly resource:ResourceRef}>{
    try{
      const parsed=parseReferenceRequest(request),root=await this.#resolveRoot(parsed.scope);this.#synchronizeScope(root);const node=this.#resolveNode(parsed.scope,parsed.node_id,root);
      if(node.kind!=="file"||![".json",".txt",".md",".srt"].includes(extname(node.label).toLowerCase())||!this.#resources.importProductionMedia)throw unavailable();
      const opened=await this.#openNode(node,root,Math.min(boundary.maxBytes,1_000_000));
      try{
        await boundary.admit();await this.#assertOpenIdentity(opened,node);const resource=await this.#resources.importProductionMedia({task_id:parsed.task_id,kind:extname(node.label).toLowerCase()===".json"?"json":"document",media_type:extname(node.label).toLowerCase()===".json"?"application/json":"text/plain",byte_count:opened.identity.size,expected_digest:boundary.expectedSha256,display_name:node.label,purpose:"storage",source:{read:(...args)=>opened.handle.read(...args),stat:()=>opened.handle.stat(),verify:()=>this.#assertOpenIdentity(opened,node)},admit:boundary.admit});
        await this.#assertOpenIdentity(opened,node);if(resource.task_id!==parsed.task_id||resource.digest!==boundary.expectedSha256)throw unavailable();return projectResourceValueSchema.parse({display_name:node.label,resource});
      }finally{await opened.close();}
    }catch(error){throw closed(error);}
  }

  /** Document bytes use the same held-node authority but a separate bounded resource facet. */
  async referenceDocument(request:ProjectFileReferenceRequest,boundary:{readonly expectedSha256:string;readonly maxBytes:number;readonly admit:()=>Promise<void>}):Promise<{readonly display_name:string;readonly resource:ResourceRef}>{
    try{
      const parsed=parseReferenceRequest(request),root=await this.#resolveRoot(parsed.scope);this.#synchronizeScope(root);
      const node=this.#resolveNode(parsed.scope,parsed.node_id,root),extension=extname(node.label).toLowerCase();
      const mediaType=extension===".pdf"?"application/pdf":extension===".docx"?"application/vnd.openxmlformats-officedocument.wordprocessingml.document":undefined;
      if(node.kind!=="file"||!mediaType)throw unavailable();
      const opened=await this.#openNode(node,root,Math.min(boundary.maxBytes,20*1024*1024));
      try{
        const signature=new Uint8Array(8),{bytesRead}=await opened.handle.read(signature,0,8,0);
        if(bytesRead<8||(mediaType==="application/pdf"?(bytesRead<8||ascii(signature,0,5)!=="%PDF-"):(signature[0]!==0x50||signature[1]!==0x4b||signature[2]!==3||signature[3]!==4)))throw unavailable();
        await this.#assertOpenIdentity(opened,node);
        if(!this.#resources.importDocument)throw unavailable();
        const resource=await this.#resources.importDocument(parsed.task_id,{assertIdentity:()=>this.#assertOpenIdentity(opened,node),expectedDigest:boundary.expectedSha256,admit:boundary.admit,displayName:node.label,handle:opened.handle,mediaType});
        await this.#assertOpenIdentity(opened,node);return projectResourceValueSchema.parse({display_name:node.label,resource});
      }finally{await opened.close();}
    }catch(error){throw closed(error);}
  }

  /** Existing human-selected node grant; this read facet publishes no document or invocation authority. */
  async planningFileSource(request:ProjectFileRequest){
    const parsed=parseFileRequest(request),root=await this.#resolveRoot(parsed.scope);
    this.#synchronizeScope(root);
    const node=this.#resolveNode(parsed.scope,parsed.node_id,root);
    if(node.kind!=="file"||!AGENT_EXTENSIONS.has(extname(node.label).toLowerCase())||node.size===undefined||node.size>MAX_AGENT_DOCUMENT_BYTES)throw unavailable();
    const identity=node.identity as ProjectFileIdentity;
    const proof=createHash("sha256").update(JSON.stringify([parsed.scope.kind,parsed.scope.kind==="project"?parsed.scope.project_id:null,root.revision,String(root.identity.dev),String(root.identity.ino),node.nodeId,node.relativePath,node.label,String(identity.dev),String(identity.ino),identity.nlink,identity.size])).digest("hex");
    return {proof,node_id:node.nodeId,scope:parsed.scope,read:async()=>{
      if(!sameRoot(root,await this.#resolveRoot(parsed.scope)))throw unavailable();
      const opened=await this.#openNode(node,root,MAX_AGENT_DOCUMENT_BYTES);
      try{
        await this.#assertOpenIdentity(opened,node);
        const bytes=await readExact(opened.handle,opened.identity.size);
        await this.#assertOpenIdentity(opened,node);
        if(!sameRoot(root,await this.#resolveRoot(parsed.scope)))throw unavailable();
        return {bytes,display_name:node.label,scope:parsed.scope.kind==="global"?"user:global" as const:`project:${parsed.scope.project_id}` as const};
      }finally{await opened.close();}
    }};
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

  invalidatePaths(scopeValue: WorkspaceFileScopeV1, pathValues: readonly string[]): void {
    const scope = workspaceFileScopeSchema.parse(scopeValue), key = scopeKey(scope);
    if (pathValues.length < 1 || pathValues.length > 4) throw invalidNode();
    const paths = pathValues.map(value => workspaceRelativePathSchema.parse(value));
    for (const [id, node] of this.#nodes) {
      if (node.root.scopeKey !== key || !paths.some(path => node.relativePath === path || node.relativePath.startsWith(`${path}/`))) continue;
      this.#nodes.delete(id);
      this.#nodeIdsByPath.delete(nodePathKey(node.root, node.relativePath));
      this.#indexedNodeCounts.set(indexedRootKey(node.root), Math.max(0, this.#indexedNodeCount(node.root) - 1));
    }
    // Retire snapshots only for changed parents or removed/replaced subtrees.
    // Unrelated loaded branches retain their pagination capabilities.
    for (const [id, cursor] of this.#cursors) {
      if (cursor.root.scopeKey !== key) continue;
      const parent = cursor.parent.relativePath ?? "";
      if (paths.some(path => {
        const changedParent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
        return parent === changedParent || parent === path || parent.startsWith(`${path}/`);
      })) this.#cursors.delete(id);
    }
    this.#previewProtocol.invalidateScope(scope);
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

  async #resolveRoot(scope: WorkspaceFileScopeV1,verifyNative=true): Promise<RootGrant> {
    let rootPath: string;
    let nativeIdentity: NativeFileIdentity;
    let revision: number;
    if (scope.kind === "global") {
      if(this.#globalRootIdentity===undefined)throw unavailable();
      rootPath = this.#globalWorkspaceRoot;
      nativeIdentity = this.#globalRootIdentity;
      revision = 0;
    } else {
      const project = await this.#projects.get(scope.project_id);
      if (project === undefined) throw unavailable();
      rootPath = validateRootInput(project.root_path);
      nativeIdentity = nativeFileIdentitySchema.parse(project.root_identity);
      revision = project.revision;
    }
    if (!Number.isSafeInteger(revision) || revision < 0) throw unavailable();
    const metadata = await lstat(rootPath);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw unavailable();
    const canonical = await realpath(rootPath);
    if (canonical !== rootPath) throw unavailable();
    if (scope.kind === "project") this.#assertProjectRoot(canonical);
    if(verifyNative)await this.#nativeSource.root(canonical,nativeIdentity);
    return Object.freeze({
      nativeIdentity,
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

  async #scan(root: RootGrant, parent: DirectoryGrant, lookup?: { readonly name: string; readonly signal: AbortSignal | undefined }): Promise<readonly ScannedEntry[]> {
    let directory: OpenedDirectory | undefined;
    try {
      const directoryPath = parent.relativePath === null
        ? root.canonical
        : confinedTarget(root.canonical, parent.relativePath);
      directory = await this.#openDirectory(directoryPath, parent, root);
      const scanned: ScannedEntry[] = [];
      await this.#beforeDirectoryEnumeration?.(directory.handle);
      const enumerated = lookup === undefined
        ? await this.#enumerateDirectory(directoryPath)
        : await enumerateBoundDirectory(directoryPath, lookup.name, lookup.signal);
      if (!sameDirectory(parent.identity, enumerated.identity)) throw unavailable();
      const candidates: string[] = [];
      let prospectiveDistinct = this.#indexedNodeCount(root);
      for (const name of enumerated.names) {
        if (isPrivate(name)) continue;
        const relativePath = parent.relativePath === null
          ? name
          : `${parent.relativePath}/${name}`;
        if (lookup === undefined && !this.#nodeIdsByPath.has(nodePathKey(root, relativePath))) {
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
        const nativeEntry=await directory.native.entry(name,metadata.isDirectory()?"directory":"file");
        const nativeIdentity=nativeEntry.identity;
        if(!metadata.isDirectory()&&metadata.size!==nativeEntry.size)throw unavailable();
        if (metadata.isDirectory()) {
          scanned.push(Object.freeze({
            identity: directoryIdentity(metadata),nativeIdentity,
            kind: "directory",
            label: name,
            relativePath,
          }));
        } else {
          const mediaType = resourceMediaType(extname(name).toLowerCase());
          scanned.push(Object.freeze({
            identity: fileIdentity(metadata),nativeIdentity,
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
    access?: { readonly parent_path: string; readonly allowsPath: (path: string) => boolean },
  ): Promise<ProjectFilePageV1> {
    if (request.parent_node_id !== null || request.cursor === null || !CURSOR_ID.test(request.cursor)) {
      throw invalidNode();
    }
    const cursor = this.#cursors.get(request.cursor);
    this.#cursors.delete(request.cursor);
    if (cursor === undefined || !sameRoot(cursor.root, root)) throw invalidNode();
    if (access && (cursor.parent.relativePath ?? "") !== access.parent_path) throw invalidNode();
    await this.#assertDirectoryGrant(cursor.parent, root);
    return this.#page(root, cursor.parent, access ? cursor.remaining.filter(entry => access.allowsPath(entry.relativePath)) : cursor.remaining);
  }

  #grantNode(root: RootGrant, entry: ScannedEntry): ProjectFileNodeV1 {
    const pathKey = nodePathKey(root, entry.relativePath);
    const existingId = this.#nodeIdsByPath.get(pathKey);
    if (existingId !== undefined) {
      const existing = this.#nodes.get(existingId);
      if (
        existing === undefined ||
        existing.kind !== entry.kind ||
        existing.nativeIdentity!==entry.nativeIdentity ||
        !sameEntryIdentity(existing, entry)
      ) {
        // Retire stale IDs rather than granting old references new content.
        this.#nodes.delete(existingId);
        this.#nodeIdsByPath.delete(pathKey);
        this.#indexedNodeCounts.set(indexedRootKey(root), Math.max(0, this.#indexedNodeCount(root) - 1));
        this.#previewProtocol.invalidateScope(root.scope);
      } else {
        return nodeView(existing);
      }
    }
    if (this.#indexedNodeCount(root) >= MAX_INDEXED_NODES_PER_PROJECT) throw scanLimit();
    const nodeId = this.#nextUniqueNodeId();
    const grant: NodeGrant = Object.freeze({
      identity: entry.identity,nativeIdentity:entry.nativeIdentity,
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
    let native:Awaited<ReturnType<NativeSourceClient["openMetadata"]>>|undefined;
    try {
      this.#beforeDirectoryOpen?.();
      handle = await open(path, constants.O_RDONLY | directoryFlag() | noFollowFlag());
      const opened = await handle.stat();
      if (!opened.isDirectory() || !sameDirectory(parent.identity, opened)) throw unavailable();
      native=await this.#nativeSource.openMetadata({root:root.canonical,rootIdentity:root.nativeIdentity,...(parent.relativePath===null?{}:{relativePath:parent.relativePath}),original:handle,kind:"directory"});
      if(native.identity!==parent.nativeIdentity)throw unavailable();
      const originalNative=native;
      const result = {
        native:originalNative,
        close: async () => {
          await originalNative.close();
          await handle?.close().catch(() => undefined);
          handle = undefined;
        },
        handle,
        path,
      };
      await this.#assertOpenDirectory(result, parent, root);
      return result;
    } catch {
      await native?.close();
      await handle?.close().catch(() => undefined);
      throw unavailable();
    }
  }

  async #assertOpenDirectory(
    opened: OpenedDirectory,
    parent: DirectoryGrant,
    root: RootGrant,
  ): Promise<void> {
    await opened.native.verify();
    if(opened.native.identity!==parent.nativeIdentity)throw unavailable();
    const [handleMetadata, pathMetadata, currentRoot] = await Promise.all([
      opened.handle.stat(),
      lstat(opened.path),
      this.#resolveRoot(root.scope,false),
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

  async #assertDirectory(node:NodeGrant,root:RootGrant):Promise<void>{
    const directory=await this.#openDirectory(node.relativePath===""?root.canonical:confinedTarget(root.canonical,node.relativePath),{identity:node.identity,nativeIdentity:node.nativeIdentity,relativePath:node.relativePath||null},root);await directory.close();
  }

  #creationRootNode(root:RootGrant):NodeGrant{return {nativeIdentity:root.nativeIdentity,identity:root.identity,kind:"directory",label:basename(root.canonical),nodeId:"",relativePath:"",root};}

  async #openNode(node: NodeGrant, root: RootGrant, maxBytes: number, signal?:AbortSignal): Promise<OpenedAuthorizedFile> {
    return this.#openScopedFile(node.relativePath, root, maxBytes, signal, node);
  }

  async #openScopedFile(
    relativePath: string, root: RootGrant, maxBytes: number, signal: AbortSignal | undefined, node: NodeGrant | undefined,
  ): Promise<OpenedAuthorizedFile> {
    const path = confinedTarget(root.canonical, relativePath);
    const before = await lstat(path);
    if (
      before.isSymbolicLink() ||
      !before.isFile() ||
      before.nlink !== 1 ||
      !Number.isSafeInteger(before.size) ||
      before.size < 0 ||
      before.size > maxBytes ||
      (node !== undefined && !sameFile(node.identity as ProjectFileIdentity, before)) ||
      (await realpath(path)) !== path
    ) {
      throw unavailable();
    }
    let handle: FileHandle | undefined;
    let native: (NativeSourceReader & {close():Promise<void>}) | undefined;
    try {
      handle = await open(path, constants.O_RDONLY | noFollowFlag());
      const opened = fileIdentity(await handle.stat());
      if (!sameFile(opened, before)) throw unavailable();
      native = await this.#nativeSource.openFile({root:root.canonical,rootIdentity:root.nativeIdentity,relativePath,original:handle,maxBytes:Math.min(maxBytes,1073741824),...(signal?{signal}:{})});
      if (node !== undefined && native.identity !== node.nativeIdentity) throw unavailable();
      const original=handle;
      const reader=native;
      const result: OpenedAuthorizedFile = {
        close: async () => {
          try { await reader.close(); }
          finally {
            await handle?.close();
            handle = undefined;
          }
        },
        handle: reader,
        original,
        identity: opened,
        path,
        root,
      };
      await this.#assertOpenIdentity(result, node);
      return result;
    } catch {
      await native?.close();
      await handle?.close().catch(() => undefined);
      throw unavailable();
    }
  }

  async #assertOpenIdentity(opened: OpenedAuthorizedFile, node: NodeGrant | undefined): Promise<void> {
    await opened.handle.verify();
    await this.#assertOpenFileBinding(opened, node);
  }

  async #assertOpenFileBinding(opened: OpenedAuthorizedFile, node: NodeGrant | undefined): Promise<void> {
    const [handleMetadata, pathMetadata, currentRoot] = await Promise.all([
      opened.original.stat(),
      lstat(opened.path),
      this.#resolveRoot(opened.root.scope,false),
    ]);
    if (
      pathMetadata.isSymbolicLink() ||
      !pathMetadata.isFile() ||
      pathMetadata.nlink !== 1 ||
      !handleMetadata.isFile() ||
      handleMetadata.nlink !== 1 ||
      !sameFile(opened.identity, handleMetadata) ||
      !sameFile(opened.identity, pathMetadata) ||
      (node !== undefined && !sameFile(opened.identity, node.identity as ProjectFileIdentity)) ||
      currentRoot.nativeIdentity !== opened.root.nativeIdentity ||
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
    case ".mov": return "video/quicktime";
    default: return undefined;
  }
}

/** Native file admission uses the exact selected format and its provider byte limit. */
export function videoSourceFileLimit(filename: string, purpose: VideoSourceImportPurpose): number | undefined {
  const mediaType = resourceMediaType(extname(filename).toLowerCase());
  const kind = mediaType?.split("/")[0];
  if (kind !== "audio" && kind !== "image" && kind !== "video") return undefined;
  const policy = videoSourceImportPolicy(purpose,kind);
  return policy?.mediaTypes.some(mime => mime === mediaType) ? policy.maxBytes : undefined;
}

function attachmentFormat(extension: string) {
  const document = isAttachmentDocument(extension);
  if (document || TEXT_EXTENSIONS.has(extension) || extension === ".srt" || extension === ".vtt") {
    return {kind: "text" as const, mediaType: "text/plain", limit: document ? attachmentDocumentLimit : attachmentTextLimit};
  }
  const mediaType = resourceMediaType(extension);
  if (!mediaType) throw Error("attachment_unsupported");
  const kind = mediaType.split("/")[0];
  if (kind !== "image" && kind !== "audio" && kind !== "video") throw Error("attachment_unsupported");
  return {kind, mediaType, limit: creationFileByteLimit(mediaType)} as const;
}

function resourceMediaType(extension: string): string | undefined {
  const preview = previewMediaType(extension);
  if (preview !== undefined) return preview;
  switch (extension) {
    case ".aac": return "audio/aac";
    case ".flac": return "audio/flac";
    case ".gif": return "image/gif";
    case ".bmp": return "image/bmp";
    case ".heic": return "image/heic";
    case ".heif": return "image/heif";
    case ".tif":
    case ".tiff": return "image/tiff";
    case ".m4a": return "audio/mp4";
    case ".mkv": return "video/x-matroska";
    case ".mp3": return "audio/mpeg";
    case ".ogg": return "audio/ogg";
    case ".wav": return "audio/wav";
    case ".webm": return "video/webm";
    default: return undefined;
  }
}

function maxPreviewBytes(mediaType: ProjectPreviewMediaType): number {
  return mediaType.startsWith("video/") ? 128 * 1_024 * 1_024 : 20 * 1_024 * 1_024;
}

async function readExact(handle: Pick<NativeSourceReader,"read">, size: number, position = 0): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, position + offset);
    if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0) throw unavailable();
    offset += bytesRead;
  }
  return bytes;
}

async function hashFile(handle: Pick<NativeSourceReader,"read">, size: number, maxBytes: number, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) throw unavailable();
  const hash = createHash("sha256");
  const chunk = new Uint8Array(Math.min(64 * 1_024, Math.max(1, size)));
  let offset = 0;
  while (offset < size) {
    signal?.throwIfAborted();
    const length = Math.min(chunk.byteLength, size - offset);
    const { bytesRead } = await handle.read(chunk, 0, length, offset);
    if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > length) throw unavailable();
    signal?.throwIfAborted();
    hash.update(chunk.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

async function assertSupportedMedia(
  handle: Pick<NativeSourceReader,"read">,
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
    case "image/bmp": return bytes.length >= 14 && ascii(bytes, 0, 2) === "BM";
    case "image/tiff": return bytes.length >= 4 && (
      (ascii(bytes, 0, 2) === "II" && (bytes[2] === 42 || bytes[2] === 43) && bytes[3] === 0) ||
      (ascii(bytes, 0, 2) === "MM" && bytes[2] === 0 && (bytes[3] === 42 || bytes[3] === 43))
    );
    case "image/heic":
    case "image/heif": return bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp" &&
      ["mif1", "msf1", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"].includes(ascii(bytes, 8, 12));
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
    case "video/quicktime": return videoTypeFromSignature(bytes) === mediaType;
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

function creationDirectoryDescriptor(relative_path:string,rootIdentity:NativeFileIdentity,rootRevision:number,sourceIdentity:NativeFileIdentity){
  return {schema_version:1,kind:"directory",relative_path,identity_digest:createHash("sha256").update(canonicalCreationValue([rootIdentity,rootRevision,sourceIdentity])).digest("hex")};
}

function assertConfined(root: string, candidate: string): void {
  const confined = relative(root, candidate);
  if (confined === "" || confined.startsWith("..") || isAbsolute(confined)) throw unavailable();
}

function containsPath(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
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

async function enumerateBoundDirectory(path: string, exactName?: string, signal?: AbortSignal): Promise<BoundDirectoryEnumeration> {
  const script = [
    "const fs=require('node:fs');",
    "const exact=process.argv[1];",
    "const first=fs.statSync('.');",
    "fs.writeSync(1,JSON.stringify({dev:String(first.dev),ino:String(first.ino)})+'\\n');",
    "const directory=fs.opendirSync('.');let count=0;let entry;",
    "while((entry=directory.readSync())!==null){",
    "if(exact!==undefined){if(entry.name===exact){fs.writeSync(1,JSON.stringify(entry.name)+'\\n');break;}continue;}",
    "if(++count>5000){directory.closeSync();process.exit(76);}",
    "fs.writeSync(1,JSON.stringify(entry.name)+'\\n');}",
    "directory.closeSync();",
    "const second=fs.statSync('.');",
    "if(first.dev!==second.dev||first.ino!==second.ino)process.exit(75);",
  ].join("");
  const output = await new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["-e", script, ...(exactName === undefined ? [] : ["--", exactName])],
      {
        cwd: path,
        encoding: "utf8",
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        maxBuffer: 2 * 1_024 * 1_024,
        timeout: 30_000,
        ...(signal === undefined ? {} : { signal }),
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
    (exactName === undefined ? names.length > MAX_INDEXED_NODES_PER_PROJECT : names.length > 1 || names.some(name => name !== exactName)) ||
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
  if (error instanceof SourcePathMissing) return new ProjectFileServiceError("PROJECT_FILE_NOT_FOUND");
  return error instanceof ProjectFileServiceError ? error : unavailable();
}
