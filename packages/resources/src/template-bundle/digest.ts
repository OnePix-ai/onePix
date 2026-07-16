import { assertTemplateData } from "./parameters.js";
import { compareUtf8Path } from "../resource-policy/path.js";

const utf8 = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

function concatBytes(chunks: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(
    chunks.reduce((size, chunk) => size + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function compareUtf8(left: string, right: string): number {
  return compareUtf8Path(left, right);
}

export function canonicalJson(value: unknown): string {
  assertTemplateData(value);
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
        return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
      }
      return `{${Object.keys(value)
        .sort(compareUtf8)
        .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
        .join(",")}}`;
    default:
      throw new TypeError("Canonical JSON does not support this value");
  }
}

function withoutDigest(manifest: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(manifest)) {
    if (key === "digest") {
      continue;
    }
    copy[key] = manifest[key];
  }
  const files = copy.files;
  if (Array.isArray(files)) {
    copy.files = [...files].sort((left, right) => {
      if (left === null || typeof left !== "object" || right === null || typeof right !== "object") {
        throw new TypeError("File records must be objects");
      }
      const leftPath = (left as Record<string, unknown>).path;
      const rightPath = (right as Record<string, unknown>).path;
      if (typeof leftPath !== "string" || typeof rightPath !== "string") {
        throw new TypeError("File records must have paths");
      }
      return compareUtf8Path(leftPath, rightPath);
    });
  }
  return copy;
}

export async function computeTemplateBundleDigest(manifest: unknown): Promise<string> {
  assertTemplateData(manifest);
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new TypeError("Template bundle digest requires an object manifest");
  }
  const input = manifest as Record<string, unknown>;
  if (!Array.isArray(input.files)) {
    throw new TypeError("Template bundle digest requires file records");
  }
  const files = [...input.files].sort((left, right) => {
    if (left === null || typeof left !== "object" || right === null || typeof right !== "object") {
      throw new TypeError("File records must be objects");
    }
    const leftPath = (left as Record<string, unknown>).path;
    const rightPath = (right as Record<string, unknown>).path;
    if (typeof leftPath !== "string" || typeof rightPath !== "string") {
      throw new TypeError("File records must have paths");
    }
    return compareUtf8Path(leftPath, rightPath);
  });
  const chunks = [
    utf8("onepix-template-bundle-v1"),
    Uint8Array.of(0),
    utf8(canonicalJson(withoutDigest(input))),
  ];
  for (const file of files) {
    const record = file as Record<string, unknown>;
    if (typeof record.path !== "string" || typeof record.sha256 !== "string") {
      throw new TypeError("File records require path and sha256");
    }
    chunks.push(Uint8Array.of(0), utf8(record.path), Uint8Array.of(0), utf8(record.sha256.toLowerCase()));
  }
  const bytes = concatBytes(chunks);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}
