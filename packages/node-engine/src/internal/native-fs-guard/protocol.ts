import {nativeFileIdentitySchema} from "@onepix/domain";
import { createHash } from "node:crypto";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { NATIVE_FS_GUARD_PROTOCOL_VERSION } from "./manifest.js";

export const NATIVE_FS_GUARD_MAX_ARTIFACTS = 16_384;
export const NATIVE_FS_GUARD_MAX_CHUNK_BYTES = 256 * 1_024;
export const NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES = 512 * 1_024 * 1_024;
export const NATIVE_FS_GUARD_MAX_RELATIVE_PATH_BYTES = 4_096;
export const NATIVE_FS_GUARD_MAX_CHUNKS = NATIVE_FS_GUARD_MAX_ARTIFACTS + Math.floor(
  (NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES - NATIVE_FS_GUARD_MAX_ARTIFACTS) /
    NATIVE_FS_GUARD_MAX_CHUNK_BYTES,
);
export const NATIVE_FS_GUARD_MAX_CHUNK_BASE64_BYTES =
  Math.floor((NATIVE_FS_GUARD_MAX_CHUNK_BYTES + 2) / 3) * 4;
export const NATIVE_FS_GUARD_MAX_CHUNK_FRAME_OVERHEAD_BYTES = 256;
export const NATIVE_FS_GUARD_MAX_MANIFEST_LINE_BYTES =
  NATIVE_FS_GUARD_MAX_ARTIFACTS * (NATIVE_FS_GUARD_MAX_RELATIVE_PATH_BYTES + 180) + 129;
export const NATIVE_FS_GUARD_MAX_FIXED_INPUT_BYTES = 16 * 1_024;
export const NATIVE_FS_GUARD_MAX_AGGREGATE_BASE64_BYTES = Math.floor(
  (NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES + 2 * NATIVE_FS_GUARD_MAX_CHUNKS) / 3,
) * 4;
export const NATIVE_FS_GUARD_MAX_WIRE_BYTES =
  NATIVE_FS_GUARD_MAX_AGGREGATE_BASE64_BYTES +
  NATIVE_FS_GUARD_MAX_CHUNKS * NATIVE_FS_GUARD_MAX_CHUNK_FRAME_OVERHEAD_BYTES +
  NATIVE_FS_GUARD_MAX_MANIFEST_LINE_BYTES +
  NATIVE_FS_GUARD_MAX_FIXED_INPUT_BYTES;
export const NATIVE_FS_GUARD_MAX_LINE_BYTES = Math.max(
  NATIVE_FS_GUARD_MAX_MANIFEST_LINE_BYTES,
  NATIVE_FS_GUARD_MAX_CHUNK_BASE64_BYTES + NATIVE_FS_GUARD_MAX_CHUNK_FRAME_OVERHEAD_BYTES,
);
export const NATIVE_FS_GUARD_MAX_OUTPUT_BYTES = 4 * 1_024 * 1_024;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const sequenceSchema = z.number().int().safe().nonnegative();
const artifactIndexSchema = z.number().int().min(0).max(NATIVE_FS_GUARD_MAX_ARTIFACTS - 1);

export const nativeArtifactSpecificationSchema = z.strictObject({
  byte_count: z.number().int().safe().nonnegative(),
  index: artifactIndexSchema,
  relative_path: z.string(),
  sha256: sha256Schema,
});

export type NativeArtifactSpecification = Readonly<
  z.infer<typeof nativeArtifactSpecificationSchema>
>;

export const nativeCodeSchema = z.enum([
  "TARGET_EXISTS",
  "CAPACITY_FULL",
  "SLOT_OCCUPIED",
  "IDENTITY_CHANGED",
  "UNSUPPORTED_FILESYSTEM",
  "LEASE_BUSY",
  "INVALID_REQUEST",
  "PROTOCOL",
  "IO",
  "FAILED",
  "RETAINED",
  "ABORTED",
  "TIMEOUT",
  "PARENT_CLOSED",
]);

export type NativeFsGuardCode = z.infer<typeof nativeCodeSchema>;

const outputFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({
    frame_sequence: sequenceSchema,
    protocol_version: z.literal(NATIVE_FS_GUARD_PROTOCOL_VERSION),
    type: z.literal("ready"),
  }),
  z.strictObject({
    frame_sequence: sequenceSchema,
    root_identity: nativeFileIdentitySchema,
    type: z.literal("lease-acquired"),
  }),
  z.strictObject({
    frame_sequence: sequenceSchema,
    index: artifactIndexSchema,
    type: z.literal("artifact-ready"),
  }),
  z.strictObject({
    frame_sequence: sequenceSchema,
    index: artifactIndexSchema,
    type: z.literal("artifact-verified"),
  }),
  z.strictObject({
    attempt_id: z.string().min(1).max(255),
    frame_sequence: sequenceSchema,
    manifest_sha256: sha256Schema,
    type: z.literal("committed"),
  }),
  z.strictObject({
    attempt_id: z.string().min(1).max(255),
    frame_sequence: sequenceSchema,
    manifest_sha256: sha256Schema,
    type: z.literal("exact-publication-proof"),
  }),
  z.strictObject({
    frame_sequence: sequenceSchema,
    type: z.literal("released"),
  }),
  z.strictObject({
    frame_sequence: sequenceSchema,
    type: z.literal("lease-alive"),
  }),
  z.strictObject({
    code: nativeCodeSchema,
    frame_sequence: sequenceSchema,
    type: z.literal("retained"),
  }),
  z.strictObject({
    code: nativeCodeSchema,
    frame_sequence: sequenceSchema,
    type: z.literal("failed"),
  }),
]);

export type NativeFsGuardOutputFrame = z.infer<typeof outputFrameSchema>;

export function parseNativeFsGuardOutputFrame(line: string): NativeFsGuardOutputFrame {
  try {
    return outputFrameSchema.parse(parseWithoutDuplicateKeys(line, false));
  } catch {
    throw new Error("Native filesystem guard protocol failed");
  }
}

export function canonicalNativeManifestSha256(
  artifacts: readonly NativeArtifactSpecification[],
): string {
  validateNativeArtifactSpecifications(artifacts);
  const hash = createHash("sha256");
  for (const artifact of artifacts) {
    const index = Buffer.allocUnsafe(4);
    index.writeUInt32BE(artifact.index);
    const path = Buffer.from(artifact.relative_path, "utf8");
    const pathLength = Buffer.allocUnsafe(8);
    pathLength.writeBigUInt64BE(BigInt(path.byteLength));
    const byteCount = Buffer.allocUnsafe(8);
    byteCount.writeBigUInt64BE(BigInt(artifact.byte_count));
    hash.update(index);
    hash.update(pathLength);
    hash.update(path);
    hash.update(byteCount);
    hash.update(artifact.sha256, "ascii");
  }
  return hash.digest("hex");
}

export function validateNativeArtifactSpecifications(
  rawArtifacts: readonly NativeArtifactSpecification[],
): readonly NativeArtifactSpecification[] {
  if (rawArtifacts.length === 0 || rawArtifacts.length > NATIVE_FS_GUARD_MAX_ARTIFACTS) {
    throw new Error("Native filesystem guard protocol failed");
  }
  const names = new Set<string>();
  let total = 0;
  const parsed = rawArtifacts.map((raw, index) => {
    const artifact = nativeArtifactSpecificationSchema.parse(raw);
    if (artifact.index !== index || !isNativeArtifactPath(artifact.relative_path)) {
      throw new Error("Native filesystem guard protocol failed");
    }
    const folded = artifact.relative_path.toLowerCase();
    if (names.has(folded)) throw new Error("Native filesystem guard protocol failed");
    names.add(folded);
    total += artifact.byte_count;
    if (!Number.isSafeInteger(total) || total > NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES) {
      throw new Error("Native filesystem guard protocol failed");
    }
    return Object.freeze({ ...artifact });
  });
  return Object.freeze(parsed);
}

function isNativeArtifactPath(value: string): boolean {
  const encoded = Buffer.from(value, "utf8");
  if (
    value.length === 0 ||
    encoded.byteLength > NATIVE_FS_GUARD_MAX_RELATIVE_PATH_BYTES ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes(":") ||
    value.includes("\0") ||
    /["*?<>|]/u.test(value) ||
    [...value].some((character) => {
      const code = character.codePointAt(0)!;
      return !(
        (code >= 0x20 && code <= 0x7e) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x4e00 && code <= 0x9fff)
      );
    })
  ) return false;
  return value.split("/").every((segment) => {
    const upperBase = (segment.split(".")[0] ?? segment).toUpperCase();
    return segment.length > 0 &&
      Buffer.byteLength(segment, "utf8") <= 255 &&
      segment !== "." && segment !== ".." &&
      !segment.endsWith(".") && !segment.endsWith(" ") &&
      !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(upperBase);
  });
}
