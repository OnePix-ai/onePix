import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

import { computeTemplateBundleDigest } from "../template-bundle/digest.js";
import {
  parseTemplateManifest,
  type TemplateBundleManifestV1,
  type TemplateFileRecord,
} from "../template-bundle/schema.js";
import { pinResourcesRoot } from "./blob-store.js";
import {
  ImmutableTemplateBundleLoader,
  type LoadedTemplateBundle,
} from "./bundle-loader.js";
import {
  ImmutableTemplateCatalog,
  type ImmutableTemplateCatalogEntry,
} from "./template-catalog.js";

const encoder = new TextEncoder();
const managedBundleIdPattern = /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.user-[a-z0-9]{26}$/u;
const templateBundleIdentitySchema = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  id: z.string().regex(
    /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u,
  ),
  version: z.string().regex(
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u,
  ),
}).strict();
const managedRenderStyleTokensSchema = z.object({
  accent: z.string().regex(/^#[0-9A-F]{6}$/u),
  ink: z.string().regex(/^#[0-9A-F]{6}$/u),
  muted: z.string().regex(/^#[0-9A-F]{6}$/u),
  surface: z.string().regex(/^#[0-9A-F]{6}$/u),
  title_size_px: z.number().int().safe().min(24).max(160),
}).strict();
const managedRenderStyleIdSchema = z.string().regex(/^render_style_[a-z0-9]{26}$/u);

export type ManagedTemplateBundleIdentity = z.infer<typeof templateBundleIdentitySchema>;
export type ManagedRenderStyleTokens = z.infer<typeof managedRenderStyleTokensSchema>;

export interface ManagedRenderStyleCompileInput {
  readonly base_bundle: ManagedTemplateBundleIdentity;
  readonly display_name: string;
  readonly render_style_id: string;
  readonly revision: number;
  readonly tokens: ManagedRenderStyleTokens;
}

export class ManagedRenderStyleBundleCompiler {
  readonly #baseLoader: ImmutableTemplateBundleLoader;
  readonly #managedRoot: string;

  constructor(packagedResourcesRoot: string, managedResourcesRoot: string) {
    this.#baseLoader = new ImmutableTemplateBundleLoader(packagedResourcesRoot);
    this.#managedRoot = pinResourcesRoot(managedResourcesRoot);
  }

  async compile(
    value: ManagedRenderStyleCompileInput,
    signal?: AbortSignal,
  ): Promise<ManagedTemplateBundleIdentity> {
    signal?.throwIfAborted();
    const baseRef = templateBundleIdentitySchema.parse(value.base_bundle);
    const styleId = managedRenderStyleIdSchema.parse(value.render_style_id);
    const tokens = managedRenderStyleTokensSchema.parse(value.tokens);
    if (!Number.isSafeInteger(value.revision) || value.revision < 0) {
      throw new TypeError("Invalid managed render style revision");
    }
    const base = await this.#baseLoader.load(
      baseRef.id,
      baseRef.version,
      baseRef.digest,
      signal,
    );
    signal?.throwIfAborted();
    const compiled = await compileBundle(base, {
      displayName: value.display_name,
      id: `onepix.${base.manifest.canvas.width}x${base.manifest.canvas.height}.user-${styleId.slice("render_style_".length)}`,
      tokens,
      version: `1.0.${value.revision}`,
    });
    await publishBundle(this.#managedRoot, compiled, signal);
    return templateBundleIdentitySchema.parse({
      digest: compiled.manifest.digest,
      id: compiled.manifest.id,
      version: compiled.manifest.version,
    });
  }
}

export class CompositeTemplateBundleLoader {
  readonly #managed: ImmutableTemplateBundleLoader;
  readonly #packaged: ImmutableTemplateBundleLoader;

  constructor(packagedResourcesRoot: string, managedResourcesRoot: string) {
    this.#packaged = new ImmutableTemplateBundleLoader(packagedResourcesRoot);
    this.#managed = new ImmutableTemplateBundleLoader(managedResourcesRoot);
  }

  load(
    bundleId: string,
    version: string,
    digest: string,
    signal?: AbortSignal,
  ): Promise<LoadedTemplateBundle> {
    return (managedBundleIdPattern.test(bundleId) ? this.#managed : this.#packaged)
      .load(bundleId, version, digest, signal);
  }
}

export class CompositeTemplateCatalog {
  readonly #managedLoader: ImmutableTemplateBundleLoader;
  readonly #packaged: ImmutableTemplateCatalog;
  readonly #records: { list(): Promise<readonly ManagedRenderStyleCatalogRecord[]> };

  constructor(
    packagedResourcesRoot: string,
    managedResourcesRoot: string,
    records: { list(): Promise<readonly ManagedRenderStyleCatalogRecord[]> },
  ) {
    this.#packaged = new ImmutableTemplateCatalog(packagedResourcesRoot);
    this.#managedLoader = new ImmutableTemplateBundleLoader(managedResourcesRoot);
    this.#records = records;
  }

  async list(signal?: AbortSignal): Promise<readonly ImmutableTemplateCatalogEntry[]> {
    const [packaged, records] = await Promise.all([
      this.#packaged.list(signal),
      this.#records.list(),
    ]);
    signal?.throwIfAborted();
    const managed: ImmutableTemplateCatalogEntry[] = [];
    for (const record of records) {
      signal?.throwIfAborted();
      const bundle = await this.#managedLoader.load(
        record.bundle.id,
        record.bundle.version,
        record.bundle.digest,
        signal,
      );
      managed.push(toCatalogEntry(bundle.manifest));
    }
    return Object.freeze([...packaged, ...managed].sort((left, right) =>
      compareText(left.id, right.id) || compareText(left.version, right.version)
    ));
  }
}

interface ManagedRenderStyleCatalogRecord {
  readonly bundle: ManagedTemplateBundleIdentity;
}

interface CompiledFile {
  readonly bytes: Uint8Array;
  readonly record: TemplateFileRecord;
}

interface CompiledBundle {
  readonly files: readonly CompiledFile[];
  readonly manifest: TemplateBundleManifestV1;
}

async function compileBundle(
  base: LoadedTemplateBundle,
  input: {
    readonly displayName: string;
    readonly id: string;
    readonly tokens: ManagedRenderStyleTokens;
    readonly version: string;
  },
): Promise<CompiledBundle> {
  const files = base.files.map((file): CompiledFile => {
    const original = file.readBytes();
    const bytes = file.path === "styles/variant.css"
      ? appendTokens(original, input.tokens)
      : original;
    return Object.freeze({
      bytes,
      record: Object.freeze({
        license: file.license,
        mediaType: file.mediaType,
        path: file.path,
        sha256: sha256(bytes),
        size: bytes.byteLength,
      }),
    });
  });
  if (!files.some(({ record }) => record.path === "styles/variant.css")) {
    throw new TypeError("Base template does not expose a managed variant stylesheet");
  }
  const tags = [...base.manifest.agentMetadata.tags.filter((tag) => tag !== "managed"), "managed"];
  const candidate = {
    ...base.manifest,
    agentMetadata: {
      ...base.manifest.agentMetadata,
      tags,
    },
    displayName: input.displayName,
    files: files.map(({ record }) => record),
    hidden: false,
    id: input.id,
    version: input.version,
  };
  const digest = await computeTemplateBundleDigest(candidate);
  const manifest = parseTemplateManifest({ ...candidate, digest });
  return Object.freeze({ files: Object.freeze(files), manifest });
}

function appendTokens(source: Uint8Array, tokens: ManagedRenderStyleTokens): Uint8Array {
  const current = new TextDecoder("utf-8", { fatal: true }).decode(source).replace(/\n*$/u, "");
  const generated = [
    current,
    "",
    ":root {",
    `  --accent: ${tokens.accent};`,
    `  --ink: ${tokens.ink};`,
    `  --muted: ${tokens.muted};`,
    `  --surface: ${tokens.surface};`,
    `  --title-size: ${tokens.title_size_px}px;`,
    "}",
    "",
  ].join("\n");
  return encoder.encode(generated);
}

async function publishBundle(
  root: string,
  bundle: CompiledBundle,
  signal?: AbortSignal,
): Promise<void> {
  for (const file of bundle.files) {
    signal?.throwIfAborted();
    await publishImmutable(
      join(root, "templates", "blobs", "sha256", file.record.sha256.slice(0, 2), file.record.sha256),
      file.bytes,
    );
  }
  signal?.throwIfAborted();
  const manifestBytes = encoder.encode(`${JSON.stringify(bundle.manifest)}\n`);
  await publishImmutable(
    join(
      root,
      "templates",
      "builtin",
      bundle.manifest.id,
      bundle.manifest.version,
      bundle.manifest.digest,
      "manifest.json",
    ),
    manifestBytes,
  );
}

async function publishImmutable(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  const existing = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing !== undefined) {
    if (!existing.equals(bytes)) throw new TypeError("Managed template immutable content conflict");
    return;
  }
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
  try {
    await link(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = await readFile(path);
    if (!raced.equals(bytes)) throw new TypeError("Managed template immutable content conflict");
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toCatalogEntry(manifest: TemplateBundleManifestV1): ImmutableTemplateCatalogEntry {
  return Object.freeze({
    agentMetadata: manifest.agentMetadata,
    canvas: manifest.canvas,
    category: manifest.category,
    digest: manifest.digest,
    displayName: manifest.displayName,
    hidden: manifest.hidden,
    id: manifest.id,
    parameters: manifest.parameters,
    version: manifest.version,
  });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
