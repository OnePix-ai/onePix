import { videoSourceImportPolicy, nativeFileIdentitySchema } from "@onepix/domain";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  rename,
  rm,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import {
  resourceRefSchema,
  taskMetadataSchema,
  taskWorkspaceRecordSchema,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";
import {assertAssetMediaRoute,assetMediaKindForMime,assetMediaLimits,type ProductionMediaImportInputV1, snapshotResourceOwnerInput } from "@onepix/application";
import { z } from "zod";
import { canonicalAgentJson } from "./agent-record-file.js";

import {
  asStorageFailure,
  DirectoryGuard,
  ensureTaskDirectory,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  readAtomicJson,
  readCreateOnlyAtomicJson,
  readCreateOnlyAtomicJsonBytes,
  StorageFailure,
  type DirectoryIdentityToken,
  type TaskDirectoryReference,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicJson,
  writeAtomicCanonicalJsonIfAbsent,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

const DOCUMENT_TYPES = new Set(["text/plain","application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
const MAX_TASK_DOCUMENT_BYTES=20*1024*1024;
export const MAX_TASK_RESOURCE_BYTES = 16 * 1_024 * 1_024;
export const TASK_RESOURCE_CHUNK_BYTES = 64 * 1_024;
const MAX_TASK_JSON_BYTES = 1_000_000;
const TASK_FONT_MIME = "font/woff";
const TASK_FONT_SOURCE_KEY = /^system-font-[a-f0-9]{64}$/u;

const MANIFEST_FILE = "task-resources.json";
const RESOURCES_DIRECTORY = "resources";
const RESOURCE_ID = /^res_[a-z0-9]{26}$/u;
const jsonFileName = (digest: string) => `j${digest.slice(0, 58)}.json`;
const MEDIA_TYPES = new Set([
  "audio/aac",
  "audio/flac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "image/bmp",
  "image/heic",
  "image/heif",
  "image/tiff",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
]);

interface FileMetadata {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  readonly nlink: number;
  readonly size: number;
  isFile(): boolean;
}

export interface TaskResourceImportHandle {
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>;
  stat(): Promise<FileMetadata | {readonly identity:string;readonly nlink:1;readonly size:number;isFile():true}>;
}

export interface TaskResourceImportSource {
  readonly expectedDigest?: string;
  readonly admit?: () => Promise<void>;
  readonly assertIdentity: () => Promise<void>;
  readonly displayName: string;
  readonly handle: TaskResourceImportHandle;
  readonly mediaType: string;
}

export interface TaskResourceResolution {
  readonly bytes: Uint8Array;
  readonly displayName: string;
  readonly mediaType: string;
  readonly reference: ResourceRef;
  readonly size: number;
}

interface TaskResourceRecord {
  readonly production?: true;
  readonly digest: string;
  readonly display_name: string;
  readonly id: string;
  readonly media_type: string;
  readonly schema_version: 1;
  readonly size: number;
  readonly task_id: TaskId;
}

interface TaskResourceManifest {
  readonly font_sources?: Readonly<Record<string, string>>;
  readonly resources: readonly TaskResourceRecord[];
  readonly schema_version: 1;
}

interface ResourceDirectoryReference {
  readonly identity: DirectoryIdentityToken;
  readonly path: string;
}

interface SourceSnapshot {
  readonly maximum: number;
  readonly identity: string;
  readonly size: number;
}

export interface TaskResourceStoreOptions {
  readonly nextResourceId?: () => string;
  readonly hooks?: { readonly beforeJsonManifest?: () => Promise<void> };
}

export class TaskResourceStore {
  readonly #nextResourceId: () => string;
  readonly #tasksRoot: string;
  readonly #beforeJsonManifest: (() => Promise<void>) | undefined;

  constructor(tasksRoot: string, options: TaskResourceStoreOptions = {}) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#beforeJsonManifest = options.hooks?.beforeJsonManifest;
    this.#nextResourceId = options.nextResourceId ?? (() =>
      `res_${randomBytes(16).toString("hex").slice(0, 26)}`);
  }

  /** Host-only JSON publication. Byte integrity does not authenticate a renderer receipt. */
  async putJson(taskIdValue: TaskId, rawValue: unknown, signal: AbortSignal = new AbortController().signal, admit?:()=>Promise<void>): Promise<ResourceRef> {
    try {
      throwIfAborted(signal);
      const taskId = validateTaskId(taskIdValue);
      if(admit!==undefined&&typeof admit!=="function")throw new StorageFailure();await admit?.();
      const value = snapshotResourceOwnerInput(rawValue, z.record(z.string(), z.json()));
      const bytes = Buffer.from(`${canonicalAgentJson(value)}\n`, "utf8");
      if (bytes.length > MAX_TASK_JSON_BYTES) throw new StorageFailure();
      const digest = createHash("sha256").update(bytes).digest("hex");
      return await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        throwIfAborted(signal);
        const directory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
        if (!directory) throw new StorageFailure();
        const workspace = await readAtomicJson(directory.path, "workspace.json", value => taskWorkspaceRecordSchema.parse(value), directory.identity);
        const metadata = await readAtomicJson(directory.path, "metadata.json", value => taskMetadataSchema.parse(value), directory.identity);
        if (workspace?.task_id !== taskId || metadata?.task_id !== taskId) throw new StorageFailure();
        const manifest = await loadManifest(directory, taskId);
        const existing = manifest.resources.find(record => record.digest === digest);
        if (existing) {
          if (existing.media_type !== "application/json" || existing.size !== bytes.length) throw new StorageFailure();
          const resourceDirectory = await getResourceDirectory(directory);
          if (!resourceDirectory) throw new StorageFailure();
          await readResource(resourceDirectory, existing, signal);
          return resourceRefSchema.parse({ id: existing.id, digest, task_id: taskId, schema_version: 1 });
        }
        const resourceDirectory = await ensureResourceDirectory(directory);
        const id = this.#nextResourceId();
        if (!RESOURCE_ID.test(id) || manifest.resources.some(record => record.id === id)) throw new StorageFailure();
        const record: TaskResourceRecord = { digest, display_name: "evidence.json", id, media_type: "application/json", schema_version: 1, size: bytes.length, task_id: taskId };
        throwIfAborted(signal);
        await writeAtomicCanonicalJsonIfAbsent(resourceDirectory.path, jsonFileName(digest), value, resourceDirectory.identity, admit?{beforeLink:admit}:{}, MAX_TASK_JSON_BYTES);
        await readResource(resourceDirectory, record, signal);
        await this.#beforeJsonManifest?.();
        throwIfAborted(signal);
        const resources = [...manifest.resources, record].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        await writeAtomicJson(directory.path, MANIFEST_FILE, { ...manifest, resources }, directory.identity, admit);
        return resourceRefSchema.parse({ id, digest, task_id: taskId, schema_version: 1 });
      });
    } catch (error) {
      if (isAbort(error, signal)) throw abortReason(signal);
      throw asStorageFailure(error);
    }
  }

  /** Trusted decoded worker output, staged through a real file before the shared import owner. */
  async putDerivedMedia(taskIdValue:TaskId,input:{bytes:Uint8Array;mediaType:string;displayName:string},admit:()=>Promise<void>,signal:AbortSignal=new AbortController().signal):Promise<ResourceRef>{
    if (!MEDIA_TYPES.has(input.mediaType)) throw new StorageFailure();
    return this.#putDerivedBytes(taskIdValue, input, admit, signal);
  }

  /** A native catalog face, retained under the existing task resource owner for future renders. */
  async putDerivedFont(taskId: TaskId, input: { bytes: Uint8Array; displayName: string; sourceKey: string }, admit: () => Promise<void>, signal = new AbortController().signal): Promise<ResourceRef> {
    if (!TASK_FONT_SOURCE_KEY.test(input.sourceKey) || !(input.bytes instanceof Uint8Array) || Buffer.from(input.bytes.subarray(0, 4)).toString("ascii") !== "wOFF") throw new StorageFailure();
    return this.#putDerivedBytes(taskId, { ...input, mediaType: TASK_FONT_MIME }, admit, signal, input.sourceKey);
  }

  async lookupDerivedFont(taskIdValue: TaskId, sourceKey: string, signal = new AbortController().signal): Promise<{ reference: ResourceRef; displayName: string } | undefined> {
    const taskId = validateTaskId(taskIdValue);
    if (!TASK_FONT_SOURCE_KEY.test(sourceKey)) throw new StorageFailure();
    return withProcessTaskLock(this.#tasksRoot, taskId, async () => {
      signal.throwIfAborted();
      const directory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
      if (!directory) return undefined;
      const manifest = await loadManifest(directory, taskId);
      const digest = manifest.font_sources?.[sourceKey];
      if (digest === undefined) return undefined;
      const record = manifest.resources.find(resource => resource.digest === digest && resource.media_type === TASK_FONT_MIME);
      const resources = await getResourceDirectory(directory);
      if (!record || !resources) throw new StorageFailure();
      await readResource(resources, record, signal);
      const reference = resourceRefSchema.parse({ task_id: taskId, schema_version: 1, id: record.id, digest });
      return { reference, displayName: record.display_name };
    });
  }

  async #putDerivedBytes(taskIdValue:TaskId,input:{bytes:Uint8Array;mediaType:string;displayName:string},admit:()=>Promise<void>,signal:AbortSignal,fontSource?:string):Promise<ResourceRef>{
    const taskId=validateTaskId(taskIdValue);
    if(!(input.bytes instanceof Uint8Array)||input.bytes.byteLength>MAX_TASK_RESOURCE_BYTES||typeof admit!=="function")throw new StorageFailure();
    const bytes=new Uint8Array(input.bytes);await admit();signal.throwIfAborted();
    return withProcessTaskLock(this.#tasksRoot,taskId,async()=>{
      const directory=await ensureTaskDirectory(this.#tasksRoot,taskId),resources=await ensureResourceDirectory(directory),manifest=await loadManifest(directory,taskId),guard=await DirectoryGuard.tryOpen(resources.path);
      if(!guard)throw new StorageFailure();const path=join(resources.path,`.derived-${randomUUID()}.tmp`);let handle:FileHandle|undefined;
      try{
        handle=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_RDWR|noFollowFlag(),0o600);await handle.writeFile(bytes);await handle.sync();const held=handle,initial=await held.stat();
        const assertIdentity=async()=>{signal.throwIfAborted();await guard.assertStable();const current=await lstat(path),stat=await held.stat();if(current.isSymbolicLink()||!current.isFile()||current.nlink!==1||current.dev!==initial.dev||current.ino!==initial.ino||stat.dev!==initial.dev||stat.ino!==initial.ino||current.size!==bytes.byteLength||stat.size!==bytes.byteLength)throw new StorageFailure();};
        const source=parseSource({handle:held,assertIdentity,admit,displayName:input.displayName,mediaType:input.mediaType,expectedDigest:createHash("sha256").update(bytes).digest("hex")},false,false,input.mediaType===TASK_FONT_MIME);
        return await importResource(directory,resources,manifest,taskId,source,signal,this.#nextResourceId,false,fontSource);
      }finally{await handle?.close();try{await guard.assertStable();await unlink(path);}finally{await guard.close();}}
    });
  }

  /** Small host-owned portable bytes preserve their exact encoding, including noncanonical JSON. */
  async putProductionBytes(input:Omit<ProductionMediaImportInputV1,"source">&{bytes:Uint8Array},signal:AbortSignal=new AbortController().signal):Promise<ResourceRef>{
    if(!(input.bytes instanceof Uint8Array)||input.bytes.length>20*1024*1024)throw new StorageFailure();
    const taskId=validateTaskId(input.task_id);await input.admit();
    const directory=await getExistingTaskDirectory(this.#tasksRoot,taskId);if(!directory)throw new StorageFailure();
    const guard=await DirectoryGuard.tryOpen(directory.path);if(!guard)throw new StorageFailure();
    const path=join(directory.path,`.production-${randomUUID()}.tmp`);let handle:FileHandle|undefined,identity:{dev:number;ino:number}|undefined;
    try{
      await guard.assertStable();handle=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_RDWR|noFollowFlag(),0o600);const held=handle,before=await held.stat();identity={dev:before.dev,ino:before.ino};
      await held.writeFile(input.bytes);await held.sync();
      const verify=async()=>{signal.throwIfAborted();await guard.assertStable();const current=await lstat(path),stat=await held.stat();if(!current.isFile()||current.isSymbolicLink()||current.nlink!==1||current.dev!==before.dev||current.ino!==before.ino||stat.dev!==before.dev||stat.ino!==before.ino||stat.nlink!==1)throw new StorageFailure();};
      return await this.importProductionMedia({...input,source:{read:(...args)=>held.read(...args),stat:()=>held.stat(),verify}},signal);
    }finally{await handle?.close();try{await guard.assertStable();const current=await lstat(path).catch(()=>undefined);if(identity&&current?.isFile()&&!current.isSymbolicLink()&&current.nlink===1&&current.dev===identity.dev&&current.ino===identity.ino)await unlink(path);}finally{await guard.close();}}
  }

  /** Copy an authenticated immutable source through a real held file handle; never re-label a foreign ResourceRef. */
  async copyInto(taskIdValue:TaskId,sourceValue:ResourceRef,admit:()=>Promise<void>,signal:AbortSignal=new AbortController().signal,purpose?: import("@onepix/domain").VideoSourceImportPurpose):Promise<ResourceRef>{
    const taskId=validateTaskId(taskIdValue),source=resourceRefSchema.parse(sourceValue);
    if(typeof admit!=="function"||source.task_id===taskId)throw new StorageFailure();
    await admit();
    const resolved=purpose ? await this.snapshotStream(source,signal) : await this.resolve(source,signal);
    if(!MEDIA_TYPES.has(resolved.mediaType)&&!DOCUMENT_TYPES.has(resolved.mediaType))throw new StorageFailure();
    const directory=await getExistingTaskDirectory(this.#tasksRoot,source.task_id),resources=directory&&await getResourceDirectory(directory);
    if(!resources)throw new StorageFailure();
    const guard=await DirectoryGuard.tryOpen(resources.path);if(!guard)throw new StorageFailure();
    let handle:FileHandle|undefined;
    try{
      const path=join(resources.path,`${source.digest}.bin`),before=await lstat(path);
      handle=await open(path,constants.O_RDONLY|noFollowFlag());const held=handle;
      const assertIdentity=async()=>{signal.throwIfAborted();await guard.assertStable();const current=await lstat(path),opened=await held.stat();if(current.isSymbolicLink()||!current.isFile()||current.nlink!==1||!opened.isFile()||opened.nlink!==1||current.dev!==before.dev||current.ino!==before.ino||opened.dev!==before.dev||opened.ino!==before.ino||current.size!==resolved.size||opened.size!==resolved.size)throw new StorageFailure();};
      await assertIdentity();
      const imported = {handle:held,assertIdentity,admit,expectedDigest:source.digest,displayName:resolved.displayName,mediaType:resolved.mediaType};
      return purpose ? await this.import(taskId, imported, signal, purpose)
        : await this.#import(taskId, imported, signal, DOCUMENT_TYPES.has(resolved.mediaType));
    }finally{await handle?.close();await guard.close();}
  }

  /** Admitted production import reuses the exact held-reader, guarded temporary file and immutable resource owner. */
  async importProductionMedia(input:ProductionMediaImportInputV1,signal:AbortSignal=new AbortController().signal):Promise<ResourceRef>{
    assertAssetMediaRoute({kind:input.kind,media_type:input.media_type,byte_count:input.byte_count,purpose:input.purpose,consumers:[]});
    if(typeof input.admit!=="function"||typeof input.source?.verify!=="function"||!/^[a-f0-9]{64}$/u.test(input.expected_digest))throw new StorageFailure();
    await input.admit();await input.source.verify();signal.throwIfAborted();
    const stat=await input.source.stat();if(stat.size!==input.byte_count)throw new StorageFailure();
    return this.#import(input.task_id,{mediaType:input.media_type,displayName:input.display_name,expectedDigest:input.expected_digest,admit:input.admit,assertIdentity:()=>input.source.verify(),handle:input.source},signal,DOCUMENT_TYPES.has(input.media_type),true);
  }
  async import(taskId: TaskId, source: TaskResourceImportSource, signal = new AbortController().signal, purpose?: import("@onepix/domain").VideoSourceImportPurpose): Promise<ResourceRef> {
    if (!purpose) return this.#import(taskId, source, signal, false);
    const kind = source.mediaType.split("/")[0];
    if (kind !== "audio" && kind !== "image" && kind !== "video") throw new StorageFailure();
    const policy = videoSourceImportPolicy(purpose, kind);
    if (!policy || !policy.mediaTypes.some(mime => mime === source.mediaType)) throw new StorageFailure();
    return this.#import(taskId, source, signal, false, true, policy.maxBytes);
  }
  async importDocument(taskId:TaskId,source:TaskResourceImportSource,signal:AbortSignal=new AbortController().signal):Promise<ResourceRef>{return this.#import(taskId,source,signal,true);}
  async #import(taskIdValue:TaskId,sourceValue:TaskResourceImportSource,signal:AbortSignal,document:boolean,production=false,maxBytes?:number):Promise<ResourceRef>{
    try {
      const taskId = validateTaskId(taskIdValue);
      const source = parseSource(sourceValue,document,production);
      throwIfAborted(signal);
      return await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        throwIfAborted(signal);
        const taskDirectory = await ensureTaskDirectory(this.#tasksRoot, taskId);
        const resourceDirectory = await ensureResourceDirectory(taskDirectory);
        const manifest = await loadManifest(taskDirectory, taskId);
        return importResource(
          taskDirectory,
          resourceDirectory,
          manifest,
          taskId,
          source,
          signal,
          this.#nextResourceId,
          production,
          undefined,
          maxBytes,
        );
      });
    } catch (error) {
      if (isAbort(error, signal)) {
        throw abortReason(signal);
      }
      throw asStorageFailure(error);
    }
  }

  /** Stream only an exact owned snapshot; native destinations may stage bytes but must wait for completion before commit. */
  async withStream<T>(referenceValue: ResourceRef, consume: (source: { readonly size: number; readonly sha256: string; readonly mediaType:string;readonly displayName:string; readonly chunks: AsyncIterable<Uint8Array> }) => Promise<T>, signal: AbortSignal = new AbortController().signal): Promise<T> {
    const reference = resourceRefSchema.parse(referenceValue);
    return withProcessTaskLock(this.#tasksRoot, reference.task_id, async () => {
      const source = await this.#openStream(reference, signal);
      let completed = false;
      async function* chunks() {
        yield* source.chunks;
        completed = true;
      }
      const stream = chunks();
      try {
        const result = await consume({ ...source, chunks: stream });
        if (!completed) throw new StorageFailure();
        return result;
      } finally { await stream.return(undefined); }
    });
  }

  /** Immutable, digest-checked chunks for a destination that takes the same task lock. */
  async snapshotStream(referenceValue: ResourceRef, signal: AbortSignal) {
    const reference = resourceRefSchema.parse(referenceValue);
    return withProcessTaskLock(this.#tasksRoot, reference.task_id, () => this.#openStream(reference, signal));
  }

  async #openStream(reference: ResourceRef, signal: AbortSignal) {
    throwIfAborted(signal);
    const task = await getExistingTaskDirectory(this.#tasksRoot, reference.task_id);
    if (!task) throw new StorageFailure();
    const manifest = await loadManifest(task, reference.task_id);
    const matches = manifest.resources.filter(record => record.task_id === reference.task_id && record.id === reference.id && record.digest === reference.digest && record.schema_version === reference.schema_version);
    if (matches.length !== 1) throw new StorageFailure();
    const record = matches[0]!, directory = await getResourceDirectory(task);
    if (!directory) throw new StorageFailure();
    return {size: record.size, sha256: record.digest, mediaType: record.media_type, displayName: record.display_name, chunks: resourceChunks(directory, record, signal)};
  }

  async resolve(
    referenceValue: ResourceRef,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<TaskResourceResolution> {
    try {
      const reference = resourceRefSchema.parse(referenceValue);
      throwIfAborted(signal);
      return await withProcessTaskLock(
        this.#tasksRoot,
        reference.task_id,
        async () => {
          const taskDirectory = await getExistingTaskDirectory(
            this.#tasksRoot,
            reference.task_id,
          );
          if (taskDirectory === undefined) {
            throw new StorageFailure();
          }
          const manifest = await loadManifest(taskDirectory, reference.task_id);
          const matches = manifest.resources.filter((record) =>
            record.task_id === reference.task_id &&
            record.id === reference.id &&
            record.digest === reference.digest &&
            record.schema_version === reference.schema_version
          );
          if (matches.length !== 1) {
            throw new StorageFailure();
          }
          const record = matches[0]!;
          const directory = await getResourceDirectory(taskDirectory);
          if (directory === undefined) {
            throw new StorageFailure();
          }
          if(record.size>(DOCUMENT_TYPES.has(record.media_type)?MAX_TASK_DOCUMENT_BYTES:MAX_TASK_RESOURCE_BYTES))throw Error("resource_stream_required");
          const bytes = await readResource(directory, record, signal);
          return Object.freeze({
            bytes,
            displayName: record.display_name,
            mediaType: record.media_type,
            reference,
            size: record.size,
          });
        },
      );
    } catch (error) {
      if (isAbort(error, signal)) {
        throw abortReason(signal);
      }
      throw asStorageFailure(error);
    }
  }

  async remove(taskIdValue: TaskId): Promise<void> {
    try {
      const taskId = validateTaskId(taskIdValue);
      await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        const taskDirectory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
        if (taskDirectory === undefined) {
          return;
        }
        await withDirectoryGuard(taskDirectory.path, async (guard) => {
          await guard.assertStable(true);
          await rm(join(taskDirectory.path, RESOURCES_DIRECTORY), {
            force: true,
            recursive: true,
          });
          await rm(join(taskDirectory.path, MANIFEST_FILE), { force: true });
          await guard.sync(true);
        }, taskDirectory.identity);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

async function importResource(
  taskDirectory: TaskDirectoryReference,
  resourceDirectory: ResourceDirectoryReference,
  manifest: TaskResourceManifest,
  taskId: TaskId,
  source: TaskResourceImportSource,
  signal: AbortSignal,
  nextResourceId: () => string,
  production=false,
  fontSource?: string,
  maxBytes?: number,
): Promise<ResourceRef> {
  await source.assertIdentity();
  await source.admit?.();
  const initial = sourceSnapshot(await source.handle.stat(),maxBytes ?? (production?assetMediaLimits[assetMediaKindForMime(source.mediaType)]:DOCUMENT_TYPES.has(source.mediaType)?MAX_TASK_DOCUMENT_BYTES:MAX_TASK_RESOURCE_BYTES));
  if (maxBytes !== undefined && initial.size === 0) throw new StorageFailure();
  const temporaryPath = join(
    resourceDirectory.path,
    `.resource-${randomUUID()}.tmp`,
  );
  let temporary: FileHandle | undefined;
  let temporaryCreated = false;
  let publishedPath: string | undefined;
  try {
    temporary = await open(
      temporaryPath,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        noFollowFlag(),
      0o600,
    );
    temporaryCreated = true;
    const hash = createHash("sha256"),textDecoder=source.mediaType==="text/plain"?new TextDecoder("utf-8",{fatal:true}):undefined;
    let position = 0;
    while (position < initial.size) {
      throwIfAborted(signal);
      await assertSourceStable(source, initial);
      const length = Math.min(
        TASK_RESOURCE_CHUNK_BYTES,
        initial.size - position,
      );
      const chunk = Buffer.allocUnsafe(length);
      const { bytesRead } = await source.handle.read(
        chunk,
        0,
        length,
        position,
      );
      if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > length) {
        throw new StorageFailure();
      }
      const bytes = chunk.subarray(0, bytesRead);
      textDecoder?.decode(bytes,{stream:true});
      await writeAll(temporary, bytes, position);
      hash.update(bytes);
      position += bytesRead;
      await assertSourceStable(source, initial);
    }
    textDecoder?.decode();
    const probe = Buffer.allocUnsafe(1);
    const { bytesRead: probeBytes } = await source.handle.read(
      probe,
      0,
      1,
      initial.size,
    );
    if (probeBytes !== 0 || position !== initial.size) {
      throw new StorageFailure();
    }
    await assertSourceStable(source, initial);
    throwIfAborted(signal);
    await temporary.sync();
    await temporary.close();
    temporary = undefined;

    const digest = hash.digest("hex");
    if (source.expectedDigest !== undefined && source.expectedDigest !== digest) throw new StorageFailure();
    const pinnedFont = fontSource === undefined ? undefined : manifest.font_sources?.[fontSource];
    if (pinnedFont !== undefined && pinnedFont !== digest) throw new StorageFailure();
    const fontSources = fontSource === undefined || pinnedFont === digest ? manifest.font_sources
      : { ...manifest.font_sources, [fontSource]: digest };
    await source.admit?.();
    const existing = manifest.resources.filter((record) =>
      record.digest === digest
    );
    if (existing.length > 1) {
      throw new StorageFailure();
    }
    if (existing.length === 1) {
      if(existing[0]!.media_type!==source.mediaType||existing[0]!.size!==initial.size)throw new StorageFailure();
      await unlink(temporaryPath);
      temporaryCreated = false;
      const record = existing[0]!;
      if (MEDIA_TYPES.has(record.media_type) && record.size > MAX_TASK_RESOURCE_BYTES) {
        // Drain the verified stream to check the existing immutable file without buffering a second copy.
        for await (const _chunk of resourceChunks(resourceDirectory, record, signal)) { /* verified at EOF */ }
      } else {
        await readResource(resourceDirectory, record, signal);
      }
      if (fontSources !== manifest.font_sources) {
        if (record.display_name !== source.displayName) throw new StorageFailure();
        await writeAtomicJson(taskDirectory.path, MANIFEST_FILE, { ...manifest, font_sources: fontSources }, taskDirectory.identity, source.admit);
      }
      return resourceRefSchema.parse({
        digest: record.digest,
        id: record.id,
        schema_version: 1,
        task_id: record.task_id,
      });
    }

    const id = nextResourceId();
    if (!RESOURCE_ID.test(id)) {
      throw new StorageFailure();
    }
    const targetPath = join(resourceDirectory.path, `${digest}.bin`);
    await withDirectoryGuard(resourceDirectory.path, async (guard) => {
      await guard.assertStable();
      await assertSourceStable(source, initial);
      try {
        await lstat(targetPath);
        throw new StorageFailure();
      } catch (error) {
        if (error instanceof StorageFailure || errorCode(error) !== "ENOENT") {
          throw error;
        }
      }
      await source.admit?.();
      await rename(temporaryPath, targetPath);
      temporaryCreated = false;
      publishedPath = targetPath;
      await guard.sync();
    }, resourceDirectory.identity);

    const record: TaskResourceRecord = Object.freeze({
      ...(production?{production:true as const}:{}),
      digest,
      display_name: source.displayName,
      id,
      media_type: source.mediaType,
      schema_version: 1,
      size: initial.size,
      task_id: taskId,
    });
    if(production&&source.mediaType==="application/json")await readResource(resourceDirectory,record,signal);
    const resources = [...manifest.resources, record].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    );
    await assertSourceStable(source, initial);
    await writeAtomicJson(
      taskDirectory.path,
      MANIFEST_FILE,
      { ...manifest, resources, ...(fontSources ? { font_sources: fontSources } : {}) },
      taskDirectory.identity,
      source.admit,
    );
    publishedPath = undefined;
    return resourceRefSchema.parse({
      digest,
      id,
      schema_version: 1,
      task_id: taskId,
    });
  } catch (error) {
    await temporary?.close().catch(() => undefined);
    if (temporaryCreated) {
      await unlink(temporaryPath).catch(() => undefined);
    }
    if (publishedPath !== undefined) {
      await unlink(publishedPath).catch(() => undefined);
    }
    throw error;
  }
}

function parseSource(value: TaskResourceImportSource,document:boolean,production=false,nativeFont=false): TaskResourceImportSource {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.assertIdentity !== "function" ||
    typeof value.handle?.read !== "function" ||
    typeof value.handle?.stat !== "function" ||
    typeof value.displayName !== "string" ||
    value.displayName.trim().length === 0 ||
    Buffer.byteLength(value.displayName, "utf8") > 255 ||
    value.displayName.includes("/") ||
    value.displayName.includes("\\") ||
    value.displayName.includes("\u0000") ||
    typeof value.mediaType !== "string" ||
    !((production?new Set([...MEDIA_TYPES,...DOCUMENT_TYPES,"application/json"]):document?DOCUMENT_TYPES:MEDIA_TYPES).has(value.mediaType) || nativeFont && value.mediaType === TASK_FONT_MIME)
  ) {
    throw new StorageFailure();
  }
  return value;
}

function sourceSnapshot(metadata: Awaited<ReturnType<TaskResourceImportHandle["stat"]>>,maxBytes:number): SourceSnapshot {
  if (
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0 ||
    metadata.size > maxBytes
  ) {
    throw new StorageFailure();
  }
  return { maximum:maxBytes, identity: "identity" in metadata ? nativeFileIdentitySchema.parse(metadata.identity) : JSON.stringify([String(metadata.dev),String(metadata.ino)]), size: metadata.size };
}

async function assertSourceStable(
  source: TaskResourceImportSource,
  expected: SourceSnapshot,
): Promise<void> {
  await source.assertIdentity();
  const current = sourceSnapshot(await source.handle.stat(),expected.maximum);
  if (
    current.identity !== expected.identity ||
    current.size !== expected.size
  ) {
    throw new StorageFailure();
  }
}

async function writeAll(
  handle: FileHandle,
  bytes: Uint8Array,
  position: number,
): Promise<void> {
  let written = 0;
  while (written < bytes.byteLength) {
    const result = await handle.write(
      bytes,
      written,
      bytes.byteLength - written,
      position + written,
    );
    if (result.bytesWritten <= 0) {
      throw new StorageFailure();
    }
    written += result.bytesWritten;
  }
}

async function loadManifest(
  taskDirectory: TaskDirectoryReference,
  taskId: TaskId,
): Promise<TaskResourceManifest> {
  return (
    await readAtomicJson(
      taskDirectory.path,
      MANIFEST_FILE,
      (value) => parseManifest(value, taskId),
      taskDirectory.identity,
    )
  ) ?? { resources: [], schema_version: 1 };
}

function parseManifest(value: unknown, taskId: TaskId): TaskResourceManifest {
  const hasFontSources = typeof value === "object" && value !== null && Object.hasOwn(value, "font_sources");
  const manifest = exactObject(value, ["resources", "schema_version", ...(hasFontSources ? ["font_sources"] : [])]);
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.resources)) {
    throw new StorageFailure();
  }
  const resources = manifest.resources.map((value) => {
    const production=typeof value==="object"&&value!==null&&Reflect.get(value,"production")===true;
    const record = exactObject(value, [
      ...(production?["production"]:[]),
      "digest",
      "display_name",
      "id",
      "media_type",
      "schema_version",
      "size",
      "task_id",
    ]);
    const reference = resourceRefSchema.parse({
      digest: record.digest,
      id: record.id,
      schema_version: record.schema_version,
      task_id: record.task_id,
    });
    if (
      reference.task_id !== taskId ||
      typeof record.display_name !== "string" ||
      record.display_name.trim().length === 0 ||
      Buffer.byteLength(record.display_name, "utf8") > 255 ||
      record.display_name.includes("/") ||
      record.display_name.includes("\\") ||
      typeof record.media_type !== "string" ||
      (!MEDIA_TYPES.has(record.media_type) && !DOCUMENT_TYPES.has(record.media_type) && record.media_type !== "application/json" && !(record.media_type === TASK_FONT_MIME && !production)) ||
      typeof record.size !== "number" ||
      !Number.isSafeInteger(record.size) ||
      record.size < 0 ||
      record.size > (production?assetMediaLimits[assetMediaKindForMime(record.media_type)]:DOCUMENT_TYPES.has(record.media_type)?MAX_TASK_DOCUMENT_BYTES:MAX_TASK_RESOURCE_BYTES) ||
      (record.media_type === "application/json" && record.size > MAX_TASK_JSON_BYTES)
    ) {
      throw new StorageFailure();
    }
    return Object.freeze({
      ...(production?{production:true as const}:{}),
      digest: reference.digest,
      display_name: record.display_name,
      id: reference.id,
      media_type: record.media_type,
      schema_version: 1 as const,
      size: record.size,
      task_id: reference.task_id,
    });
  });
  const identities = new Set<string>();
  const digests = new Set<string>();
  for (const record of resources) {
    if (identities.has(record.id) || digests.has(record.digest)) {
      throw new StorageFailure();
    }
    identities.add(record.id);
    digests.add(record.digest);
  }
  const fontSources = hasFontSources
    ? z.record(z.string().regex(TASK_FONT_SOURCE_KEY), z.string().regex(/^[a-f0-9]{64}$/u)).parse(manifest.font_sources)
    : undefined;
  if (fontSources) {
    const fontDigests = new Set(resources.filter(record => record.media_type === TASK_FONT_MIME).map(record => record.digest));
    if (Object.values(fontSources).some(digest => !fontDigests.has(digest))) throw new StorageFailure();
  }
  return Object.freeze({
    ...(fontSources ? { font_sources: Object.freeze(fontSources) } : {}),
    resources: Object.freeze(resources),
    schema_version: 1,
  });
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new StorageFailure();
  }
  const entries = Object.entries(value);
  if (
    entries.length !== keys.length ||
    entries.some(([key]) => !keys.includes(key))
  ) {
    throw new StorageFailure();
  }
  return value as Record<string, unknown>;
}

async function ensureResourceDirectory(
  taskDirectory: TaskDirectoryReference,
): Promise<ResourceDirectoryReference> {
  const path = join(taskDirectory.path, RESOURCES_DIRECTORY);
  return withDirectoryGuard(taskDirectory.path, async (parent) => {
    await parent.assertStable(true);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    const child = await DirectoryGuard.tryOpen(path);
    if (child === undefined) {
      throw new StorageFailure();
    }
    try {
      assertDirectChild(taskDirectory, child.identityToken(), RESOURCES_DIRECTORY);
      await child.assertStable();
      await parent.sync(true);
      return { identity: child.identityToken(), path };
    } finally {
      await child.close();
    }
  }, taskDirectory.identity);
}

async function getResourceDirectory(
  taskDirectory: TaskDirectoryReference,
): Promise<ResourceDirectoryReference | undefined> {
  const path = join(taskDirectory.path, RESOURCES_DIRECTORY);
  return withDirectoryGuard(taskDirectory.path, async (parent) => {
    const child = await DirectoryGuard.tryOpen(path);
    if (child === undefined) {
      await parent.assertStable();
      return undefined;
    }
    try {
      assertDirectChild(taskDirectory, child.identityToken(), RESOURCES_DIRECTORY);
      await child.assertStable();
      await parent.assertStable();
      return { identity: child.identityToken(), path };
    } finally {
      await child.close();
    }
  }, taskDirectory.identity);
}

function assertDirectChild(
  parent: TaskDirectoryReference,
  child: DirectoryIdentityToken,
  name: string,
): void {
  const descendant = relative(parent.identity.realPath, child.realPath);
  if (descendant !== name || isAbsolute(descendant) || descendant.includes(sep)) {
    throw new StorageFailure();
  }
}

async function readResource(directory: ResourceDirectoryReference, record: TaskResourceRecord, signal: AbortSignal): Promise<Uint8Array> {
  if (record.media_type === "application/json" && !record.production) {
    throwIfAborted(signal);
    const original = await readCreateOnlyAtomicJsonBytes(directory.path, jsonFileName(record.digest), value => z.record(z.string(), z.json()).parse(value), directory.identity, MAX_TASK_JSON_BYTES);
    throwIfAborted(signal);
    if (!original || original.bytes.length !== record.size || createHash("sha256").update(original.bytes).digest("hex") !== record.digest) throw new StorageFailure();
    return original.bytes;
  }
  const parts: Uint8Array[] = [];
  for await (const chunk of resourceChunks(directory, record, signal)) parts.push(chunk);
  const result=new Uint8Array(Buffer.concat(parts));
  if(record.media_type==="text/plain")new TextDecoder("utf-8",{fatal:true}).decode(result);
  if(record.media_type==="application/json")z.record(z.string(),z.json()).parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(result)));
  return result;
}

async function* resourceChunks(directory: ResourceDirectoryReference, record: TaskResourceRecord, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const json = record.media_type === "application/json" && !record.production;
  if (json) await readCreateOnlyAtomicJson(directory.path, jsonFileName(record.digest), value => z.record(z.string(), z.json()).parse(value), directory.identity, MAX_TASK_JSON_BYTES);
  const path = join(directory.path, json ? jsonFileName(record.digest) : `${record.digest}.bin`);
  const guard = await DirectoryGuard.tryOpen(directory.path, directory.identity);
  if (!guard) throw new StorageFailure();
  let handle: FileHandle | undefined;
  try {
    throwIfAborted(signal);
    const before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) throw new StorageFailure();
    handle = await open(path, constants.O_RDONLY | noFollowFlag());
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== record.size) throw new StorageFailure();
    const hash = createHash("sha256");
    let position = 0;
    while (position < record.size) {
      throwIfAborted(signal); await guard.assertStable();
      const bytes = Buffer.allocUnsafe(Math.min(TASK_RESOURCE_CHUNK_BYTES, record.size - position));
      const result = await handle.read(bytes, 0, bytes.byteLength, position);
      if (result.bytesRead <= 0 || result.bytesRead > bytes.byteLength) throw new StorageFailure();
      const chunk = bytes.subarray(0, result.bytesRead); hash.update(chunk); position += result.bytesRead;
      yield chunk;
    }
    const probe = Buffer.allocUnsafe(1);
    const { bytesRead } = await handle.read(probe, 0, 1, record.size);
    const [after, final] = await Promise.all([lstat(path), handle.stat()]);
    if (bytesRead !== 0 || position !== record.size || after.isSymbolicLink() || !after.isFile() || after.nlink !== 1 || after.dev !== before.dev || after.ino !== before.ino || final.dev !== before.dev || final.ino !== before.ino || final.size !== record.size || hash.digest("hex") !== record.digest) throw new StorageFailure();
    await guard.assertStable();
  } finally { await handle?.close(); await guard.close(); }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw abortReason(signal);
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted && (
    error === signal.reason ||
    (error instanceof Error && error.name === "AbortError")
  );
}
