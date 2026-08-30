import {
  compiledSkillBundleV2Schema,
  skillBundleSourceV2Schema,
  type CompiledSkillBundleV2,
  type SkillBundleFileV2,
  type SkillBundleManifestV2,
} from "./bundle.js";
import { parseSkillMarkdownV1 } from "./frontmatter.js";

export interface SkillBundleDigestPort {
  digest(bytes: Uint8Array): Promise<string>;
}

declare const verifiedCompiledSkillBundleBrand: unique symbol;

export type VerifiedCompiledSkillBundleV2 = CompiledSkillBundleV2 & {
  readonly [verifiedCompiledSkillBundleBrand]: true;
};

const verifiedRuntimeBundles = new WeakSet<object>();

type CompiledFile = SkillBundleFileV2 & {
  readonly digest: string;
  readonly size_bytes: number;
};

function decodeBundleFile(file: SkillBundleFileV2): Uint8Array {
  if (file.encoding === "utf8") return new TextEncoder().encode(file.content);
  const decoded = globalThis.atob(file.content);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function compareUtf8(left: string, right: string): number {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  const length = Math.min(leftBytes.byteLength, rightBytes.byteLength);
  for (let index = 0; index < length; index += 1) {
    const difference = leftBytes[index]! - rightBytes[index]!;
    if (difference !== 0) return difference;
  }
  return leftBytes.byteLength - rightBytes.byteLength;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Canonical JSON only supports finite numbers");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value !== "object") throw new TypeError("Canonical JSON only supports JSON data");
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort(compareUtf8)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function framedBytes(parts: readonly Uint8Array[]): Uint8Array {
  const totalLength = parts.reduce((total, part) => total + 4 + part.byteLength, 0);
  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  let offset = 0;
  for (const part of parts) {
    view.setUint32(offset, part.byteLength, false);
    offset += 4;
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function canonicalSkillBundleBytes(
  manifest: SkillBundleManifestV2,
  files: readonly CompiledFile[],
): Uint8Array {
  const utf8 = new TextEncoder();
  const parts: Uint8Array[] = [utf8.encode("onepix-skill-bundle-v2"), utf8.encode(canonicalJson(manifest))];
  for (const file of files) {
    parts.push(
      utf8.encode(file.path),
      utf8.encode(file.media_type),
      utf8.encode(file.encoding),
      utf8.encode(file.digest),
      utf8.encode(String(file.size_bytes)),
      decodeBundleFile(file),
    );
  }
  return framedBytes(parts);
}

function validateSkillMarkdownIdentity(manifest: SkillBundleManifestV2, files: readonly CompiledFile[]): void {
  const skillMarkdown = files.find((file) => file.path === "SKILL.md");
  if (skillMarkdown === undefined) throw new Error("Skill bundle requires SKILL.md");
  if (skillMarkdown.encoding !== "utf8" || skillMarkdown.media_type !== "text/markdown") {
    throw new Error("SKILL.md must be UTF-8 text/markdown");
  }
  const markdown = new TextDecoder("utf-8", { fatal: true }).decode(decodeBundleFile(skillMarkdown));
  const parsed = parseSkillMarkdownV1(markdown);
  if (parsed.name !== manifest.id || parsed.description !== manifest.description) {
    throw new Error("SKILL.md identity does not match manifest");
  }
}

function validateBundleInventory(manifest: SkillBundleManifestV2, files: readonly CompiledFile[]): void {
  const allowedDirectories = new Set(["assets", "references", "scripts", "templates", "tests"]);
  for (const file of files) {
    if (file.path === "SKILL.md") continue;
    const separator = file.path.indexOf("/");
    const directory = separator === -1 ? undefined : file.path.slice(0, separator);
    if (directory === undefined || !allowedDirectories.has(directory)) {
      throw new Error("Bundle file is outside the declared inventory");
    }
    if (directory === "scripts" && !manifest.permissions.scripts) {
      throw new Error("Bundle contains undeclared script authority");
    }
  }
}

function markRuntimeVerified(bundle: CompiledSkillBundleV2): VerifiedCompiledSkillBundleV2 {
  verifiedRuntimeBundles.add(bundle);
  return bundle as VerifiedCompiledSkillBundleV2;
}

export function requireVerifiedCompiledSkillBundleV2(rawBundle: unknown): VerifiedCompiledSkillBundleV2 {
  if (typeof rawBundle !== "object" || rawBundle === null || !verifiedRuntimeBundles.has(rawBundle)) {
    throw new Error("Unverified compiled Skill bundle");
  }
  return rawBundle as VerifiedCompiledSkillBundleV2;
}

export async function verifyCompiledSkillBundleV2(
  rawBundle: unknown,
  digests: SkillBundleDigestPort,
): Promise<VerifiedCompiledSkillBundleV2> {
  const bundle = compiledSkillBundleV2Schema.parse(rawBundle);
  await Promise.all(bundle.files.map(async (file) => {
    const digest = await digests.digest(decodeBundleFile(file));
    if (digest !== file.digest) throw new Error("Compiled Skill bundle file digest mismatch");
  }));
  validateSkillMarkdownIdentity(bundle.manifest, bundle.files);
  validateBundleInventory(bundle.manifest, bundle.files);
  const bundleDigest = await digests.digest(canonicalSkillBundleBytes(bundle.manifest, bundle.files));
  if (bundleDigest !== bundle.bundle_digest) throw new Error("Compiled Skill bundle digest mismatch");
  return markRuntimeVerified(bundle);
}

export async function compileSkillBundleV2(
  rawSource: unknown,
  digests: SkillBundleDigestPort,
): Promise<VerifiedCompiledSkillBundleV2> {
  const source = skillBundleSourceV2Schema.parse(rawSource);
  const files = await Promise.all([...source.files]
    .sort((left, right) => compareUtf8(left.path, right.path))
    .map(async (file): Promise<CompiledFile> => {
      const bytes = decodeBundleFile(file);
      return Object.freeze({ ...file, digest: await digests.digest(bytes), size_bytes: bytes.byteLength });
    }));
  validateSkillMarkdownIdentity(source.manifest, files);
  validateBundleInventory(source.manifest, files);
  return markRuntimeVerified(compiledSkillBundleV2Schema.parse({
    bundle_digest: await digests.digest(canonicalSkillBundleBytes(source.manifest, files)),
    files,
    manifest: source.manifest,
    schema_version: 2,
  }));
}
