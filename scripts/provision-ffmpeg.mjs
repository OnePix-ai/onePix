import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

import yauzl from "yauzl";

import { ffmpegSources } from "./ffmpeg-sources.mjs";

export const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const DEFAULT_DOWNLOAD_MAX_ATTEMPTS = 3;
const DEFAULT_DOWNLOAD_RETRY_DELAY_MS = 500;
const FIXED_TARGETS = Object.freeze(["darwin-arm64", "darwin-x64", "win32-x64"]);
const REQUIRED_CAPABILITIES = Object.freeze({
  decoders: Object.freeze(["aac", "h264"]),
  encoders: Object.freeze(["aac", "libx264"]),
  filters: Object.freeze([
    "aloop",
    "amix",
    "apad",
    "atrim",
    "concat",
    "overlay",
    "pad",
    "scale",
    "trim",
  ]),
  inputs: Object.freeze(["image2"]),
});
const SHA256 = /^[a-f0-9]{64}$/u;
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const defaultManifestPath = join(
  repositoryRoot,
  "resources",
  "runtime",
  "ffmpeg",
  "manifest.json",
);
const defaultCacheRoot = join(repositoryRoot, ".cache", "ffmpeg");

export const ffmpegRuntimeManifestSchema = Object.freeze({
  parse(value) {
    return validateManifest(value);
  },
});

export async function downloadBounded(url, destination, options = {}) {
  const {
    allowedRedirectOrigins = [],
    expectedSha256,
    fetchImpl = globalThis.fetch,
    maxBytes = MAX_DOWNLOAD_BYTES,
    maxAttempts = DEFAULT_DOWNLOAD_MAX_ATTEMPTS,
    retryDelayMs = DEFAULT_DOWNLOAD_RETRY_DELAY_MS,
    sleepImpl = sleep,
  } = options;
  assertSha256(expectedSha256, "download SHA-256");
  if (typeof fetchImpl !== "function") {
    throw new Error("A Fetch implementation is required");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_DOWNLOAD_BYTES) {
    throw new Error(`Download limit must be between 1 and ${MAX_DOWNLOAD_BYTES} bytes`);
  }
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new Error("Download attempts must be between 1 and 5");
  }
  if (
    !Number.isSafeInteger(retryDelayMs) ||
    retryDelayMs < 0 ||
    retryDelayMs > 30_000
  ) {
    throw new Error("Download retry delay must be between 0 and 30000 milliseconds");
  }
  if (typeof sleepImpl !== "function") {
    throw new Error("A sleep implementation is required");
  }
  const reviewedRedirectOrigins = validateRedirectOrigins(
    allowedRedirectOrigins,
  );

  const approvedUrl = immutableHttpsUrl(url, "archive URL");
  let response;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      response = await fetchImpl(approvedUrl, {
        headers: { "accept-encoding": "identity" },
        redirect: reviewedRedirectOrigins.length > 0 ? "follow" : "manual",
      });
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      await sleepImpl(retryDelayMs * attempt);
      continue;
    }
    if (
      response.ok ||
      !isRetryableHttpStatus(response.status) ||
      attempt === maxAttempts
    ) {
      break;
    }
    await response.body?.cancel().catch(() => undefined);
    await sleepImpl(retryDelayMs * attempt);
  }
  if (response.redirected) {
    const finalUrl = redirectTargetUrl(response.url);
    if (!reviewedRedirectOrigins.includes(finalUrl.origin)) {
      throw new Error(`Archive has an unapproved redirect origin: ${finalUrl.origin}`);
    }
  }
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (location !== null) {
      const redirectedUrl = new URL(location, approvedUrl);
      if (
        redirectedUrl.protocol !== "https:" ||
        redirectedUrl.origin !== approvedUrl.origin
      ) {
        throw new Error(`Archive has an unapproved redirect origin: ${redirectedUrl.origin}`);
      }
    }
    throw new Error("Archive redirects are forbidden");
  }

  if (!response.ok) {
    throw new Error(`Archive download failed with HTTP ${response.status}`);
  }
  const contentEncoding = response.headers.get("content-encoding");
  if (contentEncoding !== null && contentEncoding !== "identity") {
    throw new Error(`Archive response used unsupported content encoding ${contentEncoding}`);
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      throw new Error("Archive response has an invalid Content-Length");
    }
    if (declaredLength > maxBytes) {
      throw new Error(`Archive stream exceeds ${maxBytes} bytes`);
    }
  }
  if (response.body === null) {
    throw new Error("Archive response omitted a body");
  }

  await mkdir(dirname(destination), { recursive: true });
  const digest = createHash("sha256");
  let bytesWritten = 0;
  let file;
  try {
    file = await open(destination, "wx", 0o600);
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      bytesWritten += buffer.length;
      if (bytesWritten > maxBytes) {
        throw new Error(`Archive stream exceeds ${maxBytes} bytes`);
      }
      digest.update(buffer);
      await file.write(buffer);
    }
    await file.sync();
    await file.close();
    file = undefined;
    const actualSha256 = digest.digest("hex");
    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `Archive SHA-256 mismatch: expected ${expectedSha256}, received ${actualSha256}`,
      );
    }
    return Object.freeze({ bytes: bytesWritten, sha256: actualSha256, url: approvedUrl.href });
  } catch (error) {
    await file?.close().catch(() => undefined);
    await rm(destination, { force: true });
    throw error;
  }
}

function isRetryableHttpStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status < 600);
}

function sleep(milliseconds) {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, milliseconds);
  });
}

export async function extractAuditedZip(archivePath, destination, options = {}) {
  const {
    expectedExecutables,
    maxEntryBytes = MAX_DOWNLOAD_BYTES,
  } = options;
  if (!Array.isArray(expectedExecutables) || expectedExecutables.length === 0) {
    throw new Error("Expected executable inventory is required");
  }
  if (
    !Number.isSafeInteger(maxEntryBytes) ||
    maxEntryBytes < 1 ||
    maxEntryBytes > MAX_DOWNLOAD_BYTES
  ) {
    throw new Error(`ZIP entry limit must be between 1 and ${MAX_DOWNLOAD_BYTES} bytes`);
  }
  if (await pathExists(destination)) {
    throw new Error(`Extraction destination already exists: ${destination}`);
  }

  const expected = expectedExecutables.map(normalizeExpectedArchivePath).sort();
  const parent = dirname(destination);
  // Audit and stream the same entries from the same open archive.
  const zip = await yauzl.openPromise(archivePath, {
    autoClose: false,
    decodeStrings: false,
    // Check declared sizes against the archive budget before verifying streamed bytes.
    validateEntrySizes: false,
  });
  let staging;
  try {
    const reviewed = await inspectZip(zip, maxEntryBytes);
    const entries = reviewed.map(({ metadata }) => metadata);
    const candidates = entries
      .filter((entry) => entry.executableCandidate)
      .map((entry) => entry.path)
      .sort();
    if (!arraysEqual(candidates, expected)) {
      throw new Error(
        `ZIP has unexpected executable inventory: expected ${expected.join(", ")}; received ${candidates.join(", ")}`,
      );
    }

    await mkdir(parent, { recursive: true });
    staging = await mkdtemp(join(parent, ".ffmpeg-extract-"));
    for (const { entry, metadata } of reviewed) {
      const path = join(staging, ...metadata.path.split("/"));
      await mkdir(metadata.directory ? path : dirname(path), {
        mode: 0o700,
        recursive: true,
      });
      if (!metadata.directory) {
        await extractRegularEntry(zip, entry, metadata, path);
      }
    }
    const extracted = await regularFileInventory(staging);
    const expectedFiles = entries
      .filter((entry) => !entry.directory)
      .map((entry) => entry.path)
      .sort();
    if (!arraysEqual(extracted, expectedFiles)) {
      throw new Error(
        `Extracted ZIP inventory differs from reviewed entries: ${extracted.join(", ")}`,
      );
    }
    await rename(staging, destination);
    staging = undefined;
    await syncDirectory(parent);
    return Object.freeze({ entries: Object.freeze(entries), executablePaths: candidates });
  } finally {
    zip.close();
    if (staging !== undefined) {
      await rm(staging, { force: true, recursive: true });
    }
  }
}

export async function provisionRuntime(target, options = {}) {
  assertTarget(target);
  const {
    cacheRoot = defaultCacheRoot,
    fetchImpl = globalThis.fetch,
    manifestPath = defaultManifestPath,
  } = options;
  const manifestBytes = await readFile(manifestPath);
  const manifest = ffmpegRuntimeManifestSchema.parse(parseJson(manifestBytes, manifestPath));
  const record = manifest.targets[target];
  const targetRoot = join(cacheRoot, target);
  const cacheManifest = sortedJson({
    ffmpegVersion: manifest.ffmpegVersion,
    record,
    schemaVersion: manifest.schemaVersion,
    target,
  });

  if (await pathExists(targetRoot)) {
    await verifyInstalledTarget(targetRoot, record, cacheManifest);
    return targetRoot;
  }

  await mkdir(cacheRoot, { recursive: true });
  const operationRoot = await mkdtemp(join(cacheRoot, `.${target}-provision-`));
  const installRoot = join(operationRoot, "install");
  try {
    await mkdir(installRoot);
    for (const archive of record.archives) {
      const downloadedArchive = join(operationRoot, "downloads", archive.name);
      await downloadBounded(archive.url, downloadedArchive, {
        allowedRedirectOrigins: archive.redirectOrigins ?? [],
        expectedSha256: archive.sha256,
        fetchImpl,
      });
      const archiveExecutables = record.archiveExecutables.filter(
        (executable) => executable.archiveName === archive.name,
      );
      const expectedExecutables = archiveExecutables.map((executable) => executable.path);
      const extractedRoot = join(operationRoot, "extracted", archive.name);
      await extractAuditedZip(downloadedArchive, extractedRoot, { expectedExecutables });
      for (const archiveExecutable of archiveExecutables) {
        if (archiveExecutable.installAs === null) {
          continue;
        }
        const key = executableKey(archiveExecutable.installAs);
        const executable = record.executables[key];
        const installedPath = join(installRoot, executable.name);
        await copySyncedFile(
          join(extractedRoot, ...archiveExecutable.path.split("/")),
          installedPath,
          { mode: target.startsWith("darwin-") ? 0o755 : null },
        );
        const copiedSha256 = await hashFile(installedPath);
        if (copiedSha256 !== executable.sha256) {
          throw new Error(
            `${executable.name} SHA-256 mismatch after copy: expected ${executable.sha256}, received ${copiedSha256}`,
          );
        }
      }
    }

    await writeSyncedFile(join(installRoot, "manifest.json"), cacheManifest, 0o644);
    await verifyInstalledTarget(installRoot, record, cacheManifest);
    await syncDirectory(installRoot);
    await rename(installRoot, targetRoot);
    await syncDirectory(cacheRoot);
    return targetRoot;
  } finally {
    await rm(operationRoot, { force: true, recursive: true });
  }
}

function validateManifest(value) {
  assertObject(value, "runtime manifest");
  assertExactKeys(value, ["ffmpegVersion", "schemaVersion", "targets"], "runtime manifest");
  if (value.schemaVersion !== 1) {
    throw new Error("Runtime manifest schemaVersion must be 1");
  }
  if (value.ffmpegVersion !== "8.0.1") {
    throw new Error("Runtime manifest FFmpeg version must be exactly 8.0.1");
  }
  assertObject(value.targets, "runtime manifest targets");
  if (!arraysEqual(Object.keys(value.targets).sort(), [...FIXED_TARGETS])) {
    throw new Error(`Runtime manifest targets must be exactly ${FIXED_TARGETS.join(", ")}`);
  }
  for (const target of FIXED_TARGETS) {
    validateTargetRecord(target, value.targets[target]);
  }
  return value;
}

function validateTargetRecord(target, record) {
  const label = `runtime manifest ${target}`;
  assertObject(record, label);
  assertExactKeys(
    record,
    [
      "archives",
      "archiveExecutables",
      "buildEvidence",
      "capabilities",
      "configuration",
      "configurationSha256",
      "effectiveLicense",
      "executables",
      "ffmpegVersion",
      "ffprobeVersion",
      "notices",
      "probe",
      "source",
      "sourceManifest",
    ],
    label,
  );
  if (record.ffmpegVersion !== "8.0.1" || record.ffprobeVersion !== "8.0.1") {
    throw new Error(`${label} must pin FFmpeg and ffprobe 8.0.1`);
  }
  if (record.effectiveLicense !== "GPL-3.0-or-later") {
    throw new Error(`${label} effective license must be GPL-3.0-or-later`);
  }
  if (typeof record.configuration !== "string" || !record.configuration.includes("--enable-gpl")) {
    throw new Error(`${label} configuration must enable GPL`);
  }
  if (/(?:^|\s)--enable-nonfree(?:\s|$)/u.test(record.configuration)) {
    throw new Error(`${label} configuration must not enable nonfree components`);
  }
  assertSha256(record.configurationSha256, `${label} configuration SHA-256`);
  if (hashBytes(record.configuration) !== record.configurationSha256) {
    throw new Error(`${label} configuration SHA-256 does not match its exact text`);
  }
  validateArchives(target, record.archives);
  validateExecutables(target, record.executables);
  validateArchiveExecutables(target, record.archiveExecutables, record.executables);
  validateCapabilities(record.capabilities, label);
  if (!deepEqual(record.source, ffmpegSources.source)) {
    throw new Error(`${label} source archive/signature differs from reviewed source`);
  }
  immutableHttpsUrl(record.source.url, `${label} source URL`);
  immutableHttpsUrl(record.source.signatureUrl, `${label} signature URL`);
  assertSha256(record.source.sha256, `${label} source SHA-256`);
  assertSha256(record.source.signatureSha256, `${label} signature SHA-256`);
  const expectedEvidence = target === "win32-x64"
    ? "resources/third-party/ffmpeg/build/windows-gyan-8.0.1.json"
    : "resources/third-party/ffmpeg/build/macos-405af6c.json";
  if (record.buildEvidence !== expectedEvidence) {
    throw new Error(`${label} build evidence must be ${expectedEvidence}`);
  }
  if (record.sourceManifest !== "resources/third-party/ffmpeg/source-manifest.json") {
    throw new Error(`${label} source manifest path is not approved`);
  }
  const expectedNotices = [
    "resources/third-party/ffmpeg/NOTICE.md",
    "resources/third-party/ffmpeg/GPL-3.0.txt",
    "resources/third-party/ffmpeg/SOURCE.md",
  ];
  if (!arraysEqual(record.notices, expectedNotices)) {
    throw new Error(`${label} notice inventory differs from the approved payload`);
  }
  validateProbe(target, record.probe);
}

function validateArchives(target, archives) {
  if (!Array.isArray(archives) || !deepEqual(archives, ffmpegSources[target].archives)) {
    throw new Error(`runtime manifest ${target} archives differ from reviewed immutable sources`);
  }
  for (const archive of archives) {
    immutableHttpsUrl(archive.url, `${target} archive URL`);
    validateRedirectOrigins(archive.redirectOrigins ?? []);
    assertSha256(archive.sha256, `${target} archive SHA-256`);
  }
}

function validateExecutables(target, executables) {
  assertObject(executables, `${target} executables`);
  assertExactKeys(executables, ["ffmpeg", "ffprobe"], `${target} executables`);
  const expectedNames = target === "win32-x64"
    ? { ffmpeg: "ffmpeg.exe", ffprobe: "ffprobe.exe" }
    : { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
  for (const key of ["ffmpeg", "ffprobe"]) {
    const executable = executables[key];
    assertObject(executable, `${target} ${key}`);
    assertExactKeys(executable, ["name", "sha256"], `${target} ${key}`);
    if (executable.name !== expectedNames[key]) {
      throw new Error(`${target} ${key} must use platform executable name ${expectedNames[key]}`);
    }
    assertSha256(executable.sha256, `${target} ${key} SHA-256`);
    if (
      target !== "win32-x64" &&
      executable.sha256 !== ffmpegSources[target].executables[key]
    ) {
      throw new Error(`${target} ${key} SHA-256 differs from the approved plan`);
    }
  }
}

function validateArchiveExecutables(target, archiveExecutables, executables) {
  if (!Array.isArray(archiveExecutables)) {
    throw new Error(`${target} archive executable inventory must be an array`);
  }
  const expected = target === "win32-x64"
    ? [
        [
          "ffmpeg-8.0.1-essentials_build.zip",
          "ffmpeg-8.0.1-essentials_build/bin/ffmpeg.exe",
          "ffmpeg.exe",
        ],
        [
          "ffmpeg-8.0.1-essentials_build.zip",
          "ffmpeg-8.0.1-essentials_build/bin/ffplay.exe",
          null,
        ],
        [
          "ffmpeg-8.0.1-essentials_build.zip",
          "ffmpeg-8.0.1-essentials_build/bin/ffprobe.exe",
          "ffprobe.exe",
        ],
      ]
    : [
        ["ffmpeg.zip", "ffmpeg", "ffmpeg"],
        ["ffprobe.zip", "ffprobe", "ffprobe"],
      ];
  if (archiveExecutables.length !== expected.length) {
    throw new Error(`${target} archive executable inventory has the wrong size`);
  }
  for (let index = 0; index < expected.length; index += 1) {
    const entry = archiveExecutables[index];
    assertObject(entry, `${target} archive executable ${index}`);
    assertExactKeys(
      entry,
      ["archiveName", "installAs", "path", "sha256"],
      `${target} archive executable ${index}`,
    );
    const [archiveName, path, installAs] = expected[index];
    if (
      entry.archiveName !== archiveName ||
      entry.path !== path ||
      entry.installAs !== installAs
    ) {
      throw new Error(`${target} archive executable inventory differs from reviewed paths`);
    }
    assertSha256(entry.sha256, `${target} archive executable ${entry.path} SHA-256`);
    if (installAs !== null) {
      const key = executableKey(installAs);
      if (entry.sha256 !== executables[key].sha256) {
        throw new Error(`${target} installed and archive SHA-256 differ for ${installAs}`);
      }
    }
  }
}

function validateCapabilities(capabilities, label) {
  assertObject(capabilities, `${label} capabilities`);
  assertExactKeys(
    capabilities,
    ["decoders", "encoders", "ffprobeJson", "filters", "inputs"],
    `${label} capabilities`,
  );
  for (const [key, required] of Object.entries(REQUIRED_CAPABILITIES)) {
    if (!Array.isArray(capabilities[key])) {
      throw new Error(`${label} capability ${key} must be an array`);
    }
    for (const capability of required) {
      if (!capabilities[key].includes(capability)) {
        throw new Error(`${label} is missing required ${key} capability ${capability}`);
      }
    }
  }
  if (capabilities.ffprobeJson !== true) {
    throw new Error(`${label} must prove ffprobe JSON output`);
  }
}

function validateProbe(target, probe) {
  assertObject(probe, `${target} probe`);
  if (target === "darwin-x64") {
    assertExactKeys(probe, ["executed", "mode", "versionOutput"], `${target} probe`);
    if (
      probe.executed !== true ||
      probe.mode !== "native" ||
      typeof probe.versionOutput !== "string" ||
      !probe.versionOutput.includes("ffmpeg version 8.0.1")
    ) {
      throw new Error(`${target} must contain the native FFmpeg 8.0.1 probe`);
    }
    return;
  }
  assertExactKeys(probe, ["evidence", "executed", "mode"], `${target} probe`);
  if (
    probe.executed !== false ||
    probe.mode !== "provider-evidence" ||
    typeof probe.evidence !== "string" ||
    probe.evidence.length === 0
  ) {
    throw new Error(`${target} must use provider evidence without invented probe output`);
  }
}

async function inspectZip(zip, maxEntryBytes) {
  const entries = [];
  const normalizedNames = new Set();
  let totalUncompressedBytes = 0;
  for await (const entry of zip.eachEntry()) {
    const metadata = validateZipEntry(entry, decodeZipName(entry.fileName), maxEntryBytes);
    if (normalizedNames.has(metadata.path)) {
      throw new Error(`ZIP has duplicate normalized name: ${metadata.path}`);
    }
    normalizedNames.add(metadata.path);
    totalUncompressedBytes += metadata.uncompressedSize;
    if (totalUncompressedBytes > maxEntryBytes) {
      throw new Error(`ZIP entries exceed the ${formatMebibytes(maxEntryBytes)} limit`);
    }
    entries.push({ entry, metadata });
  }
  return entries;
}

async function extractRegularEntry(zip, entry, metadata, path) {
  const source = await zip.openReadStreamPromise(entry);
  const destination = createWriteStream(path, {
    flags: "wx",
    mode: metadata.executableCandidate ? 0o700 : 0o600,
  });
  await pipeline(source, async function* validateSize(chunks) {
    let size = 0;
    for await (const chunk of chunks) {
      size += chunk.length;
      if (size > metadata.uncompressedSize) {
        throw new Error(`ZIP entry exceeds its reviewed size: ${metadata.path}`);
      }
      yield chunk;
    }
    if (size !== metadata.uncompressedSize) {
      throw new Error(`ZIP entry differs from its reviewed size: ${metadata.path}`);
    }
  }, destination);
}

function decodeZipName(value) {
  if (!Buffer.isBuffer(value)) {
    throw new Error("ZIP entry name was not provided as raw bytes");
  }
  if (value.includes(0)) {
    throw new Error("ZIP entry name contains NUL");
  }
  if (value.every((byte) => byte < 0x80)) {
    return value.toString("ascii");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    throw new Error("ZIP entry name is not valid UTF-8");
  }
}

function validateZipEntry(entry, name, maxEntryBytes) {
  if (name.includes("\\")) {
    throw new Error(`ZIP entry contains a backslash: ${name}`);
  }
  if (name.startsWith("/") || /^[A-Za-z]:/u.test(name)) {
    throw new Error(`ZIP entry uses an absolute path: ${name}`);
  }
  const segments = name.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) {
    throw new Error(`ZIP entry contains traversal: ${name}`);
  }
  if (segments.some((segment) =>
    /[\u0001-\u001f<>:"|?*]|[ .]$/u.test(segment) ||
    /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu.test(segment)
  )) {
    throw new Error(`ZIP entry is not a portable file path: ${name}`);
  }
  const normalized = segments.join("/");
  if (normalized === "") {
    throw new Error(`ZIP entry has an empty normalized path: ${name}`);
  }
  if (
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.uncompressedSize < 0 ||
    entry.uncompressedSize > maxEntryBytes
  ) {
    throw new Error(
      `ZIP entry exceeds the ${formatMebibytes(maxEntryBytes)} limit: ${normalized}`,
    );
  }
  if (!Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0) {
    throw new Error(`ZIP entry has an invalid compressed size: ${normalized}`);
  }
  if (![0, 8].includes(entry.compressionMethod)) {
    throw new Error(`ZIP entry uses unsupported compression: ${normalized}`);
  }
  if (entry.isEncrypted()) {
    throw new Error(`ZIP entry is encrypted: ${normalized}`);
  }

  const madeBy = entry.versionMadeBy >>> 8;
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const fileType = mode & 0o170000;
  const directory =
    name.endsWith("/") ||
    fileType === 0o040000 ||
    (madeBy === 0 && entry.externalFileAttributes === 16);
  if (directory) {
    if (fileType !== 0 && fileType !== 0o040000) {
      throw new Error(`ZIP entry is not a regular file or directory: ${normalized}`);
    }
  } else if (fileType !== 0 && fileType !== 0o100000) {
    throw new Error(`ZIP entry is not a regular file: ${normalized}`);
  }
  const executableCandidate = !directory && (
    /^(?:ffmpeg|ffplay|ffprobe)(?:\.exe)?$/iu.test(basename(normalized)) ||
    basename(normalized).toLowerCase().endsWith(".exe") ||
    (mode & 0o111) !== 0
  );
  return Object.freeze({
    compressedSize: entry.compressedSize,
    directory,
    executableCandidate,
    path: normalized.normalize("NFC"),
    uncompressedSize: entry.uncompressedSize,
  });
}

async function regularFileInventory(root) {
  const files = [];
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink()) {
        throw new Error(`Extracted ZIP entry is not a regular file: ${relative(root, path)}`);
      }
      if (metadata.isDirectory()) {
        await visit(path);
      } else if (metadata.isFile()) {
        files.push(relative(root, path).split("\\").join("/").normalize("NFC"));
      } else {
        throw new Error(`Extracted ZIP entry is not a regular file: ${relative(root, path)}`);
      }
    }
  }
  await visit(root);
  return files.sort();
}

function executableKey(path) {
  const name = basename(path).toLowerCase();
  if (name === "ffmpeg" || name === "ffmpeg.exe") {
    return "ffmpeg";
  }
  if (name === "ffprobe" || name === "ffprobe.exe") {
    return "ffprobe";
  }
  throw new Error(`Unexpected executable path ${path}`);
}

async function verifyInstalledTarget(root, record, canonicalManifest) {
  const expectedNames = [
    record.executables.ffmpeg.name,
    record.executables.ffprobe.name,
    "manifest.json",
  ].sort();
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries.map((entry) => entry.name).sort();
  if (!arraysEqual(names, expectedNames) || entries.some((entry) => !entry.isFile())) {
    throw new Error(
      `Installed runtime inventory must be exactly ${expectedNames.join(", ")}; received ${names.join(", ")}`,
    );
  }
  const installedManifest = await readFile(join(root, "manifest.json"), "utf8");
  if (installedManifest !== canonicalManifest) {
    throw new Error("Installed cache manifest differs from the exact canonical cache manifest");
  }
  for (const key of ["ffmpeg", "ffprobe"]) {
    const executable = record.executables[key];
    const path = join(root, executable.name);
    if ((await hashFile(path)) !== executable.sha256) {
      throw new Error(`Installed ${executable.name} SHA-256 differs from reviewed manifest`);
    }
    if (!executable.name.endsWith(".exe") && ((await stat(path)).mode & 0o777) !== 0o755) {
      throw new Error(`Installed ${executable.name} mode must be 0755`);
    }
  }
}

async function hashFile(path) {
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

async function writeSyncedFile(path, contents, mode) {
  const file = await open(path, "wx", mode);
  try {
    await file.writeFile(contents, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function copySyncedFile(source, destination, options = {}) {
  const {
    chmodFile = chmod,
    copyFileBytes = copyFile,
    mode = null,
    openFile = open,
  } = options;
  await copyFileBytes(source, destination);
  if (mode !== null) {
    await chmodFile(destination, mode);
  }
  const file = await openFile(destination, "r+");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function syncDirectory(path, options = {}) {
  const {
    openDirectory = open,
    platform = process.platform,
  } = options;
  // Windows does not support a portable directory flush through a read-only
  // Node file handle. File fsync plus same-volume atomic rename is the durable
  // strategy there; other platforms additionally fsync the parent directory.
  if (platform === "win32") {
    return "file-fsync-atomic-rename-no-directory-fsync";
  }
  const directory = await openDirectory(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
  return "file-fsync-atomic-rename-directory-fsync";
}

function immutableHttpsUrl(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    /(?:^|[/_.-])(?:latest|main|master|head)(?:[/_.-]|$)/iu.test(url.pathname)
  ) {
    throw new Error(`${label} must be an immutable reviewed HTTPS URL`);
  }
  return url;
}

function redirectTargetUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Archive redirect target must be a valid URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(`Archive has an unapproved redirect origin: ${url.origin}`);
  }
  return url;
}

function validateRedirectOrigins(values) {
  if (!Array.isArray(values) || values.length > 3) {
    throw new Error("Archive redirect origins must be an array of at most 3 origins");
  }
  const origins = values.map((value) => {
    const url = immutableHttpsUrl(value, "archive redirect origin");
    if (url.href !== url.origin + "/") {
      throw new Error("Archive redirect origin must not include a path");
    }
    return url.origin;
  });
  if (new Set(origins).size !== origins.length) {
    throw new Error("Archive redirect origins must be unique");
  }
  return origins;
}

function normalizeExpectedArchivePath(path) {
  if (typeof path !== "string" || path === "" || path.includes("\\")) {
    throw new Error(`Invalid expected archive path ${path}`);
  }
  return path.split("/").filter((segment) => segment !== "" && segment !== ".").join("/").normalize("NFC");
}

function parseJson(contents, path) {
  try {
    return JSON.parse(contents.toString("utf8"));
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${errorMessage(error)}`);
  }
}

function sortedJson(value) {
  return `${JSON.stringify(sortValue(value), null, 2)}\n`;
}

function sortValue(value) {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, sortValue(child)]),
    );
  }
  return value;
}

function assertTarget(target) {
  if (!FIXED_TARGETS.includes(target)) {
    throw new Error(`Unknown target ${String(target)}; expected ${FIXED_TARGETS.join(", ")}`);
  }
}

function assertObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
}

function assertExactKeys(value, expectedKeys, label) {
  const actualKeys = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  if (!arraysEqual(actualKeys, expected)) {
    throw new Error(`${label} keys must be exactly ${expected.join(", ")}`);
  }
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest`);
  }
}

function arraysEqual(left, right) {
  return Array.isArray(left) && Array.isArray(right) &&
    left.length === right.length && left.every((value, index) => value === right[index]);
}

function deepEqual(left, right) {
  return JSON.stringify(sortValue(left)) === JSON.stringify(sortValue(right));
}

function hashBytes(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function formatMebibytes(bytes) {
  return `${bytes / (1024 * 1024)} MiB`;
}

async function pathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseTargetArgument(argv) {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  if (args.length !== 2 || args[0] !== "--target") {
    throw new Error(
      "Usage: node scripts/provision-ffmpeg.mjs --target <darwin-x64|darwin-arm64|win32-x64>",
    );
  }
  return args[1];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void provisionRuntime(parseTargetArgument(process.argv.slice(2)))
    .then((targetRoot) => process.stdout.write(`Provisioned FFmpeg runtime at ${targetRoot}\n`))
    .catch((error) => {
      process.stderr.write(`${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
}
