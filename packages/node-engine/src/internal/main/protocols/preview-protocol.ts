import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  open,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { isProxy } from "node:util/types";

import {
  previewRefSchema,
  previewMediaExtensions,
  videoTypeFromSignature,
  taskIdSchema,
  type PreviewRef,
} from "@onepix/domain";
import { mediaLimits } from "@onepix/media";

import type {
  ProtocolHandler,
  ProtocolRequest,
} from "../protocols.js";

import {
  bytesResponse,
  isReadMethod,
  protocolResponse,
} from "./render-protocol.js";

const MAX_PREVIEW_TTL_MS = 5 * 60_000;
const previewIdPattern = /^preview_[a-z0-9]{26}$/u;
const pngSignature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

interface PreviewFileMetadata {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly nlink: number;
  readonly size: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

interface PreviewFileHandle {
  close(): Promise<void>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  stat(): Promise<PreviewFileMetadata>;
}

interface PreviewFileSystem {
  lstat(path: string): Promise<PreviewFileMetadata>;
  open(path: string, flags: number): Promise<PreviewFileHandle>;
  realpath(path: string): Promise<string>;
}

interface PreviewAccessRegistryDependencies {
  readonly clock?: { now(): Date };
  readonly filesystem?: PreviewFileSystem;
}

interface FileIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly size: number;
}

interface DirectoryIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

type PreviewMediaType = NonNullable<PreviewRef["media_type"]>;
interface PreviewAccessRecord {
  readonly mediaType:PreviewMediaType;
  active: boolean;
  readonly digest: string;
  readonly expiresAt: number;
  readonly file: FileIdentity;
  readonly id: string;
  readonly previewDirectory: DirectoryIdentity;
  readonly taskDirectory: DirectoryIdentity;
  readonly taskId: string;
}

interface PreviewRead {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly file: FileIdentity;
  readonly previewDirectory: DirectoryIdentity;
  readonly taskDirectory: DirectoryIdentity;
}

interface ParsedPreviewUrl {
  readonly extension?:string;
  readonly digest?: string;
  readonly id?: string;
  readonly status: "malformed" | "not-found" | "ok";
}

export interface ActivePreviewAccess {}

const nodeFileSystem: PreviewFileSystem = {
  lstat,
  async open(path, flags) {
    const handle = await open(path, flags);
    return fileHandleAdapter(handle);
  },
  realpath,
};

export class PreviewAccessRegistry {
  readonly #accesses = new WeakMap<ActivePreviewAccess, PreviewAccessRecord>();
  readonly #clock: { now(): Date };
  readonly #filesystem: PreviewFileSystem;
  #lastNow = 0;
  readonly #pending = new Set<string>();
  readonly #records = new Map<string, PreviewAccessRecord>();
  readonly #rootCanonical: string;
  readonly #rootIdentity: DirectoryIdentity;
  readonly #rootPath: string;

  private constructor(
    rootPath: string,
    rootCanonical: string,
    rootIdentity: DirectoryIdentity,
    dependencies: PreviewAccessRegistryDependencies,
  ) {
    this.#clock = dependencies.clock ?? { now: () => new Date() };
    this.#filesystem = dependencies.filesystem ?? nodeFileSystem;
    this.#rootCanonical = rootCanonical;
    this.#rootIdentity = rootIdentity;
    this.#rootPath = rootPath;
  }

  static async create(
    tasksRoot: string,
    dependencies: PreviewAccessRegistryDependencies = {},
  ): Promise<PreviewAccessRegistry> {
    const filesystem = dependencies.filesystem ?? nodeFileSystem;
    if (
      typeof tasksRoot !== "string" ||
      tasksRoot.includes("\0") ||
      !isAbsolute(tasksRoot) ||
      normalize(tasksRoot) !== tasksRoot
    ) {
      throw denied();
    }
    try {
      const metadata = await filesystem.lstat(tasksRoot);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw denied();
      }
      const canonical = await filesystem.realpath(tasksRoot);
      return new PreviewAccessRegistry(
        tasksRoot,
        canonical,
        directoryIdentity(metadata),
        dependencies,
      );
    } catch {
      throw denied();
    }
  }

  async authorize(
    value: PreviewRef,
    ownerTaskId: string,
  ): Promise<ActivePreviewAccess> {
    let reference: PreviewRef;
    try {
      reference = snapshotPreviewRef(value);
      if (
        !taskIdSchema.safeParse(ownerTaskId).success ||
        ownerTaskId !== reference.task_id
      ) {
        throw denied();
      }
      const now = this.#now();
      const expiresAt = Date.parse(reference.expires_at);
      if (
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now ||
        expiresAt - now > MAX_PREVIEW_TTL_MS
      ) {
        throw denied();
      }
      if (
        this.#pending.has(reference.id) ||
        this.#activeRecord(reference.id) !== undefined
      ) {
        throw denied();
      }
      this.#pending.add(reference.id);
      try {
        const read = await this.#read(reference.task_id, reference.digest, reference.media_type??"image/png");
        if (this.#now() >= expiresAt || this.#records.has(reference.id)) {
          throw denied();
        }
        const record: PreviewAccessRecord = {
          active: true,
          mediaType:reference.media_type??"image/png",
          digest: reference.digest,
          expiresAt,
          file: read.file,
          id: reference.id,
          previewDirectory: read.previewDirectory,
          taskDirectory: read.taskDirectory,
          taskId: reference.task_id,
        };
        const access = Object.freeze({}) as ActivePreviewAccess;
        this.#records.set(record.id, record);
        this.#accesses.set(access, record);
        return access;
      } finally {
        this.#pending.delete(reference.id);
      }
    } catch {
      throw denied();
    }
  }

  revoke(access: ActivePreviewAccess): void {
    if (
      access === null ||
      typeof access !== "object" ||
      isProxy(access)
    ) {
      return;
    }
    const record = this.#accesses.get(access);
    if (record === undefined) {
      return;
    }
    this.#accesses.delete(access);
    if (this.#records.get(record.id) === record) {
      this.#records.delete(record.id);
    }
    record.active = false;
  }

  urlFor(access: ActivePreviewAccess): string {
    const record = this.#recordForAccess(access);
    if (record === undefined) {
      throw denied();
    }
    return `onepix-media://${record.id}/${record.digest}.${previewMediaExtensions[record.mediaType]}`;
  }

  async respond(request: ProtocolRequest): Promise<Response> {
    if (!isReadMethod(request)) {
      return protocolResponse(405);
    }
    const parsed = parsePreviewUrl(request.url);
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    try {
      const record = this.#activeRecord(parsed.id!);
      if (record === undefined || record.digest !== parsed.digest || previewMediaExtensions[record.mediaType] !== parsed.extension) {
        return protocolResponse(404);
      }
      const read = await this.#read(record.taskId, record.digest, record.mediaType, record);
      if (
        this.#activeRecord(record.id) !== record ||
        !sameFile(record.file, read.file) ||
        !sameDirectory(record.taskDirectory, read.taskDirectory) ||
        !sameDirectory(record.previewDirectory, read.previewDirectory)
      ) {
        return protocolResponse(404);
      }
      return bytesResponse(read.bytes, record.mediaType, request, !record.mediaType.startsWith("image/"));
    } catch {
      return protocolResponse(404);
    }
  }

  #activeRecord(id: string): PreviewAccessRecord | undefined {
    const record = this.#records.get(id);
    if (record === undefined || !record.active) {
      return undefined;
    }
    if (this.#now() >= record.expiresAt) {
      this.#records.delete(id);
      record.active = false;
      return undefined;
    }
    return record;
  }

  #recordForAccess(
    access: ActivePreviewAccess,
  ): PreviewAccessRecord | undefined {
    if (
      access === null ||
      typeof access !== "object" ||
      isProxy(access)
    ) {
      return undefined;
    }
    const record = this.#accesses.get(access);
    return record !== undefined && this.#activeRecord(record.id) === record
      ? record
      : undefined;
  }

  async #read(
    taskId: string,
    digest: string,
    mediaType:PreviewMediaType,
    expected?: PreviewAccessRecord,
  ): Promise<PreviewRead> {
    await this.#assertRoot();
    const taskPath = join(this.#rootPath, taskId);
    const taskCanonical = join(this.#rootCanonical, taskId);
    const taskDirectory = await this.#directory(
      taskPath,
      taskCanonical,
      expected?.taskDirectory,
    );
    const previewPath = join(taskPath, "previews");
    const previewCanonical = join(taskCanonical, "previews");
    const previewDirectory = await this.#directory(
      previewPath,
      previewCanonical,
      expected?.previewDirectory,
    );
    const target = join(previewPath, `${digest}.${previewMediaExtensions[mediaType]}`);
    const targetCanonical = join(previewCanonical, `${digest}.${previewMediaExtensions[mediaType]}`);
    const before = await this.#regularFile(target, mediaType, expected?.file);
    if ((await this.#filesystem.realpath(target)) !== targetCanonical) {
      throw denied();
    }

    let handle: PreviewFileHandle | undefined;
    try {
      handle = await this.#filesystem.open(
        target,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const opened = await this.#openedFile(handle, before);
      const bytes = await readExact(handle, opened.size);
      const afterOpened = await this.#openedFile(handle, opened);
      const afterPath = await this.#regularFile(target, mediaType, opened);
      if (
        !sameFile(opened, afterOpened) ||
        !sameFile(opened, afterPath) ||
        (await this.#filesystem.realpath(target)) !== targetCanonical ||
        createHash("sha256").update(bytes).digest("hex") !== digest ||
        !hasMediaSignature(bytes,mediaType)
      ) {
        throw denied();
      }
      await this.#assertRoot();
      const finalTask = await this.#directory(
        taskPath,
        taskCanonical,
        taskDirectory,
      );
      const finalPreview = await this.#directory(
        previewPath,
        previewCanonical,
        previewDirectory,
      );
      await handle.close();
      handle = undefined;
      return {
        bytes,
        file: opened,
        previewDirectory: finalPreview,
        taskDirectory: finalTask,
      };
    } catch {
      await handle?.close().catch(() => undefined);
      throw denied();
    }
  }

  async #assertRoot(): Promise<void> {
    const metadata = await this.#filesystem.lstat(this.#rootPath);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      !sameDirectory(this.#rootIdentity, metadata) ||
      (await this.#filesystem.realpath(this.#rootPath)) !== this.#rootCanonical
    ) {
      throw denied();
    }
  }

  async #directory(
    path: string,
    canonical: string,
    expected?: DirectoryIdentity,
  ): Promise<DirectoryIdentity> {
    const metadata = await this.#filesystem.lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      (await this.#filesystem.realpath(path)) !== canonical
    ) {
      throw denied();
    }
    const identity = directoryIdentity(metadata);
    if (expected !== undefined && !sameDirectory(expected, identity)) {
      throw denied();
    }
    return identity;
  }

  async #regularFile(
    path: string,
    mediaType:PreviewMediaType,
    expected?: FileIdentity,
  ): Promise<FileIdentity> {
    const metadata = await this.#filesystem.lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.nlink !== 1 ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size < pngSignature.byteLength ||
      metadata.size > (mediaType.startsWith("image/") ? mediaLimits.maxPngBytes : 128 * 1024 * 1024)
    ) {
      throw denied();
    }
    const identity = fileIdentity(metadata);
    if (expected !== undefined && !sameFile(expected, identity)) {
      throw denied();
    }
    return identity;
  }

  async #openedFile(
    handle: PreviewFileHandle,
    expected: FileIdentity,
  ): Promise<FileIdentity> {
    const metadata = await handle.stat();
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1 ||
      !Number.isSafeInteger(metadata.size)
    ) {
      throw denied();
    }
    const identity = fileIdentity(metadata);
    if (!sameFile(expected, identity)) {
      throw denied();
    }
    return identity;
  }

  #now(): number {
    let value: number;
    try {
      const current = this.#clock.now();
      if (
        current === null ||
        typeof current !== "object" ||
        isProxy(current) ||
        Object.getPrototypeOf(current) !== Date.prototype
      ) {
        throw denied();
      }
      value = Date.prototype.getTime.call(current);
    } catch {
      throw denied();
    }
    if (!Number.isSafeInteger(value) || value < 0) {
      throw denied();
    }
    this.#lastNow = Math.max(this.#lastNow, value);
    return this.#lastNow;
  }
}

export function createPreviewAccessRegistry(
  tasksRoot: string,
  dependencies: PreviewAccessRegistryDependencies = {},
): Promise<PreviewAccessRegistry> {
  return PreviewAccessRegistry.create(tasksRoot, dependencies);
}

export function createPreviewProtocolHandler(dependencies: {
  readonly registry: PreviewAccessRegistry;
}): ProtocolHandler {
  return (request) => dependencies.registry.respond(request);
}

function parsePreviewUrl(value: string): ParsedPreviewUrl {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return { status: "malformed" };
  }
  const prefix = "onepix-media://";
  if (!value.startsWith(prefix)) {
    return { status: "malformed" };
  }
  const pathStart = value.indexOf("/", prefix.length);
  if (pathStart < 0) {
    return { status: "malformed" };
  }
  const rawAuthority = value.slice(prefix.length, pathStart);
  const rawPath = value.slice(pathStart);
  if (rawAuthority.length === 0 || rawPath.includes("%")) {
    return { status: "malformed" };
  }
  const rawSegments = rawPath.slice(1).split("/");
  if (
    rawSegments.length !== 1 ||
    rawSegments[0] === undefined ||
    rawSegments[0].length === 0
  ) {
    return { status: "malformed" };
  }

  let parsed: URL;
  let segment: string;
  try {
    parsed = new URL(value);
    segment = decodeURIComponent(rawSegments[0]);
  } catch {
    return { status: "malformed" };
  }
  if (
    parsed.protocol !== "onepix-media:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.host !== parsed.hostname ||
    rawAuthority !== parsed.hostname ||
    segment.includes("%") ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.normalize("NFC") !== segment
  ) {
    return { status: "malformed" };
  }
  if (!previewIdPattern.test(parsed.hostname)) {
    return { status: "not-found" };
  }
  const match = /^([a-f0-9]{64})\.(png|jpg|webp|mp4|mov|wav|mp3|m4a)$/u.exec(segment);
  if (match === null || match[1] === undefined) {
    return { status: "not-found" };
  }
  return { digest: match[1], extension:match[2]!, id: parsed.hostname, status: "ok" };
}

function snapshotPreviewRef(value: unknown): PreviewRef {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw denied();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = [
    ...(Object.hasOwn(descriptors,"media_type") ? ["media_type" as const] : []),
    "digest",
    "expires_at",
    "id",
    "schema_version",
    "task_id",
  ] as const;
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some(
      (key) =>
        typeof key !== "string" ||
        !keys.some((expected) => expected === key),
    ) ||
    keys.some((key) => {
      const descriptor = descriptors[key];
      return descriptor === undefined || !("value" in descriptor);
    })
  ) {
    throw denied();
  }
  return previewRefSchema.parse(
    Object.fromEntries(
      keys.map((key) => [key, descriptors[key]!.value]),
    ),
  );
}

async function readExact(
  handle: PreviewFileHandle,
  size: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesRead } = await handle.read(
      bytes,
      offset,
      bytes.byteLength - offset,
      offset,
    );
    if (
      !Number.isSafeInteger(bytesRead) ||
      bytesRead <= 0 ||
      bytesRead > bytes.byteLength - offset
    ) {
      throw denied();
    }
    offset += bytesRead;
  }
  return bytes;
}

function hasMediaSignature(bytes:Uint8Array,type:PreviewMediaType):boolean {
  const ascii=(offset:number,value:string)=>[...value].every((character,index)=>bytes[offset+index]===character.charCodeAt(0));
  switch(type){
    case "image/png":return hasPngSignature(bytes);
    case "image/jpeg":return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
    case "image/webp":return ascii(0,"RIFF")&&ascii(8,"WEBP");
    case "audio/wav":return ascii(0,"RIFF")&&ascii(8,"WAVE");
    case "audio/mpeg":return ascii(0,"ID3")||bytes[0]===255&&((bytes[1]??0)&224)===224;
    case "video/mp4":case "video/quicktime":return videoTypeFromSignature(bytes) === type;
    case "audio/mp4":return ascii(4,"ftyp");
  }
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < pngSignature.byteLength) {
    return false;
  }
  for (let index = 0; index < pngSignature.byteLength; index += 1) {
    if (bytes[index] !== pngSignature[index]) {
      return false;
    }
  }
  return true;
}

function directoryIdentity(metadata: PreviewFileMetadata): DirectoryIdentity {
  return { dev: metadata.dev, ino: metadata.ino };
}

function fileIdentity(metadata: PreviewFileMetadata): FileIdentity {
  return {
    dev: metadata.dev,
    ino: metadata.ino,
    size: metadata.size,
  };
}

function sameDirectory(
  expected: DirectoryIdentity,
  actual: DirectoryIdentity,
): boolean {
  return expected.dev === actual.dev && expected.ino === actual.ino;
}

function sameFile(expected: FileIdentity, actual: FileIdentity): boolean {
  return (
    sameDirectory(expected, actual) &&
    expected.size === actual.size
  );
}

function fileHandleAdapter(handle: FileHandle): PreviewFileHandle {
  return {
    close: () => handle.close(),
    read: async (buffer, offset, length, position) => {
      const result = await handle.read(buffer, offset, length, position);
      return { bytesRead: result.bytesRead };
    },
    stat: () => handle.stat(),
  };
}

function denied(): Error {
  return new Error("Preview access denied");
}
