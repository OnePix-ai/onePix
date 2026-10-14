export interface CanvasOptionalMetadataInput {
  readonly lockfile: {
    readonly packages?: Record<string, {
      readonly resolution?: { readonly integrity?: string };
      readonly os?: readonly string[];
      readonly cpu?: readonly string[];
      readonly libc?: readonly string[];
    }>;
    readonly snapshots?: Record<string, {
      readonly optional?: boolean;
      readonly optionalDependencies?: Record<string, string>;
    }>;
  };
  readonly installedMetadata: Map<string, {
    readonly manifest: Record<string, unknown>;
    readonly packageRoot: string;
  }>;
  readonly document: Record<string, unknown>;
  readonly normalizeInstalledLicense: (manifest: Record<string, unknown>, identity: string) => string;
}

export interface ReviewedCanvasOptionalMetadata {
  readonly license: string;
  readonly source: string;
  readonly metadataOrigin: "reviewed-source-manifest";
}

export interface LockedCanvasOptionalMember {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly url: string;
  readonly selectors: {
    readonly os: readonly string[];
    readonly cpu: readonly string[];
    readonly libc: readonly string[] | null;
  };
}

export function lockedCanvasOptionalMembers(
  lockfile: CanvasOptionalMetadataInput["lockfile"],
): ReadonlyMap<string, LockedCanvasOptionalMember>;

export function resolveReviewedCanvasOptionalMetadata(
  input: CanvasOptionalMetadataInput,
): ReadonlyMap<string, ReviewedCanvasOptionalMetadata>;

export function requireReviewedCanvasFallback(
  fallback: ReadonlyMap<string, ReviewedCanvasOptionalMetadata>,
  identity: string,
): ReviewedCanvasOptionalMetadata;
