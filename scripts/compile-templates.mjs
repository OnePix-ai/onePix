import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  productionTemplateCatalog,
  productionTemplateDefinitions,
} from "../resources/template-sources/catalog.ts";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const resourcesRoot = join(repositoryRoot, "resources");
const sourceRoot = join(resourcesRoot, "template-sources");
const committedTemplatesRoot = join(resourcesRoot, "templates");
const committedTemplatesBackup = join(resourcesRoot, ".templates-backup");
const encoder = new TextEncoder();

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizedTextBytes(source) {
  const normalized = source
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/gu, "\n")
    .replace(/\n*$/u, "\n");
  return encoder.encode(normalized);
}

async function readText(path) {
  return normalizedTextBytes(await readFile(path, "utf8"));
}

function canonicalJson(value) {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError("Canonical JSON only supports finite numbers");
      }
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object":
      if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(",")}]`;
      }
      return `{${Object.keys(value)
        .sort(compareUtf8)
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
        .join(",")}}`;
    default:
      throw new TypeError("Canonical JSON encountered unsupported data");
  }
}

function computeBundleDigest(manifest) {
  const files = [...manifest.files].sort((left, right) =>
    compareUtf8(left.path, right.path)
  );
  const withoutDigest = {};
  for (const key of Object.keys(manifest)) {
    if (key !== "digest") {
      withoutDigest[key] = key === "files" ? files : manifest[key];
    }
  }
  const hash = createHash("sha256");
  hash.update("onepix-template-bundle-v1");
  hash.update(Buffer.of(0));
  hash.update(canonicalJson(withoutDigest));
  for (const file of files) {
    hash.update(Buffer.of(0));
    hash.update(file.path);
    hash.update(Buffer.of(0));
    hash.update(file.sha256.toLowerCase());
  }
  return hash.digest("hex");
}

function mediaRecord(path, mediaType, license, bytes) {
  return Object.freeze({
    bytes,
    record: Object.freeze({
      license,
      mediaType,
      path,
      sha256: sha256(bytes),
      size: bytes.byteLength,
    }),
  });
}

async function logicalFiles(definition, shared) {
  const imageBytes = await readFile(join(sourceRoot, "images", definition.image));
  const variantBytes = await readText(
    join(sourceRoot, "variants", `${definition.variant}.css`),
  );
  const frameBytes = definition.compatibleInputs.includes("image")
    ? shared.frame
    : normalizedTextBytes(
      Buffer.from(shared.frame)
        .toString("utf8")
        .replace(' data-onepix-field="visual"', ""),
    );
  return Object.freeze([
    mediaRecord("assets/editorial.webp", "image/webp", "Project-owned", imageBytes),
    mediaRecord(
      "fonts/NotoSans.woff2",
      "font/woff2",
      "OFL-1.1",
      shared.latinFont,
    ),
    mediaRecord(
      "fonts/NotoSansSC.woff2",
      "font/woff2",
      "OFL-1.1",
      shared.chineseFont,
    ),
    mediaRecord("index.html", "text/html", "Apache-2.0", frameBytes),
    mediaRecord("styles/base.css", "text/css", "Apache-2.0", shared.baseCss),
    mediaRecord("styles/variant.css", "text/css", "Apache-2.0", variantBytes),
  ].sort((left, right) => compareUtf8(left.record.path, right.record.path)));
}

async function readSharedSources() {
  return Object.freeze({
    baseCss: await readText(join(sourceRoot, "shared", "base.css")),
    chineseFont: await readFile(
      join(resourcesRoot, "fonts", "noto-sans-sc-variable.woff2"),
    ),
    frame: await readText(join(sourceRoot, "shared", "frame.html")),
    latinFont: await readFile(
      join(resourcesRoot, "fonts", "noto-sans-variable.woff2"),
    ),
  });
}

function createManifest(definition, logical) {
  const capabilities = Object.freeze([...definition.compatibleInputs]);
  const candidate = {
    agentMetadata: {
      compatibleInputs: capabilities,
      summary: definition.summary,
      tags: ["onepix", "production", definition.category, definition.variant],
      visualTraits: [...definition.visualTraits],
    },
    assets: [{ path: "assets/editorial.webp", role: "decoration" }],
    capabilities: {
      inputs: capabilities,
      media: capabilities,
    },
    canvas: {
      dpr: 1,
      height: definition.canvas.height,
      width: definition.canvas.width,
    },
    category: definition.category,
    displayName: definition.displayNames["zh-CN"],
    entry: "index.html",
    files: logical.map(({ record }) => record),
    fonts: [
      {
        family: "onePix Sans",
        path: "fonts/NotoSans.woff2",
        style: "normal",
        weight: 400,
      },
      {
        family: "onePix Sans SC",
        path: "fonts/NotoSansSC.woff2",
        style: "normal",
        weight: 400,
      },
    ],
    hidden: definition.hidden,
    id: definition.id,
    parameters: definition.parameters,
    schemaVersion: 1,
    version: "1.0.0",
  };
  return Object.freeze({ ...candidate, digest: computeBundleDigest(candidate) });
}

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 });
  await rename(temporary, path);
}

export function assertMatchingTemplateBlob(existing, candidate, digest) {
  if (
    existing !== candidate &&
    !Buffer.from(existing).equals(Buffer.from(candidate))
  ) {
    throw new TypeError(`SHA-256 collision while compiling blob ${digest}`);
  }
}

async function writeBlob(outputRoot, blobs, bytes) {
  const digest = sha256(bytes);
  const existing = blobs.get(digest);
  if (existing !== undefined) {
    assertMatchingTemplateBlob(existing, bytes, digest);
    return;
  }
  blobs.set(digest, bytes);
  await writeAtomic(
    join(outputRoot, "blobs", "sha256", digest.slice(0, 2), digest),
    bytes,
  );
}

function assertCatalog() {
  if (
    productionTemplateCatalog.length !== 31 ||
    productionTemplateDefinitions.length !== 31
  ) {
    throw new TypeError("Production template catalog must contain 31 records");
  }
  for (let index = 0; index < productionTemplateCatalog.length; index += 1) {
    const [id, variant] = productionTemplateCatalog[index];
    const definition = productionTemplateDefinitions[index];
    if (definition.id !== id || definition.variant !== variant) {
      throw new TypeError(`Catalog and definition mismatch at index ${index}`);
    }
  }
}

async function buildTemplates(outputRoot) {
  assertCatalog();
  const shared = await readSharedSources();
  const blobs = new Map();
  const manifests = [];
  for (const definition of productionTemplateDefinitions) {
    const logical = await logicalFiles(definition, shared);
    for (const { bytes } of logical) {
      await writeBlob(outputRoot, blobs, bytes);
    }
    const manifest = createManifest(definition, logical);
    manifests.push(manifest);
    await writeAtomic(
      join(
        outputRoot,
        "builtin",
        manifest.id,
        manifest.version,
        manifest.digest,
        "manifest.json",
      ),
      normalizedTextBytes(JSON.stringify(manifest, null, 2)),
    );
  }
  return Object.freeze({
    blobCount: blobs.size,
    bundleCount: manifests.length,
    logicalFileCount: manifests.reduce(
      (count, manifest) => count + manifest.files.length,
      0,
    ),
  });
}

async function filesBelow(root, prefix = "") {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  const files = [];
  for (const entry of entries.sort((left, right) =>
    compareUtf8(left.name, right.name)
  )) {
    if (entry.isSymbolicLink()) {
      throw new TypeError(`Symlink rejected while comparing ${entry.name}`);
    }
    const childPrefix = prefix.length === 0
      ? entry.name
      : `${prefix}/${entry.name}`;
    const childPath = join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = await filesBelow(childPath, childPrefix);
      files.push(...nested);
    } else if (entry.isFile()) {
      files.push(childPrefix);
    } else {
      throw new TypeError(`Non-file output rejected: ${childPrefix}`);
    }
  }
  return files;
}

async function compareTrees(actualRoot, expectedRoot) {
  const actualFiles = await filesBelow(actualRoot);
  const expectedFiles = await filesBelow(expectedRoot);
  if (actualFiles === undefined || expectedFiles === undefined) {
    throw new Error("Committed production templates are missing; run templates:write");
  }
  if (
    actualFiles.length !== expectedFiles.length ||
    actualFiles.some((path, index) => path !== expectedFiles[index])
  ) {
    throw new Error("Committed production template file set is stale");
  }
  for (const path of actualFiles) {
    const [actual, expected] = await Promise.all([
      readFile(join(actualRoot, path)),
      readFile(join(expectedRoot, path)),
    ]);
    if (!actual.equals(expected)) {
      throw new Error(`Committed production template differs: ${path}`);
    }
  }
}

function assertContained(path) {
  const descendant = relative(resourcesRoot, path);
  if (
    descendant.length === 0 ||
    descendant === ".." ||
    descendant.startsWith(`..${sep}`)
  ) {
    throw new TypeError("Template output escaped the resources directory");
  }
}

async function replaceCommittedTemplates(builtRoot) {
  assertContained(committedTemplatesRoot);
  assertContained(committedTemplatesBackup);
  assertContained(builtRoot);
  await replaceTemplateTransaction(
    builtRoot,
    committedTemplatesRoot,
    committedTemplatesBackup,
  );
}

async function realDirectoryExists(path, label) {
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new TypeError(`${label} must be a real directory`);
    }
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export async function recoverTemplateTransaction(committedRoot, backupRoot) {
  const committedExists = await realDirectoryExists(
    committedRoot,
    "Committed template root",
  );
  const backupExists = await realDirectoryExists(
    backupRoot,
    "Committed template backup",
  );
  if (!backupExists) {
    return;
  }
  if (committedExists) {
    await rm(backupRoot, { force: true, recursive: true });
  } else {
    await rename(backupRoot, committedRoot);
  }
}

export async function replaceTemplateTransaction(
  builtRoot,
  committedRoot,
  backupRoot,
) {
  await recoverTemplateTransaction(committedRoot, backupRoot);
  const hadCommitted = await realDirectoryExists(
    committedRoot,
    "Committed template root",
  );
  if (hadCommitted) {
    await rename(committedRoot, backupRoot);
  }
  try {
    await rename(builtRoot, committedRoot);
  } catch (error) {
    if (hadCommitted) {
      await rename(backupRoot, committedRoot);
    }
    throw error;
  }
  if (hadCommitted) {
    await rm(backupRoot, { force: true, recursive: true });
  }
}

async function recoverCommittedTemplates() {
  assertContained(committedTemplatesRoot);
  assertContained(committedTemplatesBackup);
  await recoverTemplateTransaction(
    committedTemplatesRoot,
    committedTemplatesBackup,
  );
}

async function main() {
  const [mode, confirmation, ...extraArguments] = process.argv.slice(2);
  if (
    extraArguments.length !== 0 ||
    (mode === "--check" && confirmation !== undefined) ||
    (
      mode === "--write" &&
      confirmation !== "--accept-reviewed-output"
    ) ||
    (mode !== "--check" && mode !== "--write")
  ) {
    throw new TypeError(
      "Usage: node scripts/compile-templates.mjs --check | " +
      "--write --accept-reviewed-output",
    );
  }

  if (mode === "--write") {
    await recoverCommittedTemplates();
  }
  const temporaryRoot = await mkdtemp(join(resourcesRoot, ".templates-build-"));
  const builtRoot = join(temporaryRoot, "templates");
  try {
    const result = await buildTemplates(builtRoot);
    if (mode === "--check") {
      await compareTrees(builtRoot, committedTemplatesRoot);
    } else {
      await replaceCommittedTemplates(builtRoot);
    }
    process.stdout.write(
      `${result.bundleCount} production template bundles verified ` +
      `(${result.logicalFileCount} logical files, ${result.blobCount} unique blobs)\n`,
    );
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

if (resolve(process.argv[1] ?? "") === scriptPath) {
  await main();
}
