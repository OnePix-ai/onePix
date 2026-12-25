import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import { compareUtf8Path } from "../resource-policy/path.js";
import type { TemplateBundleManifestV1 } from "../template-bundle/schema.js";
import { BundleStorageError, pinResourcesRoot } from "./blob-store.js";
import { ImmutableTemplateBundleLoader } from "./bundle-loader.js";

const bundleIdPattern = /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const semanticVersionPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const catalogBatchSize = 3;

export interface ImmutableTemplateCatalogEntry {
  readonly agentMetadata: TemplateBundleManifestV1["agentMetadata"];
  readonly canvas: TemplateBundleManifestV1["canvas"];
  readonly category: TemplateBundleManifestV1["category"];
  readonly digest: TemplateBundleManifestV1["digest"];
  readonly displayName: TemplateBundleManifestV1["displayName"];
  readonly hidden: TemplateBundleManifestV1["hidden"];
  readonly id: TemplateBundleManifestV1["id"];
  readonly parameters: TemplateBundleManifestV1["parameters"];
  readonly version: TemplateBundleManifestV1["version"];
}

interface BundleLocator {
  readonly digest: string;
  readonly id: string;
  readonly version: string;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw abortError();
  }
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function catalogError(): BundleStorageError {
  return new BundleStorageError();
}

async function readDirectory(path: string, signal?: AbortSignal): Promise<readonly string[]> {
  checkAbort(signal);
  let before: Awaited<ReturnType<typeof lstat>>;
  try {
    before = await lstat(path);
  } catch {
    throw catalogError();
  }
  if (before.isSymbolicLink() || !before.isDirectory()) {
    throw catalogError();
  }

  let names: readonly string[];
  try {
    names = await readdir(path);
  } catch {
    throw catalogError();
  }
  const after = await lstat(path).catch(() => {
    throw catalogError();
  });
  if (
    after.isSymbolicLink() ||
    !after.isDirectory() ||
    !sameIdentity(before, after)
  ) {
    throw catalogError();
  }
  checkAbort(signal);
  return Object.freeze([...names].sort(compareUtf8Path));
}

async function readRequiredDirectory(
  parent: string,
  name: string,
  validateName: (value: string) => boolean,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  if (!validateName(name)) {
    throw catalogError();
  }
  const path = join(parent, name);
  const metadata = await lstat(path).catch(() => {
    throw catalogError();
  });
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw catalogError();
  }
  return readDirectory(path, signal);
}

async function assertManifestDirectory(path: string, signal?: AbortSignal): Promise<void> {
  const names = await readDirectory(path, signal);
  if (names.length !== 1 || names[0] !== "manifest.json") {
    throw catalogError();
  }
  const manifest = await lstat(join(path, "manifest.json")).catch(() => {
    throw catalogError();
  });
  if (manifest.isSymbolicLink() || !manifest.isFile() || manifest.nlink !== 1) {
    throw catalogError();
  }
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

function compareLocators(left: BundleLocator, right: BundleLocator): number {
  return compareUtf8Path(left.id, right.id) ||
    compareUtf8Path(left.version, right.version) ||
    compareUtf8Path(left.digest, right.digest);
}

/**
 * Lists verified immutable production bundle summaries without exposing
 * filesystem locations, manifest file records, or file bytes.
 */
export class ImmutableTemplateCatalog {
  readonly #loader: ImmutableTemplateBundleLoader;
  readonly #resourcesRoot: string;

  constructor(resourcesRoot: string) {
    this.#resourcesRoot = pinResourcesRoot(resourcesRoot);
    this.#loader = new ImmutableTemplateBundleLoader(this.#resourcesRoot);
  }

  async list(signal?: AbortSignal): Promise<readonly ImmutableTemplateCatalogEntry[]> {
    checkAbort(signal);
    const templatesRoot = join(this.#resourcesRoot, "templates");
    let templatesMetadata: Awaited<ReturnType<typeof lstat>>;
    try {
      templatesMetadata = await lstat(templatesRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return Object.freeze([]);
      }
      throw catalogError();
    }
    if (templatesMetadata.isSymbolicLink() || !templatesMetadata.isDirectory()) {
      throw catalogError();
    }
    await readDirectory(templatesRoot, signal);

    const builtinRoot = join(templatesRoot, "builtin");
    let metadata: Awaited<ReturnType<typeof lstat>>;
    try {
      metadata = await lstat(builtinRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return Object.freeze([]);
      }
      throw catalogError();
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw catalogError();
    }
    const bundleIds = await readDirectory(builtinRoot, signal);

    const locators: BundleLocator[] = [];
    for (const id of bundleIds) {
      const idRoot = await readRequiredDirectory(builtinRoot, id, (value) => bundleIdPattern.test(value), signal);
      for (const version of idRoot) {
        const versionRoot = await readRequiredDirectory(
          join(builtinRoot, id),
          version,
          (value) => semanticVersionPattern.test(value),
          signal,
        );
        for (const digest of versionRoot) {
          const digestRoot = join(builtinRoot, id, version, digest);
          if (!sha256Pattern.test(digest)) {
            throw catalogError();
          }
          await assertManifestDirectory(digestRoot, signal);
          locators.push(Object.freeze({ digest, id, version }));
        }
      }
    }

    const identities = new Set<string>();
    const digests = new Set<string>();
    const entries: ImmutableTemplateCatalogEntry[] = [];
    locators.sort(compareLocators);
    for (let offset = 0; offset < locators.length; offset += catalogBatchSize) {
      checkAbort(signal);
      // Join every admitted read before reporting an error. Keep only summaries
      // while waiting for siblings, never the full media bytes of a whole batch.
      const results = await Promise.allSettled(locators.slice(offset, offset + catalogBatchSize).map(async locator => {
        const bundle = await this.#loader.load(locator.id, locator.version, locator.digest, signal);
        return toCatalogEntry(bundle.manifest);
      }));
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
        const entry = result.value;
        const identity = `${entry.id}\u0000${entry.version}`;
        if (identities.has(identity) || digests.has(entry.digest)) {
          throw catalogError();
        }
        identities.add(identity);
        digests.add(entry.digest);
        entries.push(entry);
      }
    }
    checkAbort(signal);
    return Object.freeze(entries);
  }
}
