import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const parseSpdxExpression = require("spdx-expression-parse");
const spdxLicenseIds = new Set(require("spdx-license-ids"));

const shaPatterns = Object.freeze({
  "SHA-256": /^[a-f0-9]{64}$/u,
  "SHA-512": /^[a-f0-9]{128}$/u,
});
const binaryKinds = new Set(["ffmpeg-runtime", "font", "native-fs-guard", "template"]);
const forbiddenLicenses = new Set([
  "NOASSERTION",
  "NONE",
  "UNKNOWN",
  "UNLICENSED",
]);
const mutableSourcePattern =
  /(?:^|[/_.-])(?:head|latest|main|master|nightly)(?:$|[/_.-])|\/refs\/heads\//iu;

function invalid(message) {
  throw new TypeError(`Supply chain ${message}`);
}

function validateSpdxNode(node) {
  if (node === null || typeof node !== "object") invalid("SPDX license is invalid");
  if (typeof node.license === "string") {
    if (
      !spdxLicenseIds.has(node.license) &&
      !/^LicenseRef-[A-Za-z0-9.-]+$/u.test(node.license)
    ) {
      invalid(`SPDX license is unknown: ${node.license}`);
    }
    return;
  }
  if (node.left !== undefined && node.right !== undefined) {
    validateSpdxNode(node.left);
    validateSpdxNode(node.right);
    return;
  }
  invalid("SPDX license expression is malformed");
}

export function assertSpdxExpression(expression) {
  if (
    typeof expression !== "string" ||
    expression.length === 0 ||
    expression.length > 512 ||
    forbiddenLicenses.has(expression.toUpperCase())
  ) {
    invalid("SPDX license is missing or forbidden");
  }
  let parsed;
  try {
    parsed = parseSpdxExpression(expression);
  } catch {
    invalid(`SPDX license expression is invalid: ${expression}`);
  }
  validateSpdxNode(parsed);
  return expression;
}

export function assertImmutableSource(source) {
  if (source === null) return null;
  if (typeof source !== "string" || source.length === 0 || source.length > 2_048) {
    invalid("immutable source is invalid");
  }
  let url;
  try {
    url = new URL(source);
  } catch {
    invalid(`immutable source is not a URL: ${source}`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    mutableSourcePattern.test(url.pathname)
  ) {
    invalid(`immutable source is not pinned: ${source}`);
  }
  return source;
}

function assertHash(hash) {
  if (
    hash === null ||
    typeof hash !== "object" ||
    !Object.hasOwn(shaPatterns, hash.algorithm) ||
    !shaPatterns[hash.algorithm].test(hash.value)
  ) {
    invalid("component hash is invalid");
  }
}

function integrityHash(integrity) {
  if (typeof integrity !== "string") return undefined;
  const match = /^(sha256|sha512)-([A-Za-z0-9+/]+={0,2})$/u.exec(integrity);
  if (match === null) invalid("lockfile integrity is invalid");
  return {
    algorithm: match[1] === "sha256" ? "SHA-256" : "SHA-512",
    value: Buffer.from(match[2], "base64").toString("hex"),
  };
}

function compareIdentity(left, right) {
  return Buffer.compare(Buffer.from(left.bom_ref), Buffer.from(right.bom_ref));
}

export function assertSupplyChainComponents(components) {
  if (!Array.isArray(components) || components.length === 0) {
    invalid("component inventory is empty");
  }
  const identities = new Set();
  for (const component of components) {
    if (
      component === null ||
      typeof component !== "object" ||
      typeof component.bom_ref !== "string" ||
      component.bom_ref.length === 0 ||
      typeof component.name !== "string" ||
      component.name.length === 0 ||
      typeof component.version !== "string" ||
      component.version.length === 0 ||
      !Array.isArray(component.hashes)
    ) {
      invalid("component record is invalid");
    }
    if (identities.has(component.bom_ref)) {
      invalid(`duplicate component identity: ${component.bom_ref}`);
    }
    identities.add(component.bom_ref);
    assertSpdxExpression(component.license);
    assertImmutableSource(component.source);
    for (const hash of component.hashes) assertHash(hash);

    if (component.kind === "npm") {
      const expected = integrityHash(component.integrity);
      if (expected === undefined) {
        invalid(`lockfile integrity is missing: ${component.bom_ref}`);
      }
      if (!component.hashes.some((hash) =>
        hash.algorithm === expected.algorithm && hash.value === expected.value
      )) {
        invalid(`lockfile integrity contradicts hashes: ${component.bom_ref}`);
      }
    } else if (component.integrity !== null) {
      invalid(`non-npm component has lockfile integrity: ${component.bom_ref}`);
    }

    if (
      binaryKinds.has(component.kind) &&
      (
        component.reviewed !== true ||
        !component.hashes.some((hash) => hash.algorithm === "SHA-256")
      )
    ) {
      invalid(`reviewed binary evidence is missing: ${component.bom_ref}`);
    }
  }
  return Object.freeze([...components].sort(compareIdentity).map((component) =>
    Object.freeze({ ...component, hashes: Object.freeze([...component.hashes]) })
  ));
}
