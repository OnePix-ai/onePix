import { runtimeDecoders, runtimeEncoders, runtimeFilters, runtimeFormatChecks, runtimeVerifiedFormats } from "./runtime-capabilities.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  open,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import {
  FfmpegRuntimeError,
  type FfmpegRuntimeErrorCode,
  type FfmpegRuntimeManifestRecord,
  type RuntimeProvider,
  type RuntimeTarget,
} from "./runtime-manifest.js";

const execFileAsync = promisify(execFile);
const processTimeoutMs = 20_000;
const maxOutputBytes = 2 * 1024 * 1024;
const requiredCapabilities = Object.freeze({ decoders: runtimeDecoders, encoders: runtimeEncoders, filters: runtimeFilters, formats: runtimeFormatChecks });

export interface RuntimeDirectoryEntry {
  readonly isFile: boolean;
  readonly name: string;
}

export interface RuntimeFileMetadata {
  readonly isDirectory: boolean;
  readonly isFile: boolean;
  readonly isSymbolicLink: boolean;
  readonly mode: number;
}

export interface RuntimeProcessRequest {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly executable: string;
  readonly maxOutputBytes: number;
  readonly shell: false;
  readonly timeoutMs: number;
}

export interface RuntimeProcessResult {
  readonly stderr: string;
  readonly stdout: string;
}

export interface RuntimeVerificationProbes {
  digest(path: string): Promise<string>;
  listDirectory(path: string): Promise<readonly RuntimeDirectoryEntry[]>;
  makeTemporaryDirectory(): Promise<string>;
  queryExtendedAttributes(path: string): Promise<string>;
  readArchitecture(path: string): Promise<Uint8Array>;
  removeTemporaryDirectory(path: string): Promise<void>;
  run(request: RuntimeProcessRequest): Promise<RuntimeProcessResult>;
  stat(path: string): Promise<RuntimeFileMetadata>;
}

export interface RuntimeVerificationInput {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly manifest: FfmpegRuntimeManifestRecord;
  readonly provider: RuntimeProvider;
  readonly runtimeRoot: string | null;
  readonly target: RuntimeTarget;
}

export interface VerifiedFfmpegCapabilities {
  readonly decoders: typeof runtimeDecoders;
  readonly encoders: typeof runtimeEncoders;
  readonly ffprobeJson: true;
  readonly filters: typeof runtimeFilters;
  readonly formats: typeof runtimeVerifiedFormats;
}

export interface VerifiedFfmpegRuntime {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly metadata: Readonly<{
    capabilities: VerifiedFfmpegCapabilities;
    ffmpegVersion: "8.0.1";
    ffprobeVersion: "8.0.1";
    provider: RuntimeProvider;
    target: RuntimeTarget;
  }>;
}

const defaultProbes: RuntimeVerificationProbes = {
  digest: hashFile,
  listDirectory: async (path) => {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map((entry) => ({
      isFile: entry.isFile(),
      name: entry.name,
    }));
  },
  makeTemporaryDirectory: async () =>
    mkdtemp(join(tmpdir(), "onepix-ffmpeg-verify-")),
  queryExtendedAttributes,
  readArchitecture: readArchitecture,
  removeTemporaryDirectory: async (path) => {
    await rm(path, { force: true, recursive: true });
  },
  run: runProcess,
  stat: async (path) => {
    const metadata = await lstat(path);
    return {
      isDirectory: metadata.isDirectory(),
      isFile: metadata.isFile(),
      isSymbolicLink: metadata.isSymbolicLink(),
      mode: metadata.mode,
    };
  },
};

// A failed probe must not leave an executable check or subprocess outstanding
// after the owner has been told that verification is over.
async function joinProbes<const T extends readonly Promise<unknown>[]>(probes: T) {
  try {
    return await Promise.all(probes);
  } catch (error) {
    await Promise.allSettled(probes);
    throw error;
  }
}

export async function verifyFfmpegRuntime(
  input: RuntimeVerificationInput,
  probes: RuntimeVerificationProbes = defaultProbes,
): Promise<VerifiedFfmpegRuntime> {
  const metadata = { provider: input.provider, target: input.target };
  if (!isAbsolute(input.ffmpegPath) || !isAbsolute(input.ffprobePath)) {
    throw runtimeError(
      "FFMPEG_RUNTIME_FILE_INVALID",
      "The media runtime executable pair is invalid",
      input,
      "paths",
    );
  }
  await verifyInventory(input, probes);
  await verifyExecutable(
    "ffmpeg",
    input.ffmpegPath,
    input.manifest.executables.ffmpeg.sha256,
    input,
    probes,
  );
  await verifyExecutable(
    "ffprobe",
    input.ffprobePath,
    input.manifest.executables.ffprobe.sha256,
    input,
    probes,
  );

  const ffmpegVersion = await runVerified(
    "ffmpeg",
    input.ffmpegPath,
    ["-version"],
    input,
    probes,
  );
  const ffprobeVersion = await runVerified(
    "ffprobe",
    input.ffprobePath,
    ["-version"],
    input,
    probes,
  );
  verifyVersionAndConfiguration("ffmpeg", ffmpegVersion, input);
  verifyVersionAndConfiguration("ffprobe", ffprobeVersion, input);

  const [encoders, decoders, filters, formats] = await joinProbes([
    runVerified(
      "ffmpeg",
      input.ffmpegPath,
      ["-hide_banner", "-encoders"],
      input,
      probes,
    ),
    runVerified(
      "ffmpeg",
      input.ffmpegPath,
      ["-hide_banner", "-decoders"],
      input,
      probes,
    ),
    runVerified(
      "ffmpeg",
      input.ffmpegPath,
      ["-hide_banner", "-filters"],
      input,
      probes,
    ),
    runVerified(
      "ffmpeg",
      input.ffmpegPath,
      ["-hide_banner", "-formats"],
      input,
      probes,
    ),
  ]);
  requireTableCapabilities(encoders.stdout, requiredCapabilities.encoders, input);
  requireTableCapabilities(decoders.stdout, requiredCapabilities.decoders, input);
  requireTableCapabilities(filters.stdout, requiredCapabilities.filters, input);
  requireFormats(formats.stdout, requiredCapabilities.formats, input);
  await verifyProbeFixture(input, probes);

  const capabilities: VerifiedFfmpegCapabilities = Object.freeze({
    decoders: runtimeDecoders, encoders: runtimeEncoders, ffprobeJson: true,
    filters: runtimeFilters, formats: runtimeVerifiedFormats,
  });
  return Object.freeze({
    ffmpegPath: input.ffmpegPath,
    ffprobePath: input.ffprobePath,
    metadata: Object.freeze({
      capabilities,
      ffmpegVersion: "8.0.1",
      ffprobeVersion: "8.0.1",
      ...metadata,
    }),
  });
}

async function verifyInventory(
  input: RuntimeVerificationInput,
  probes: RuntimeVerificationProbes,
): Promise<void> {
  if (input.runtimeRoot === null) {
    return;
  }
  let root: RuntimeFileMetadata;
  try {
    root = await probes.stat(input.runtimeRoot);
  } catch {
    throw runtimeError(
      "FFMPEG_RUNTIME_INVENTORY_INVALID",
      "The media runtime inventory is invalid",
      input,
      "inventory",
    );
  }
  if (!root.isDirectory || root.isSymbolicLink) {
    throw runtimeError(
      "FFMPEG_RUNTIME_INVENTORY_INVALID",
      "The media runtime inventory is invalid",
      input,
      "inventory",
    );
  }
  let entries: readonly RuntimeDirectoryEntry[];
  try {
    entries = await probes.listDirectory(input.runtimeRoot);
  } catch {
    throw runtimeError(
      "FFMPEG_RUNTIME_INVENTORY_INVALID",
      "The media runtime inventory is invalid",
      input,
      "inventory",
    );
  }
  const expected = [
    input.manifest.executables.ffmpeg.name,
    input.manifest.executables.ffprobe.name,
    "manifest.json",
  ].sort();
  const actual = entries.map((entry) => entry.name).sort();
  if (
    entries.some((entry) => !entry.isFile) ||
    actual.length !== expected.length ||
    actual.some((name, index) => name !== expected[index])
  ) {
    throw runtimeError(
      "FFMPEG_RUNTIME_INVENTORY_INVALID",
      "The media runtime inventory is invalid",
      input,
      "inventory",
    );
  }
}

async function verifyExecutable(
  role: "ffmpeg" | "ffprobe",
  path: string,
  expectedDigest: string,
  input: RuntimeVerificationInput,
  probes: RuntimeVerificationProbes,
): Promise<void> {
  let file: RuntimeFileMetadata;
  try {
    file = await probes.stat(path);
  } catch {
    throw runtimeError(
      "FFMPEG_RUNTIME_FILE_INVALID",
      "A required media runtime executable is missing or invalid",
      input,
      role,
    );
  }
  if (!file.isFile || file.isSymbolicLink) {
    throw runtimeError(
      "FFMPEG_RUNTIME_FILE_INVALID",
      "A required media runtime executable is missing or invalid",
      input,
      role,
    );
  }
  if (input.target.startsWith("darwin-") && (file.mode & 0o111) !== 0o111) {
    throw runtimeError(
      "FFMPEG_RUNTIME_NOT_EXECUTABLE",
      "A required media runtime file is not executable",
      input,
      role,
    );
  }

  let digest: string;
  let architecture: Uint8Array;
  try {
    const checks = [
      Promise.resolve().then(() => probes.digest(path)),
      Promise.resolve().then(() => probes.readArchitecture(path)),
    ] as const;
    [digest, architecture] = await joinProbes(checks);
  } catch {
    throw runtimeError(
      "FFMPEG_RUNTIME_FILE_INVALID",
      "A required media runtime executable could not be inspected",
      input,
      role,
    );
  }
  if (digest !== expectedDigest) {
    throw runtimeError(
      "FFMPEG_RUNTIME_DIGEST_MISMATCH",
      "A media runtime executable failed integrity verification",
      input,
      role,
    );
  }
  if (!matchesArchitecture(input.target, architecture)) {
    throw runtimeError(
      "FFMPEG_RUNTIME_ARCHITECTURE_MISMATCH",
      "A media runtime executable has the wrong architecture",
      input,
      role,
    );
  }

  if (input.target.startsWith("darwin-")) {
    let xattrOutput: string;
    try {
      xattrOutput = await probes.queryExtendedAttributes(path);
    } catch {
      throw runtimeError(
        "FFMPEG_RUNTIME_FILE_INVALID",
        "A media runtime executable quarantine state could not be inspected",
        input,
        role,
      );
    }
    const attributeNames = xattrOutput
      .split(/\r?\n/u)
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    // Downloaded bundles can carry quarantine on their verified executables.
    // macOS still enforces its execution policy when they are launched.
    if (input.provider !== "packaged" && attributeNames.includes("com.apple.quarantine")) {
      throw runtimeError(
        "FFMPEG_RUNTIME_QUARANTINED",
        "A media runtime executable is quarantined",
        input,
        role,
      );
    }
  }
}

function matchesArchitecture(target: RuntimeTarget, bytesValue: Uint8Array): boolean {
  const bytes = Buffer.from(bytesValue);
  if (target.startsWith("darwin-")) {
    if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfeedfacf) {
      return false;
    }
    const expectedCpu = target === "darwin-x64" ? 0x01000007 : 0x0100000c;
    return bytes.readUInt32LE(4) === expectedCpu;
  }
  if (bytes.length < 0x40 || bytes.toString("ascii", 0, 2) !== "MZ") {
    return false;
  }
  const peOffset = bytes.readUInt32LE(0x3c);
  return (
    peOffset + 6 <= bytes.length &&
    bytes.toString("ascii", peOffset, peOffset + 4) === "PE\0\0" &&
    bytes.readUInt16LE(peOffset + 4) === 0x8664
  );
}

function verifyVersionAndConfiguration(
  executable: "ffmpeg" | "ffprobe",
  output: RuntimeProcessResult,
  input: RuntimeVerificationInput,
): void {
  const combined = `${output.stdout}\n${output.stderr}`;
  const expectedVersion =
    executable === "ffmpeg"
      ? input.manifest.ffmpegVersion
      : input.manifest.ffprobeVersion;
  const versionPattern = new RegExp(
    `^${executable} version ${escapeRegExp(expectedVersion)}(?:[\\s-]|$)`,
    "mu",
  );
  if (!versionPattern.test(combined)) {
    throw runtimeError(
      "FFMPEG_RUNTIME_VERSION_MISMATCH",
      "A media runtime executable reported the wrong version",
      input,
      executable,
    );
  }
  const configurationMatch = combined.match(/^configuration:\s+(.+)$/mu);
  if (
    configurationMatch === null ||
    configurationMatch[1]?.trim() !== input.manifest.configuration
  ) {
    throw runtimeError(
      "FFMPEG_RUNTIME_CONFIGURATION_MISMATCH",
      "A media runtime executable reported an unreviewed configuration",
      input,
      executable,
    );
  }
}

function requireTableCapabilities(
  output: string,
  capabilities: readonly string[],
  input: RuntimeVerificationInput,
): void {
  for (const capability of capabilities) {
    const pattern = new RegExp(
      `^\\s*[A-Z.]{1,8}\\s+${escapeRegExp(capability)}(?:\\s|$)`,
      "mu",
    );
    if (!pattern.test(output)) {
      throw runtimeError(
        "FFMPEG_RUNTIME_CAPABILITY_MISSING",
        "The media runtime is missing a required capability",
        input,
        capability,
      );
    }
  }
}

function requireFormats(
  output: string,
  capabilities: readonly Readonly<{
    direction: "D" | "E";
    name: string;
  }>[],
  input: RuntimeVerificationInput,
): void {
  const formats = output
    .split(/\r?\n/u)
    .map((line) => line.trim().split(/\s+/u))
    .filter((parts) => /^(?:D|E|DE)$/u.test(parts[0] ?? ""))
    .flatMap((parts) =>
      (parts[1] ?? "").split(",").map((name) => ({
        directions: parts[0] ?? "",
        name,
      })),
    );
  for (const capability of capabilities) {
    if (
      !formats.some(
        (format) =>
          format.name === capability.name &&
          format.directions.includes(capability.direction),
      )
    ) {
      throw runtimeError(
        "FFMPEG_RUNTIME_CAPABILITY_MISSING",
        "The media runtime is missing a required format",
        input,
        capability.name,
      );
    }
  }
}

async function verifyProbeFixture(
  input: RuntimeVerificationInput,
  probes: RuntimeVerificationProbes,
): Promise<void> {
  let temporaryRoot: string;
  try {
    temporaryRoot = await probes.makeTemporaryDirectory();
  } catch {
    throw runtimeError(
      "FFMPEG_RUNTIME_PROBE_INVALID",
      "The media runtime probe fixture could not be created",
      input,
      "fixture",
    );
  }
  try {
    const fixturePath = join(temporaryRoot, "one-frame.mp4");
    await runVerified(
      "ffmpeg",
      input.ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=16x16:r=1:d=1",
        "-frames:v",
        "1",
        "-an",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-y",
        fixturePath,
      ],
      input,
      probes,
    );
    const probe = await runVerified(
      "ffprobe",
      input.ffprobePath,
      [
        "-v",
        "error",
        "-count_frames",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        fixturePath,
      ],
      input,
      probes,
    );
    validateProbeJson(probe.stdout, input);
  } finally {
    try {
      await probes.removeTemporaryDirectory(temporaryRoot);
    } catch {
      throw runtimeError(
        "FFMPEG_RUNTIME_PROBE_INVALID",
        "The media runtime probe fixture could not be cleaned",
        input,
        "fixture",
      );
    }
  }
}

function validateProbeJson(output: string, input: RuntimeVerificationInput): void {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw invalidProbe(input);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidProbe(input);
  }
  const probe = value as {
    format?: { format_name?: unknown };
    streams?: unknown;
  };
  if (
    !Array.isArray(probe.streams) ||
    probe.streams.length !== 1 ||
    typeof probe.format?.format_name !== "string" ||
    !probe.format.format_name.split(",").includes("mp4")
  ) {
    throw invalidProbe(input);
  }
  const stream = probe.streams[0];
  if (stream === null || typeof stream !== "object" || Array.isArray(stream)) {
    throw invalidProbe(input);
  }
  const video = stream as Record<string, unknown>;
  if (
    video.codec_type !== "video" ||
    video.codec_name !== "h264" ||
    video.width !== 16 ||
    video.height !== 16 ||
    (video.nb_read_frames ?? video.nb_frames) !== "1"
  ) {
    throw invalidProbe(input);
  }
}

async function runVerified(
  role: "ffmpeg" | "ffprobe",
  executable: string,
  argv: readonly string[],
  input: RuntimeVerificationInput,
  probes: RuntimeVerificationProbes,
): Promise<RuntimeProcessResult> {
  try {
    const result = await probes.run(
      Object.freeze({
        argv: Object.freeze([...argv]),
        env: Object.freeze({ LANG: "C", LC_ALL: "C" }),
        executable,
        maxOutputBytes,
        shell: false,
        timeoutMs: processTimeoutMs,
      }),
    );
    if (
      typeof result.stdout !== "string" ||
      typeof result.stderr !== "string" ||
      Buffer.byteLength(result.stdout) > maxOutputBytes ||
      Buffer.byteLength(result.stderr) > maxOutputBytes
    ) {
      throw new TypeError("Invalid bounded process output");
    }
    return result;
  } catch {
    throw runtimeError(
      "FFMPEG_RUNTIME_PROCESS_FAILED",
      "A media runtime capability probe failed",
      input,
      role,
    );
  }
}

async function runProcess(
  request: RuntimeProcessRequest,
): Promise<RuntimeProcessResult> {
  const { stdout, stderr } = await execFileAsync(
    request.executable,
    [...request.argv],
    {
      encoding: "utf8",
      env: { ...request.env },
      maxBuffer: request.maxOutputBytes,
      shell: request.shell,
      timeout: request.timeoutMs,
      windowsHide: true,
    },
  );
  return { stderr, stdout };
}

async function queryExtendedAttributes(path: string): Promise<string> {
  const { stdout } = await execFileAsync("/usr/bin/xattr", [path], {
    encoding: "utf8",
    env: { LANG: "C", LC_ALL: "C" },
    maxBuffer: 4096,
    shell: false,
    timeout: 5000,
    windowsHide: true,
  });
  return stdout;
}

async function readArchitecture(path: string): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(4096);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function hashFile(path: string): Promise<string> {
  const digest = createHash("sha256");
  const file = await open(path, "r");
  try {
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      digest.update(chunk);
    }
  } finally {
    await file.close();
  }
  return digest.digest("hex");
}

function invalidProbe(input: RuntimeVerificationInput): FfmpegRuntimeError {
  return runtimeError(
    "FFMPEG_RUNTIME_PROBE_INVALID",
    "The media runtime produced invalid ffprobe JSON evidence",
    input,
    "ffprobe-json",
  );
}

function runtimeError(
  code: FfmpegRuntimeErrorCode,
  message: string,
  input: RuntimeVerificationInput,
  check: string,
): FfmpegRuntimeError {
  return new FfmpegRuntimeError(code, message, {
    check,
    provider: input.provider,
    target: input.target,
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
