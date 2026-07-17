import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { ffmpegSources } from "./ffmpeg-sources.mjs";
import {
  downloadBounded,
  extractAuditedZip,
  ffmpegRuntimeManifestSchema,
} from "./provision-ffmpeg.mjs";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const defaultManifestPath = join(
  repositoryRoot,
  "resources",
  "runtime",
  "ffmpeg",
  "manifest.json",
);
const defaultSourceManifestPath = join(
  repositoryRoot,
  "resources",
  "third-party",
  "ffmpeg",
  "source-manifest.json",
);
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
const MAX_PROVIDER_TEXT_BYTES = 2 * 1024 * 1024;

export async function adoptRuntime(target, options = {}) {
  const {
    env = process.env,
    fetchImpl = globalThis.fetch,
    manifestPath = defaultManifestPath,
    sourceManifestPath = defaultSourceManifestPath,
    temporaryRoot = tmpdir(),
  } = options;
  if (env.ONEPIX_ADOPT_FFMPEG !== "1") {
    throw new Error("FFmpeg adoption requires explicit ONEPIX_ADOPT_FFMPEG=1");
  }
  assertTarget(target);

  const sourceManifest = parseJson(
    await readFile(sourceManifestPath),
    sourceManifestPath,
  );
  const buildEvidencePath = join(repositoryRoot, buildEvidenceFor(target));
  const buildEvidence = parseJson(
    await readFile(buildEvidencePath),
    buildEvidencePath,
  );
  validateSourceCoverage(sourceManifest, buildEvidence, target);

  const operationRoot = await mkdtemp(join(temporaryRoot, `onepix-ffmpeg-adopt-${target}-`));
  try {
    const adopted = await adoptArchives(target, operationRoot, fetchImpl);
    const executableEvidence = await inspectExecutables(target, adopted.executables);
    const providerFiles = [
      ...await collectProviderFiles(adopted.extractedRoots),
      ...await downloadProviderFiles(target, buildEvidence, operationRoot, fetchImpl),
    ].sort((left, right) => left.path.localeCompare(right.path));
    validateBuildEvidence(target, buildEvidence, executableEvidence, providerFiles);

    const record = {
      archives: ffmpegSources[target].archives,
      archiveExecutables: adopted.archiveExecutables,
      buildEvidence: buildEvidenceFor(target),
      capabilities: proveCapabilities(executableEvidence.printableEvidence),
      configuration: executableEvidence.configuration,
      configurationSha256: hashBytes(executableEvidence.configuration),
      effectiveLicense: "GPL-3.0-or-later",
      executables: {
        ffmpeg: {
          name: platformExecutableName(target, "ffmpeg"),
          sha256: adopted.executables.ffmpeg.sha256,
        },
        ffprobe: {
          name: platformExecutableName(target, "ffprobe"),
          sha256: adopted.executables.ffprobe.sha256,
        },
      },
      ffmpegVersion: "8.0.1",
      ffprobeVersion: "8.0.1",
      notices: [
        "resources/third-party/ffmpeg/NOTICE.md",
        "resources/third-party/ffmpeg/GPL-3.0.txt",
        "resources/third-party/ffmpeg/SOURCE.md",
      ],
      probe: executableEvidence.probe,
      source: ffmpegSources.source,
      sourceManifest: "resources/third-party/ffmpeg/source-manifest.json",
    };
    const proposedManifest = await loadProposedManifest(manifestPath);
    proposedManifest.targets[target] = record;
    if (Object.keys(proposedManifest.targets).length === FIXED_TARGETS.length) {
      ffmpegRuntimeManifestSchema.parse(proposedManifest);
    }
    await atomicWriteJson(manifestPath, proposedManifest);
    return Object.freeze({
      executableHashes: Object.freeze({
        ffmpeg: adopted.executables.ffmpeg.sha256,
        ffprobe: adopted.executables.ffprobe.sha256,
      }),
      manifestPath,
      target,
    });
  } finally {
    await rm(operationRoot, { force: true, recursive: true });
  }
}

async function adoptArchives(target, operationRoot, fetchImpl) {
  const executables = {};
  const archiveExecutables = [];
  const extractedRoots = [];
  for (const archive of ffmpegSources[target].archives) {
    const archivePath = join(operationRoot, "downloads", archive.name);
    await downloadBounded(archive.url, archivePath, {
      expectedSha256: archive.sha256,
      fetchImpl,
    });
    const extractedRoot = join(operationRoot, "extracted", archive.name);
    const expectedExecutables = reviewedArchiveExecutablePaths(target, archive.name);
    await extractAuditedZip(archivePath, extractedRoot, { expectedExecutables });
    extractedRoots.push(extractedRoot);
    for (const archiveExecutable of expectedExecutables) {
      const key = executableKey(archiveExecutable);
      const path = join(extractedRoot, ...archiveExecutable.split("/"));
      const digest = await hashFile(path);
      const installAs = key === "ffplay" ? null : platformExecutableName(target, key);
      archiveExecutables.push(Object.freeze({
        archiveName: archive.name,
        installAs,
        path: archiveExecutable,
        sha256: digest,
      }));
      if (key === "ffplay") {
        continue;
      }
      if (
        target !== "win32-x64" &&
        digest !== ffmpegSources[target].executables[key]
      ) {
        throw new Error(
          `${target} ${key} SHA-256 differs from approved plan: ${digest}`,
        );
      }
      executables[key] = Object.freeze({ path, sha256: digest });
    }
  }
  if (Object.keys(executables).sort().join(",") !== "ffmpeg,ffprobe") {
    throw new Error(`Adoption did not find the exact FFmpeg executable pair for ${target}`);
  }
  return Object.freeze({
    archiveExecutables: Object.freeze(
      archiveExecutables.sort((left, right) => left.path.localeCompare(right.path)),
    ),
    executables: Object.freeze(executables),
    extractedRoots,
  });
}

async function inspectExecutables(target, executables) {
  const [ffmpegBytes, ffprobeBytes] = await Promise.all([
    readFile(executables.ffmpeg.path),
    readFile(executables.ffprobe.path),
  ]);
  validateArchitecture(target, ffmpegBytes, "ffmpeg");
  validateArchitecture(target, ffprobeBytes, "ffprobe");

  if (isNativeTarget(target)) {
    const [ffmpegVersion, ffprobeVersion] = await Promise.all([
      runVersion(executables.ffmpeg.path),
      runVersion(executables.ffprobe.path),
    ]);
    validateVersionOutput(ffmpegVersion, "ffmpeg");
    validateVersionOutput(ffprobeVersion, "ffprobe");
    const configuration = configurationFromVersion(ffmpegVersion);
    if (configurationFromVersion(ffprobeVersion) !== configuration) {
      throw new Error("Native FFmpeg and ffprobe configurations differ");
    }
    return Object.freeze({
      configuration,
      printableEvidence: `${printableStrings(ffmpegBytes)}\n${printableStrings(ffprobeBytes)}`,
      probe: Object.freeze({
        executed: true,
        mode: "native",
        versionOutput: ffmpegVersion.trim(),
      }),
    });
  }

  const ffmpegStrings = printableStrings(ffmpegBytes);
  const ffprobeStrings = printableStrings(ffprobeBytes);
  const ffmpegConfiguration = embeddedConfiguration(ffmpegStrings, "ffmpeg");
  const ffprobeConfiguration = embeddedConfiguration(ffprobeStrings, "ffprobe");
  if (ffmpegConfiguration !== ffprobeConfiguration) {
    throw new Error(`Foreign ${target} FFmpeg and ffprobe embedded configurations differ`);
  }
  requireEmbeddedVersion(ffmpegStrings, "ffmpeg");
  requireEmbeddedVersion(ffprobeStrings, "ffprobe");
  return Object.freeze({
    configuration: ffmpegConfiguration,
    printableEvidence: `${ffmpegStrings}\n${ffprobeStrings}`,
    probe: Object.freeze({
      evidence: "version and configuration strings extracted from the fixed provider archive",
      executed: false,
      mode: "provider-evidence",
    }),
  });
}

async function runVersion(executable) {
  const { stdout, stderr } = await execFileAsync(executable, ["-version"], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    shell: false,
    timeout: 20_000,
  });
  return `${stdout}${stderr}`;
}

function validateVersionOutput(output, executableName) {
  if (!new RegExp(`^${executableName} version 8\\.0\\.1(?:[\\s-]|$)`, "mu").test(output)) {
    throw new Error(`${executableName} did not report exact version 8.0.1`);
  }
}

function configurationFromVersion(output) {
  const match = output.match(/^configuration:\s+(.+)$/mu);
  if (match === null) {
    throw new Error("Native -version output omitted configuration");
  }
  return validateConfiguration(match[1].trim());
}

function embeddedConfiguration(strings, executableName) {
  const candidates = strings
    .split("\n")
    .filter((value) => value.includes("--enable-gpl"))
    .map((value) => value.slice(value.indexOf("--")))
    .sort((left, right) => right.length - left.length);
  if (candidates.length === 0) {
    throw new Error(`${executableName} omitted embedded GPL configuration evidence`);
  }
  return validateConfiguration(candidates[0].trim());
}

function validateConfiguration(configuration) {
  if (!configuration.includes("--enable-gpl")) {
    throw new Error("FFmpeg configuration does not enable GPL");
  }
  if (/(?:^|\s)--enable-nonfree(?:\s|$)/u.test(configuration)) {
    throw new Error("FFmpeg configuration enables forbidden nonfree components");
  }
  if (!configuration.includes("--enable-libx264")) {
    throw new Error("FFmpeg configuration does not enable required libx264");
  }
  return configuration;
}

function requireEmbeddedVersion(strings, executableName) {
  if (!strings.split("\n").some((value) => /(?:^|[^0-9])8\.0\.1(?:[^0-9]|$)/u.test(value))) {
    throw new Error(`${executableName} omitted embedded FFmpeg 8.0.1 evidence`);
  }
}

function proveCapabilities(printableEvidence) {
  for (const capabilities of Object.values(REQUIRED_CAPABILITIES)) {
    for (const capability of capabilities) {
      const escaped = capability.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      if (!new RegExp(`(?:^|[^A-Za-z0-9_])${escaped}(?:[^A-Za-z0-9_]|$)`, "mu").test(printableEvidence)) {
        throw new Error(`Provider executable evidence omitted required capability ${capability}`);
      }
    }
  }
  if (!/(?:^|\n)json(?:\n|$)|JSON/u.test(printableEvidence)) {
    throw new Error("Provider ffprobe evidence omitted JSON output support");
  }
  return Object.freeze({
    decoders: [...REQUIRED_CAPABILITIES.decoders],
    encoders: [...REQUIRED_CAPABILITIES.encoders],
    ffprobeJson: true,
    filters: [...REQUIRED_CAPABILITIES.filters],
    inputs: [...REQUIRED_CAPABILITIES.inputs],
  });
}

function printableStrings(buffer) {
  const strings = [];
  let start = -1;
  for (let index = 0; index <= buffer.length; index += 1) {
    const byte = index < buffer.length ? buffer[index] : 0;
    const printable = byte === 0x09 || (byte >= 0x20 && byte <= 0x7e);
    if (printable && start === -1) {
      start = index;
    } else if (!printable && start !== -1) {
      if (index - start >= 4) {
        strings.push(buffer.toString("utf8", start, index));
      }
      start = -1;
    }
  }
  return strings.join("\n");
}

function validateArchitecture(target, buffer, executableName) {
  if (target.startsWith("darwin-")) {
    if (buffer.length < 8 || buffer.readUInt32LE(0) !== 0xfeedfacf) {
      throw new Error(`${target} ${executableName} is not a 64-bit Mach-O executable`);
    }
    const expectedCpu = target === "darwin-x64" ? 0x01000007 : 0x0100000c;
    if (buffer.readUInt32LE(4) !== expectedCpu) {
      throw new Error(`${target} ${executableName} has the wrong Mach-O architecture`);
    }
    return;
  }
  if (buffer.length < 0x40 || buffer.toString("ascii", 0, 2) !== "MZ") {
    throw new Error(`${target} ${executableName} is not a PE executable`);
  }
  const peOffset = buffer.readUInt32LE(0x3c);
  if (
    peOffset + 6 > buffer.length ||
    buffer.toString("ascii", peOffset, peOffset + 4) !== "PE\0\0" ||
    buffer.readUInt16LE(peOffset + 4) !== 0x8664
  ) {
    throw new Error(`${target} ${executableName} has the wrong PE architecture`);
  }
}

function isNativeTarget(target) {
  return target === `${process.platform}-${process.arch}`;
}

async function collectProviderFiles(roots) {
  const files = [];
  for (const root of roots) {
    for (const path of await filesBelow(root)) {
      if (!/^(?:readme|versions?|configuration)(?:\..*)?$/iu.test(basename(path))) {
        continue;
      }
      const metadata = await stat(path);
      if (metadata.size > MAX_PROVIDER_TEXT_BYTES) {
        throw new Error(`Provider evidence file is oversized: ${relative(root, path)}`);
      }
      const contents = await readFile(path);
      files.push({
        path: relative(root, path).split("\\").join("/"),
        sha256: hashBytes(contents),
      });
    }
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

async function downloadProviderFiles(target, buildEvidence, operationRoot, fetchImpl) {
  const targetEvidence = buildEvidence.targets?.[target] ?? buildEvidence;
  const downloads = targetEvidence.providerDownloads ?? [];
  if (!Array.isArray(downloads)) {
    throw new Error(`${target} providerDownloads evidence must be an array`);
  }
  const files = [];
  for (const download of downloads) {
    if (
      download === null ||
      typeof download !== "object" ||
      typeof download.path !== "string" ||
      basename(download.path) !== download.path ||
      typeof download.url !== "string" ||
      typeof download.sha256 !== "string" ||
      !SHA256.test(download.sha256)
    ) {
      throw new Error(`${target} has invalid provider download evidence`);
    }
    const path = join(operationRoot, "provider-evidence", download.path);
    await downloadBounded(download.url, path, {
      expectedSha256: download.sha256,
      fetchImpl,
      maxBytes: MAX_PROVIDER_TEXT_BYTES,
    });
    files.push({ path: download.path, sha256: download.sha256 });
  }
  return files;
}

async function filesBelow(root) {
  const results = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(root, entry.name);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) {
      throw new Error(`Provider archive produced a symbolic link: ${relative(root, path)}`);
    }
    if (metadata.isDirectory()) {
      results.push(...await filesBelow(path));
    } else if (metadata.isFile()) {
      results.push(path);
    } else {
      throw new Error(`Provider archive produced a non-regular file: ${relative(root, path)}`);
    }
  }
  return results;
}

function validateBuildEvidence(target, evidence, executableEvidence, providerFiles) {
  const targetEvidence = evidence.targets?.[target] ?? evidence;
  if (
    evidence?.schemaVersion !== 1 ||
    evidence?.ffmpegVersion !== "8.0.1" ||
    typeof targetEvidence.configuration !== "string" ||
    targetEvidence.configuration !== executableEvidence.configuration ||
    targetEvidence.configurationSha256 !== hashBytes(targetEvidence.configuration)
  ) {
    throw new Error(`${target} executable facts differ from committed build evidence`);
  }
  if (JSON.stringify(targetEvidence.providerFiles ?? []) !== JSON.stringify(providerFiles)) {
    throw new Error(`${target} provider README/configuration evidence differs from reviewed hashes`);
  }
  validateConfiguration(targetEvidence.configuration);
}

function validateSourceCoverage(sourceManifest, buildEvidence, target) {
  if (
    sourceManifest?.schemaVersion !== 1 ||
    sourceManifest?.ffmpegVersion !== "8.0.1" ||
    !Array.isArray(sourceManifest.components) ||
    !Array.isArray(buildEvidence?.staticComponents) ||
    buildEvidence.staticComponents.length === 0
  ) {
    throw new Error(`${target} corresponding-source evidence is incomplete`);
  }
  const components = new Map(sourceManifest.components.map((component) => [component.id, component]));
  for (const id of buildEvidence.staticComponents) {
    const component = components.get(id);
    if (
      component === undefined ||
      component.id !== id ||
      typeof component.name !== "string" || component.name === "" ||
      typeof component.version !== "string" || component.version === "" ||
      typeof component.license !== "string" || component.license === "" ||
      typeof component.sourceUrl !== "string" || !isImmutableHttpsUrl(component.sourceUrl) ||
      typeof component.sourceSha256 !== "string" || !SHA256.test(component.sourceSha256) ||
      typeof component.buildScript !== "string" || component.buildScript === ""
    ) {
      throw new Error(`${target} lacks corresponding-source metadata for ${id}`);
    }
  }
}

function isImmutableHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.search === "" &&
      url.hash === "" &&
      !/(?:^|[/_.-])(?:latest|main|master|head)(?:[/_.-]|$)/iu.test(url.pathname);
  } catch {
    return false;
  }
}

async function loadProposedManifest(path) {
  let value;
  try {
    value = parseJson(await readFile(path), path);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
    return { ffmpegVersion: "8.0.1", schemaVersion: 1, targets: {} };
  }
  if (
    value?.schemaVersion !== 1 ||
    value?.ffmpegVersion !== "8.0.1" ||
    value.targets === null ||
    typeof value.targets !== "object" ||
    Array.isArray(value.targets) ||
    Object.keys(value.targets).some((target) => !FIXED_TARGETS.includes(target))
  ) {
    throw new Error("Existing proposed FFmpeg manifest is not a safe adoption base");
  }
  return value;
}

async function atomicWriteJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = join(
    dirname(path),
    `.manifest-${process.pid}-${randomBytes(8).toString("hex")}.tmp`,
  );
  const file = await open(temporaryPath, "wx", 0o644);
  try {
    await file.writeFile(sortedJson(value), "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    await rename(temporaryPath, path);
    await syncDirectory(dirname(path));
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

function reviewedArchiveExecutablePaths(target, archiveName) {
  if (target === "win32-x64") {
    const topLevel = archiveName.replace(/\.zip$/u, "");
    return [
      `${topLevel}/bin/ffmpeg.exe`,
      `${topLevel}/bin/ffplay.exe`,
      `${topLevel}/bin/ffprobe.exe`,
    ];
  }
  if (archiveName === "ffmpeg.zip") {
    return ["ffmpeg"];
  }
  if (archiveName === "ffprobe.zip") {
    return ["ffprobe"];
  }
  throw new Error(`Unexpected archive ${archiveName} for ${target}`);
}

function executableKey(path) {
  const name = basename(path).toLowerCase();
  if (name === "ffmpeg" || name === "ffmpeg.exe") {
    return "ffmpeg";
  }
  if (name === "ffprobe" || name === "ffprobe.exe") {
    return "ffprobe";
  }
  if (name === "ffplay" || name === "ffplay.exe") {
    return "ffplay";
  }
  throw new Error(`Unexpected executable path ${path}`);
}

function platformExecutableName(target, executable) {
  return target === "win32-x64" ? `${executable}.exe` : executable;
}

function buildEvidenceFor(target) {
  return target === "win32-x64"
    ? "resources/third-party/ffmpeg/build/windows-gyan-8.0.1.json"
    : "resources/third-party/ffmpeg/build/macos-405af6c.json";
}

function assertTarget(target) {
  if (!FIXED_TARGETS.includes(target)) {
    throw new Error(`Unknown target ${String(target)}; expected ${FIXED_TARGETS.join(", ")}`);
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

function hashBytes(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function parseJson(contents, path) {
  try {
    return JSON.parse(contents.toString("utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw error;
    }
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

async function syncDirectory(path) {
  const directory = await open(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseTargetArgument(argv) {
  if (argv.length !== 2 || argv[0] !== "--target") {
    throw new Error(
      "Usage: node scripts/adopt-ffmpeg-runtime.mjs --target <darwin-x64|darwin-arm64|win32-x64>",
    );
  }
  return argv[1];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void adoptRuntime(parseTargetArgument(process.argv.slice(2)))
    .then(({ executableHashes, target }) => {
      process.stdout.write(
        `Adopted ${target}: ffmpeg ${executableHashes.ffmpeg}, ffprobe ${executableHashes.ffprobe}\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(`${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
}
