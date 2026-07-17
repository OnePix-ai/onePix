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
  syncDirectory,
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
    validateSourceCoverage(sourceManifest, buildEvidence, target, providerFiles);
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
        contents: contents.toString("utf8"),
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
    files.push({
      contents: await readFile(path, "utf8"),
      path: download.path,
      sha256: download.sha256,
    });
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
  const providerFileRecords = providerFiles.map(({ path, sha256 }) => ({ path, sha256 }));
  if (
    JSON.stringify(targetEvidence.providerFiles ?? []) !==
    JSON.stringify(providerFileRecords)
  ) {
    throw new Error(`${target} provider README/configuration evidence differs from reviewed hashes`);
  }
  validateConfiguration(targetEvidence.configuration);
  if (target === "win32-x64") {
    if (!Array.isArray(targetEvidence.executableVersionEvidence)) {
      throw new Error(`${target} executable component version evidence is incomplete`);
    }
    for (const component of targetEvidence.executableVersionEvidence) {
      if (
        component === null ||
        typeof component !== "object" ||
        typeof component.component !== "string" ||
        typeof component.name !== "string" ||
        component.name === "" ||
        typeof component.version !== "string" ||
        component.version === "" ||
        !executableEvidence.printableEvidence.includes(component.name) ||
        !executableEvidence.printableEvidence.includes(component.version)
      ) {
        throw new Error(
          `${target} executable omitted reviewed component version evidence`,
        );
      }
    }
    for (const component of targetEvidence.embeddedSourceEvidence) {
      for (const symbol of component.symbols) {
        if (!executableEvidence.printableEvidence.includes(symbol)) {
          throw new Error(
            `${target} executable omitted reviewed embedded source evidence for ${component.component}`,
          );
        }
      }
    }
  }
}

export function validateSourceCoverage(
  sourceManifest,
  buildEvidence,
  target,
  providerFiles = [],
) {
  if (
    sourceManifest?.schemaVersion !== 1 ||
    sourceManifest?.ffmpegVersion !== "8.0.1" ||
    !Array.isArray(sourceManifest.components)
  ) {
    throw new Error(`${target} corresponding-source evidence is incomplete`);
  }
  const components = new Map(sourceManifest.components.map((component) => [component.id, component]));
  let sourceComponents;
  if (target === "win32-x64") {
    sourceComponents = validateWindowsSourceInventory(buildEvidence, providerFiles);
    for (const component of sourceManifest.components.filter(
      (candidate) => candidate?.targets?.includes(target),
    )) {
      validateSourceComponent(component, component.id, target, true);
    }
    for (const evidence of buildEvidence.embeddedSourceEvidence) {
      if (components.get(evidence.component)?.version !== evidence.sourceVersion) {
        throw new Error(
          `${target} ${evidence.component} version differs from provider source evidence`,
        );
      }
    }
  } else {
    if (
      !Array.isArray(buildEvidence?.staticComponents) ||
      buildEvidence.staticComponents.length === 0
    ) {
      throw new Error(`${target} corresponding-source evidence is incomplete`);
    }
    sourceComponents = [...buildEvidence.staticComponents];
  }
  for (const id of sourceComponents) {
    const component = components.get(id);
    validateSourceComponent(component, id, target, target === "win32-x64");
  }
  return Object.freeze({
    sourceComponents: Object.freeze([...sourceComponents].sort()),
  });
}

function validateWindowsSourceInventory(buildEvidence, providerFiles) {
  if (
    buildEvidence?.schemaVersion !== 1 ||
    buildEvidence?.ffmpegVersion !== "8.0.1" ||
    !Array.isArray(buildEvidence.externalLibraries) ||
    buildEvidence.externalLibraries.length === 0 ||
    !Array.isArray(buildEvidence.embeddedSourceEvidence) ||
    !Array.isArray(buildEvidence.excludedExternalLibraries) ||
    !Array.isArray(buildEvidence.excludedHardwareInterfaces) ||
    !Array.isArray(buildEvidence.additionalSourceComponents)
  ) {
    throw new Error("win32-x64 provider source inventory evidence is incomplete");
  }
  validateWindowsProviderBuildRecord(
    buildEvidence.providerBuildRecord,
    buildEvidence.archive,
  );
  const externalLibraries = validateProviderEntries(
    buildEvidence.externalLibraries,
    "externalLibraries",
    null,
    buildEvidence.configuration,
  );
  const excludedExternalLibraries = validateProviderEntries(
    buildEvidence.excludedExternalLibraries,
    "excludedExternalLibraries",
    "operating-system-interface",
    buildEvidence.configuration,
  );
  const excludedHardwareInterfaces = validateProviderEntries(
    buildEvidence.excludedHardwareInterfaces,
    "excludedHardwareInterfaces",
    "hardware-interface",
    buildEvidence.configuration,
  );
  const embeddedProviderNames = validateEmbeddedSourceEvidence(
    buildEvidence.embeddedSourceEvidence,
    externalLibraries,
  );
  if (
    JSON.stringify(excludedExternalLibraries.map((entry) => entry.providerName)) !==
    JSON.stringify(["mediafoundation"])
  ) {
    throw new Error("win32-x64 may exclude only the reviewed operating-system interfaces");
  }
  if (
    new Set(buildEvidence.additionalSourceComponents).size !==
      buildEvidence.additionalSourceComponents.length ||
    buildEvidence.additionalSourceComponents.some(
      (id) => typeof id !== "string" || id === "",
    )
  ) {
    throw new Error("win32-x64 additional source component evidence is invalid");
  }

  if (providerFiles.length > 0) {
    const readmes = providerFiles.filter(
      (file) =>
        /(?:^|\/)README\.txt$/u.test(file.path) &&
        typeof file.contents === "string",
    );
    if (readmes.length !== 1) {
      throw new Error("win32-x64 archive must provide exactly one README inventory");
    }
    validateProviderStaticBuild(readmes[0].contents);
    const externalInventory = parseProviderSection(
      readmes[0].contents,
      "External libraries:",
      "External libraries providing hardware acceleration:",
    );
    const hardwareInventory = parseProviderSection(
      readmes[0].contents,
      "External libraries providing hardware acceleration:",
      "Libraries:",
    );
    for (const evidence of buildEvidence.embeddedSourceEvidence) {
      const providerVersion = new RegExp(
        `(?:^|\\r?\\n)${escapeRegExp(evidence.providerVersion)}(?:\\r?\\n|$)`,
        "u",
      );
      if (!providerVersion.test(readmes[0].contents)) {
        throw new Error(
          `win32-x64 provider README omitted ${evidence.providerVersion} source evidence`,
        );
      }
    }
    const reviewedExternal = [
      ...externalLibraries
        .filter((entry) => !embeddedProviderNames.has(entry.providerName))
        .map((entry) => entry.providerName),
      ...excludedExternalLibraries.map((entry) => entry.providerName),
    ].sort();
    const reviewedHardware = [
      ...excludedHardwareInterfaces.map((entry) => entry.providerName),
      ...embeddedProviderNames,
    ].sort();
    if (
      JSON.stringify(reviewedExternal) !== JSON.stringify(externalInventory) ||
      JSON.stringify(reviewedHardware) !== JSON.stringify(hardwareInventory)
    ) {
      throw new Error("win32-x64 provider README inventory differs from source mappings");
    }
  }

  return [
    ...externalLibraries.map((entry) => entry.sourceComponent),
    ...buildEvidence.additionalSourceComponents,
  ].sort();
}

function validateProviderStaticBuild(contents) {
  if (
    !/(?:^|\r?\n)static\s+yes(?:\r?\n|$)/u.test(contents) ||
    !/(?:^|\r?\n)shared\s+no(?:\r?\n|$)/u.test(contents)
  ) {
    throw new Error("win32-x64 provider README must prove a static, non-shared build");
  }
}

function validateEmbeddedSourceEvidence(evidence, externalLibraries) {
  const expectedSymbols = [
    "MFXCreateConfig",
    "MFXEnumImplementations",
    "ONEVPL_DISPATCHER_LOG",
  ];
  if (
    evidence.length !== 1 ||
    evidence[0] === null ||
    typeof evidence[0] !== "object" ||
    JSON.stringify(Object.keys(evidence[0]).sort()) !==
      JSON.stringify([
        "component",
        "providerName",
        "providerVersion",
        "sourceVersion",
        "symbols",
      ]) ||
    evidence[0].component !== "onevpl-windows" ||
    evidence[0].providerName !== "libvpl" ||
    evidence[0].providerVersion !== "VPL 2.15" ||
    evidence[0].sourceVersion !== "2.15.0" ||
    JSON.stringify(evidence[0].symbols) !== JSON.stringify(expectedSymbols)
  ) {
    throw new Error("win32-x64 embedded source evidence is incomplete");
  }
  const mapping = externalLibraries.find(
    (entry) => entry.providerName === evidence[0].providerName,
  );
  if (
    mapping?.sourceComponent !== evidence[0].component ||
    JSON.stringify(mapping.configurationFlags) !== JSON.stringify(["--enable-libvpl"])
  ) {
    throw new Error("win32-x64 embedded source mapping for libvpl is invalid");
  }
  return new Set([evidence[0].providerName]);
}

function validateWindowsProviderBuildRecord(record, archive) {
  if (
    record === null ||
    typeof record !== "object" ||
    record.asset === null ||
    typeof record.asset !== "object" ||
    !Number.isSafeInteger(record.asset.id) ||
    record.asset.id < 1 ||
    record.asset.apiUrl !==
      `https://api.github.com/repos/GyanD/codexffmpeg/releases/assets/${record.asset.id}` ||
    record.asset.digest !== `sha256:${archive?.sha256}` ||
    record.asset.name !== basename(archive?.url ?? "") ||
    !Number.isSafeInteger(record.asset.size) ||
    record.asset.size < 1 ||
    record.release === null ||
    typeof record.release !== "object" ||
    !Number.isSafeInteger(record.release.id) ||
    record.release.id < 1 ||
    record.release.apiUrl !==
      `https://api.github.com/repos/GyanD/codexffmpeg/releases/${record.release.id}` ||
    record.release.tag !== "8.0.1" ||
    record.release.name !== "ffmpeg 8.0.1 builds" ||
    typeof record.release.publishedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(record.release.publishedAt) ||
    typeof record.limitation !== "string" ||
    !/no public provider orchestration scripts/iu.test(record.limitation)
  ) {
    throw new Error("win32-x64 Gyan provider build record is incomplete or mutable");
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function validateProviderEntries(entries, label, exclusionCategory, configuration) {
  if (typeof configuration !== "string") {
    throw new Error(`win32-x64 ${label} configuration evidence is invalid`);
  }
  const providerNames = new Set();
  for (const entry of entries) {
    const excluded = exclusionCategory !== null;
    const expectedKeys = exclusionCategory === null
      ? ["configurationFlags", "providerName", "sourceComponent"]
      : ["category", "configurationFlags", "providerName", "reason"];
    if (
      entry === null ||
      typeof entry !== "object" ||
      JSON.stringify(Object.keys(entry).sort()) !== JSON.stringify(expectedKeys.sort()) ||
      typeof entry.providerName !== "string" ||
      !/^[a-z0-9_]+$/u.test(entry.providerName) ||
      providerNames.has(entry.providerName) ||
      !Array.isArray(entry.configurationFlags) ||
      entry.configurationFlags.some(
        (flag) =>
          typeof flag !== "string" ||
          !/^--enable-[a-z0-9-]+$/u.test(flag) ||
          !configuration.split(/\s+/u).includes(flag),
      )
    ) {
      throw new Error(`win32-x64 ${label} evidence is invalid`);
    }
    providerNames.add(entry.providerName);
    if (
      excluded &&
      (
        entry.category !== exclusionCategory ||
        typeof entry.reason !== "string" ||
        entry.reason === ""
      )
    ) {
      throw new Error(`win32-x64 ${label} exclusion is undocumented`);
    }
    if (!excluded && (typeof entry.sourceComponent !== "string" || entry.sourceComponent === "")) {
      throw new Error(`win32-x64 ${label} source mapping is invalid`);
    }
  }
  const names = entries.map((entry) => entry.providerName);
  if (JSON.stringify(names) !== JSON.stringify([...names].sort())) {
    throw new Error(`win32-x64 ${label} evidence must be sorted`);
  }
  return entries;
}

function parseProviderSection(contents, startMarker, endMarker) {
  const start = contents.indexOf(startMarker);
  const end = contents.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end <= start) {
    throw new Error(`win32-x64 provider README omitted ${startMarker}`);
  }
  const names = contents
    .slice(start + startMarker.length, end)
    .trim()
    .split(/\s+/u)
    .sort();
  if (
    names.length === 0 ||
    new Set(names).size !== names.length ||
    names.some((name) => !/^[a-z0-9_]+$/u.test(name))
  ) {
    throw new Error(`win32-x64 provider README has invalid ${startMarker}`);
  }
  return names;
}

function validateSourceComponent(component, id, target, structuredBuildControl) {
  if (
    component === undefined ||
    component.id !== id ||
    typeof component.name !== "string" || component.name === "" ||
    typeof component.version !== "string" || component.version === "" ||
    typeof component.license !== "string" || component.license === "" ||
    typeof component.sourceUrl !== "string" || !isImmutableHttpsUrl(component.sourceUrl) ||
    typeof component.sourceSha256 !== "string" || !SHA256.test(component.sourceSha256)
  ) {
    throw new Error(`${target} lacks corresponding-source metadata for ${id}`);
  }
  if (!structuredBuildControl) {
    if (typeof component.buildScript !== "string" || component.buildScript === "") {
      throw new Error(`${target} lacks corresponding-source metadata for ${id}`);
    }
    return;
  }
  const buildControl = component.buildScript;
  if (
    buildControl === null ||
    typeof buildControl !== "object" ||
    Array.isArray(buildControl) ||
    JSON.stringify(Object.keys(buildControl).sort()) !==
      JSON.stringify(["archiveSha256", "archiveUrl", "path", "sha256"]) ||
    buildControl.archiveSha256 !== component.sourceSha256 ||
    buildControl.archiveUrl !== component.sourceUrl ||
    !isImmutableHttpsUrl(buildControl.archiveUrl) ||
    typeof buildControl.path !== "string" ||
    buildControl.path === "" ||
    buildControl.path.includes("\\") ||
    buildControl.path.startsWith("/") ||
    buildControl.path.split("/").includes("..") ||
    /(?:^|\/)releases?(?:\/|$)/iu.test(buildControl.path) ||
    typeof buildControl.sha256 !== "string" ||
    !SHA256.test(buildControl.sha256)
  ) {
    throw new Error(`${target} has invalid build control for ${id}`);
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
