import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleIdSchema,
  renderStyleRecordSchema,
  type RenderStyleId,
  type RenderStyleRecordV2,
} from "@onepix/domain";

import {
  ensureTasksRoot,
  getExistingTasksRoot,
  readAtomicJson,
  validateTasksRoot,
  writeAtomicCanonicalJson,
} from "./atomic-json.js";
import { withProcessRootLock } from "./task-lock.js";

const INDEX_FILE = "render-styles.json";
const INDEX_VERSION = "1.0" as const;
const LOCK_SCOPE = "render-style-index";

export type RenderStyleRepositoryErrorCode =
  | "RENDER_STYLE_CONFLICT"
  | "RENDER_STYLE_NAME_CONFLICT"
  | "RENDER_STYLE_STORAGE_UNAVAILABLE";

export class RenderStyleRepositoryError extends Error {
  readonly code: RenderStyleRepositoryErrorCode;
  readonly retryable = false;

  constructor(code: RenderStyleRepositoryErrorCode) {
    super(code);
    this.code = code;
    this.name = "RenderStyleRepositoryError";
  }
}

export type RenderStyleUpdateRecordV2 = Readonly<Pick<
  RenderStyleRecordV2,
  | "bundle"
  | "description"
  | "display_name"
  | "intent"
  | "schema_version"
  | "spec"
  | "updated_at"
>>;

export interface RenderStyleRepository {
  create(record: RenderStyleRecordV2): Promise<RenderStyleRecordV2>;
  get(id: RenderStyleId): Promise<RenderStyleRecordV2 | undefined>;
  list(): Promise<readonly RenderStyleRecordV2[]>;
  remove(id: RenderStyleId, expectedRevision: number): Promise<boolean>;
  update(
    id: RenderStyleId,
    expectedRevision: number,
    replacement: RenderStyleUpdateRecordV2,
  ): Promise<RenderStyleRecordV2>;
}

interface RenderStyleIndexV1 {
  readonly styles: readonly RenderStyleRecordV2[];
  readonly version: typeof INDEX_VERSION;
}

export class FsRenderStyleRepository implements RenderStyleRepository {
  readonly #repositoryRoot: string;

  constructor(repositoryRoot: string) {
    this.#repositoryRoot = validateTasksRoot(repositoryRoot);
  }

  create(value: RenderStyleRecordV2): Promise<RenderStyleRecordV2> {
    return this.#enqueue(async () => {
      try {
        const record = deepFreeze(renderStyleRecordSchema.parse(value));
        if (record.revision !== 0) throw conflict();
        const root = await ensureTasksRoot(this.#repositoryRoot);
        const current = await loadIndex(root.path, root.identity);
        if (current.styles.some(({ render_style_id }) =>
          render_style_id === record.render_style_id
        )) throw conflict();
        assertUniqueName(current.styles, record.display_name);
        await saveIndex(root.path, root.identity, [...current.styles, record]);
        return record;
      } catch (error) {
        throw closed(error);
      }
    });
  }

  async get(idValue: RenderStyleId): Promise<RenderStyleRecordV2 | undefined> {
    try {
      const id = renderStyleIdSchema.parse(idValue);
      const root = await getExistingTasksRoot(this.#repositoryRoot);
      if (root === undefined) return undefined;
      return (await loadIndex(root.path, root.identity)).styles.find(
        ({ render_style_id }) => render_style_id === id,
      );
    } catch (error) {
      throw closed(error);
    }
  }

  async list(): Promise<readonly RenderStyleRecordV2[]> {
    try {
      const root = await getExistingTasksRoot(this.#repositoryRoot);
      return root === undefined
        ? Object.freeze([])
        : (await loadIndex(root.path, root.identity)).styles;
    } catch (error) {
      throw closed(error);
    }
  }

  remove(idValue: RenderStyleId, expectedRevision: number): Promise<boolean> {
    return this.#enqueue(async () => {
      try {
        const id = renderStyleIdSchema.parse(idValue);
        const revision = parseRevision(expectedRevision);
        const root = await getExistingTasksRoot(this.#repositoryRoot);
        if (root === undefined) return false;
        const current = await loadIndex(root.path, root.identity);
        const existing = current.styles.find(({ render_style_id }) =>
          render_style_id === id
        );
        if (existing === undefined) return false;
        if (existing.revision !== revision) throw conflict();
        await saveIndex(root.path, root.identity, current.styles.filter(
          ({ render_style_id }) => render_style_id !== id,
        ));
        return true;
      } catch (error) {
        throw closed(error);
      }
    });
  }

  update(
    idValue: RenderStyleId,
    expectedRevision: number,
    replacement: RenderStyleUpdateRecordV2,
  ): Promise<RenderStyleRecordV2> {
    return this.#enqueue(async () => {
      try {
        const id = renderStyleIdSchema.parse(idValue);
        const revision = parseRevision(expectedRevision);
        if (revision === Number.MAX_SAFE_INTEGER) throw conflict();
        const root = await getExistingTasksRoot(this.#repositoryRoot);
        if (root === undefined) throw conflict();
        const current = await loadIndex(root.path, root.identity);
        const existing = current.styles.find(({ render_style_id }) =>
          render_style_id === id
        );
        if (existing === undefined || existing.revision !== revision) throw conflict();
        const updated = deepFreeze(renderStyleRecordSchema.parse({
          ...replacement,
          base_bundle: existing.base_bundle,
          created_at: existing.created_at,
          render_style_id: existing.render_style_id,
          revision: revision + 1,
        }));
        assertUniqueName(current.styles, updated.display_name, id);
        await saveIndex(root.path, root.identity, current.styles.map((record) =>
          record.render_style_id === id ? updated : record
        ));
        return updated;
      } catch (error) {
        throw closed(error);
      }
    });
  }

  #enqueue<Value>(operation: () => Promise<Value>): Promise<Value> {
    return withProcessRootLock(this.#repositoryRoot, LOCK_SCOPE, operation);
  }
}

async function loadIndex(
  root: string,
  identity: Parameters<typeof readAtomicJson>[3],
): Promise<RenderStyleIndexV1> {
  return await readAtomicJson(root, INDEX_FILE, parseIndex, identity) ??
    Object.freeze({ styles: Object.freeze([]), version: INDEX_VERSION });
}

async function saveIndex(
  root: string,
  identity: Parameters<typeof writeAtomicCanonicalJson>[3],
  styles: readonly RenderStyleRecordV2[],
): Promise<void> {
  const sorted = [...styles].sort((left, right) =>
    compareText(left.render_style_id, right.render_style_id)
  );
  await writeAtomicCanonicalJson(
    root,
    INDEX_FILE,
    { styles: sorted, version: INDEX_VERSION },
    identity,
  );
}

function parseIndex(value: unknown): RenderStyleIndexV1 {
  if (!isPlainObject(value) || !hasExactKeys(value, ["styles", "version"]) ||
      value.version !== INDEX_VERSION || !Array.isArray(value.styles)) {
    throw unavailable();
  }
  const styles = value.styles.map(parseActiveRecord);
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const style of styles) {
    const name = normalizeName(style.display_name);
    if (ids.has(style.render_style_id) || names.has(name)) throw unavailable();
    ids.add(style.render_style_id);
    names.add(name);
  }
  styles.sort((left, right) => compareText(left.render_style_id, right.render_style_id));
  return Object.freeze({ styles: Object.freeze(styles), version: INDEX_VERSION });
}

function parseActiveRecord(value: unknown): RenderStyleRecordV2 {
  const current = renderStyleRecordSchema.safeParse(value);
  if (current.success) return deepFreeze(current.data);
  if (!isPlainObject(value) || !hasExactKeys(value, [
    "base_bundle",
    "bundle",
    "created_at",
    "description",
    "display_name",
    "render_style_id",
    "revision",
    "schema_version",
    "tokens",
    "updated_at",
  ]) || value.schema_version !== 1 || !isLegacyTokens(value.tokens)) {
    throw unavailable();
  }
  const { tokens, ...identity } = value;
  return deepFreeze(renderStyleRecordSchema.parse({
    ...identity,
    intent: defaultRenderStyleIntent,
    schema_version: 2,
    spec: {
      ...defaultRenderStyleSpec,
      colors: {
        accent: tokens.accent,
        ink: tokens.ink,
        muted: tokens.muted,
        surface: tokens.surface,
      },
      typography: {
        ...defaultRenderStyleSpec.typography,
        title_size_px: tokens.title_size_px,
      },
    },
  }));
}

function isLegacyTokens(value: unknown): value is {
  readonly accent: string;
  readonly ink: string;
  readonly muted: string;
  readonly surface: string;
  readonly title_size_px: number;
} {
  if (!isPlainObject(value) || !hasExactKeys(value, [
    "accent",
    "ink",
    "muted",
    "surface",
    "title_size_px",
  ])) return false;
  const colors = [value.accent, value.ink, value.muted, value.surface];
  return colors.every((color) => typeof color === "string" && /^#[0-9A-F]{6}$/u.test(color)) &&
    typeof value.title_size_px === "number" && Number.isSafeInteger(value.title_size_px) &&
    value.title_size_px >= 24 && value.title_size_px <= 160;
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function assertUniqueName(
  styles: readonly RenderStyleRecordV2[],
  name: string,
  exceptId?: RenderStyleId,
): void {
  const identity = normalizeName(name);
  if (styles.some((style) =>
    style.render_style_id !== exceptId && normalizeName(style.display_name) === identity
  )) throw nameConflict();
}

function normalizeName(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("und");
}

function parseRevision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw conflict();
  return value;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function closed(error: unknown): RenderStyleRepositoryError {
  if (error instanceof RenderStyleRepositoryError) return error;
  return unavailable();
}

function conflict(): RenderStyleRepositoryError {
  return new RenderStyleRepositoryError("RENDER_STYLE_CONFLICT");
}

function nameConflict(): RenderStyleRepositoryError {
  return new RenderStyleRepositoryError("RENDER_STYLE_NAME_CONFLICT");
}

function unavailable(): RenderStyleRepositoryError {
  return new RenderStyleRepositoryError("RENDER_STYLE_STORAGE_UNAVAILABLE");
}
