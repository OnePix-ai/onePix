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
const managedRenderStyleSpecSchema = z.object({
  colors: z.object({
    accent: z.string().regex(/^#[0-9A-F]{6}$/u),
    ink: z.string().regex(/^#[0-9A-F]{6}$/u),
    muted: z.string().regex(/^#[0-9A-F]{6}$/u),
    surface: z.string().regex(/^#[0-9A-F]{6}$/u),
  }).strict(),
  composition: z.object({
    density: z.enum(["compact", "balanced", "spacious"]),
    text_align: z.enum(["left", "center", "right"]),
  }).strict(),
  media: z.object({
    corner_radius_px: z.number().int().safe().min(0).max(64),
    fit: z.enum(["cover", "contain"]),
    position: z.enum(["center", "top", "bottom"]),
  }).strict(),
  typography: z.object({
    body_line_height: z.number().finite().min(1.1).max(2),
    body_size_px: z.number().int().safe().min(18).max(48),
    letter_spacing_em: z.number().finite().min(-0.04).max(0.12),
    title_line_height: z.number().finite().min(0.9).max(1.5),
    title_size_px: z.number().int().safe().min(24).max(160),
    title_weight: z.number().int().safe().min(300).max(900).multipleOf(50),
  }).strict(),
}).strict();
const managedRenderStyleIdSchema = z.string().regex(/^render_style_[a-z0-9]{26}$/u);

export type ManagedTemplateBundleIdentity = z.infer<typeof templateBundleIdentitySchema>;
export type ManagedRenderStyleSpec = z.infer<typeof managedRenderStyleSpecSchema>;

export interface ManagedRenderStyleCompileInput {
  readonly base_bundle: ManagedTemplateBundleIdentity;
  readonly display_name: string;
  readonly render_style_id: string;
  readonly revision: number;
  readonly spec: ManagedRenderStyleSpec;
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
    const spec = managedRenderStyleSpecSchema.parse(value.spec);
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
      spec,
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
    readonly spec: ManagedRenderStyleSpec;
    readonly version: string;
  },
): Promise<CompiledBundle> {
  const files = base.files.map((file): CompiledFile => {
    const original = file.readBytes();
    const bytes = file.path === "styles/variant.css"
      ? appendSpec(original, input.spec)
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

function appendSpec(source: Uint8Array, spec: ManagedRenderStyleSpec): Uint8Array {
  const current = new TextDecoder("utf-8", { fatal: true }).decode(source).replace(/\n*$/u, "");
  const density = {
    balanced: { copy_gap_px: 18, footer_margin_px: 24, kicker_margin_px: 12 },
    compact: { copy_gap_px: 12, footer_margin_px: 16, kicker_margin_px: 8 },
    spacious: { copy_gap_px: 26, footer_margin_px: 32, kicker_margin_px: 16 },
  }[spec.composition.density];
  const generated = [
    current,
    "",
    ".onepix-canvas {",
    `  --accent: ${spec.colors.accent};`,
    `  --ink: ${spec.colors.ink};`,
    `  --muted: ${spec.colors.muted};`,
    `  --surface: ${spec.colors.surface};`,
    `  --title-size: ${spec.typography.title_size_px}px;`,
    `  letter-spacing: ${formatNumber(spec.typography.letter_spacing_em)}em;`,
    "}",
    ".onepix-copy {",
    `  gap: ${density.copy_gap_px}px;`,
    `  text-align: ${spec.composition.text_align};`,
    "}",
    ".onepix-copy h1 {",
    `  font-weight: ${spec.typography.title_weight};`,
    `  line-height: ${formatNumber(spec.typography.title_line_height)};`,
    "}",
    ".onepix-text {",
    `  font-size: ${spec.typography.body_size_px}px;`,
    `  line-height: ${formatNumber(spec.typography.body_line_height)};`,
    "}",
    ".onepix-kicker {",
    `  margin-bottom: ${density.kicker_margin_px}px;`,
    "}",
    ".onepix-footer {",
    `  margin-top: ${density.footer_margin_px}px;`,
    "}",
    ".onepix-visual, .onepix-visual img {",
    `  border-radius: ${spec.media.corner_radius_px}px;`,
    "}",
    ".onepix-visual img {",
    `  object-fit: ${spec.media.fit};`,
    `  object-position: ${spec.media.position};`,
    "}",
    "",
  ].join("\n");
  return encoder.encode(generated);
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError("Invalid managed render style number");
  return String(Number(value.toFixed(4)));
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
