export interface FrozenManifestEntry {
  readonly path: string;
  readonly sha256: string;
}

export interface FrozenManifest {
  readonly entries: readonly FrozenManifestEntry[];
  readonly schema_version: 1;
}

export interface FrozenReadHookContext {
  readonly label: string;
  readonly path: string;
}

export interface FrozenManifestPathHookContext {
  readonly manifestPath: string | URL;
  readonly root: string;
}

export type FrozenReadHook = (
  context: FrozenReadHookContext,
) => void | Promise<void>;

export type FrozenManifestPathHook = (
  context: FrozenManifestPathHookContext,
) => void | Promise<void>;

export const MAX_DIRECTORY_DEPTH: 8;
export const MAX_FIXTURE_BYTES: 1048576;
export const MAX_FIXTURE_FILES: 64;
export const MAX_MANIFEST_BYTES: 65536;
export const MAX_MANIFEST_ENTRIES: 64;

export function setFrozenReadHookForTest(hook: FrozenReadHook): () => void;
export function setFrozenManifestPathHookForTest(
  hook: FrozenManifestPathHook,
): () => void;
export function parseJsonWithoutDuplicateMembers(bytes: Buffer, label: string): unknown;
export function readFrozenEntry(
  root: string | URL,
  entry: unknown,
): Promise<unknown>;
export function readFrozenEntrySnapshot(
  root: string | URL,
  entry: unknown,
): Promise<Readonly<{
  readonly bytes: Buffer;
  readonly value: unknown;
}>>;
export function readFrozenManifest(
  root: string | URL,
  manifestPath: string | URL,
): Promise<FrozenManifest>;
