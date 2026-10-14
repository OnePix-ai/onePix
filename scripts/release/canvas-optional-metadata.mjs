import { createHash } from "node:crypto";

const parent = "@napi-rs/canvas@1.0.9";
const version = "1.0.9";
const darwinX64 = "@napi-rs/canvas-darwin-x64@1.0.9";
const memberCount = 11;
const capturedCount = 11;
// Digest of the eleven root-authenticated identity/SRI/source/manifest facts.
const reviewedFactsSha256 = "08516d38563e173dccb48fb7cf4366e93a89629a11054a81e7c034b5b59d3c83";
const verification = Object.freeze({
  status: "root-verified-own-manifests",
  method: "FULL_ACTUAL_TARBALL_SHA512_AND_INDEPENDENT_RAW_OWN_MANIFEST",
  tenPackageVerifiedAt: "2026-10-08T23:55:15.952090+00:00",
  darwinX64VerifiedAt: "2026-10-09T00:51:20.002602+00:00",
  tenPackageCaptureSealSha256: "d81bcdfebd5302c34bb74b9834e0bec095a20a8445788592ef882294e07c53d2",
  tenPackageIndependentAuthSha256: "a0b4b9e71a576d0b5b99a9b50a9606cdc3a63684af2a9f5a5613b1996d0ebf36",
  darwinX64SupplementAuthSha256: "95b36cfb93d3dcd121f278163353df3ca2697d830f47838f556f23bc5341efc2",
  scope: "eleven exact Canvas optional package own manifests; no install, native binary composition or runtime-platform claim",
});

function invalid(message) {
  throw new TypeError(`Supply chain reviewed Canvas metadata ${message}`);
}

function sameKeys(value, names) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...names].sort().join("\0");
}

function sameSelectors(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function selectors(record, identity) {
  if (!Array.isArray(record?.os) || record.os.length !== 1 || typeof record.os[0] !== "string" ||
      !Array.isArray(record?.cpu) || record.cpu.length !== 1 || typeof record.cpu[0] !== "string" ||
      (record.libc !== undefined && record.libc !== null &&
        (!Array.isArray(record.libc) || record.libc.length !== 1 || typeof record.libc[0] !== "string"))) {
    invalid(`platform selectors are invalid: ${identity}`);
  }
  return { os: record.os, cpu: record.cpu, libc: record.libc ?? null };
}

function sourceUrl(name, packageVersion) {
  const leaf = name.split("/")[1];
  return `https://registry.npmjs.org/${name}/-/${leaf}-${packageVersion}.tgz`;
}

export function lockedCanvasOptionalMembers(lockfile) {
  const parentSnapshot = lockfile?.snapshots?.[parent];
  const children = parentSnapshot?.optionalDependencies;
  if (children === null || typeof children !== "object" || Array.isArray(children) ||
      Object.keys(children).length !== memberCount) invalid("parent optional dependency set is invalid");
  const members = new Map();
  for (const [name, packageVersion] of Object.entries(children)) {
    if (!/^@napi-rs\/canvas-[a-z0-9-]+$/u.test(name) || packageVersion !== version) {
      invalid(`parent optional dependency is outside the reviewed release: ${name}`);
    }
    const identity = `${name}@${packageVersion}`;
    const locked = lockfile?.packages?.[identity];
    const snapshot = lockfile?.snapshots?.[identity];
    const integrity = locked?.resolution?.integrity;
    if (snapshot?.optional !== true || typeof integrity !== "string" ||
        !/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(integrity) ||
        Buffer.from(integrity.slice(7), "base64").length !== 64) {
      invalid(`lock optional membership or SHA-512 SRI is invalid: ${identity}`);
    }
    members.set(identity, { name, version: packageVersion, integrity,
      url: sourceUrl(name, packageVersion), selectors: selectors(locked, identity) });
  }
  if (!members.has(darwinX64)) invalid("Darwin x64 lock member is missing");
  return members;
}

function validatedSnapshot(record, locked) {
  const identity = `${locked.name}@${locked.version}`;
  if (!sameKeys(record, ["name", "version", "integrity", "url", "tarballSha256",
    "os", "cpu", "libc", "ownManifestSha256", "ownManifestText", "license", "reviewStatus"]) ||
      record.name !== locked.name || record.version !== locked.version ||
      record.integrity !== locked.integrity || record.url !== locked.url ||
      record.reviewStatus !== "root-verified-own-manifest" ||
      !/^[a-f0-9]{64}$/u.test(record.tarballSha256) ||
      !/^[a-f0-9]{64}$/u.test(record.ownManifestSha256) ||
      !sameSelectors(record.os, locked.selectors.os) ||
      !sameSelectors(record.cpu, locked.selectors.cpu) ||
      !sameSelectors(record.libc, locked.selectors.libc) ||
      typeof record.ownManifestText !== "string") {
    invalid(`record identity, SRI, URL, selectors, or review status contradicts lock: ${identity}`);
  }
  const raw = Buffer.from(record.ownManifestText, "utf8");
  if (raw.length === 0 || raw.length > 64 * 1024 ||
      createHash("sha256").update(raw).digest("hex") !== record.ownManifestSha256) {
    invalid(`raw own manifest digest is invalid: ${identity}`);
  }
  let own;
  try { own = JSON.parse(record.ownManifestText); }
  catch { invalid(`raw own manifest JSON is invalid: ${identity}`); }
  if (own?.name !== locked.name || own?.version !== locked.version ||
      !sameSelectors(own.os, locked.selectors.os) ||
      !sameSelectors(own.cpu, locked.selectors.cpu) ||
      !sameSelectors(own.libc, locked.selectors.libc) ||
      typeof own.license !== "string" || own.license.trim().length === 0 ||
      own.license.trim() !== record.license) {
    invalid(`own manifest identity, platform, or license contradicts record: ${identity}`);
  }
  return { license: record.license, source: locked.url,
    metadataOrigin: "reviewed-source-manifest" };
}

/** Resolve the exact reviewed foreign Canvas metadata without fabricating an installation. */
export function resolveReviewedCanvasOptionalMetadata({ lockfile, installedMetadata, document,
  normalizeInstalledLicense }) {
  if (!sameKeys(document, ["schemaVersion", "parent", "verification", "packages"]) ||
      document.schemaVersion !== 1 || document.parent !== parent ||
      !sameKeys(document.verification, Object.keys(verification)) ||
      Object.entries(verification).some(([key, value]) => document.verification[key] !== value) ||
      !Array.isArray(document.packages) || document.packages.length !== capturedCount ||
      !(installedMetadata instanceof Map) || typeof normalizeInstalledLicense !== "function") {
    invalid("source document, verifier provenance, or inputs are invalid");
  }
  const members = lockedCanvasOptionalMembers(lockfile);
  const snapshots = new Map();
  for (const record of document.packages) {
    const identity = `${record?.name}@${record?.version}`;
    if (!members.has(identity) || snapshots.has(identity)) {
      invalid(`missing, extra, or duplicate reviewed record: ${identity}`);
    }
    snapshots.set(identity, validatedSnapshot(record, members.get(identity)));
  }
  const factFields = ["name", "version", "integrity", "url", "tarballSha256", "os", "cpu",
    "libc", "ownManifestSha256", "license", "reviewStatus"];
  const facts = [...document.packages].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map((record) => factFields.map((field) => record[field]));
  if (createHash("sha256").update(JSON.stringify(facts)).digest("hex") !== reviewedFactsSha256) {
    invalid("reviewed facts contradict independently authenticated source receipts");
  }
  const fallback = new Map();
  for (const [identity, locked] of members) {
    const installed = installedMetadata.get(identity);
    const snapshot = snapshots.get(identity);
    if (snapshot === undefined) invalid(`complete 11-member reviewed coverage is missing: ${identity}`);
    if (installed !== undefined) {
      if (installed.manifest?.name !== locked.name || installed.manifest?.version !== locked.version ||
          !sameSelectors(installed.manifest.os, locked.selectors.os) ||
          !sameSelectors(installed.manifest.cpu, locked.selectors.cpu) ||
          !sameSelectors(installed.manifest.libc, locked.selectors.libc)) {
        invalid(`installed manifest identity or platform contradicts lock: ${identity}`);
      }
      const installedLicense = normalizeInstalledLicense(installed.manifest, identity);
      if (typeof installedLicense !== "string" || installedLicense.trim().length === 0 ||
          (snapshot !== undefined && installedLicense.trim() !== snapshot.license)) {
        invalid(`installed manifest license contradicts reviewed source: ${identity}`);
      }
    } else {
      fallback.set(identity, snapshot);
    }
  }
  return fallback;
}

export function requireReviewedCanvasFallback(fallback, identity) {
  const reviewed = fallback.get(identity);
  if (reviewed === undefined) {
    invalid(`no reviewed fallback for absent package: ${identity}`);
  }
  return reviewed;
}
