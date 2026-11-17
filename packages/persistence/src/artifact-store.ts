import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { ArtifactStreamPutRequest, ArtifactPutRequest, ArtifactStore, Clock } from "@onepix/application";
import {
  artifactRecordSchema,
  relativeArtifactPathSchema,
  taskIdSchema,
  type ArtifactRecord,
  type RelativeArtifactPath,
  type TaskId,
} from "@onepix/domain";

import {
  asStorageFailure,
  DirectoryGuard,
  ensureTaskDirectory,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  readFileHandleBounded,
  readAtomicJson,
  StorageFailure,
  type TaskDirectoryReference,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicJson,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

export const MAX_ARTIFACT_BYTES = 512 * 1_024 * 1_024;

const ARTIFACTS_FILE = "artifacts.json";
const PENDING_ARTIFACT_FILE = "artifact-pending.json";
const MAX_PATH_BYTES = 4_096;
const PORTABLE_RESERVED_NAME = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
const TEMPORARY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

interface ArtifactManifest {
  readonly artifacts: readonly ArtifactRecord[];
  readonly schema_version: 1;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

interface ArtifactTarget {
  readonly directory: TaskDirectoryReference;
  readonly fileName: string;
  readonly path: string;
}

export class FsArtifactStore implements ArtifactStore {
  readonly #clock: Clock;
  readonly #tasksRoot: string;
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(tasksRoot: string, clock: Clock) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    this.#clock = clock;
  }

  async put(input: ArtifactPutRequest): Promise<ArtifactRecord> {
    return this.#enqueue(async () => {
      try {
        const request = parsePutRequest(input);
        if (request.bytes.byteLength > MAX_ARTIFACT_BYTES) {
          throw new StorageFailure();
        }
        await request.admit?.();
        const bytes = Buffer.from(request.bytes);
        const sha256 = sha256Hex(bytes);
        return await withProcessTaskLock(this.#tasksRoot, request.task_id, async () => {
          const taskDirectory = await ensureTaskDirectory(this.#tasksRoot, request.task_id);
          const manifest = await loadManifest(taskDirectory, request.task_id);
          const existing = manifest.artifacts.find(
            ({ path }) => path.toLowerCase() === request.path.toLowerCase(),
          );
          if (existing !== undefined) {
            if (!recordMatchesRequest(existing, request, sha256, bytes.byteLength)) {
              throw new StorageFailure();
            }
            const target = await findArtifactTarget(taskDirectory, existing.path);
            if (target === undefined) {
              throw new StorageFailure();
            }
            await recoverArtifactPublication(target, request.admit);
            const persisted = await readArtifactBytes(taskDirectory, existing);
            if (!persisted.equals(bytes)) {
              throw new StorageFailure();
            }
            await request.admit?.();
            await clearMatchingPendingArtifact(taskDirectory, existing);
            return existing;
          }

          const pending = await loadPendingArtifact(taskDirectory, request.task_id);
          const record = pending ?? artifactRecordSchema.parse({
              created_at: this.#clock.now().toISOString(),
              kind: request.kind,
              path: request.path,
              schema_version: 1,
              sha256,
              size: bytes.byteLength,
              task_id: request.task_id,
            });
          if (!recordMatchesRequest(record, request, sha256, bytes.byteLength)) {
            throw new StorageFailure();
          }
          if (pending === undefined) {
            await writeAtomicJson(
              taskDirectory.path,
              PENDING_ARTIFACT_FILE,
              { artifact: record, schema_version: 1 },
              taskDirectory.identity,
              request.admit,
            );
          }
          const target = await ensureArtifactTarget(taskDirectory, request.path);
          if (await artifactTargetExists(target)) {
            await recoverArtifactPublication(target, request.admit);
            const persisted = await readArtifactBytes(taskDirectory, record);
            if (!persisted.equals(bytes)) {
              throw new StorageFailure();
            }
          } else if (
            !(await recoverUnpublishedArtifact(target, record, bytes, taskDirectory, request.admit))
          ) {
            await writeArtifactAtomically(target, bytes, taskDirectory, request.admit);
          }
          const artifacts = [...manifest.artifacts, record]
            .sort((left, right) => compareText(left.path, right.path));
          await writeAtomicJson(
            taskDirectory.path,
            ARTIFACTS_FILE,
            { artifacts, schema_version: 1 },
            taskDirectory.identity,
            request.admit,
          );
          await request.admit?.();
          await removePendingArtifact(taskDirectory);
          return record;
        });
      } catch (error) {
        throw asStorageFailure(error);
      }
    });
  }

  /** Same pending/manifest publication transaction with a bounded host-owned byte stream. */
  putStream(input:ArtifactStreamPutRequest):Promise<ArtifactRecord>{
    return this.#putStream(input, false);
  }

  /** Restore an absent file from authenticated bytes without replacing any published file. */
  restoreMissingStream(input: ArtifactStreamPutRequest): Promise<ArtifactRecord> {
    return this.#putStream(input, true);
  }

  async #putStream(input:ArtifactStreamPutRequest, restoreMissing:boolean):Promise<ArtifactRecord>{
    return this.#enqueue(async()=>{try{
      if(typeof input.admit!=="function"||!Number.isSafeInteger(input.size)||input.size<0||input.size>MAX_ARTIFACT_BYTES||!/^[a-f0-9]{64}$/u.test(input.sha256)||typeof input.chunks?.[Symbol.asyncIterator]!=="function")throw new StorageFailure();
      const request=parsePutRequest({task_id:input.task_id,path:input.path,kind:input.kind,bytes:new Uint8Array(),admit:input.admit});
      await input.admit();
      return withProcessTaskLock(this.#tasksRoot,request.task_id,async()=>{
        const taskDirectory=await ensureTaskDirectory(this.#tasksRoot,request.task_id),manifest=await loadManifest(taskDirectory,request.task_id);
        const existing=manifest.artifacts.find(row=>row.path.toLowerCase()===request.path.toLowerCase());
        if(existing){
          if(!recordMatchesRequest(existing,request,input.sha256,input.size))throw new StorageFailure();
          const target = restoreMissing
            ? await ensureArtifactTarget(taskDirectory, existing.path)
            : await findArtifactTarget(taskDirectory, existing.path);
          if (!target) throw new StorageFailure();
          if (restoreMissing && !await artifactTargetExists(target)) {
            const pending = await loadPendingArtifact(taskDirectory, request.task_id);
            if (pending && !artifactRecordsEqual(pending, existing)) throw new StorageFailure();
            if (!await recoverUnpublishedArtifact(target, existing, undefined, taskDirectory, input.admit)) {
              await writeArtifactAtomically(target, input, taskDirectory, input.admit);
            }
          } else {
            await recoverArtifactPublication(target, input.admit);
          }
          await verifyStreamedArtifact(taskDirectory,existing);await input.admit();await clearMatchingPendingArtifact(taskDirectory,existing);return existing;
        }
        const pending=await loadPendingArtifact(taskDirectory,request.task_id);
        const record=pending??artifactRecordSchema.parse({schema_version:1,task_id:request.task_id,path:request.path,kind:request.kind,size:input.size,sha256:input.sha256,created_at:this.#clock.now().toISOString()});
        if(!recordMatchesRequest(record,request,input.sha256,input.size))throw new StorageFailure();
        if(!pending)await writeAtomicJson(taskDirectory.path,PENDING_ARTIFACT_FILE,{artifact:record,schema_version:1},taskDirectory.identity,input.admit);
        const target=await ensureArtifactTarget(taskDirectory,request.path);
        if(await artifactTargetExists(target)){await recoverArtifactPublication(target,input.admit);await verifyStreamedArtifact(taskDirectory,record);}
        else if(!await recoverUnpublishedArtifact(target,record,undefined,taskDirectory,input.admit))await writeArtifactAtomically(target,{size:input.size,sha256:input.sha256,chunks:input.chunks},taskDirectory,input.admit);
        await verifyStreamedArtifact(taskDirectory,record);
        const artifacts=[...manifest.artifacts,record].sort((a,b)=>compareText(a.path,b.path));
        await writeAtomicJson(taskDirectory.path,ARTIFACTS_FILE,{artifacts,schema_version:1},taskDirectory.identity,input.admit);
        await input.admit();await removePendingArtifact(taskDirectory);return record;
      });
    }catch(error){throw asStorageFailure(error);}});
  }

  async get(
    taskId: TaskId,
    path: RelativeArtifactPath,
  ): Promise<Uint8Array | undefined> {
    return this.#read(taskId, path);
  }

  async getVerified(expected: ArtifactRecord): Promise<Uint8Array | undefined> {
    try {
      const record = artifactRecordSchema.parse(expected);
      return await this.#read(record.task_id, record.path, record);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  /** Open under the task lock, then release it before a same-task resource import. All borrowed reads retain native guards and exact-record checks. */
  async withVerifiedSource<T>(raw:ArtifactRecord,consume:(source:import("@onepix/application").ProductionMediaReaderV1)=>Promise<T>,signal:AbortSignal=new AbortController().signal):Promise<T>{
    try{
      const record=artifactRecordSchema.parse(raw);if(typeof consume!=="function"||record.size>MAX_ARTIFACT_BYTES)throw new StorageFailure();signal.throwIfAborted();
      const held=await withProcessTaskLock(this.#tasksRoot,validateTaskId(record.task_id),async()=>{
        const directory=await getExistingTaskDirectory(this.#tasksRoot,record.task_id);if(!directory)throw new StorageFailure();const saved=(await loadManifest(directory,record.task_id)).artifacts.find(row=>row.path===record.path);if(!saved||!artifactRecordsEqual(saved,record))throw new StorageFailure();
        const target=await findArtifactTarget(directory,parsePortablePath(record.path));if(!target)throw new StorageFailure();let taskGuard:DirectoryGuard|undefined,guard:DirectoryGuard|undefined,handle:FileHandle|undefined;
        try{taskGuard=await DirectoryGuard.tryOpen(directory.path);guard=await DirectoryGuard.tryOpen(target.directory.path);if(!taskGuard||!guard)throw new StorageFailure();const identity=await ownedRegularFile(target.path);handle=await open(target.path,constants.O_RDONLY|noFollowFlag());await taskGuard.assertStable(true);await guard.assertStable(true);await assertOpenedFile(handle,target.path,identity);return{directory,target,taskGuard,guard,handle,identity};}
        catch(error){await handle?.close().catch(()=>undefined);await guard?.close().catch(()=>undefined);await taskGuard?.close().catch(()=>undefined);throw error;}
      });
      let closed=false;
      const verify=async()=>{signal.throwIfAborted();if(closed)throw new StorageFailure();await held.taskGuard.assertStable(true);await held.guard.assertStable(true);await assertOpenedFile(held.handle,held.target.path,held.identity);if((await held.handle.stat()).size!==record.size)throw new StorageFailure();const actual=(await loadManifest(held.directory,record.task_id)).artifacts.find(row=>row.path===record.path);if(!actual||!artifactRecordsEqual(actual,record))throw new StorageFailure();};
      try{
        await verifyStreamedHandle(held.handle,record,verify);
        const value=await consume({verify,stat:async()=>{await verify();return held.handle.stat();},read:async(buffer,offset,length,position)=>{await verify();if(!(buffer instanceof Uint8Array)||buffer.buffer instanceof SharedArrayBuffer||![offset,length,position].every(Number.isSafeInteger)||offset<0||length<0||length>65536||position<0||position>record.size||offset+length>buffer.length)throw new StorageFailure();const result=await held.handle.read(buffer,offset,length,position);await verify();return{bytesRead:result.bytesRead};}});
        await verify();return value;
      }finally{closed=true;await held.handle.close();await held.guard.close();await held.taskGuard.close();}
    }catch(error){if(signal.aborted)throw signal.reason??error;throw asStorageFailure(error);}
  }

  async #read(taskId: TaskId, path: RelativeArtifactPath, expected?: ArtifactRecord): Promise<Uint8Array | undefined> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      const parsedPath = parsePortablePath(path);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const taskDirectory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (taskDirectory === undefined) {
          return undefined;
        }
        const manifest = await loadManifest(taskDirectory, parsedTaskId);
        const record = manifest.artifacts.find(({ path: candidate }) => candidate === parsedPath);
        if (record === undefined || expected && !artifactRecordsEqual(record, expected)) {
          return undefined;
        }
        return readArtifactBytes(taskDirectory, record);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  /** A guarded immutable snapshot for admission callbacks already holding this task's write queue. */
  async readSnapshot(taskId:TaskId,path:RelativeArtifactPath):Promise<{record:ArtifactRecord;bytes:Uint8Array}|undefined>{
    try{const parsedTaskId=validateTaskId(taskId),parsedPath=parsePortablePath(path),directory=await getExistingTaskDirectory(this.#tasksRoot,parsedTaskId);if(!directory)return undefined;const manifest=await loadManifest(directory,parsedTaskId),record=manifest.artifacts.find(row=>row.path===parsedPath);if(!record)return undefined;return{record,bytes:await readArtifactBytes(directory,record)};}catch(error){throw asStorageFailure(error);}
  }

  async list(taskId: TaskId): Promise<readonly ArtifactRecord[]> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const taskDirectory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (taskDirectory === undefined) {
          return [];
        }
        return (await loadManifest(taskDirectory, parsedTaskId)).artifacts;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function parsePutRequest(input: ArtifactPutRequest): ArtifactPutRequest {
  if (!isPlainObject(input) || !hasExactKeys(input, ["bytes", "kind", "path", "task_id", ...(Object.hasOwn(input, "admit") ? ["admit"] : [])]) || (Object.hasOwn(input, "admit") && typeof input.admit !== "function")) {
    throw new StorageFailure();
  }
  if (!(input.bytes instanceof Uint8Array)) {
    throw new StorageFailure();
  }
  const taskId = taskIdSchema.parse(input.task_id);
  const path = parsePortablePath(input.path);
  if (typeof input.kind !== "string" || input.kind.length === 0 || input.kind.length > 128) {
    throw new StorageFailure();
  }
  return { bytes: input.bytes, kind: input.kind, path, task_id: taskId, ...(input.admit === undefined ? {} : { admit: input.admit }) };
}

function parsePortablePath(value: unknown): RelativeArtifactPath {
  const path = relativeArtifactPathSchema.parse(value);
  if (Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES) {
    throw new StorageFailure();
  }
  for (const segment of path.split("/")) {
    if (
      Buffer.byteLength(segment, "utf8") > 255 ||
      segment.includes(":") ||
      /[ .]$/u.test(segment) ||
      PORTABLE_RESERVED_NAME.test(segment)
    ) {
      throw new StorageFailure();
    }
  }
  return path;
}

async function loadManifest(
  taskDirectory: TaskDirectoryReference,
  taskId: TaskId,
): Promise<ArtifactManifest> {
  return (
    await readAtomicJson(
      taskDirectory.path,
      ARTIFACTS_FILE,
      (value) => parseManifest(value, taskId),
      taskDirectory.identity,
    )
  ) ?? { artifacts: [], schema_version: 1 };
}

function parseManifest(value: unknown, taskId: TaskId): ArtifactManifest {
  if (!isPlainObject(value) || !hasExactKeys(value, ["artifacts", "schema_version"])) {
    throw new StorageFailure();
  }
  if (value.schema_version !== 1 || !Array.isArray(value.artifacts)) {
    throw new StorageFailure();
  }
  const artifacts = value.artifacts.map((entry) => artifactRecordSchema.parse(entry));
  const paths = new Set<string>();
  for (const artifact of artifacts) {
    parsePortablePath(artifact.path);
    const pathKey = artifact.path.toLowerCase();
    if (artifact.task_id !== taskId || paths.has(pathKey)) {
      throw new StorageFailure();
    }
    paths.add(pathKey);
  }
  artifacts.sort((left, right) => compareText(left.path, right.path));
  return Object.freeze({
    artifacts: Object.freeze(artifacts),
    schema_version: 1 as const,
  });
}

async function loadPendingArtifact(
  taskDirectory: TaskDirectoryReference,
  taskId: TaskId,
): Promise<ArtifactRecord | undefined> {
  return readAtomicJson(
    taskDirectory.path,
    PENDING_ARTIFACT_FILE,
    (value) => parsePendingArtifact(value, taskId),
    taskDirectory.identity,
  );
}

function parsePendingArtifact(value: unknown, taskId: TaskId): ArtifactRecord {
  if (!isPlainObject(value) || !hasExactKeys(value, ["artifact", "schema_version"])) {
    throw new StorageFailure();
  }
  if (value.schema_version !== 1) {
    throw new StorageFailure();
  }
  const artifact = artifactRecordSchema.parse(value.artifact);
  parsePortablePath(artifact.path);
  if (artifact.task_id !== taskId) {
    throw new StorageFailure();
  }
  return artifact;
}

function recordMatchesRequest(
  record: ArtifactRecord,
  request: ArtifactPutRequest,
  sha256: string,
  size: number,
): boolean {
  return record.task_id === request.task_id &&
    record.path === request.path &&
    record.kind === request.kind &&
    record.sha256 === sha256 &&
    record.size === size;
}

function artifactRecordsEqual(left: ArtifactRecord, right: ArtifactRecord): boolean {
  return left.created_at === right.created_at &&
    left.kind === right.kind &&
    left.path === right.path &&
    left.schema_version === right.schema_version &&
    left.sha256 === right.sha256 &&
    left.size === right.size &&
    left.task_id === right.task_id;
}

async function clearMatchingPendingArtifact(
  taskDirectory: TaskDirectoryReference,
  expected: ArtifactRecord,
): Promise<void> {
  const pending = await loadPendingArtifact(taskDirectory, expected.task_id);
  if (pending === undefined) {
    return;
  }
  if (!artifactRecordsEqual(pending, expected)) {
    throw new StorageFailure();
  }
  await removePendingArtifact(taskDirectory);
}

async function removePendingArtifact(
  taskDirectory: TaskDirectoryReference,
): Promise<void> {
  const path = join(taskDirectory.path, PENDING_ARTIFACT_FILE);
  await withDirectoryGuard(taskDirectory.path, async (guard) => {
    await guard.assertStable();
    await ownedRegularFile(path);
    await unlink(path);
    await guard.sync();
  }, taskDirectory.identity);
}

async function ensureArtifactTarget(
  taskDirectory: TaskDirectoryReference,
  path: RelativeArtifactPath,
): Promise<ArtifactTarget> {
  const segments = path.split("/");
  const fileName = segments.pop();
  if (fileName === undefined) {
    throw new StorageFailure();
  }
  let directory = taskDirectory;
  for (const segment of segments) {
    directory = await ensureDirectChildDirectory(directory, segment);
  }
  return { directory, fileName, path: join(directory.path, fileName) };
}

async function findArtifactTarget(
  taskDirectory: TaskDirectoryReference,
  path: RelativeArtifactPath,
): Promise<ArtifactTarget | undefined> {
  const segments = path.split("/");
  const fileName = segments.pop();
  if (fileName === undefined) {
    throw new StorageFailure();
  }
  let directory = taskDirectory;
  for (const segment of segments) {
    const child = await getDirectChildDirectory(directory, segment);
    if (child === undefined) {
      return undefined;
    }
    directory = child;
  }
  return { directory, fileName, path: join(directory.path, fileName) };
}

async function ensureDirectChildDirectory(
  parent: TaskDirectoryReference,
  segment: string,
): Promise<TaskDirectoryReference> {
  const path = join(parent.path, segment);
  return withDirectoryGuard(parent.path, async (parentGuard) => {
    await parentGuard.assertStable(true);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    await parentGuard.assertStable(true);
    const child = await DirectoryGuard.tryOpen(path);
    if (child === undefined) {
      throw new StorageFailure();
    }
    try {
      assertDirectChild(parent, child.identityToken(), segment);
      await child.assertStable();
      await parentGuard.sync(true);
      return { identity: child.identityToken(), path };
    } finally {
      await child.close();
    }
  }, parent.identity);
}

async function getDirectChildDirectory(
  parent: TaskDirectoryReference,
  segment: string,
): Promise<TaskDirectoryReference | undefined> {
  const path = join(parent.path, segment);
  return withDirectoryGuard(parent.path, async (parentGuard) => {
    await parentGuard.assertStable();
    const child = await DirectoryGuard.tryOpen(path);
    if (child === undefined) {
      await parentGuard.assertStable();
      return undefined;
    }
    try {
      assertDirectChild(parent, child.identityToken(), segment);
      await child.assertStable();
      await parentGuard.assertStable();
      return { identity: child.identityToken(), path };
    } finally {
      await child.close();
    }
  }, parent.identity);
}

function assertDirectChild(
  parent: TaskDirectoryReference,
  child: TaskDirectoryReference["identity"],
  segment: string,
): void {
  const descendant = relative(parent.identity.realPath, child.realPath);
  if (descendant !== segment || isAbsolute(descendant) || descendant.includes(sep)) {
    throw new StorageFailure();
  }
}

async function readArtifactBytes(
  taskDirectory: TaskDirectoryReference,
  record: ArtifactRecord,
): Promise<Buffer> {
  const target = await findArtifactTarget(taskDirectory, record.path);
  if (target === undefined) {
    throw new StorageFailure();
  }
  let handle: FileHandle | undefined;
  try {
    const bytes = await withDirectoryGuard(target.directory.path, async (guard) => {
      await guard.assertStable();
      const before = await ownedRegularFile(target.path);
      handle = await open(target.path, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable();
      await assertOpenedFile(handle, target.path, before);
      const opened = await handle.stat();
      if (!Number.isSafeInteger(opened.size) || opened.size > MAX_ARTIFACT_BYTES) {
        throw new StorageFailure();
      }
      const finalPath = await realpath(target.path);
      assertFinalContainment(taskDirectory, finalPath, record.path);
      const value = await readFileHandleBounded(handle, MAX_ARTIFACT_BYTES);
      await guard.assertStable();
      await assertOpenedFile(handle, target.path, before);
      await handle.close();
      handle = undefined;
      return value;
    }, target.directory.identity);
    if (bytes.byteLength !== record.size || sha256Hex(bytes) !== record.sha256) {
      throw new StorageFailure();
    }
    return bytes;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

async function writeArtifactAtomically(
  target: ArtifactTarget,
  bytes: Buffer | {size:number;sha256:string;chunks:AsyncIterable<Uint8Array>},
  taskDirectory: TaskDirectoryReference,
  admit?: () => Promise<void>,
): Promise<void> {
  const temporaryPath = join(target.directory.path, `.${target.fileName}.${randomUUID()}.tmp`);
  let handle: FileHandle | undefined;
  let identity: FileIdentity | undefined;
  let published = false;
  try {
    await withDirectoryGuard(target.directory.path, async (guard) => {
      await assertMissing(target.path);
      await guard.assertStable();
      if ((await findArtifactTemporaryName(target)) !== undefined) {
        throw new StorageFailure();
      }
      await admit?.();
      await guard.assertStable();
      handle = await open(
        temporaryPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
        0o600,
      );
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) {
        throw new StorageFailure();
      }
      identity = { dev: opened.dev, ino: opened.ino };
      await guard.assertStable();
      await assertOpenedFile(handle, temporaryPath, identity);
      if(Buffer.isBuffer(bytes))await handle.writeFile(bytes);
      else {
        const hash=createHash("sha256");let total=0;
        for await(const chunk of bytes.chunks){
          if(!(chunk instanceof Uint8Array)||chunk.length<1||chunk.length>262144||total+chunk.length>bytes.size)throw new StorageFailure();
          await admit?.();await guard.assertStable();await assertOpenedFile(handle,temporaryPath,identity);
          await handle.writeFile(chunk);hash.update(chunk);total+=chunk.length;
        }
        if(total!==bytes.size||hash.digest("hex")!==bytes.sha256)throw new StorageFailure();
      }
      await handle.sync();
      await assertOpenedFile(handle, temporaryPath, identity);
      await handle.close();
      handle = undefined;
      await guard.assertStable();
      await assertMissing(target.path);
      await ownedRegularFile(temporaryPath, identity);
      await admit?.();
      await guard.assertStable();
      await assertMissing(target.path);
      await link(temporaryPath, target.path);
      published = true;
      await guard.assertStable();
      await ownedRegularFile(temporaryPath, identity, 2);
      await ownedRegularFile(target.path, identity, 2);
      const finalPath = await realpath(target.path);
      assertFinalContainment(
        taskDirectory,
        finalPath,
        relativeArtifactPathSchema.parse(
          relative(taskDirectory.path, target.path).split(sep).join("/"),
        ),
      );
      await unlink(temporaryPath);
      await ownedRegularFile(target.path, identity);
      await guard.sync();
    }, target.directory.identity);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (!published && identity !== undefined && (admit === undefined || !Buffer.isBuffer(bytes))) {
      await cleanupOwnedFile(temporaryPath, identity);
    }
    throw asStorageFailure(error);
  }
}

async function recoverUnpublishedArtifact(
  target: ArtifactTarget,
  record: ArtifactRecord,
  expectedBytes: Buffer | undefined,
  taskDirectory: TaskDirectoryReference,
  admit?: () => Promise<void>,
): Promise<boolean> {
  let handle: FileHandle | undefined;
  try {
    return await withDirectoryGuard(target.directory.path, async (guard) => {
      await guard.assertStable();
      await assertMissing(target.path);
      const temporaryName = await findArtifactTemporaryName(target);
      if (temporaryName === undefined) {
        return false;
      }
      const temporaryPath = join(target.directory.path, temporaryName);
      const before = await ownedRegularFile(temporaryPath);
      const metadata = await lstat(temporaryPath);
      if (metadata.size !== record.size) {
        throw new StorageFailure();
      }
      const finalTemporaryPath = await realpath(temporaryPath);
      assertDirectFile(target.directory, finalTemporaryPath, temporaryName);

      handle = await open(temporaryPath, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable();
      await assertOpenedFile(handle, temporaryPath, before);
      if(expectedBytes){
        const bytes=await readFileHandleBounded(handle,MAX_ARTIFACT_BYTES);
        if(bytes.byteLength!==record.size||sha256Hex(bytes)!==record.sha256||!bytes.equals(expectedBytes))throw new StorageFailure();
      }else await verifyStreamedHandle(handle,record,async()=>{await guard.assertStable();await assertOpenedFile(handle!,temporaryPath,before);});
      await guard.assertStable();await assertOpenedFile(handle,temporaryPath,before);
      await handle.close();handle=undefined;

      await guard.assertStable();
      await assertMissing(target.path);
      if ((await findArtifactTemporaryName(target)) !== temporaryName) {
        throw new StorageFailure();
      }
      await ownedRegularFile(temporaryPath, before);
      await admit?.();
      await guard.assertStable();
      await assertMissing(target.path);
      await link(temporaryPath, target.path);
      await guard.assertStable();
      await ownedRegularFile(temporaryPath, before, 2);
      await ownedRegularFile(target.path, before, 2);
      const finalPath = await realpath(target.path);
      assertFinalContainment(taskDirectory, finalPath, record.path);
      await unlink(temporaryPath);
      await ownedRegularFile(target.path, before);
      await guard.sync();
      return true;
    }, target.directory.identity);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

async function recoverArtifactPublication(target: ArtifactTarget, admit?: () => Promise<void>): Promise<void> {
  await withDirectoryGuard(target.directory.path, async (guard) => {
    await guard.assertStable();
    const targetMetadata = await lstat(target.path);
    if (
      targetMetadata.isSymbolicLink() ||
      !targetMetadata.isFile() ||
      (targetMetadata.nlink !== 1 && targetMetadata.nlink !== 2)
    ) {
      throw new StorageFailure();
    }
    if (targetMetadata.nlink === 1) {
      if ((await findArtifactTemporaryName(target)) !== undefined) {
        throw new StorageFailure();
      }
      return;
    }

    const companionName = await findArtifactTemporaryName(target);
    if (companionName === undefined) {
      throw new StorageFailure();
    }
    const companion = join(target.directory.path, companionName);
    await ownedRegularFile(companion, {
      dev: targetMetadata.dev,
      ino: targetMetadata.ino,
    }, 2);
    await guard.assertStable();
    await admit?.();
    await guard.assertStable();
    await unlink(companion);
    await ownedRegularFile(target.path, {
      dev: targetMetadata.dev,
      ino: targetMetadata.ino,
    });
    await guard.sync();
  }, target.directory.identity);
}

async function findArtifactTemporaryName(
  target: ArtifactTarget,
): Promise<string | undefined> {
  const prefix = `.${target.fileName}.`;
  const foldedPrefix = prefix.toLowerCase();
  const related = (await readdir(target.directory.path))
    .filter((name) => name.toLowerCase().startsWith(foldedPrefix));
  if (related.length === 0) {
    return undefined;
  }
  if (related.length !== 1) {
    throw new StorageFailure();
  }
  const [candidate] = related;
  if (
    candidate === undefined ||
    !candidate.startsWith(prefix) ||
    !candidate.endsWith(".tmp") ||
    !TEMPORARY_ID.test(candidate.slice(prefix.length, -4))
  ) {
    throw new StorageFailure();
  }
  return candidate;
}

function assertDirectFile(
  directory: TaskDirectoryReference,
  finalPath: string,
  expectedName: string,
): void {
  const descendant = relative(directory.identity.realPath, finalPath);
  if (descendant !== expectedName || isAbsolute(descendant) || descendant.includes(sep)) {
    throw new StorageFailure();
  }
}

async function artifactTargetExists(target: ArtifactTarget): Promise<boolean> {
  try {
    await lstat(target.path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function assertOpenedFile(
  handle: FileHandle,
  path: string,
  expected: FileIdentity,
): Promise<void> {
  const opened = await handle.stat();
  const current = await ownedRegularFile(path, expected);
  if (
    !opened.isFile() ||
    opened.nlink !== 1 ||
    opened.dev !== expected.dev ||
    opened.ino !== expected.ino ||
    current.dev !== opened.dev ||
    current.ino !== opened.ino
  ) {
    throw new StorageFailure();
  }
}

async function ownedRegularFile(
  path: string,
  expected?: FileIdentity,
  expectedLinks = 1,
): Promise<FileIdentity> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== expectedLinks ||
    (expected !== undefined &&
      (metadata.dev !== expected.dev || metadata.ino !== expected.ino))
  ) {
    throw new StorageFailure();
  }
  return { dev: metadata.dev, ino: metadata.ino };
}

async function assertMissing(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return;
    }
    throw error;
  }
  throw new StorageFailure();
}

async function cleanupOwnedFile(path: string, identity: FileIdentity): Promise<void> {
  try {
    await ownedRegularFile(path, identity);
    await unlink(path);
  } catch {}
}

function assertFinalContainment(
  taskDirectory: TaskDirectoryReference,
  finalPath: string,
  expectedPath: RelativeArtifactPath,
): void {
  const descendant = relative(taskDirectory.identity.realPath, finalPath);
  const expected = expectedPath.split("/").join(sep);
  if (descendant !== expected || isAbsolute(descendant) || descendant.startsWith(`..${sep}`)) {
    throw new StorageFailure();
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort(compareText);
  return keys.length === expected.length && keys.every((key, index) => key === [...expected].sort(compareText)[index]);
}

async function verifyStreamedHandle(handle:FileHandle,record:ArtifactRecord,verify:()=>Promise<void>){
 const hash=createHash("sha256");let position=0;
 if((await handle.stat()).size!==record.size)throw new StorageFailure();
 while(position<record.size){await verify();const buffer=new Uint8Array(Math.min(65536,record.size-position));const {bytesRead}=await handle.read(buffer,0,buffer.length,position);if(bytesRead<1)throw new StorageFailure();hash.update(buffer.subarray(0,bytesRead));position+=bytesRead;}
 await verify();if((await handle.stat()).size!==record.size||hash.digest("hex")!==record.sha256)throw new StorageFailure();
}
async function verifyStreamedArtifact(taskDirectory:TaskDirectoryReference,record:ArtifactRecord){
 const target=await findArtifactTarget(taskDirectory,record.path);if(!target)throw new StorageFailure();
 return withDirectoryGuard(target.directory.path,async guard=>{
  const identity=await ownedRegularFile(target.path),handle=await open(target.path,constants.O_RDONLY|noFollowFlag());
  try{await verifyStreamedHandle(handle,record,async()=>{await guard.assertStable();await assertOpenedFile(handle,target.path,identity);});}finally{await handle.close();}
 },target.directory.identity);
}
