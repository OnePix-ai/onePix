import {withFixedNativeRecord,writeFixedNativeRecord} from "./native-fixed-record.js";
import { lstat, realpath, readdir } from "node:fs/promises";
import { isAbsolute, normalize, resolve } from "node:path";

import {
  nativeFileIdentitySchema,
  type NativeFileIdentity,
  isoDateTimeSchema,
  projectIdSchema,
  type ProjectId,
} from "@onepix/domain";

import {
  asStorageFailure,
  ensureTasksRoot,
  getExistingTasksRoot,
  readAtomicJson,
  StorageFailure,
  validateTasksRoot,
  writeAtomicCanonicalJson,
} from "./atomic-json.js";
import { withProcessRootLock } from "./task-lock.js";

const PROJECT_INDEX_FILE = "projects.json";
const PROJECT_INDEX_VERSION = "1.0" as const;
const PROJECT_NAME_CONFLICT_MESSAGE = "Project name conflicts with an existing project";
const PROJECT_RECORD_KEYS = [
  "created_at",
  "display_name",
  "project_id",
  "revision",
  "root_path",
  "schema_version",
  "updated_at",
] as const;

export interface ProjectRecordV1 {
  readonly created_at: string;
  readonly display_name: string;
  readonly project_id: ProjectId;
  readonly root_path: string;
  readonly root_identity?: NativeFileIdentity;
  readonly schema_version: 1;
  readonly updated_at: string;
}

export interface StoredProjectV1 extends ProjectRecordV1 {
  readonly revision: number;
}

export interface ProjectRepository {
  create(record: ProjectRecordV1): Promise<StoredProjectV1>;
  get(projectId: ProjectId): Promise<StoredProjectV1 | undefined>;
  list(): Promise<readonly StoredProjectV1[]>;
  relocate(
    projectId: ProjectId,
    rootPath: string,
    expectedRevision: number,
    at: string,
    rootIdentity?: NativeFileIdentity,
  ): Promise<StoredProjectV1>;
  remove(projectId: ProjectId, expectedRevision: number): Promise<boolean>;
  rename(
    projectId: ProjectId,
    displayName: string,
    expectedRevision: number,
    at: string,
  ): Promise<StoredProjectV1>;
}

interface ProjectIndexFile {
  readonly projects: readonly StoredProjectV1[];
  readonly version: typeof PROJECT_INDEX_VERSION;
}
const PROJECT_MUTATION_LOCK_SCOPE = "project-index";

class ProjectNameConflict extends Error {
  readonly code = "PROJECT_NAME_CONFLICT" as const;
  readonly retryable = false;

  constructor() {
    super(PROJECT_NAME_CONFLICT_MESSAGE);
    this.name = "ProjectNameConflict";
  }
}

export class FsProjectRepository implements ProjectRepository {
  readonly #repositoryRoot: string;

  constructor(repositoryRoot: string) {
    this.#repositoryRoot = validateTasksRoot(repositoryRoot);
  }

  async create(rawRecord: ProjectRecordV1): Promise<StoredProjectV1> {
    // Reject malformed input before acquiring or creating the native index namespace.
    const preliminary = parseProjectRecord(rawRecord, false);
    return this.#enqueue(async () => {
      try {
        const canonicalRoot = await canonicalProjectRoot(preliminary.root_path);
        const root = await ensureTasksRoot(this.#repositoryRoot);
        const current = await loadProjectIndex(root.path, root.identity);
        assertUniqueName(current.projects, preliminary.display_name);
        if (current.projects.some(({ project_id }) => project_id === preliminary.project_id)) {
          throw new StorageFailure();
        }
        if (current.projects.some(({ root_path }) => root_path === canonicalRoot)) {
          throw new StorageFailure();
        }
        const created = freezeProject({
          ...preliminary,
          root_path: canonicalRoot,
          revision: 0,
        });
        await saveProjectIndex(root.path, root.identity, [...current.projects, created]);
        return created;
      } catch (error) {
        throw closedProjectError(error);
      }
    });
  }

  async get(projectId: ProjectId): Promise<StoredProjectV1 | undefined> {
    try {
      const parsedProjectId = parseProjectId(projectId);
      const root = await getExistingTasksRoot(this.#repositoryRoot);
      if (root === undefined) return undefined;
      return (await loadProjectIndex(root.path, root.identity)).projects.find(
        ({ project_id }) => project_id === parsedProjectId,
      );
    } catch (error) {
      throw closedProjectError(error);
    }
  }

  async list(): Promise<readonly StoredProjectV1[]> {
    try {
      const root = await getExistingTasksRoot(this.#repositoryRoot);
      if (root === undefined) return Object.freeze([]);
      return (await loadProjectIndex(root.path, root.identity)).projects;
    } catch (error) {
      throw closedProjectError(error);
    }
  }

  async relocate(
    projectId: ProjectId,
    rootPath: string,
    expectedRevision: number,
    at: string,
    rootIdentity?: NativeFileIdentity,
  ): Promise<StoredProjectV1> {
    return this.#update(projectId, expectedRevision, at, async (current, projects) => {
      const canonicalRoot = await canonicalProjectRoot(rootPath);
      if (projects.some((project) =>
        project.project_id !== current.project_id && project.root_path === canonicalRoot
      )) {
        throw new StorageFailure();
      }
      if (rootIdentity === undefined) throw new StorageFailure();
      return { ...current, root_path: canonicalRoot, root_identity: nativeFileIdentitySchema.parse(rootIdentity) };
    });
  }

  async remove(projectId: ProjectId, expectedRevision: number): Promise<boolean> {
    return this.#enqueue(async () => {
      try {
        const parsedProjectId = parseProjectId(projectId);
        const parsedRevision = parseRevision(expectedRevision);
        const root = await getExistingTasksRoot(this.#repositoryRoot);
        if (root === undefined) return false;
        const current = await loadProjectIndex(root.path, root.identity);
        const existing = current.projects.find(({ project_id }) => project_id === parsedProjectId);
        if (existing === undefined) return false;
        if (existing.revision !== parsedRevision) throw new StorageFailure();
        await saveProjectIndex(
          root.path,
          root.identity,
          current.projects.filter(({ project_id }) => project_id !== parsedProjectId),
        );
        return true;
      } catch (error) {
        throw closedProjectError(error);
      }
    });
  }

  async rename(
    projectId: ProjectId,
    displayName: string,
    expectedRevision: number,
    at: string,
  ): Promise<StoredProjectV1> {
    const normalizedName = parseDisplayName(displayName);
    return this.#update(projectId, expectedRevision, at, (current, projects) => {
      assertUniqueName(projects, normalizedName, current.project_id);
      return { ...current, display_name: normalizedName };
    });
  }

  async #update(
    projectId: ProjectId,
    expectedRevision: number,
    at: string,
    update: (
      current: StoredProjectV1,
      projects: readonly StoredProjectV1[],
    ) => ProjectRecordV1 | Promise<ProjectRecordV1>,
  ): Promise<StoredProjectV1> {
    return this.#enqueue(async () => {
      try {
        const parsedProjectId = parseProjectId(projectId);
        const parsedRevision = parseRevision(expectedRevision);
        const timestamp = parseTimestamp(at);
        const root = await getExistingTasksRoot(this.#repositoryRoot);
        if (root === undefined) throw new StorageFailure();
        const index = await loadProjectIndex(root.path, root.identity);
        const existing = index.projects.find(({ project_id }) => project_id === parsedProjectId);
        if (existing === undefined || existing.revision !== parsedRevision) {
          throw new StorageFailure();
        }
        if (parsedRevision === Number.MAX_SAFE_INTEGER) {
          throw new StorageFailure();
        }
        const updated = await update(existing, index.projects);
        const { revision: _revision, ...record } = updated as StoredProjectV1;
        const replacement = parseProjectRecord({
          ...record,
          project_id: existing.project_id,
          created_at: existing.created_at,
          schema_version: 1,
          updated_at: timestamp,
        }, false);
        const stored = freezeProject({ ...replacement, revision: parsedRevision + 1 });
        const projects = index.projects.map((project) =>
          project.project_id === parsedProjectId ? stored : project
        );
        await saveProjectIndex(root.path, root.identity, projects);
        return stored;
      } catch (error) {
        throw closedProjectError(error);
      }
    });
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return withProcessRootLock(
      this.#repositoryRoot,
      PROJECT_MUTATION_LOCK_SCOPE,
      async()=>{const root=await ensureTasksRoot(this.#repositoryRoot);return withFixedNativeRecord(this.#repositoryRoot,root,{kind:"project-index"},()=>operation());},
    );
  }
}

async function loadProjectIndex(
  root: string,
  identity: Parameters<typeof readAtomicJson>[3],
): Promise<ProjectIndexFile> {
  if((await readdir(root)).some(name=>name.startsWith(".projects.json.")&&name.endsWith(".tmp")))throw new StorageFailure();
  return await readAtomicJson(root, PROJECT_INDEX_FILE, parseProjectIndex, identity) ??
    Object.freeze({ projects: Object.freeze([]), version: PROJECT_INDEX_VERSION });
}

async function saveProjectIndex(
  root: string,
  identity: Parameters<typeof writeAtomicCanonicalJson>[3],
  projects: readonly StoredProjectV1[],
): Promise<void> {
  const sorted = [...projects].sort((left, right) => compareText(left.project_id, right.project_id));
  if(!identity)throw new StorageFailure();
  await writeFixedNativeRecord(root,{path:root,identity},{kind:"project-index"},PROJECT_INDEX_FILE,{ projects: sorted, version: PROJECT_INDEX_VERSION },false);
}

function parseProjectIndex(value: unknown): ProjectIndexFile {
  if (!isPlainObject(value) || !hasExactKeys(value, ["projects", "version"])) {
    throw new StorageFailure();
  }
  if (value.version !== PROJECT_INDEX_VERSION || !Array.isArray(value.projects)) {
    throw new StorageFailure();
  }
  const projects = value.projects.map((project) => parseStoredProject(project));
  const ids = new Set<ProjectId>();
  const roots = new Set<string>();
  const names = new Set<string>();
  for (const project of projects) {
    const name = canonicalDisplayName(project.display_name);
    if (ids.has(project.project_id) || roots.has(project.root_path) || names.has(name)) {
      throw new StorageFailure();
    }
    ids.add(project.project_id);
    roots.add(project.root_path);
    names.add(name);
  }
  projects.sort((left, right) => compareText(left.project_id, right.project_id));
  return Object.freeze({
    projects: Object.freeze(projects),
    version: PROJECT_INDEX_VERSION,
  });
}

function parseStoredProject(value: unknown): StoredProjectV1 {
  if (!isPlainObject(value) || !hasExactKeys(value, "root_identity" in value ? [...PROJECT_RECORD_KEYS, "root_identity"] : PROJECT_RECORD_KEYS)) {
    throw new StorageFailure();
  }
  const { revision, ...record } = value;
  return freezeProject({
    ...parseProjectRecord(record, true),
    revision: parseRevision(revision),
  });
}

function parseProjectRecord(value: unknown, requireCanonicalRoot: boolean): ProjectRecordV1 {
  const expectedKeys = PROJECT_RECORD_KEYS.filter((key) => key !== "revision");
  if (!isPlainObject(value) || !hasExactKeys(value, "root_identity" in value ? [...expectedKeys, "root_identity"] : expectedKeys)) {
    throw new StorageFailure();
  }
  const createdAt = parseTimestamp(value.created_at);
  const updatedAt = parseTimestamp(value.updated_at);
  if (Date.parse(updatedAt) < Date.parse(createdAt) || value.schema_version !== 1) {
    throw new StorageFailure();
  }
  const rootPath = parseAbsolutePath(value.root_path, requireCanonicalRoot);
  return Object.freeze({
    created_at: createdAt,
    display_name: parseDisplayName(value.display_name),
    project_id: parseProjectId(value.project_id),
    root_path: rootPath,
    ...("root_identity" in value ? { root_identity: nativeFileIdentitySchema.parse(value.root_identity) } : {}),
    schema_version: 1,
    updated_at: updatedAt,
  });
}

function parseProjectId(value: unknown): ProjectId {
  const parsed = projectIdSchema.safeParse(value);
  if (!parsed.success) throw new StorageFailure();
  return parsed.data;
}

function parseTimestamp(value: unknown): string {
  const parsed = isoDateTimeSchema.safeParse(value);
  if (!parsed.success) throw new StorageFailure();
  return parsed.data;
}

function parseRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new StorageFailure();
  }
  return value;
}

function parseDisplayName(value: unknown): string {
  if (typeof value !== "string") throw new StorageFailure();
  const normalized = canonicalDisplayName(value);
  if (
    normalized.length === 0 ||
    normalized.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(normalized)
  ) {
    throw new StorageFailure();
  }
  return normalized;
}

function canonicalDisplayName(value: string): string {
  return value.trim().normalize("NFC");
}

function assertUniqueName(
  projects: readonly StoredProjectV1[],
  displayName: string,
  excludedProjectId?: ProjectId,
): void {
  const canonicalName = canonicalDisplayName(displayName);
  if (projects.some((project) =>
    project.project_id !== excludedProjectId &&
    canonicalDisplayName(project.display_name) === canonicalName
  )) {
    throw new ProjectNameConflict();
  }
}

function parseAbsolutePath(value: unknown, requireNormalized: boolean): string {
  if (typeof value !== "string" || value.includes("\u0000") || !isAbsolute(value)) {
    throw new StorageFailure();
  }
  const normalized = normalize(resolve(value));
  if (requireNormalized && normalized !== value) throw new StorageFailure();
  return normalized;
}

async function canonicalProjectRoot(value: string): Promise<string> {
  const normalized = parseAbsolutePath(value, false);
  try {
    const canonical = await realpath(normalized);
    if (!(await lstat(canonical)).isDirectory()) throw new StorageFailure();
    return parseAbsolutePath(canonical, true);
  } catch (error) {
    throw asStorageFailure(error);
  }
}

function freezeProject(value: StoredProjectV1): StoredProjectV1 {
  return Object.freeze(value);
}

function closedProjectError(error: unknown): StorageFailure | ProjectNameConflict {
  return error instanceof ProjectNameConflict ? error : asStorageFailure(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const expectedKeys = [...expected].sort(compareText);
  const keys = Object.keys(value).sort(compareText);
  return keys.length === expectedKeys.length && keys.every((key, index) => key === expectedKeys[index]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
