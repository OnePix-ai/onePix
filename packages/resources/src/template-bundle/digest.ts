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

function sortByUtf8(values: string[]): string[] {
  for (let index = 1; index < values.length; index += 1) {
    const value = values[index]!;
    let insertionIndex = index;
    while (insertionIndex > 0 && compareUtf8(values[insertionIndex - 1]!, value) > 0) {
      values[insertionIndex] = values[insertionIndex - 1]!;
      insertionIndex -= 1;
    }
    values[insertionIndex] = value;
  }
  return values;
}

function filePath(file: unknown): string {
  if (file === null || typeof file !== "object" || Array.isArray(file)) {
    throw new TypeError("File records must be objects");
  }
  const path = (file as Record<string, unknown>).path;
  if (typeof path !== "string") {
    throw new TypeError("File records must have paths");
  }
  return path;
}

function sortedFiles(files: readonly unknown[]): unknown[] {
  const sorted: unknown[] = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const path = filePath(file);
    let insertionIndex = sorted.length;
    while (insertionIndex > 0 && compareUtf8Path(filePath(sorted[insertionIndex - 1]), path) > 0) {
      sorted[insertionIndex] = sorted[insertionIndex - 1];
      insertionIndex -= 1;
    }
    sorted[insertionIndex] = file;
  }
  return sorted;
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
        let result = "[";
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) {
            result += ",";
          }
          result += canonicalJson(value[index]);
        }
        return `${result}]`;
      }
      {
        const keys = sortByUtf8(Object.keys(value));
        let result = "{";
        for (let index = 0; index < keys.length; index += 1) {
          const key = keys[index]!;
          if (index > 0) {
            result += ",";
          }
          result += `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`;
        }
        return `${result}}`;
      }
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
    copy.files = sortedFiles(files);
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
  const files = sortedFiles(input.files);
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
