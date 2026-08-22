import {
  renderStyleCreateInputSchema,
  renderStyleIdSchema,
  renderStyleRemoveInputSchema,
  renderStyleUpdateInputSchema,
  templateBundleRefSchema,
  type RenderStyleCreateInputV2,
  type RenderStyleId,
  type RenderStyleRecordV2,
  type RenderStyleRemoveInputV2,
  type RenderStyleSpecV2,
  type RenderStyleUpdateInputV2,
  type TemplateBundleRef,
} from "@onepix/domain";

export type RenderStyleServiceErrorCode =
  | "RENDER_STYLE_BASE_NOT_FOUND"
  | "RENDER_STYLE_CONFLICT"
  | "RENDER_STYLE_NAME_CONFLICT"
  | "RENDER_STYLE_NOT_FOUND"
  | "RENDER_STYLE_STORAGE_UNAVAILABLE";

export class RenderStyleServiceError extends Error {
  readonly code: RenderStyleServiceErrorCode;
  readonly retryable = false;

  constructor(code: RenderStyleServiceErrorCode) {
    super("Render style operation failed");
    this.code = code;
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
  readonly spec: RenderStyleSpecV2;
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

export interface RenderStyleRepositoryPort {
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

export interface RenderStyleServiceCatalogV2<Entry extends RenderStyleBuiltinCatalogEntry> {
  readonly builtins: readonly Entry[];
  readonly managed: readonly RenderStyleRecordV2[];
}

export class RenderStyleService<Entry extends RenderStyleBuiltinCatalogEntry> {
  readonly #dependencies: RenderStyleServiceDependencies<Entry>;
  #lastNow = 0;

  constructor(dependencies: RenderStyleServiceDependencies<Entry>) {
    this.#dependencies = dependencies;
  }

  async list(signal?: AbortSignal): Promise<RenderStyleServiceCatalogV2<Entry>> {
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
    value: RenderStyleCreateInputV2,
    signal?: AbortSignal,
  ): Promise<RenderStyleRecordV2> {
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
        spec: input.spec,
      }, signal));
      signal?.throwIfAborted();
      return await this.#dependencies.styles.create({
        ...input,
        bundle,
        created_at: timestamp,
        render_style_id: id,
        revision: 0,
        schema_version: 2,
        updated_at: timestamp,
      });
    } catch (error) {
      throw closed(error);
    }
  }

  async update(
    value: RenderStyleUpdateInputV2,
    signal?: AbortSignal,
  ): Promise<RenderStyleRecordV2> {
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
        spec: input.spec,
      }, signal));
      signal?.throwIfAborted();
      return await this.#dependencies.styles.update(
        current.render_style_id,
        input.expected_revision,
        {
          bundle,
          description: input.description,
          display_name: input.display_name,
          intent: input.intent,
          schema_version: 2,
          spec: input.spec,
          updated_at: new Date(this.#now()).toISOString(),
        },
      );
    } catch (error) {
      throw closed(error);
    }
  }

  async remove(
    value: RenderStyleRemoveInputV2,
    signal?: AbortSignal,
  ): Promise<{ readonly removed: true }> {
    try {
      signal?.throwIfAborted();
      const input = renderStyleRemoveInputSchema.parse(value);
      const current = await this.#dependencies.styles.get(input.render_style_id);
      if (current === undefined) throw notFound();
      signal?.throwIfAborted();
      if (!await this.#dependencies.styles.remove(
        input.render_style_id,
        input.expected_revision,
      )) throw notFound();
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
    const value = this.#dependencies.clock.now();
    if (Object.getPrototypeOf(value) !== Date.prototype) throw unavailable();
    const timestamp = value.getTime();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw unavailable();
    this.#lastNow = Math.max(this.#lastNow, timestamp);
    return this.#lastNow;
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
