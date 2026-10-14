import { runtimeDecoders, runtimeEncoders, runtimeFilters, runtimeInputFormats } from "./runtime-capabilities.js";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const runtimeTargets = Object.freeze([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
] as const);

export type RuntimeTarget = (typeof runtimeTargets)[number];
export type RuntimeProvider =
  | "packaged"
  | "development-cache"
  | "development-override";

export type FfmpegRuntimeErrorCode =
  | "FFMPEG_RUNTIME_UNSUPPORTED_TARGET"
  | "FFMPEG_RUNTIME_CONTEXT_INVALID"
  | "FFMPEG_RUNTIME_OVERRIDE_INVALID"
  | "FFMPEG_RUNTIME_MANIFEST_INVALID"
  | "FFMPEG_RUNTIME_INVENTORY_INVALID"
  | "FFMPEG_RUNTIME_FILE_INVALID"
  | "FFMPEG_RUNTIME_DIGEST_MISMATCH"
  | "FFMPEG_RUNTIME_NOT_EXECUTABLE"
  | "FFMPEG_RUNTIME_QUARANTINED"
  | "FFMPEG_RUNTIME_ARCHITECTURE_MISMATCH"
  | "FFMPEG_RUNTIME_VERSION_MISMATCH"
  | "FFMPEG_RUNTIME_CONFIGURATION_MISMATCH"
  | "FFMPEG_RUNTIME_CAPABILITY_MISSING"
  | "FFMPEG_RUNTIME_PROCESS_FAILED"
  | "FFMPEG_RUNTIME_PROBE_INVALID";

export interface FfmpegRuntimeErrorMetadata {
  readonly check?: string;
  readonly provider?: RuntimeProvider;
  readonly target?: RuntimeTarget;
}

export class FfmpegRuntimeError extends Error {
  readonly code: FfmpegRuntimeErrorCode;
  readonly metadata: Readonly<FfmpegRuntimeErrorMetadata>;

  constructor(
    code: FfmpegRuntimeErrorCode,
    message: string,
    metadata: FfmpegRuntimeErrorMetadata = {},
  ) {
    super(message);
    this.name = "FfmpegRuntimeError";
    this.code = code;
    this.metadata = Object.freeze({ ...metadata });
  }
}

export interface FfmpegRuntimeExecutableRecord {
  readonly name: string;
  readonly sha256: string;
}

export interface FfmpegRuntimeManifestCapabilities {
  readonly decoders: readonly string[];
  readonly encoders: readonly string[];
  readonly ffprobeJson: true;
  readonly filters: readonly string[];
  readonly inputs: readonly string[];
}

export interface FfmpegRuntimeManifestRecord {
  readonly capabilities: FfmpegRuntimeManifestCapabilities;
  readonly configuration: string;
  readonly configurationSha256: string;
  readonly executables: Readonly<{
    ffmpeg: FfmpegRuntimeExecutableRecord;
    ffprobe: FfmpegRuntimeExecutableRecord;
  }>;
  readonly ffmpegVersion: "8.0.1";
  readonly ffprobeVersion: "8.0.1";
}

type ReadTextFile = (path: string) => Promise<string>;

const sha256Pattern = /^[a-f0-9]{64}$/u;
const requiredCapabilities = Object.freeze({ decoders: runtimeDecoders, encoders: runtimeEncoders, filters: runtimeFilters, inputs: runtimeInputFormats });
const reviewedPins: Readonly<
  Record<
    RuntimeTarget,
    Readonly<{
      configurationSha256: string;
      ffmpegSha256: string;
      ffprobeSha256: string;
    }>
  >
> = Object.freeze({
  "darwin-arm64": Object.freeze({
    configurationSha256:
      "6b41784bf2a3ae54953671a9e8c923951da2ea1d4a662923a89b81c6842311dd",
    ffmpegSha256:
      "3b586ff896c0339e8fd574c143aaccac23c80789341e22d4202f8013a133d3a4",
    ffprobeSha256:
      "67f9128cf2a8c1731a75f63fef1011aeb0222f2562b1402654bcbc6147d58063",
  }),
  "darwin-x64": Object.freeze({
    configurationSha256:
      "326546e279467fab9cae63b0e0e7c998d86524900b21f6b797da3982b9ad10f4",
    ffmpegSha256:
      "0d9a45766a11804a598731e95b9bf1bc4306850150073e394bb63be8bed50add",
    ffprobeSha256:
      "a947a809f107721a61c643b24e5253e246f946057f4cde51fdbe48af232311d3",
  }),
  "win32-x64": Object.freeze({
    configurationSha256:
      "5847a695f3609eb65ea0a561ffae13227e8b3c06f2669d4e1b64cb138a6b4be6",
    ffmpegSha256:
      "5af82a0d4fe2b9eae211b967332ea97edfc51c6b328ca35b827e73eac560dc0d",
    ffprobeSha256:
      "192a1d6899059765ac8c39764fc3148d4e6049955956dc2029f81f4bd6a8972d",
  }),
});

export function isRuntimeTarget(value: string): value is RuntimeTarget {
  return (runtimeTargets as readonly string[]).includes(value);
}

export function assertRuntimeTarget(value: string): asserts value is RuntimeTarget {
  if (!isRuntimeTarget(value)) {
    throw new FfmpegRuntimeError(
      "FFMPEG_RUNTIME_UNSUPPORTED_TARGET",
      "The requested media runtime target is not supported",
    );
  }
}

export async function loadFfmpegRuntimeManifest(
  path: string,
  target: RuntimeTarget,
  readText: ReadTextFile = async (filePath) => readFile(filePath, "utf8"),
): Promise<FfmpegRuntimeManifestRecord> {
  try {
    const value: unknown = JSON.parse(await readText(path));
    return parseManifestRecord(value, target);
  } catch (error) {
    if (error instanceof FfmpegRuntimeError) {
      throw error;
    }
    throw new FfmpegRuntimeError(
      "FFMPEG_RUNTIME_MANIFEST_INVALID",
      "The reviewed media runtime manifest could not be loaded",
      { target },
    );
  }
}

function parseManifestRecord(
  value: unknown,
  target: RuntimeTarget,
): FfmpegRuntimeManifestRecord {
  const manifest = requireRecord(value);
  if (manifest.schemaVersion !== 1 || manifest.ffmpegVersion !== "8.0.1") {
    throw invalidManifest(target);
  }
  const sourceRecord = manifestRecordForTarget(manifest, target);
  const pins = reviewedPins[target];
  if (
    sourceRecord.ffmpegVersion !== "8.0.1" ||
    sourceRecord.ffprobeVersion !== "8.0.1" ||
    typeof sourceRecord.configuration !== "string" ||
    sourceRecord.configuration.length === 0 ||
    typeof sourceRecord.configurationSha256 !== "string" ||
    !sha256Pattern.test(sourceRecord.configurationSha256) ||
    sourceRecord.configurationSha256 !== pins.configurationSha256 ||
    createHash("sha256").update(sourceRecord.configuration).digest("hex") !==
      sourceRecord.configurationSha256
  ) {
    throw invalidManifest(target);
  }

  const executables = requireRecord(sourceRecord.executables);
  const expectedNames =
    target === "win32-x64"
      ? { ffmpeg: "ffmpeg.exe", ffprobe: "ffprobe.exe" }
      : { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
  const ffmpeg = parseExecutable(
    executables.ffmpeg,
    expectedNames.ffmpeg,
    pins.ffmpegSha256,
    target,
  );
  const ffprobe = parseExecutable(
    executables.ffprobe,
    expectedNames.ffprobe,
    pins.ffprobeSha256,
    target,
  );
  const capabilities = parseCapabilities(sourceRecord.capabilities, target);

  return Object.freeze({
    capabilities,
    configuration: sourceRecord.configuration,
    configurationSha256: sourceRecord.configurationSha256,
    executables: Object.freeze({ ffmpeg, ffprobe }),
    ffmpegVersion: "8.0.1",
    ffprobeVersion: "8.0.1",
  });
}

function manifestRecordForTarget(
  manifest: Record<string, unknown>,
  target: RuntimeTarget,
): Record<string, unknown> {
  if (hasExactKeys(manifest, ["ffmpegVersion", "schemaVersion", "targets"])) {
    const targets = requireRecord(manifest.targets);
    if (!hasExactKeys(targets, runtimeTargets)) {
      throw invalidManifest(target);
    }
    return requireRecord(targets[target]);
  }
  if (
    hasExactKeys(manifest, ["ffmpegVersion", "record", "schemaVersion", "target"]) &&
    manifest.target === target
  ) {
    return requireRecord(manifest.record);
  }
  throw invalidManifest(target);
}

function parseExecutable(
  value: unknown,
  expectedName: string,
  expectedSha256: string,
  target: RuntimeTarget,
): FfmpegRuntimeExecutableRecord {
  const executable = requireRecord(value);
  if (
    executable.name !== expectedName ||
    typeof executable.sha256 !== "string" ||
    !sha256Pattern.test(executable.sha256) ||
    executable.sha256 !== expectedSha256
  ) {
    throw invalidManifest(target);
  }
  return Object.freeze({
    name: executable.name,
    sha256: executable.sha256,
  });
}

function parseCapabilities(
  value: unknown,
  target: RuntimeTarget,
): FfmpegRuntimeManifestCapabilities {
  const capabilities = requireRecord(value);
  const decoders = parseStringArray(capabilities.decoders, target);
  const encoders = parseStringArray(capabilities.encoders, target);
  const filters = parseStringArray(capabilities.filters, target);
  const inputs = parseStringArray(capabilities.inputs, target);
  for (const [key, required] of Object.entries(requiredCapabilities)) {
    const actual = { decoders, encoders, filters, inputs }[
      key as keyof typeof requiredCapabilities
    ];
    if (required.some((capability) => !actual.includes(capability))) {
      throw invalidManifest(target);
    }
  }
  if (capabilities.ffprobeJson !== true) {
    throw invalidManifest(target);
  }
  return Object.freeze({
    decoders: Object.freeze(decoders),
    encoders: Object.freeze(encoders),
    ffprobeJson: true,
    filters: Object.freeze(filters),
    inputs: Object.freeze(inputs),
  });
}

function parseStringArray(value: unknown, target: RuntimeTarget): string[] {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string" || entry.length === 0) ||
    new Set(value).size !== value.length
  ) {
    throw invalidManifest(target);
  }
  return [...value];
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Expected an object");
  }
  return value as Record<string, unknown>;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index]);
}

function invalidManifest(target: RuntimeTarget): FfmpegRuntimeError {
  return new FfmpegRuntimeError(
    "FFMPEG_RUNTIME_MANIFEST_INVALID",
    "The reviewed media runtime manifest is invalid",
    { target },
  );
}
