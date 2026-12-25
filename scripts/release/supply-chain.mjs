import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

import { canonicalJson } from "./canonical-json.mjs";
import { lockedCanvasOptionalMembers, requireReviewedCanvasFallback, resolveReviewedCanvasOptionalMetadata } from "./canvas-optional-metadata.mjs";
import { assertSpdxExpression, assertSupplyChainComponents } from "./supply-chain-policy.mjs";

const outputRelativePaths = Object.freeze({
  notices: "resources/third-party/release/THIRD_PARTY_NOTICES.md",
  sbom: "resources/third-party/release/third-party.cdx.json",
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function npmPurl(name, version) {
  const path = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${path}@${version}`;
}

function npmSource(name, version) {
  const packageName = name.startsWith("@") ? name.split("/")[1] : name;
  return `https://registry.npmjs.org/${name}/-/${packageName}-${version}.tgz`;
}

const cargoLicenses = Object.freeze({
  base64: "MIT OR Apache-2.0", "block-buffer": "MIT OR Apache-2.0", "cfg-if": "MIT OR Apache-2.0", cpufeatures: "MIT OR Apache-2.0", "crypto-common": "MIT OR Apache-2.0", digest: "MIT OR Apache-2.0", "generic-array": "MIT", itoa: "MIT OR Apache-2.0", libc: "MIT OR Apache-2.0", memchr: "Unlicense OR MIT", "proc-macro2": "MIT OR Apache-2.0", quote: "MIT OR Apache-2.0", serde: "MIT OR Apache-2.0", serde_core: "MIT OR Apache-2.0", serde_derive: "MIT OR Apache-2.0", serde_json: "MIT OR Apache-2.0", sha2: "MIT OR Apache-2.0", syn: "MIT OR Apache-2.0", typenum: "MIT OR Apache-2.0", "unicode-ident": "(Apache-2.0 OR MIT) AND Unicode-3.0", version_check: "MIT OR Apache-2.0", "windows-link": "MIT OR Apache-2.0", "windows-sys": "MIT OR Apache-2.0", zmij: "MIT OR Apache-2.0" });

async function cargoComponents(repositoryRoot) {
  const lock = await readFile(join(repositoryRoot, "native/onepix-fs-guard/Cargo.lock"), "utf8");
  const packages = [...lock.matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"/gu)]
    .map(([, name, version]) => ({ name, version }))
    .filter(({ name }) => name !== "onepix-fs-guard");
  return packages.map(({ name, version }) => {
    const license = cargoLicenses[name];
    if (license === undefined) throw new TypeError(`Supply chain Cargo license mapping is missing: ${name}@${version}`);
    return { bom_ref: `pkg:cargo/${name}@${version}`, hashes: [], integrity: null, kind: "cargo", license, name, reviewed: true, source: `https://crates.io/crates/${name}/${version}`, version };
  });
}

function versionFromReference(reference) {
  if (typeof reference !== "string" || reference.startsWith("link:")) {
    throw new TypeError(`Supply chain package reference is invalid: ${reference}`);
  }
  const version = reference.split("(", 1)[0];
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new TypeError(`Supply chain package version is invalid: ${reference}`);
  }
  return version;
}

function integrityHash(integrity) {
  const match = /^(sha256|sha512)-([A-Za-z0-9+/]+={0,2})$/u.exec(integrity ?? "");
  if (match === null) {
    throw new TypeError("Supply chain package lockfile integrity is missing");
  }
  return {
    algorithm: match[1] === "sha256" ? "SHA-256" : "SHA-512",
    value: Buffer.from(match[2], "base64").toString("hex"),
  };
}

function normalizeLicense(manifest) {
  if (typeof manifest.license === "string") return manifest.license.trim();
  if (manifest.license && typeof manifest.license.type === "string") {
    return manifest.license.type.trim();
  }
  if (Array.isArray(manifest.licenses)) {
    const expressions = manifest.licenses.map((license) =>
      typeof license === "string" ? license : license?.type
    ).filter((license) => typeof license === "string" && license.length > 0);
    if (expressions.length > 0) return expressions.join(" OR ");
  }
  throw new TypeError(`Supply chain package license is missing: ${manifest.name}@${manifest.version}`);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function workspaceManifests(repositoryRoot) {
  const paths = [".", "apps/desktop"];
  for (const entry of await readdir(join(repositoryRoot, "packages"), {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    // pnpm can retain a removed package's node_modules after a workspace update.
    // Referenced workspace links are independently required by releasePackageClosure.
    const files = await readdir(join(repositoryRoot, "packages", entry.name));
    if (!files.every(name => name === "node_modules")) paths.push(`packages/${entry.name}`);
  }
  paths.sort();
  const manifests = new Map();
  for (const path of paths) {
    const manifest = await readJson(join(repositoryRoot, path, "package.json"));
    if (
      typeof manifest.name !== "string" ||
      typeof manifest.version !== "string" ||
      typeof manifest.license !== "string"
    ) {
      throw new TypeError(`Supply chain workspace metadata is incomplete: ${path}`);
    }
    manifests.set(path, manifest);
  }
  return manifests;
}

async function installedPackageMetadata(repositoryRoot) {
  const storeRoot = join(repositoryRoot, "node_modules", ".pnpm");
  const metadata = new Map();
  for (const storeEntry of await readdir(storeRoot, { withFileTypes: true })) {
    if (!storeEntry.isDirectory()) continue;
    const modulesRoot = join(storeRoot, storeEntry.name, "node_modules");
    let entries;
    try {
      entries = await readdir(modulesRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const candidates = [];
      if (entry.name.startsWith("@")) {
        for (const scoped of await readdir(join(modulesRoot, entry.name), {
          withFileTypes: true,
        })) {
          if (scoped.isDirectory()) {
            candidates.push(join(modulesRoot, entry.name, scoped.name, "package.json"));
          }
        }
      } else {
        candidates.push(join(modulesRoot, entry.name, "package.json"));
      }
      for (const path of candidates) {
        try {
          const manifest = await readJson(path);
          if (typeof manifest.name === "string" && typeof manifest.version === "string") {
            const key = `${manifest.name}@${manifest.version}`;
            const existing = metadata.get(key);
            if (
              existing !== undefined &&
              existing.manifest.license !== undefined &&
              manifest.license !== undefined &&
              normalizeLicense(existing.manifest) !== normalizeLicense(manifest)
            ) {
              throw new TypeError(`Supply chain package license contradicts installed copies: ${key}`);
            }
            metadata.set(key, { manifest, packageRoot: dirname(path) });
          }
        } catch (error) {
          if (error instanceof TypeError && error.message.startsWith("Supply chain")) throw error;
        }
      }
    }
  }
  return metadata;
}

/** Probe only the eleven lock-derived Canvas virtual-store locations. The
 * expected identity comes from the lock and location, never the own manifest. */
export async function readInstalledCanvasOptionalMetadata(repositoryRoot, lockfile) {
  const members = lockedCanvasOptionalMembers(lockfile);
  const storeRoot = join(repositoryRoot, "node_modules", ".pnpm");
  const candidates = [...members].map(([identity, locked]) => ({
    identity,
    locked,
    storeStem: `${locked.name.replace("/", "+")}@${locked.version}`,
  }));
  const installed = new Map();
  for (const entry of await readdir(storeRoot, { withFileTypes: true })) {
    const candidate = candidates.find(({ storeStem }) =>
      entry.name === storeStem || entry.name.startsWith(`${storeStem}_`));
    if (candidate === undefined) continue;
    const { identity, locked } = candidate;
    if (!entry.isDirectory() || installed.has(identity)) {
      throw new TypeError(`Supply chain installed Canvas store location is invalid or duplicated: ${identity}`);
    }
    const packageRoot = join(storeRoot, entry.name, "node_modules", ...locked.name.split("/"));
    let manifest;
    try {
      manifest = await readJson(join(packageRoot, "package.json"));
    } catch {
      throw new TypeError(`Supply chain installed Canvas own manifest is unreadable or malformed: ${identity}`);
    }
    const same = (actual, expected) => JSON.stringify(actual ?? null) === JSON.stringify(expected ?? null);
    if (manifest?.name !== locked.name || manifest?.version !== locked.version ||
        !same(manifest.os, locked.selectors.os) || !same(manifest.cpu, locked.selectors.cpu) ||
        !same(manifest.libc, locked.selectors.libc)) {
      throw new TypeError(`Supply chain installed Canvas identity or platform contradicts lock: ${identity}`);
    }
    let license;
    try { license = normalizeLicense(manifest); }
    catch {
      throw new TypeError(`Supply chain installed Canvas own license is unreadable: ${identity}`);
    }
    if (license.length === 0) {
      throw new TypeError(`Supply chain installed Canvas own license is empty: ${identity}`);
    }
    installed.set(identity, { manifest, packageRoot });
  }
  return installed;
}

export async function reviewedLicenseOverrides(repositoryRoot, metadata) {
  const manifest = await readJson(join(
    repositoryRoot,
    "resources/third-party/release/npm-license-overrides.json",
  ));
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.overrides)) {
    throw new TypeError("Supply chain license override manifest is invalid");
  }
  const overrides = new Map();
  for (const override of manifest.overrides) {
    const identity = `${override.package}@${override.version}`;
    const installed = metadata.get(identity);
    if (
      installed === undefined ||
      typeof override.license !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9.-]*$/u.test(override.license) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(override.licenseFile) ||
      !/^[a-f0-9]{64}$/u.test(override.licenseSha256) ||
      overrides.has(identity)
    ) {
      throw new TypeError(`Supply chain license override is invalid: ${identity}`);
    }
    if (override.declaredLicense !== undefined) {
      if (typeof override.declaredLicense !== "string" || override.declaredLicense.length === 0 ||
          installed.manifest.license !== override.declaredLicense ||
          installed.manifest.licenses !== undefined) {
        throw new TypeError(`Supply chain license correction declaration contradicts installed metadata: ${identity}`);
      }
    } else if (installed.manifest.license !== undefined || installed.manifest.licenses !== undefined) {
      throw new TypeError(`Supply chain license override is unnecessary: ${identity}`);
    }
    assertSpdxExpression(override.license);
    const licenseBytes = await readFile(join(installed.packageRoot, override.licenseFile));
    if (sha256(licenseBytes) !== override.licenseSha256) {
      throw new TypeError(`Supply chain license override digest is invalid: ${identity}`);
    }
    overrides.set(identity, override.license);
  }
  return overrides;
}

function importerDependencies(lockfile, importerPath) {
  const importer = lockfile.importers?.[importerPath];
  if (importer === undefined) {
    throw new TypeError(`Supply chain lockfile importer is missing: ${importerPath}`);
  }
  return importer.dependencies ?? {};
}

function releasePackageClosure(lockfile, workspace) {
  const external = new Map();
  const visitedImporters = new Set();
  const importerQueue = ["apps/desktop", "packages/agent-runtime"];
  const packageQueue = [];

  while (importerQueue.length > 0) {
    const importerPath = importerQueue.shift();
    if (visitedImporters.has(importerPath)) continue;
    visitedImporters.add(importerPath);
    for (const [name, record] of Object.entries(importerDependencies(lockfile, importerPath))) {
      if (record.version.startsWith("link:")) {
        const linked = relative(
          ".",
          resolve(importerPath, record.version.slice("link:".length)),
        ).split(sep).join("/");
        if (!workspace.has(linked)) {
          throw new TypeError(`Supply chain workspace link is unknown: ${name} -> ${linked}`);
        }
        importerQueue.push(linked);
      } else {
        packageQueue.push([name, record.version]);
      }
    }
  }

  while (packageQueue.length > 0) {
    const [name, reference] = packageQueue.shift();
    const version = versionFromReference(reference);
    const identity = `${name}@${version}`;
    if (external.has(identity)) continue;
    const packageRecord = lockfile.packages?.[identity];
    if (packageRecord === undefined) {
      throw new TypeError(`Supply chain lockfile package is missing: ${identity}`);
    }
    const integrity = packageRecord.resolution?.integrity;
    integrityHash(integrity);
    external.set(identity, { integrity, name, reference, version });
    const exactSnapshot = `${name}@${reference}`;
    const snapshot = lockfile.snapshots?.[exactSnapshot] ?? lockfile.snapshots?.[identity];
    if (snapshot === undefined) {
      throw new TypeError(`Supply chain lockfile snapshot is missing: ${exactSnapshot}`);
    }
    for (const dependencies of [snapshot.dependencies, snapshot.optionalDependencies]) {
      for (const [childName, childReference] of Object.entries(dependencies ?? {})) {
        packageQueue.push([childName, childReference]);
      }
    }
  }
  return {
    external,
    workspacePaths: new Set([".", ...visitedImporters]),
  };
}

function workspaceComponents(workspace, workspacePaths) {
  return [...workspacePaths].map((path) => {
    const manifest = workspace.get(path);
    if (manifest === undefined) {
      throw new TypeError(`Supply chain workspace closure is unknown: ${path}`);
    }
    return {
      bom_ref: npmPurl(manifest.name, manifest.version),
      hashes: [],
      integrity: null,
      kind: "workspace",
      license: manifest.license,
      name: manifest.name,
      reviewed: true,
      source: null,
      version: manifest.version,
      workspace_path: path,
    };
  });
}

async function reviewedDshNativePackages(root, lockfile, metadata) {
  const document = await readJson(join(root, "resources/third-party/release/dsh-optional-metadata.json"));
  const expected = new Map();
  for (const [parent, license] of [
    ["koffi@3.1.1", "MIT"],
    ["sherpa-onnx-node@1.13.8", "Apache-2.0"],
    ["node-addon-require-builtin@0.1.10", "MIT"],
  ]) {
    const children = lockfile.snapshots[parent]?.optionalDependencies;
    if (!children) throw new TypeError(`Missing reviewed native dependencies for ${parent}`);
    for (const [name, version] of Object.entries(children)) {
      expected.set(`${name}@${version}`, { parent, license });
    }
  }
  if (document.schemaVersion !== 1 || !Array.isArray(document.packages)) {
    throw new TypeError("Invalid DSH native metadata");
  }
  const reviewed = new Map();
  for (const entry of document.packages) {
    const identity = `${entry.name}@${entry.version}`;
    const pin = expected.get(identity);
    if (!pin || pin.parent !== entry.parent || pin.license !== entry.license ||
        !/^[a-f0-9]{64}$/u.test(entry.manifestSha256) || !entry.integrity ||
        lockfile.packages[identity]?.resolution.integrity !== entry.integrity) {
      throw new TypeError(`Unreviewed DSH native metadata for ${identity}`);
    }
    const installed = metadata.get(identity);
    if (installed && (normalizeLicense(installed.manifest) !== pin.license ||
        sha256(await readFile(join(installed.packageRoot, "package.json"))) !== entry.manifestSha256)) {
      throw new TypeError(`Installed DSH native manifest differs for ${identity}`);
    }
    expected.delete(identity);
    reviewed.set(identity, {
      license: pin.license,
      metadataOrigin: "reviewed-source-manifest",
      source: npmSource(entry.name, entry.version),
    });
  }
  if (expected.size) throw new TypeError(`Missing DSH native metadata for ${[...expected.keys()].join(", ")}`);
  return reviewed;
}

async function dshNotices(components, metadata) {
  const licenses = new Set();
  for (const { name, version } of components) {
    if (!name.startsWith("@deepseek-ai/")) continue;
    const { packageRoot } = metadata.get(`${name}@${version}`);
    const license = await readFile(join(packageRoot, "LICENSE"), "utf8");
    licenses.add(license.replaceAll("\r\n", "\n").trim());
  }
  return "\n" + ["## DeepSeek Harness and Cordis licenses", ...[...licenses].sort()].join("\n\n") + "\n";
}

function npmComponent(record, metadata, licenseOverrides, reviewedOptional = new Map()) {
  const identity = `${record.name}@${record.version}`;
  const installed = metadata.get(identity);
  const reviewedSource = installed === undefined
    ? requireReviewedCanvasFallback(reviewedOptional, identity)
    : reviewedOptional.get(identity);
  let license;
  if (reviewedSource !== undefined) {
    license = reviewedSource.license;
  } else {
    try {
      license = licenseOverrides.get(identity) ?? normalizeLicense(installed.manifest);
    } catch {
      license = licenseOverrides.get(identity);
      if (license === undefined) {
        throw new TypeError(`Supply chain package license is missing: ${identity}`);
      }
    }
  }
  return {
    bom_ref: npmPurl(record.name, record.version),
    hashes: [integrityHash(record.integrity)],
    integrity: record.integrity,
    kind: "npm",
    license,
    name: record.name,
    ...(reviewedSource === undefined ? {} : { metadata_origin: reviewedSource.metadataOrigin }),
    reviewed: true,
    source: reviewedSource?.source ?? npmSource(record.name, record.version),
    version: record.version,
  };
}

async function electronComponent(lockfile, metadata, licenseOverrides) {
  const record = lockfile.importers?.["."]?.devDependencies?.electron;
  if (record === undefined) throw new TypeError("Supply chain Electron pin is missing");
  const version = versionFromReference(record.version);
  const locked = lockfile.packages?.[`electron@${version}`];
  if (locked?.resolution?.integrity === undefined) {
    throw new TypeError("Supply chain Electron integrity is missing");
  }
  return npmComponent({
    integrity: locked.resolution.integrity,
    name: "electron",
    version,
  }, metadata, licenseOverrides);
}

async function ffmpegComponents(repositoryRoot) {
  const runtimePath = join(repositoryRoot, "resources/runtime/ffmpeg/manifest.json");
  const runtimeBytes = await readFile(runtimePath);
  const runtime = JSON.parse(runtimeBytes);
  const sources = await readJson(join(
    repositoryRoot,
    "resources/third-party/ffmpeg/source-manifest.json",
  ));
  const components = [{
    bom_ref: `pkg:generic/ffmpeg@${runtime.ffmpegVersion}`,
    hashes: [{ algorithm: "SHA-256", value: sha256(runtimeBytes) }],
    integrity: null,
    kind: "ffmpeg-runtime",
    license: "GPL-3.0-or-later",
    name: "FFmpeg",
    reviewed: true,
    source: runtime.targets["darwin-x64"].source.url,
    version: runtime.ffmpegVersion,
  }];
  for (const component of sources.components) {
    components.push({
      bom_ref: `pkg:generic/ffmpeg-component/${encodeURIComponent(component.id)}@${encodeURIComponent(component.version)}`,
      hashes: [{ algorithm: "SHA-256", value: component.sourceSha256 }],
      integrity: null,
      kind: "ffmpeg-source",
      license: component.license,
      name: component.name,
      reviewed: true,
      source: component.sourceUrl,
      version: component.version,
    });
  }
  return components;
}

async function nativeFsGuardComponent(repositoryRoot) {
  const policy = await readJson(join(
    repositoryRoot,
    "resources/native/onepix-fs-guard/policy.json",
  ));
  if (
    policy.binary_version !== "0.1.0" ||
    policy.protocol_version !== "2.0" ||
    !/^[a-f0-9]{64}$/u.test(policy.reviewed_source_sha256)
  ) {
    throw new TypeError("Supply chain native filesystem guard policy is invalid");
  }
  return {
    bom_ref: `pkg:generic/onepix-fs-guard@${policy.binary_version}`,
    hashes: [{ algorithm: "SHA-256", value: policy.reviewed_source_sha256 }],
    integrity: null,
    kind: "native-fs-guard",
    license: "Apache-2.0",
    name: "onepix-fs-guard",
    reviewed: true,
    source: null,
    version: policy.binary_version,
  };
}

async function fontComponents(repositoryRoot) {
  const manifest = await readJson(join(repositoryRoot, "resources/fonts/LICENSE.json"));
  const components = [];
  for (const font of manifest.fonts) {
    const bytes = await readFile(join(repositoryRoot, "resources/fonts", font.file));
    if (sha256(bytes) !== font.sha256) {
      throw new TypeError(`Supply chain font digest is invalid: ${font.file}`);
    }
    const source = font.source.startsWith("https:")
      ? font.source
      : npmSource(font.package, font.version);
    components.push({
      bom_ref: `file:font/${font.file}@${font.sha256}`,
      hashes: [{ algorithm: "SHA-256", value: font.sha256 }],
      integrity: null,
      kind: "font",
      license: font.license,
      name: font.file,
      reviewed: true,
      source,
      version: font.version,
    });
  }
  return components;
}

async function templateComponents(repositoryRoot) {
  const manifest = await readJson(join(
    repositoryRoot,
    "resources/template-sources/images/LICENSE.json",
  ));
  const components = [];
  for (const asset of manifest.assets) {
    const bytes = await readFile(join(
      repositoryRoot,
      "resources/template-sources/images",
      asset.file,
    ));
    if (sha256(bytes) !== asset.sha256) {
      throw new TypeError(`Supply chain template asset digest is invalid: ${asset.file}`);
    }
    components.push({
      bom_ref: `file:template/${asset.file}@${asset.sha256}`,
      hashes: [{ algorithm: "SHA-256", value: asset.sha256 }],
      integrity: null,
      kind: "template",
      license: "LicenseRef-OnePix-Project-Owned",
      name: asset.file,
      reviewed: true,
      source: null,
      version: "1",
    });
  }
  return components;
}

async function assertWsEvidence(repositoryRoot, components) {
  const source = await readJson(join(repositoryRoot, "resources/third-party/ws/SOURCE.json"));
  const component = components.find(({ bom_ref }) =>
    bom_ref === npmPurl(source.package, source.version)
  );
  if (
    component === undefined ||
    component.integrity !== source.integrity ||
    component.license !== source.license ||
    component.source !== source.source
  ) {
    throw new TypeError("Supply chain ws reviewed source evidence is inconsistent");
  }
}

function cycloneDxComponent(component) {
  const result = {
    "bom-ref": component.bom_ref,
    hashes: component.hashes.map((hash) => ({
      alg: hash.algorithm,
      content: hash.value,
    })),
    licenses: [{ expression: component.license }],
    name: component.name,
    properties: [
      { name: "onepix:kind", value: component.kind },
      ...(component.bundled_in === undefined ? [] : [{
        name: "onepix:bundled-in", value: component.bundled_in,
      }]),
      ...(component.metadata_origin === undefined ? [] : [{
        name: "onepix:metadata-origin", value: component.metadata_origin,
      }]),
    ],
    type: component.kind === "workspace" && component.name === "onepix"
      ? "application"
      : component.kind === "font" || component.kind === "template"
        ? "file"
        : "library",
    version: component.version,
  };
  if (component.bom_ref.startsWith("pkg:")) result.purl = component.bom_ref;
  if (component.source !== null) {
    result.externalReferences = [{ type: "distribution", url: component.source }];
  }
  return result;
}

function notices(components) {
  const lines = [
    "# Third-Party Notices",
    "",
    "Generated deterministically from the frozen pnpm lockfile, reviewed vendored package notices, and onePix resource manifests.",
    "",
  ];
  for (const component of components.filter(({ kind }) => kind !== "workspace")) {
    lines.push(`## ${component.name} ${component.version}`);
    lines.push("");
    lines.push(`- License: ${component.license}`);
    lines.push(`- Identity: ${component.bom_ref}`);
    if (component.bundled_in !== undefined) lines.push(`- Bundled in: ${component.bundled_in}`);
    if (component.metadata_origin === "reviewed-source-manifest") {
      lines.push("- Metadata: Reviewed own manifest from lock-SRI-verified tarball");
    }
    if (component.source !== null) lines.push(`- Source: ${component.source}`);
    for (const hash of component.hashes) {
      lines.push(`- ${hash.algorithm}: ${hash.value}`);
    }
    lines.push("");
  }
  lines.push("FFmpeg is distributed as an independent executable resource. See `third-party/ffmpeg/NOTICE.md`, `GPL-3.0.txt`, and `SOURCE.md` in the application resources for its complete source offer and build provenance.");
  lines.push("");
  return lines.join("\n");
}

export async function generateSupplyChainArtifacts(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const [lockBytes, workspace, canvasDocument] = await Promise.all([
    readFile(join(root, "pnpm-lock.yaml"), "utf8"),
    workspaceManifests(root),
    readJson(join(root, "resources/third-party/release/npm-optional-package-metadata.json")),
  ]);
  const lockfile = parseYaml(lockBytes);
  const metadata = await installedPackageMetadata(root);
  const strictCanvas = await readInstalledCanvasOptionalMetadata(root, lockfile);
  for (const identity of lockedCanvasOptionalMembers(lockfile).keys()) {
    const selfKeyed = metadata.get(identity);
    const located = strictCanvas.get(identity);
    if ((selfKeyed !== undefined && located === undefined) ||
        (selfKeyed !== undefined && located !== undefined &&
          (selfKeyed.packageRoot !== located.packageRoot ||
            JSON.stringify(selfKeyed.manifest) !== JSON.stringify(located.manifest)))) {
      throw new TypeError(`Supply chain installed Canvas metadata conflicts with locked location: ${identity}`);
    }
    if (located !== undefined) metadata.set(identity, located);
  }
  const licenseOverrides = await reviewedLicenseOverrides(root, metadata);
  const { external, workspacePaths } = releasePackageClosure(lockfile, workspace);
  const reviewedCanvas = resolveReviewedCanvasOptionalMetadata({
    lockfile,
    installedMetadata: metadata,
    document: canvasDocument,
    normalizeInstalledLicense: (manifest, identity) => {
      try { return normalizeLicense(manifest); }
      catch {
        const override = licenseOverrides.get(identity);
        if (override === undefined) throw new TypeError(`Supply chain package license is missing: ${identity}`);
        return override;
      }
    },
  });
  const reviewedOptional = new Map([...reviewedCanvas, ...await reviewedDshNativePackages(root, lockfile, metadata)]);
  const components = [
    ...workspaceComponents(workspace, workspacePaths),
    ...[...external.values()].map((record) =>
      npmComponent(record, metadata, licenseOverrides, reviewedOptional)
    ),
    await electronComponent(lockfile, metadata, licenseOverrides),
    ...await cargoComponents(root),
    await nativeFsGuardComponent(root),
    ...await ffmpegComponents(root),
    ...await fontComponents(root),
    ...await templateComponents(root),
  ];
  const normalized = assertSupplyChainComponents(components);
  await assertWsEvidence(root, normalized);
  const sbom = {
    bomFormat: "CycloneDX",
    components: normalized.map(cycloneDxComponent),
    metadata: {
      component: {
        "bom-ref": npmPurl("onepix", workspace.get(".").version),
        name: "onepix",
        type: "application",
        version: workspace.get(".").version,
      },
      tools: {
        components: [{
          "bom-ref": "pkg:generic/onepix-supply-chain@1",
          name: "onePix supply-chain generator",
          type: "application",
          version: "1",
        }],
      },
    },
    specVersion: "1.6",
    version: 1,
  };
  return Object.freeze({
    components: normalized,
    notices_bytes: notices(normalized) + await dshNotices(normalized, metadata),
    sbom,
    sbom_bytes: `${canonicalJson(sbom)}\n`,
  });
}

async function writeTextAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(
    dirname(path),
    `.onepix-supply-chain-${basename(path)}-${process.pid}-${randomUUID()}.tmp`,
  );
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 });
  try {
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function runSupplyChain(input) {
  const root = resolve(input.repositoryRoot);
  const generated = await generateSupplyChainArtifacts(root);
  const paths = {
    notices: join(root, outputRelativePaths.notices),
    sbom: join(root, outputRelativePaths.sbom),
  };
  if (input.mode === "update") {
    if (input.acceptReviewedOutput !== true) {
      throw new TypeError("Supply chain update requires --accept-reviewed-output");
    }
    await writeTextAtomic(paths.sbom, generated.sbom_bytes);
    await writeTextAtomic(paths.notices, generated.notices_bytes);
    return generated;
  }
  if (input.mode !== "check") throw new TypeError("Supply chain mode is invalid");
  const [sbom, noticesBytes] = await Promise.all([
    readFile(paths.sbom, "utf8"),
    readFile(paths.notices, "utf8"),
  ]);
  if (sbom !== generated.sbom_bytes || noticesBytes !== generated.notices_bytes) {
    throw new TypeError("Supply chain reviewed artifacts are stale; run supply-chain:update");
  }
  return generated;
}

function parseCliArgs(args) {
  const values = args.filter((argument) => argument !== "--");
  const mode = values.shift();
  const acceptReviewedOutput = values.includes("--accept-reviewed-output");
  if (
    (mode !== "--check" && mode !== "--update") ||
    values.some((argument) => argument !== "--accept-reviewed-output") ||
    (mode === "--check" && acceptReviewedOutput)
  ) {
    throw new TypeError(
      "Usage: supply-chain.mjs --check | --update --accept-reviewed-output",
    );
  }
  return { acceptReviewedOutput, mode: mode.slice(2) };
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const parsed = parseCliArgs(process.argv.slice(2));
  runSupplyChain({
    ...parsed,
    repositoryRoot: process.cwd(),
  }).then((result) => {
    process.stdout.write(
      `SUPPLY_CHAIN_${parsed.mode.toUpperCase()}_PASS components=${result.components.length}\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
