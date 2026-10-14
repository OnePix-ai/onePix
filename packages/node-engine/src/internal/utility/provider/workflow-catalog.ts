import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  canonicalProviderJson,
  comfyUiWorkflowBundleSchema,
  compiledRunningHubWorkflowSourceSchema,
  parseJsonWithoutDuplicateKeys,
  runningHubMappingDigest,
  runningHubSourceWorkflowDigest,
  runningHubWorkflowBundleSchema,
  workflowCatalogSchema,
  type ComfyUiWorkflowBundle,
  type CompiledRunningHubWorkflowSource,
  type RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";
import type { WorkflowCatalogEntry } from "@onepix/model-ports";
import { z } from "zod";

import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../shared/onepix-user-data-layout.js";

const MAX_CATALOG_BYTES = 512 * 1024;
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
const MAX_MAPPING_BYTES = 4 * 1024 * 1024;

interface StablePathState {
  readonly ctimeNs: bigint;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mode: bigint;
  readonly mtimeNs: bigint;
  readonly nlink: bigint;
  readonly size: bigint;
}

interface StableDirectoryState extends StablePathState {
  readonly path: string;
  readonly realPath: string;
}

const storedMappingsSchema = z.object({
  bundles: z.array(runningHubWorkflowBundleSchema).max(256),
  schema_version: z.literal(1),
}).strict();

export interface UtilityWorkflowCatalog {
  readonly comfyUiBundles: readonly ComfyUiWorkflowBundle[];
  readonly entries: readonly WorkflowCatalogEntry[];
  readonly runningHubMappings: readonly RunningHubWorkflowBundle[];
  readonly runningHubSources: readonly CompiledRunningHubWorkflowSource[];
}

export interface UtilityWorkflowCatalogOptions {
  readonly onePixRoot: string;
  readonly resourcesRoot: string;
}

export function workflowMappingPath(onePixRoot: string): string {
  return createOnePixUserDataLayoutFromRoot(
    exactAbsoluteRoot(onePixRoot),
    onePixPathFlavorForPlatform(process.platform),
  ).workflowMappingsFile;
}

export async function loadUtilityWorkflowCatalog(
  options: UtilityWorkflowCatalogOptions,
): Promise<UtilityWorkflowCatalog> {
  const resourcesRoot = exactAbsoluteRoot(options.resourcesRoot);
  const onePixRoot = exactAbsoluteRoot(options.onePixRoot);
  const packageRoot = await realpath(resourcesRoot);
  const workflowsRoot = join(packageRoot, "workflows");
  const catalog = workflowCatalogSchema.parse(parseStrictJson(
    await readPackagedFile(packageRoot, "workflows/compiled/catalog.json", MAX_CATALOG_BYTES),
    "Workflow catalog",
  ));
  assertUniqueCatalogEntries(catalog.entries);

  const comfyUiBundles: ComfyUiWorkflowBundle[] = [];
  const runningHubSources: CompiledRunningHubWorkflowSource[] = [];
  for (const entry of catalog.entries) {
    if (entry.availability === "ready" && entry.descriptor.adapter.id === "comfyui") {
      const bundle = comfyUiWorkflowBundleSchema.parse(parseStrictJson(
        await readPackagedFile(
          workflowsRoot,
          `compiled/comfyui/${entry.descriptor.workflow_id}.json`,
          MAX_BUNDLE_BYTES,
        ),
        "ComfyUI workflow bundle",
      ));
      if (canonicalProviderJson(bundle.descriptor) !== canonicalProviderJson(entry.descriptor)) {
        throw new TypeError("ComfyUI workflow bundle descriptor does not match its catalog entry");
      }
      comfyUiBundles.push(freezeValue(bundle) as ComfyUiWorkflowBundle);
      continue;
    }
    if (entry.availability === "mapping-required" && entry.descriptor.adapter.id === "runninghub") {
      const source = compiledRunningHubWorkflowSourceSchema.parse(parseStrictJson(
        await readPackagedFile(
          workflowsRoot,
          `compiled/runninghub/${entry.descriptor.workflow_id}.json`,
          MAX_BUNDLE_BYTES,
        ),
        "RunningHub workflow source",
      ));
      if (
        source.workflow_id !== entry.descriptor.workflow_id ||
        runningHubSourceWorkflowDigest(source) !== entry.descriptor.digest
      ) {
        throw new TypeError("RunningHub workflow source does not match its catalog entry");
      }
      runningHubSources.push(freezeValue(source) as CompiledRunningHubWorkflowSource);
    }
  }

  const runningHubMappings = await loadCurrentMappings(
    onePixRoot,
    catalog.entries,
    runningHubSources,
  );
  return Object.freeze({
    comfyUiBundles: Object.freeze(comfyUiBundles),
    entries: Object.freeze(catalog.entries.map((entry) => freezeValue(entry) as WorkflowCatalogEntry)),
    runningHubMappings,
    runningHubSources: Object.freeze(runningHubSources),
  });
}

export async function publishUtilityWorkflowMappings(
  onePixRoot: string,
  mappings: readonly RunningHubWorkflowBundle[],
): Promise<void> {
  const root = await realpath(exactAbsoluteRoot(onePixRoot));
  const target = workflowMappingPath(root);
  const directory = dirname(target);
  const parsed = storedMappingsSchema.parse({
    bundles: mappings,
    schema_version: 1,
  });
  const identities = new Set<string>();
  for (const mapping of parsed.bundles) {
    const identity = mappingIdentity(mapping);
    if (identities.has(identity)) {
      throw new TypeError("Duplicate RunningHub mapping");
    }
    identities.add(identity);
  }
  const encoded = new TextEncoder().encode(canonicalProviderJson(parsed));
  if (encoded.byteLength === 0 || encoded.byteLength > MAX_MAPPING_BYTES) {
    throw new TypeError("RunningHub mapping overlay is too large");
  }

  // The canonical onePix root is the portable trust anchor for staging and rollback.
  const publicationId = randomUUID();
  const temporary = join(root, `.workflow-mappings.${publicationId}.tmp`);
  const backup = join(root, `.workflow-mappings.${publicationId}.bak`);
  let handle: FileHandle | undefined;
  let directoryHandle: FileHandle | undefined;
  let previousTarget: StablePathState | undefined;
  let staged: StablePathState | undefined;
  try {
    await mkdir(directory, { mode: 0o700, recursive: true });
    const originalDirectories = await stableDirectoryChain(root, directory);
    previousTarget = await optionalOwnedRegularFileState(target, MAX_MAPPING_BYTES);
    directoryHandle = await openStableDirectoryHandle(
      directory,
      originalDirectories.at(-1)!,
    );
    handle = await open(
      temporary,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        noFollowFlag(),
      0o600,
    );
    await handle.writeFile(encoded);
    await handle.sync();
    staged = await openedRegularFileState(handle, MAX_MAPPING_BYTES);
    if (staged.size !== BigInt(encoded.byteLength)) {
      throw new TypeError("RunningHub mapping staging file size changed");
    }
    await assertMappingPublicationState(
      root,
      directory,
      originalDirectories,
      directoryHandle,
      temporary,
      staged,
    );
    await handle.close();
    handle = undefined;
    await assertMappingPublicationState(
      root,
      directory,
      originalDirectories,
      directoryHandle,
      temporary,
      staged,
    );
    if (previousTarget !== undefined) {
      await rename(target, backup);
      const backedUp = await ownedRegularFileState(backup, MAX_MAPPING_BYTES);
      if (!sameFileIdentity(previousTarget, backedUp)) {
        throw new TypeError("RunningHub mapping backup identity changed");
      }
      await assertMappingPublicationState(
        root,
        directory,
        originalDirectories,
        directoryHandle,
        temporary,
        staged,
      );
    }
    await rename(temporary, target);
    await assertPublishedMappingState(
      root,
      directory,
      originalDirectories,
      directoryHandle,
      target,
      staged,
    );
    await syncDirectory(directory);
    await syncDirectory(root);
    await assertPublishedMappingState(
      root,
      directory,
      originalDirectories,
      directoryHandle,
      target,
      staged,
    );
    if (previousTarget !== undefined) {
      const backedUp = await ownedRegularFileState(backup, MAX_MAPPING_BYTES);
      if (!sameFileIdentity(previousTarget, backedUp)) {
        throw new TypeError("RunningHub mapping backup identity changed");
      }
      await unlink(backup);
      await syncDirectory(root);
    }
    await assertPublicationArtifactsAbsent(temporary, backup);
  } catch (publicationCause) {
    await handle?.close().catch(() => undefined);
    try {
      await rollbackMappingPublication({
        backup,
        previousTarget,
        staged,
        target,
        temporary,
      });
    } catch (rollbackCause) {
      throw new AggregateError(
        [publicationCause, rollbackCause],
        "RunningHub mapping rollback failed",
      );
    }
    throw new TypeError(
      "RunningHub mapping persistence failed",
      { cause: publicationCause },
    );
  } finally {
    await directoryHandle?.close().catch(() => undefined);
  }
}

async function loadCurrentMappings(
  onePixRoot: string,
  entries: readonly WorkflowCatalogEntry[],
  sources: readonly CompiledRunningHubWorkflowSource[],
): Promise<readonly RunningHubWorkflowBundle[]> {
  let text: string;
  try {
    const canonicalOnePixRoot = await realpath(onePixRoot);
    const path = workflowMappingPath(canonicalOnePixRoot);
    const beforeDirectories = await stableDirectoryChain(
      canonicalOnePixRoot,
      dirname(path),
    );
    text = await readOwnedFile(path, MAX_MAPPING_BYTES, canonicalOnePixRoot);
    const afterDirectories = await stableDirectoryChain(
      canonicalOnePixRoot,
      dirname(path),
    );
    if (!sameDirectoryChain(beforeDirectories, afterDirectories)) {
      throw new TypeError("RunningHub mapping directory changed while reading");
    }
  } catch {
    return Object.freeze([]);
  }
  try {
    const stored = storedMappingsSchema.parse(parseStrictJson(text, "RunningHub mapping overlay"));
    const seen = new Set<string>();
    const mappings: RunningHubWorkflowBundle[] = [];
    for (const mapping of stored.bundles) {
      const workflowId = mapping.descriptor.workflow_id;
      const identity = mappingIdentity(mapping);
      if (seen.has(identity)) throw new TypeError("Duplicate RunningHub mapping");
      seen.add(identity);
      const source = sources.find((candidate) => candidate.workflow_id === workflowId);
      const entry = entries.find((candidate) =>
        candidate.availability === "mapping-required" &&
        candidate.descriptor.adapter.id === "runninghub" &&
        candidate.descriptor.workflow_id === workflowId
      );
      if (source === undefined || entry === undefined || !mappingMatches(mapping, source, entry)) {
        throw new TypeError("RunningHub mapping does not match current compiled sources");
      }
      mappings.push(freezeValue(mapping) as RunningHubWorkflowBundle);
    }
    return Object.freeze(mappings);
  } catch {
    return Object.freeze([]);
  }
}

function mappingIdentity(mapping: RunningHubWorkflowBundle): string {
  return JSON.stringify([
    mapping.provider_digest,
    mapping.descriptor.workflow_id,
  ]);
}

function mappingMatches(
  mapping: RunningHubWorkflowBundle,
  source: CompiledRunningHubWorkflowSource,
  entry: WorkflowCatalogEntry,
): boolean {
  const descriptor = entry.descriptor;
  return mapping.kind === "runninghub" &&
    mapping.source_sha256 === source.source_sha256 &&
    mapping.remote_workflow_ref === source.source.workflow_id &&
    mapping.source_workflow_digest === descriptor.digest &&
    mapping.descriptor.adapter.id === descriptor.adapter.id &&
    mapping.descriptor.adapter.version === descriptor.adapter.version &&
    mapping.descriptor.display_name === descriptor.display_name &&
    mapping.descriptor.model_id === descriptor.model_id &&
    mapping.descriptor.provider_id === descriptor.provider_id &&
    mapping.descriptor.supports_cancel === descriptor.supports_cancel &&
    mapping.descriptor.version === descriptor.version &&
    mapping.descriptor.digest === runningHubMappingDigest(mapping);
}

async function readPackagedFile(
  root: string,
  path: string,
  maxBytes: number,
): Promise<string> {
  const candidate = resolve(root, path);
  if (!containedBy(root, candidate)) throw new TypeError("Packaged workflow path escaped its root");
  const resolved = await realpath(candidate);
  if (!containedBy(root, resolved)) throw new TypeError("Packaged workflow symlink escaped its root");
  return readOwnedFile(resolved, maxBytes, root);
}

async function readOwnedFile(
  path: string,
  maxBytes: number,
  containmentRoot: string,
): Promise<string> {
  const before = await ownedRegularFileState(path, maxBytes);
  const beforeRealPath = await containedRealPath(containmentRoot, path);
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | noFollowFlag());
    await assertStableOpenFile(
      path,
      handle,
      before,
      beforeRealPath,
      maxBytes,
      containmentRoot,
    );
    const size = Number(before.size);
    const first = await readHandleSnapshot(handle, size);
    await assertStableOpenFile(
      path,
      handle,
      before,
      beforeRealPath,
      maxBytes,
      containmentRoot,
    );
    const second = await readHandleSnapshot(handle, size);
    await assertStableOpenFile(
      path,
      handle,
      before,
      beforeRealPath,
      maxBytes,
      containmentRoot,
    );
    if (!first.equals(second)) {
      throw new TypeError("Workflow resource changed while reading");
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(first);
  } finally {
    await handle?.close();
  }
}

async function assertStableOpenFile(
  path: string,
  handle: FileHandle,
  expected: StablePathState,
  expectedRealPath: string,
  maxBytes: number,
  containmentRoot: string,
): Promise<void> {
  const opened = await openedRegularFileState(handle, maxBytes);
  const current = await ownedRegularFileState(path, maxBytes);
  const currentRealPath = await containedRealPath(containmentRoot, path);
  if (
    !samePathState(expected, opened) ||
    !samePathState(expected, current) ||
    currentRealPath !== expectedRealPath
  ) {
    throw new TypeError("Workflow resource identity changed while reading");
  }
}

async function readHandleSnapshot(
  handle: FileHandle,
  size: number,
): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(size);
  let position = 0;
  while (position < size) {
    const result = await handle.read(bytes, position, size - position, position);
    if (result.bytesRead === 0) break;
    position += result.bytesRead;
  }
  const probe = Buffer.allocUnsafe(1);
  const extra = await handle.read(probe, 0, 1, size);
  if (position !== size || extra.bytesRead !== 0) {
    throw new TypeError("Workflow resource size changed while reading");
  }
  return bytes;
}

async function ownedRegularFileState(
  path: string,
  maxBytes: number,
): Promise<StablePathState> {
  const metadata = await lstat(path, { bigint: true });
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1n
  ) {
    throw new TypeError("Workflow resource is not an owned regular file");
  }
  return boundedPathState(metadata, maxBytes);
}

async function optionalOwnedRegularFileState(
  path: string,
  maxBytes: number,
): Promise<StablePathState | undefined> {
  try {
    return await ownedRegularFileState(path, maxBytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function openedRegularFileState(
  handle: FileHandle,
  maxBytes: number,
): Promise<StablePathState> {
  const metadata = await handle.stat({ bigint: true });
  if (!metadata.isFile() || metadata.nlink !== 1n) {
    throw new TypeError("Workflow resource handle is not an owned regular file");
  }
  return boundedPathState(metadata, maxBytes);
}

function boundedPathState(
  metadata: BigIntStats,
  maxBytes: number,
): StablePathState {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    metadata.size < 1n ||
    metadata.size > BigInt(maxBytes) ||
    metadata.size > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new TypeError("Workflow resource is not bounded");
  }
  return pathState(metadata);
}

function pathState(metadata: BigIntStats): StablePathState {
  return Object.freeze({
    ctimeNs: metadata.ctimeNs,
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
    mtimeNs: metadata.mtimeNs,
    nlink: metadata.nlink,
    size: metadata.size,
  });
}

async function stableDirectoryChain(
  root: string,
  directory: string,
): Promise<readonly StableDirectoryState[]> {
  const descendant = relative(root, directory);
  if (
    isAbsolute(descendant) ||
    descendant === ".." ||
    descendant.startsWith(`..${sep}`)
  ) {
    throw new TypeError("Workflow mapping directory escaped user data");
  }
  const paths = [root];
  let current = root;
  for (const part of descendant === "" ? [] : descendant.split(sep)) {
    if (part.length === 0 || part === "." || part === "..") {
      throw new TypeError("Workflow mapping directory is invalid");
    }
    current = join(current, part);
    paths.push(current);
  }
  const states: StableDirectoryState[] = [];
  for (const path of paths) {
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new TypeError("Workflow mapping directory is not owned");
    }
    const realPath = await realpath(path);
    if (!containedBy(root, realPath)) {
      throw new TypeError("Workflow mapping directory escaped user data");
    }
    states.push(Object.freeze({ ...pathState(metadata), path, realPath }));
  }
  return Object.freeze(states);
}

function sameDirectoryChain(
  before: readonly StableDirectoryState[],
  after: readonly StableDirectoryState[],
): boolean {
  return before.length === after.length && before.every((expected, index) => {
    const current = after[index];
    return current !== undefined &&
      expected.path === current.path &&
      expected.realPath === current.realPath &&
      samePathState(expected, current);
  });
}

function sameDirectoryIdentityChain(
  before: readonly StableDirectoryState[],
  after: readonly StableDirectoryState[],
): boolean {
  return before.length === after.length && before.every((expected, index) => {
    const current = after[index];
    return current !== undefined &&
      expected.path === current.path &&
      expected.realPath === current.realPath &&
      samePathIdentity(expected, current);
  });
}

function samePathState(
  expected: StablePathState,
  actual: StablePathState,
): boolean {
  return expected.ctimeNs === actual.ctimeNs &&
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.mode === actual.mode &&
    expected.mtimeNs === actual.mtimeNs &&
    expected.nlink === actual.nlink &&
    expected.size === actual.size;
}

function samePathIdentity(
  expected: StablePathState,
  actual: StablePathState,
): boolean {
  return expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.mode === actual.mode;
}

function sameFileIdentity(
  expected: StablePathState,
  actual: StablePathState,
): boolean {
  return samePathIdentity(expected, actual) &&
    expected.nlink === actual.nlink &&
    expected.mtimeNs === actual.mtimeNs &&
    expected.size === actual.size;
}

async function assertMappingPublicationState(
  root: string,
  directory: string,
  expectedDirectories: readonly StableDirectoryState[],
  directoryHandle: FileHandle | undefined,
  temporary: string,
  expectedTemporary: StablePathState,
): Promise<void> {
  const currentDirectories = await stableDirectoryChain(root, directory);
  const currentTemporary = await ownedRegularFileState(temporary, MAX_MAPPING_BYTES);
  if (!sameDirectoryIdentityChain(expectedDirectories, currentDirectories)) {
    throw new TypeError("RunningHub mapping publication directory changed");
  }
  if (!samePathState(expectedTemporary, currentTemporary)) {
    throw new TypeError("RunningHub mapping publication staging file changed");
  }
  await assertOpenDirectoryIdentity(
    directoryHandle,
    expectedDirectories.at(-1)!,
  );
}

async function assertPublishedMappingState(
  root: string,
  directory: string,
  expectedDirectories: readonly StableDirectoryState[],
  directoryHandle: FileHandle | undefined,
  target: string,
  staged: StablePathState,
): Promise<void> {
  const currentDirectories = await stableDirectoryChain(root, directory);
  const published = await ownedRegularFileState(target, MAX_MAPPING_BYTES);
  if (
    !sameDirectoryIdentityChain(expectedDirectories, currentDirectories) ||
    !sameFileIdentity(staged, published)
  ) {
    throw new TypeError("RunningHub mapping publication identity changed");
  }
  await assertOpenDirectoryIdentity(
    directoryHandle,
    expectedDirectories.at(-1)!,
  );
}

async function rollbackMappingPublication(options: {
  readonly backup: string;
  readonly previousTarget: StablePathState | undefined;
  readonly staged: StablePathState | undefined;
  readonly target: string;
  readonly temporary: string;
}): Promise<void> {
  await unlinkIfAbsent(options.temporary);
  const backupState = await optionalOwnedRegularFileState(
    options.backup,
    MAX_MAPPING_BYTES,
  );
  if (
    backupState !== undefined &&
    (options.previousTarget === undefined ||
      !sameFileIdentity(options.previousTarget, backupState))
  ) {
    throw new TypeError("RunningHub mapping rollback backup changed");
  }

  const targetState = await optionalOwnedRegularFileState(
    options.target,
    MAX_MAPPING_BYTES,
  );
  const targetIsStaged =
    targetState !== undefined &&
    options.staged !== undefined &&
    sameFileIdentity(options.staged, targetState);
  if (targetIsStaged) {
    if (options.previousTarget !== undefined && backupState !== undefined) {
      await rename(options.backup, options.target);
    } else {
      await unlink(options.target);
    }
  } else if (
    targetState === undefined &&
    options.previousTarget !== undefined &&
    backupState !== undefined
  ) {
    await rename(options.backup, options.target);
  } else if (
    targetState !== undefined &&
    options.previousTarget !== undefined &&
    backupState !== undefined &&
    sameFileIdentity(options.previousTarget, targetState)
  ) {
    await unlink(options.backup);
  }

  await unlinkIfAbsent(options.temporary);
  const finalTarget = await optionalOwnedRegularFileState(
    options.target,
    MAX_MAPPING_BYTES,
  );
  const finalBackup = await optionalOwnedRegularFileState(
    options.backup,
    MAX_MAPPING_BYTES,
  );
  const finalTemporary = await optionalOwnedRegularFileState(
    options.temporary,
    MAX_MAPPING_BYTES,
  );
  const targetRestored = options.previousTarget === undefined
    ? finalTarget === undefined
    : finalTarget !== undefined && sameFileIdentity(options.previousTarget, finalTarget);
  if (
    !targetRestored ||
    finalBackup !== undefined ||
    finalTemporary !== undefined
  ) {
    throw new TypeError("RunningHub mapping rollback is incomplete");
  }
}

async function unlinkIfAbsent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

async function assertPublicationArtifactsAbsent(
  temporary: string,
  backup: string,
): Promise<void> {
  const [temporaryState, backupState] = await Promise.all([
    optionalOwnedRegularFileState(temporary, MAX_MAPPING_BYTES),
    optionalOwnedRegularFileState(backup, MAX_MAPPING_BYTES),
  ]);
  if (temporaryState !== undefined || backupState !== undefined) {
    throw new TypeError("RunningHub mapping publication cleanup is incomplete");
  }
}

async function openStableDirectoryHandle(
  path: string,
  expected: StableDirectoryState,
): Promise<FileHandle | undefined> {
  if (process.platform === "win32") return undefined;
  const handle = await open(
    path,
    constants.O_RDONLY | directoryFlag() | noFollowFlag(),
  );
  try {
    await assertOpenDirectoryIdentity(handle, expected);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function assertOpenDirectoryIdentity(
  handle: FileHandle | undefined,
  expected: StableDirectoryState,
): Promise<void> {
  if (handle === undefined) return;
  const metadata = await handle.stat({ bigint: true });
  if (!metadata.isDirectory() || !samePathIdentity(expected, pathState(metadata))) {
    throw new TypeError("Workflow mapping directory identity changed");
  }
}

async function containedRealPath(root: string, path: string): Promise<string> {
  const resolved = await realpath(path);
  if (!containedBy(root, resolved)) {
    throw new TypeError("Workflow resource escaped its root");
  }
  return resolved;
}

function noFollowFlag(): number {
  return process.platform === "win32" || typeof constants.O_NOFOLLOW !== "number"
    ? 0
    : constants.O_NOFOLLOW;
}

function directoryFlag(): number {
  return typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0;
}

async function syncDirectory(path: string): Promise<void> {
  let directory: FileHandle | undefined;
  try {
    directory = await open(path, constants.O_RDONLY);
    await directory.sync();
  } catch {
    // Atomic rename remains the publication boundary where directory fsync is unavailable.
  } finally {
    await directory?.close().catch(() => undefined);
  }
}

function parseStrictJson(text: string, label: string): unknown {
  return parseJsonWithoutDuplicateKeys(text, label);
}

function exactAbsoluteRoot(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value || value.includes("\0")) {
    throw new TypeError("Workflow root must be an exact absolute path");
  }
  return value;
}

function containedBy(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function assertUniqueCatalogEntries(entries: readonly WorkflowCatalogEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.descriptor.adapter.id}:${entry.descriptor.provider_id}:${entry.descriptor.workflow_id}`;
    if (seen.has(key)) throw new TypeError("Duplicate workflow catalog entry");
    seen.add(key);
  }
}

function freezeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) freezeValue(item);
  } else {
    for (const item of Object.values(value)) freezeValue(item);
  }
  return Object.freeze(value);
}
