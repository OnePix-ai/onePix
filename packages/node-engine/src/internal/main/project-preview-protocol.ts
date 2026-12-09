import {videoTypeFromSignature,nativeFileIdentitySchema,type NativeFileIdentity} from "@onepix/domain";
import type {NativeSourceClient,NativeSourceReader} from "../native-fs-guard/source-client.js";
import { createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative } from "node:path";

import {
  projectFilePreviewSchema,
  type ProjectFilePreviewV1,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import type { ProjectRepository } from "@onepix/persistence";

import type { ProtocolHandler, ProtocolRequest } from "./protocols.js";
import {
  isReadMethod,
  prepareByteRange,
  preparedBytesResponse,
  protocolResponse,
} from "./protocols/render-protocol.js";

const GRANT_TTL_MS = 5 * 60_000;
const READ_CHUNK_BYTES = 64 * 1_024;
const MAX_IMAGE_BYTES = 20 * 1_024 * 1_024;
const MAX_VIDEO_BYTES = 128 * 1_024 * 1_024;
const DEFAULT_MAX_ACTIVE_GRANTS_GLOBAL = 512;
const DEFAULT_MAX_ACTIVE_GRANTS_PER_SCOPE = 128;
const DEFAULT_MAX_RECENT_IDS = 1_024;
const MAX_ID_ATTEMPTS = 16;
const PREVIEW_ID = /^project_preview_[a-z0-9]{26}$/u;
const NODE_ID = /^project_node_[a-z0-9]{26}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;

export type ProjectPreviewMediaType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "video/quicktime" | "video/mp4" | "audio/wav" | "audio/mpeg" | "audio/mp4";

export interface ProjectFileIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly nlink: number;
  readonly size: number;
}

export interface ProjectPreviewGrantInput {
  readonly native_identity:NativeFileIdentity;
  readonly digest: string;
  readonly identity: ProjectFileIdentity;
  readonly media_type: ProjectPreviewMediaType;
  readonly node_id: string;
  readonly relative_path: string;
  readonly scope: WorkspaceFileScopeV1;
  readonly scope_revision: number;
  readonly size: number;
}

interface ManagedPreviewLocation {
  readonly path: string;
  readonly identity: NativeFileIdentity;
  readonly revision: number;
  readonly relativePath: string;
}

interface ProjectPreviewProtocolDependencies {
  readonly nativeSource:Pick<NativeSourceClient,"root"|"openFile">;
  readonly globalRootIdentity:NativeFileIdentity|undefined;
  readonly clock?: { now(): Date };
  readonly globalWorkspaceRoot: string;
  readonly nextPreviewId?: () => string;
  readonly maxActiveGrantsGlobal?: number;
  readonly maxActiveGrantsPerScope?: number;
  readonly maxRecentIds?: number;
  readonly projects: ProjectRepository;
}

interface ScopeRoot {
  readonly nativeIdentity:NativeFileIdentity;
  readonly canonical: string;
  readonly identity: DirectoryIdentity;
  readonly revision: number;
}

interface DirectoryIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

interface PreviewRecord {
  readonly nativeIdentity:NativeFileIdentity;
  readonly digest: string;
  readonly expiresAt: number;
  readonly extension: "jpg" | "mov" | "mp4" | "png" | "webp" | "wav" | "mp3" | "m4a";
  readonly file: ProjectFileIdentity;
  readonly id: string;
  readonly mediaType: ProjectPreviewMediaType;
  readonly nodeId: string;
  readonly relativePath: string;
  readonly resolveRoot: () => Promise<ScopeRoot>;
  readonly root: ScopeRoot;
  readonly scope: WorkspaceFileScopeV1;
  readonly source: "workspace" | "material";
  readonly size: number;
}

interface ParsedPreviewUrl {
  readonly digest?: string;
  readonly extension?: string;
  readonly id?: string;
  readonly status: "malformed" | "not-found" | "ok";
}

interface VerifiedRead {
  readonly body: Uint8Array<ArrayBuffer> | null;
  readonly file: ProjectFileIdentity;
  readonly root: ScopeRoot;
}

export class ProjectPreviewProtocol {
  static readonly privilegedScheme = Object.freeze({
    privileges: Object.freeze({ secure: true, standard: true, stream: true, corsEnabled: true }),
    scheme: "onepix-project",
  });

  readonly #clock: { now(): Date };
  readonly #nativeSource:ProjectPreviewProtocolDependencies["nativeSource"];
  readonly #globalRootIdentity:NativeFileIdentity|undefined;
  readonly #globalWorkspaceRoot: string;
  #lastNow = 0;
  readonly #maxActiveGrantsGlobal: number;
  readonly #maxActiveGrantsPerScope: number;
  readonly #maxRecentIds: number;
  readonly #nextPreviewId: () => string;
  readonly #pending = new Map<string, string>();
  readonly #projects: ProjectRepository;
  readonly #quarantineCurrent: Uint8Array;
  #quarantineEpochStartedAt: number;
  readonly #quarantinePrevious: Uint8Array;
  readonly #records = new Map<string, PreviewRecord>();

  constructor(dependencies: ProjectPreviewProtocolDependencies) {
    this.#nativeSource=dependencies.nativeSource;this.#globalRootIdentity=dependencies.globalRootIdentity===undefined?undefined:nativeFileIdentitySchema.parse(dependencies.globalRootIdentity);
    this.#clock = dependencies.clock ?? { now: () => new Date() };
    this.#globalWorkspaceRoot = validatedRootInput(dependencies.globalWorkspaceRoot);
    this.#nextPreviewId = dependencies.nextPreviewId ?? defaultPreviewId;
    this.#projects = dependencies.projects;
    this.#maxActiveGrantsGlobal = boundedPositiveInteger(
      dependencies.maxActiveGrantsGlobal,
      DEFAULT_MAX_ACTIVE_GRANTS_GLOBAL,
    );
    this.#maxActiveGrantsPerScope = boundedPositiveInteger(
      dependencies.maxActiveGrantsPerScope,
      DEFAULT_MAX_ACTIVE_GRANTS_PER_SCOPE,
    );
    this.#maxRecentIds = boundedPositiveInteger(
      dependencies.maxRecentIds,
      DEFAULT_MAX_RECENT_IDS,
    );
    this.#quarantineCurrent = new Uint8Array(this.#maxRecentIds);
    this.#quarantinePrevious = new Uint8Array(this.#maxRecentIds);
    this.#quarantineEpochStartedAt = this.#now();
  }

  readonly handle: ProtocolHandler = (request) => this.#respond(request);

  async grant(input: ProjectPreviewGrantInput) {
    try {
      const snapshot = snapshotGrant(input);
      return await this.#grant(snapshot, () => this.#resolveRoot(snapshot.scope), "workspace");
    } catch {
      throw unavailable();
    }
  }

  /** Main supplies a resolver bound to an exact admitted publication and entry. */
  async grantMaterial(
    input: Omit<ProjectPreviewGrantInput, "relative_path" | "scope_revision">,
    locate: () => Promise<ManagedPreviewLocation>,
  ) {
    try {
      const location = await locate();
      const snapshot = snapshotGrant({
        ...input, relative_path: location.relativePath, scope_revision: location.revision,
      });
      return await this.#grant(snapshot, async () => {
        const fresh = await locate();
        if (fresh.relativePath !== snapshot.relative_path) throw unavailable();
        return this.#validateRoot(fresh.path, fresh.identity, fresh.revision);
      }, "material");
    } catch {
      throw unavailable();
    }
  }

  async #grant(
    snapshot: ProjectPreviewGrantInput,
    resolveRoot: () => Promise<ScopeRoot>,
    source: PreviewRecord["source"],
  ): Promise<Extract<ProjectFilePreviewV1, { readonly kind: "media" }>> {
    try {
      const root = await resolveRoot();
      if (root.revision !== snapshot.scope_revision) throw unavailable();
      this.#sweepExpired();
      this.#assertCapacity(snapshot.scope);
      const id = this.#nextId();
      this.#pending.set(id, scopeKey(snapshot.scope));
      try {
        const verified = await this.#verify(snapshot, root, resolveRoot);
        const now = this.#now();
        const expiresAt = now + GRANT_TTL_MS;
        if (!Number.isSafeInteger(expiresAt)) throw unavailable();
        const extension = extensionFor(snapshot.media_type);
        const record: PreviewRecord = Object.freeze({
          nativeIdentity:snapshot.native_identity,
          digest: snapshot.digest,
          expiresAt,
          extension,
          file: verified.file,
          id,
          mediaType: snapshot.media_type,
          nodeId: snapshot.node_id,
          relativePath: snapshot.relative_path,
          resolveRoot,
          root: verified.root,
          scope: snapshot.scope,
          source,
          size: snapshot.size,
        });
        if (this.#records.has(id)) throw unavailable();
        this.#records.set(id, record);
        this.#rememberId(id);
        return projectFilePreviewSchema.parse({
          digest: record.digest,
          expires_at: new Date(record.expiresAt).toISOString(),
          kind: "media",
          label: labelOf(record.relativePath),
          media_type: record.mediaType,
          node_id: record.nodeId,
          preview_id: record.id,
          schema_version: 1,
          size: record.size,
          url: `onepix-project://${record.id}/${record.digest}.${record.extension}`,
        }) as Extract<ProjectFilePreviewV1, { readonly kind: "media" }>;
      } finally {
        this.#pending.delete(id);
      }
    } catch {
      throw unavailable();
    }
  }

  invalidateScope(scope: WorkspaceFileScopeV1): void {
    const key = scopeKey(scope);
    for (const [id, record] of this.#records) {
      if (record.source === "workspace" && scopeKey(record.scope) === key) this.#removeRecord(id);
    }
  }

  async #respond(request: ProtocolRequest): Promise<Response> {
    if (!isReadMethod(request)) return protocolResponse(405);
    const parsed = parsePreviewUrl(request.url);
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    try {
      const record = this.#activeRecord(parsed.id!);
      if (
        record === undefined ||
        record.digest !== parsed.digest ||
        record.extension !== parsed.extension
      ) {
        return protocolResponse(404);
      }
      const root = await record.resolveRoot();
      if (root.revision !== record.root.revision || !sameDirectory(root, record.root)) {
        return protocolResponse(404);
      }
      if (!(await this.#isCurrentRecordFile(record, root))) return protocolResponse(404);
      const prepared = prepareByteRange(record.size, record.mediaType, request, true);
      if (prepared.range === undefined) {
        return preparedBytesResponse({
          body: null,
          headers: prepared.headers,
          status: prepared.status,
        });
      }
      const verified = await this.#verify(
        {
          digest: record.digest,
          identity: record.file,native_identity:record.nativeIdentity,
          media_type: record.mediaType,
          node_id: record.nodeId,
          relative_path: record.relativePath,
          scope: record.scope,
          scope_revision: record.root.revision,
          size: record.size,
        },
        root,
        record.resolveRoot,
        prepared.includeBody ? prepared.range : undefined,
      );
      const finalRoot = await record.resolveRoot();
      if (
        this.#activeRecord(record.id) !== record ||
        finalRoot.revision !== record.root.revision ||
        !sameDirectory(finalRoot, record.root) ||
        !sameDirectory(verified.root, record.root) ||
        !sameFile(verified.file, record.file)
      ) {
        return protocolResponse(404);
      }
      return preparedBytesResponse({
        body: verified.body,
        headers: prepared.headers,
        status: prepared.status,
      });
    } catch {
      return protocolResponse(404);
    }
  }

  #activeRecord(id: string): PreviewRecord | undefined {
    const record = this.#records.get(id);
    if (record === undefined) return undefined;
    if (this.#now() >= record.expiresAt) {
      this.#removeRecord(id);
      return undefined;
    }
    return record;
  }

  #nextId(): string {
    this.#rotateQuarantine();
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
      let id: string;
      try {
        id = this.#nextPreviewId();
      } catch {
        throw unavailable();
      }
      if (
        PREVIEW_ID.test(id) &&
        !this.#pending.has(id) &&
        !this.#records.has(id) &&
        !this.#wasIdUsed(id)
      ) {
        return id;
      }
    }
    throw unavailable();
  }

  #sweepExpired(): void {
    const now = this.#now();
    for (const [id, record] of this.#records) {
      if (now >= record.expiresAt) this.#removeRecord(id);
    }
  }

  #assertCapacity(scope: WorkspaceFileScopeV1): void {
    if (this.#records.size + this.#pending.size >= this.#maxActiveGrantsGlobal) {
      throw unavailable();
    }
    const key = scopeKey(scope);
    let scoped = 0;
    for (const record of this.#records.values()) {
      if (scopeKey(record.scope) === key) scoped += 1;
    }
    for (const pendingScope of this.#pending.values()) {
      if (pendingScope === key) scoped += 1;
    }
    if (scoped >= this.#maxActiveGrantsPerScope) throw unavailable();
  }

  #removeRecord(id: string): void {
    this.#records.delete(id);
  }

  #wasIdUsed(id: string): boolean {
    return idBitIndexes(id, this.#maxRecentIds).every((index) =>
      this.#quarantineCurrent[index] === 1 || this.#quarantinePrevious[index] === 1
    );
  }

  #rememberId(id: string): void {
    this.#rotateQuarantine();
    for (const index of idBitIndexes(id, this.#maxRecentIds)) {
      this.#quarantineCurrent[index] = 1;
    }
  }

  #rotateQuarantine(): void {
    const now = this.#now();
    const elapsed = now - this.#quarantineEpochStartedAt;
    if (elapsed < GRANT_TTL_MS) return;
    if (elapsed >= GRANT_TTL_MS * 2) {
      this.#quarantinePrevious.fill(0);
    } else {
      this.#quarantinePrevious.set(this.#quarantineCurrent);
    }
    this.#quarantineCurrent.fill(0);
    this.#quarantineEpochStartedAt = now;
  }

  async #resolveRoot(scope: WorkspaceFileScopeV1): Promise<ScopeRoot> {
    let nativeIdentity:NativeFileIdentity;
    let rootPath: string;
    let revision: number;
    if (scope.kind === "global") {
      if(this.#globalRootIdentity===undefined)throw unavailable();
      rootPath = this.#globalWorkspaceRoot;nativeIdentity=this.#globalRootIdentity;
      revision = 0;
    } else {
      const record = await this.#projects.get(scope.project_id);
      if (record === undefined) throw unavailable();
      rootPath = validatedRootInput(record.root_path);nativeIdentity=nativeFileIdentitySchema.parse(record.root_identity);
      revision = record.revision;
    }
    return this.#validateRoot(rootPath, nativeIdentity, revision);
  }

  async #validateRoot(path: string, nativeIdentity: NativeFileIdentity, revision: number): Promise<ScopeRoot> {
    const rootPath = validatedRootInput(path);
    if (!Number.isSafeInteger(revision) || revision < 0) throw unavailable();
    const metadata = await lstat(rootPath);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw unavailable();
    const canonical = await realpath(rootPath);
    if (canonical !== rootPath) throw unavailable();
    await this.#nativeSource.root(canonical,nativeIdentity);
    return Object.freeze({
      nativeIdentity,canonical,
      identity: directoryIdentity(metadata),
      revision,
    });
  }

  async #verify(
    input: ProjectPreviewGrantInput,
    root: ScopeRoot,
    resolveRoot: () => Promise<ScopeRoot>,
    bodyRange?: { readonly end: number; readonly start: number },
  ): Promise<VerifiedRead> {
    const target = confinedTarget(root.canonical, input.relative_path);
    const before = await regularFile(target, maxBytesFor(input.media_type));
    if (
      !sameFile(before, input.identity) ||
      before.size !== input.size ||
      (await realpath(target)) !== target
    ) {
      throw unavailable();
    }
    let handle: FileHandle | undefined;
    let native:(NativeSourceReader&{close():Promise<void>})|undefined;
    try {
      handle = await open(target, constants.O_RDONLY | noFollowFlag());
      const opened = openedFile(await handle.stat(), before, maxBytesFor(input.media_type));
      native=await this.#nativeSource.openFile({root:root.canonical,rootIdentity:root.nativeIdentity,relativePath:input.relative_path,original:handle,maxBytes:maxBytesFor(input.media_type)});
      if(native.identity!==input.native_identity||native.sha256!==input.digest)throw unavailable();
      const body = await verifyBytes(native, input, bodyRange);await native.verify();
      const afterOpened = openedFile(await handle.stat(), opened, maxBytesFor(input.media_type));
      const afterPath = await regularFile(target, maxBytesFor(input.media_type));
      const finalRoot = await resolveRoot();
      if (
        finalRoot.revision !== input.scope_revision ||
        !sameDirectory(finalRoot, root) ||
        !sameFile(opened, afterOpened) ||
        !sameFile(opened, afterPath) ||
        (await realpath(target)) !== target
      ) {
        throw unavailable();
      }
      await native.close();native=undefined;
      await handle.close();
      handle = undefined;
      return { body, file: opened, root: finalRoot };
    } catch {
      await native?.close();
      await handle?.close().catch(() => undefined);
      throw unavailable();
    }
  }

  async #isCurrentRecordFile(record: PreviewRecord, root: ScopeRoot): Promise<boolean> {
    try {
      await this.#verify({digest:record.digest,identity:record.file,native_identity:record.nativeIdentity,media_type:record.mediaType,node_id:record.nodeId,relative_path:record.relativePath,scope:record.scope,scope_revision:record.root.revision,size:record.size},root,record.resolveRoot);
      return true;
    } catch {
      return false;
    }
  }

  #now(): number {
    let value: number;
    try {
      const current = this.#clock.now();
      if (Object.getPrototypeOf(current) !== Date.prototype) throw unavailable();
      value = current.getTime();
    } catch {
      throw unavailable();
    }
    if (!Number.isSafeInteger(value) || value < 0) throw unavailable();
    this.#lastNow = Math.max(this.#lastNow, value);
    return this.#lastNow;
  }
}

export function createProjectPreviewProtocolHandler(dependencies: {
  readonly protocol: ProjectPreviewProtocol;
}): ProtocolHandler {
  return dependencies.protocol.handle;
}

function snapshotGrant(input: ProjectPreviewGrantInput): ProjectPreviewGrantInput {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !DIGEST.test(input.digest) ||
    !NODE_ID.test(input.node_id) ||
    !Number.isSafeInteger(input.scope_revision) ||
    input.scope_revision < 0 ||
    !Number.isSafeInteger(input.size) ||
    input.size <= 0 ||
    input.size !== input.identity.size ||
    input.identity.nlink !== 1 ||
    input.relative_path.length === 0 ||
    input.relative_path.length > 1_024 ||
    input.relative_path.includes("\\") ||
    input.relative_path.split("/").some((part) => part === "" || part === "." || part === "..") ||
    previewMediaType(extname(input.relative_path).toLowerCase()) !== input.media_type
  ) {
    throw unavailable();
  }
  const mediaType = input.media_type;
  if (!mediaTypes.has(mediaType) || input.size > maxBytesFor(mediaType)) throw unavailable();
  return Object.freeze({
    native_identity:nativeFileIdentitySchema.parse(input.native_identity),
    digest: input.digest,
    identity: Object.freeze({ ...input.identity }),
    media_type: mediaType,
    node_id: input.node_id,
    relative_path: input.relative_path,
    scope: input.scope.kind === "global"
      ? Object.freeze({ kind: "global" as const })
      : Object.freeze({ kind: "project" as const, project_id: input.scope.project_id }),
    scope_revision: input.scope_revision,
    size: input.size,
  });
}

const mediaTypes = new Set<ProjectPreviewMediaType>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/quicktime", "video/mp4", "audio/wav", "audio/mpeg", "audio/mp4",
]);

function maxBytesFor(mediaType: ProjectPreviewMediaType): number {
  return mediaType.startsWith("video/") ? MAX_VIDEO_BYTES : mediaType.startsWith("audio/")?64*1024*1024:MAX_IMAGE_BYTES;
}

function extensionFor(mediaType: ProjectPreviewMediaType): PreviewRecord["extension"] {
  switch (mediaType) {
    case "image/jpeg": return "jpg";
    case "image/png": return "png";
    case "image/webp": return "webp";
    case "video/mp4": return "mp4";
    case "video/quicktime": return "mov";
    case "audio/wav":return "wav"; case "audio/mpeg":return "mp3";case "audio/mp4":return "m4a";
  }
}

function previewMediaType(extension: string): ProjectPreviewMediaType | undefined {
  switch (extension) {
    case ".jpeg":
    case ".jpg": return "image/jpeg";
    case ".png": return "image/png";
    case ".webp": return "image/webp";
    case ".mp4": return "video/mp4";
    case ".mov": return "video/quicktime";
    case ".wav":return "audio/wav";case ".mp3":return "audio/mpeg";case ".m4a":return "audio/mp4";
    default: return undefined;
  }
}

function parsePreviewUrl(value: string): ParsedPreviewUrl {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    !value.startsWith("onepix-project://")
  ) {
    return { status: "malformed" };
  }
  const prefix = "onepix-project://";
  const slash = value.indexOf("/", prefix.length);
  if (slash < 0) return { status: "malformed" };
  const authority = value.slice(prefix.length, slash);
  const rawPath = value.slice(slash + 1);
  if (authority.length === 0 || rawPath.length === 0 || rawPath.includes("/") || rawPath.includes("%")) {
    return { status: "malformed" };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { status: "malformed" };
  }
  if (
    parsed.protocol !== "onepix-project:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.host !== parsed.hostname ||
    parsed.hostname !== authority
  ) {
    return { status: "malformed" };
  }
  if (!PREVIEW_ID.test(authority)) return { status: "not-found" };
  const match = /^([a-f0-9]{64})\.(jpg|mp4|mov|png|webp|wav|mp3|m4a)$/u.exec(rawPath);
  if (match?.[1] === undefined || match[2] === undefined) return { status: "not-found" };
  return { digest: match[1], extension: match[2], id: authority, status: "ok" };
}

async function verifyBytes(
  handle: Pick<NativeSourceReader,"read">,
  input: ProjectPreviewGrantInput,
  bodyRange?: { readonly end: number; readonly start: number },
): Promise<Uint8Array<ArrayBuffer> | null> {
  const body = bodyRange === undefined
    ? null
    : new Uint8Array(bodyRange.end - bodyRange.start + 1);
  const chunk = new Uint8Array(Math.min(READ_CHUNK_BYTES, input.size));
  const signature = new Uint8Array(Math.min(16, input.size));
  const hash = createHash("sha256");
  let position = 0;
  while (position < input.size) {
    const length = Math.min(chunk.byteLength, input.size - position);
    const { bytesRead } = await handle.read(chunk, 0, length, position);
    if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > length) throw unavailable();
    const read = chunk.subarray(0, bytesRead);
    hash.update(read);
    const signatureEnd = Math.min(position + bytesRead, signature.byteLength);
    if (position < signatureEnd) signature.set(read.subarray(0, signatureEnd - position), position);
    if (body !== null && bodyRange !== undefined) {
      const start = Math.max(position, bodyRange.start);
      const end = Math.min(position + bytesRead - 1, bodyRange.end);
      if (start <= end) body.set(read.subarray(start - position, end - position + 1), start - bodyRange.start);
    }
    position += bytesRead;
  }
  if (hash.digest("hex") !== input.digest || !validSignature(signature, input.media_type)) {
    throw unavailable();
  }
  return body;
}

function validSignature(bytes: Uint8Array, mediaType: ProjectPreviewMediaType): boolean {
  switch (mediaType) {
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/png":
      return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10]
        .every((value, index) => bytes[index] === value);
    case "image/webp":
      return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
    case "audio/wav":return bytes.length>=12&&ascii(bytes,0,4)==="RIFF"&&ascii(bytes,8,12)==="WAVE";
    case "audio/mpeg":return bytes.length>=3&&(ascii(bytes,0,3)==="ID3"||bytes[0]===255&&(bytes[1]!&224)===224);
    case "video/quicktime":
    case "video/mp4": return videoTypeFromSignature(bytes) === mediaType;
    case "audio/mp4":
      return bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp";
  }
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function confinedTarget(root: string, relativePath: string): string {
  const target = join(root, ...relativePath.split("/"));
  const confined = relative(root, target);
  if (confined === "" || confined.startsWith("..") || isAbsolute(confined)) throw unavailable();
  return target;
}

async function regularFile(path: string, maxBytes: number): Promise<ProjectFileIdentity> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size <= 0 ||
    metadata.size > maxBytes
  ) {
    throw unavailable();
  }
  return fileIdentity(metadata);
}

function openedFile(metadata: Stats, expected: ProjectFileIdentity, maxBytes: number): ProjectFileIdentity {
  if (
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size <= 0 ||
    metadata.size > maxBytes
  ) {
    throw unavailable();
  }
  const identity = fileIdentity(metadata);
  if (!sameFile(identity, expected)) throw unavailable();
  return identity;
}

function fileIdentity(metadata: Stats): ProjectFileIdentity {
  return Object.freeze({
    dev: metadata.dev,
    ino: metadata.ino,
    nlink: metadata.nlink,
    size: metadata.size,
  });
}

function directoryIdentity(metadata: Stats): DirectoryIdentity {
  return Object.freeze({ dev: metadata.dev, ino: metadata.ino });
}

function sameFile(left: ProjectFileIdentity, right: ProjectFileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino &&
    left.nlink === right.nlink && left.size === right.size;
}

function sameDirectory(left: ScopeRoot, right: ScopeRoot): boolean {
  return left.canonical === right.canonical &&
    left.nativeIdentity===right.nativeIdentity && left.identity.dev === right.identity.dev && left.identity.ino === right.identity.ino;
}

function validatedRootInput(value: string): string {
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

function labelOf(relativePath: string): string {
  return relativePath.slice(relativePath.lastIndexOf("/") + 1);
}

function scopeKey(scope: WorkspaceFileScopeV1): string {
  return scope.kind === "global" ? "global" : `project:${scope.project_id}`;
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function defaultPreviewId(): string {
  return `project_preview_${randomBytes(16).toString("hex").slice(0, 26)}`;
}

function boundedPositiveInteger(value: number | undefined, fallback: number): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1 || candidate > 65_536) {
    throw unavailable();
  }
  return candidate;
}

function idBitIndexes(id: string, byteLength: number): readonly number[] {
  const digest = createHash("sha256").update(id).digest();
  return Object.freeze([0, 4, 8, 12].map((offset) => {
    const value = digest.readUInt32BE(offset);
    return value % byteLength;
  }));
}

function unavailable(): Error {
  return new Error("Project preview unavailable");
}
