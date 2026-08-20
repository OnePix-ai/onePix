import {
  renderStyleCreateInputSchema,
  renderStyleIdSchema,
  renderStyleRemoveInputSchema,
  renderStyleUpdateInputSchema,
  templateBundleRefSchema,
  type RenderStyleCreateInputV1,
  type RenderStyleId,
  type RenderStyleRecordV1,
  type RenderStyleRemoveInputV1,
  type RenderStyleTokensV1,
  type RenderStyleUpdateInputV1,
  type TemplateBundleRef,
} from "@onepix/domain";

export type RenderStyleServiceErrorCode =
  | "RENDER_STYLE_BASE_NOT_FOUND"
  | "RENDER_STYLE_CONFLICT"
  | "RENDER_STYLE_NAME_CONFLICT"
  | "RENDER_STYLE_NOT_FOUND"
  | "RENDER_STYLE_STORAGE_UNAVAILABLE";

export class RenderStyleServiceError extends Error {
  readonly retryable = false;

  constructor(readonly code: RenderStyleServiceErrorCode) {
    super("Render style operation failed");
    this.name = "RenderStyleServiceError";
  }
}

export interface RenderStyleBuiltinCatalogEntry {
  readonly digest: string;
  readonly id: string;
  readonly version: string;
}

export interface RenderStyleCompileInput {
  readonly base_bundle: TemplateBundleRef;
  readonly display_name: string;
  readonly render_style_id: string;
  readonly revision: number;
  readonly tokens: RenderStyleTokensV1;
}

export type RenderStyleUpdateRecordV1 = Readonly<Pick<
  RenderStyleRecordV1,
  | "bundle"
  | "description"
  | "display_name"
  | "schema_version"
  | "tokens"
  | "updated_at"
>>;

export interface RenderStyleRepositoryPort {
  create(record: RenderStyleRecordV1): Promise<RenderStyleRecordV1>;
  get(id: RenderStyleId): Promise<RenderStyleRecordV1 | undefined>;
  list(): Promise<readonly RenderStyleRecordV1[]>;
  remove(id: RenderStyleId, expectedRevision: number): Promise<boolean>;
  update(
    id: RenderStyleId,
    expectedRevision: number,
    replacement: RenderStyleUpdateRecordV1,
  ): Promise<RenderStyleRecordV1>;
}

export interface RenderStyleServiceDependencies<Entry extends RenderStyleBuiltinCatalogEntry> {
  readonly builtins: { list(signal?: AbortSignal): Promise<readonly Entry[]> };
  readonly clock: { now(): Date };
  readonly compiler: {
    compile(
      input: RenderStyleCompileInput,
      signal?: AbortSignal,
    ): Promise<{ readonly digest: string; readonly id: string; readonly version: string }>;
  };
  readonly nextRenderStyleId: () => string;
  readonly styles: RenderStyleRepositoryPort;
}

export interface RenderStyleServiceCatalogV1<Entry extends RenderStyleBuiltinCatalogEntry> {
  readonly builtins: readonly Entry[];
  readonly managed: readonly RenderStyleRecordV1[];
}

export class RenderStyleService<Entry extends RenderStyleBuiltinCatalogEntry> {
  readonly #dependencies: RenderStyleServiceDependencies<Entry>;
  #lastNow = 0;

  constructor(dependencies: RenderStyleServiceDependencies<Entry>) {
    this.#dependencies = dependencies;
  }

  async list(signal?: AbortSignal): Promise<RenderStyleServiceCatalogV1<Entry>> {
    try {
      signal?.throwIfAborted();
      const [builtins, managed] = await Promise.all([
        this.#dependencies.builtins.list(signal),
        this.#dependencies.styles.list(),
      ]);
      signal?.throwIfAborted();
      return Object.freeze({ builtins, managed });
    } catch (error) {
      throw closed(error);
    }
  }

  async create(
    value: RenderStyleCreateInputV1,
    signal?: AbortSignal,
  ): Promise<RenderStyleRecordV1> {
    try {
      signal?.throwIfAborted();
      const input = renderStyleCreateInputSchema.parse(value);
      await this.#assertBuiltin(input.base_bundle, signal);
      const id = renderStyleIdSchema.parse(this.#dependencies.nextRenderStyleId());
      const timestamp = new Date(this.#now()).toISOString();
      const bundle = templateBundleRefSchema.parse(await this.#dependencies.compiler.compile({
        base_bundle: input.base_bundle,
        display_name: input.display_name,
        render_style_id: id,
        revision: 0,
        tokens: input.tokens,
      }, signal));
      signal?.throwIfAborted();
      const created = await this.#dependencies.styles.create({
        ...input,
        bundle,
        created_at: timestamp,
        render_style_id: id,
        revision: 0,
        schema_version: 1,
        updated_at: timestamp,
      });
      signal?.throwIfAborted();
      return created;
    } catch (error) {
      throw closed(error);
    }
  }

  async update(
    value: RenderStyleUpdateInputV1,
    signal?: AbortSignal,
  ): Promise<RenderStyleRecordV1> {
    try {
      signal?.throwIfAborted();
      const input = renderStyleUpdateInputSchema.parse(value);
      const current = await this.#dependencies.styles.get(input.render_style_id);
      if (current === undefined) throw notFound();
      if (current.revision !== input.expected_revision) throw conflict();
      const revision = input.expected_revision + 1;
      if (!Number.isSafeInteger(revision)) throw conflict();
      const bundle = templateBundleRefSchema.parse(await this.#dependencies.compiler.compile({
        base_bundle: current.base_bundle,
        display_name: input.display_name,
        render_style_id: current.render_style_id,
        revision,
        tokens: input.tokens,
      }, signal));
      signal?.throwIfAborted();
      const updated = await this.#dependencies.styles.update(
        current.render_style_id,
        input.expected_revision,
        {
          bundle,
          description: input.description,
          display_name: input.display_name,
          schema_version: 1,
          tokens: input.tokens,
          updated_at: new Date(this.#now()).toISOString(),
        },
      );
      signal?.throwIfAborted();
      return updated;
    } catch (error) {
      throw closed(error);
    }
  }

  async remove(
    value: RenderStyleRemoveInputV1,
    signal?: AbortSignal,
  ): Promise<{ readonly removed: true }> {
    try {
      signal?.throwIfAborted();
      const input = renderStyleRemoveInputSchema.parse(value);
      if (await this.#dependencies.styles.get(input.render_style_id) === undefined) {
        throw notFound();
      }
      signal?.throwIfAborted();
      if (!await this.#dependencies.styles.remove(
        input.render_style_id,
        input.expected_revision,
      )) throw notFound();
      signal?.throwIfAborted();
      return Object.freeze({ removed: true as const });
    } catch (error) {
      throw closed(error);
    }
  }

  async #assertBuiltin(reference: TemplateBundleRef, signal?: AbortSignal): Promise<void> {
    const entries = await this.#dependencies.builtins.list(signal);
    if (!entries.some((entry) =>
      entry.id === reference.id &&
      entry.version === reference.version &&
      entry.digest === reference.digest
    )) throw baseNotFound();
  }

  #now(): number {
    try {
      const value = this.#dependencies.clock.now();
      if (Object.getPrototypeOf(value) !== Date.prototype) throw unavailable();
      const timestamp = value.getTime();
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw unavailable();
      this.#lastNow = Math.max(this.#lastNow, timestamp);
      return this.#lastNow;
    } catch {
      throw unavailable();
    }
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
}

function closed(error: unknown): unknown {
  if (error instanceof RenderStyleServiceError || isAbortError(error)) return error;
  switch (errorCode(error)) {
    case "RENDER_STYLE_CONFLICT":
      return conflict();
    case "RENDER_STYLE_NAME_CONFLICT":
      return new RenderStyleServiceError("RENDER_STYLE_NAME_CONFLICT");
    default:
      return unavailable();
  }
}

function isAbortError(error: unknown): boolean {
  return error !== null && typeof error === "object" && "name" in error &&
    error.name === "AbortError";
}

function baseNotFound(): RenderStyleServiceError {
  return new RenderStyleServiceError("RENDER_STYLE_BASE_NOT_FOUND");
}

function conflict(): RenderStyleServiceError {
  return new RenderStyleServiceError("RENDER_STYLE_CONFLICT");
}

function notFound(): RenderStyleServiceError {
  return new RenderStyleServiceError("RENDER_STYLE_NOT_FOUND");
}

function unavailable(): RenderStyleServiceError {
  return new RenderStyleServiceError("RENDER_STYLE_STORAGE_UNAVAILABLE");
}
