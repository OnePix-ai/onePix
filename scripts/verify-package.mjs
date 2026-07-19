import { statSync } from "node:fs";
import { lstat, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { extractFile, getRawHeader, listPackage } from "@electron/asar";

const REQUIRED_ASAR_ENTRIES = [
  "package.json",
  "out/main/index.js",
  "out/main/utility.js",
  "out/preload/index.mjs",
  "out/renderer/index.html",
  "out/renderer/render-window/host.css",
  "out/renderer/render-window/host.js",
  "out/renderer/render-window/index.html",
];
const ALLOWED_ASAR_DIRECTORIES = new Set([
  "out",
  "out/main",
  "out/main/chunks",
  "out/preload",
  "out/renderer",
  "out/renderer/assets",
  "out/renderer/render-window",
]);
const ALLOWED_ASAR_FILE = /^(?:package\.json|out\/main\/(?:index|utility)\.js|out\/main\/chunks\/[A-Za-z0-9_-]+\.js|out\/preload\/index\.mjs|out\/renderer\/index\.html|out\/renderer\/assets\/[A-Za-z0-9_.-]+\.(?:css|js)|out\/renderer\/render-window\/(?:host\.(?:css|js)|index\.html))$/u;
const ALLOWED_UNPACKED_FILE = /^out\/renderer\/(?:index\.html|assets\/[A-Za-z0-9_.-]+\.(?:css|js)|render-window\/(?:host\.(?:css|js)|index\.html))$/u;
const PYTHON_SOURCE_NAME = /\.(?:py|pyc|pyd|pyo|pyw)$/iu;
const PYTHON_RUNTIME_NAME = /^(?:(?:lib)?python(?:w)?(?:\d+(?:[._]?\d+)*)?(?:\.exe|\.dll|\.dylib|\.so(?:\.\d+)*|\.zip)?|py(?:\.exe)?|pyvenv\.cfg)$/iu;
const PYTHON_RUNTIME_DIRECTORY = /^(?:__pycache__|dist-packages|site-packages)$/iu;
const PYTHON_REFERENCE = /(?:\bpythonw?(?:\d+(?:\.\d+)*)?(?:\.exe)?\b|\bpy\.exe\b|(["'`])py(?=\1|\s)|\bpy(?=\s+-[A-Za-z0-9]))/iu;
const EXPECTED_APP_METADATA = Object.freeze({
  main: "out/main/index.js",
  name: "@onepix/desktop",
  version: "0.1.0",
});
const TEXT_EXTENSIONS = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".plist",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
]);
const SMOKE_TIMEOUT_MS = 20_000;
const CDP_TIMEOUT_MS = 3_000;
const PROCESS_EXIT_TIMEOUT_MS = 5_000;
const WINDOWS_CLEANUP_TIMEOUT_MS = 20_000;
const TRUSTED_APP_URL = "onepix://app/index.html";
const EXPECTED_API_KEYS = ["dialog", "health", "settings", "task", "templates"];
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const sourceResourcesRoot = join(repositoryRoot, "resources");

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

async function main() {
  const [command, packageRoot] = process.argv.slice(2);
  if (command === "--smoke") {
    if (packageRoot === undefined) {
      throw new Error("Usage: node scripts/verify-package.mjs --smoke <package-root>");
    }
    await smokeUnpackedApplication(resolve(packageRoot));
    return;
  }
  if (command === undefined || packageRoot !== undefined) {
    throw new Error("Usage: node scripts/verify-package.mjs <package-root>");
  }
  await verifyPackage(resolve(command));
}

async function verifyPackage(packageRoot, expectedArchive) {
  const failures = [];
  const archives = await findFiles(packageRoot, (path) => basename(path) === "app.asar");

  await inspectFilesystem(packageRoot, packageRoot, failures, false);
  if (archives.length !== 1) {
    failures.push(`expected exactly one app.asar, found ${archives.length}`);
  }
  if (
    expectedArchive !== undefined &&
    !archives.some((archivePath) => resolve(archivePath) === resolve(expectedArchive))
  ) {
    failures.push(`smoked executable is not associated with ${expectedArchive}`);
  }
  for (const archivePath of archives) {
    const unpackedFiles = inspectAsar(archivePath, packageRoot, failures);
    await inspectAsarUnpacked(archivePath, packageRoot, failures, unpackedFiles);
  }

  if (failures.length > 0) {
    throw new Error(`Package verification failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  }
  console.log(`Verified ${archives.length} app.asar archive(s) under ${packageRoot}.`);
}

function inspectAsar(archivePath, packageRoot, failures) {
  const archiveLabel = relative(packageRoot, archivePath) || basename(archivePath);
  const rawHeader = getRawHeader(archivePath);
  const expectedArchiveSize = 8 + rawHeader.headerSize + packedExtent(rawHeader.header);
  const actualArchiveSize = statSync(archivePath).size;
  if (actualArchiveSize < expectedArchiveSize) {
    failures.push(
      `${archiveLabel}: archive is truncated (${actualArchiveSize} < ${expectedArchiveSize})`,
    );
  }
  for (const linkPath of asarLinkPaths(rawHeader.header)) {
    failures.push(`${archiveLabel}: ${linkPath}: forbidden symbolic link`);
  }
  const unpackedFiles = new Set(asarUnpackedFilePaths(rawHeader.header));
  for (const unpackedFile of unpackedFiles) {
    if (!ALLOWED_UNPACKED_FILE.test(unpackedFile)) {
      failures.push(`${archiveLabel}: unexpected unpacked header entry ${unpackedFile}`);
    }
  }
  const entries = listPackage(archivePath, { isPack: false }).map((lookupPath) => ({
    canonicalPath: normalizeArchiveEntry(lookupPath),
    lookupPath: archiveLookupPath(lookupPath),
  }));
  const lookupPaths = new Map();
  for (const entry of entries) {
    if (lookupPaths.has(entry.canonicalPath)) {
      failures.push(
        `${archiveLabel}: duplicate canonical app.asar entry ${entry.canonicalPath}`,
      );
      continue;
    }
    lookupPaths.set(entry.canonicalPath, entry.lookupPath);
  }
  for (const requiredEntry of REQUIRED_ASAR_ENTRIES) {
    const lookupPath = lookupPaths.get(requiredEntry);
    if (lookupPath === undefined) {
      failures.push(`${archiveLabel}: missing required entry ${requiredEntry}`);
      continue;
    }
    try {
      const contents = extractFile(archivePath, lookupPath);
      if (contents.length === 0) {
        failures.push(`${archiveLabel}: required entry is empty ${requiredEntry}`);
      }
      if (requiredEntry === "package.json") {
        validatePackagedMetadata(contents, archiveLabel);
      }
    } catch (error) {
      failures.push(
        `${archiveLabel}: unable to extract required entry ${requiredEntry}: ${errorMessage(error)}`,
      );
    }
  }
  for (const { canonicalPath: entry, lookupPath } of entries) {
    if (!isAllowedAsarEntry(entry)) {
      failures.push(`${archiveLabel}: unexpected app.asar entry ${entry}`);
      continue;
    }
    if (isForbiddenPythonPath(entry)) {
      failures.push(`${archiveLabel}: forbidden Python artifact ${entry}`);
      continue;
    }
    if (isTextPath(entry)) {
      try {
        if (archiveEntryContainsPython(archivePath, lookupPath)) {
          failures.push(`${archiveLabel}: forbidden Python invocation ${entry}`);
        }
      } catch (error) {
        failures.push(
          `${archiveLabel}: unable to inspect app.asar entry ${entry}: ${errorMessage(error)}`,
        );
      }
    }
  }
  return unpackedFiles;
}

function packedExtent(entry) {
  if (entry !== null && typeof entry === "object" && "files" in entry) {
    return Math.max(0, ...Object.values(entry.files).map(packedExtent));
  }
  if (
    entry !== null &&
    typeof entry === "object" &&
    entry.unpacked !== true &&
    typeof entry.offset === "string" &&
    typeof entry.size === "number"
  ) {
    const offset = Number.parseInt(entry.offset, 10);
    return Number.isSafeInteger(offset) && offset >= 0 ? offset + entry.size : 0;
  }
  return 0;
}

function asarLinkPaths(entry, prefix = "") {
  if (entry !== null && typeof entry === "object" && typeof entry.link === "string") {
    return [prefix];
  }
  if (entry !== null && typeof entry === "object" && "files" in entry) {
    return Object.entries(entry.files).flatMap(([name, child]) =>
      asarLinkPaths(child, prefix === "" ? name : `${prefix}/${name}`),
    );
  }
  return [];
}

function asarUnpackedFilePaths(entry, prefix = "") {
  if (entry !== null && typeof entry === "object" && "files" in entry) {
    return Object.entries(entry.files).flatMap(([name, child]) =>
      asarUnpackedFilePaths(child, prefix === "" ? name : `${prefix}/${name}`),
    );
  }
  if (
    entry !== null &&
    typeof entry === "object" &&
    entry.unpacked === true &&
    typeof entry.size === "number"
  ) {
    return [prefix];
  }
  return [];
}

function validatePackagedMetadata(contents, archiveLabel) {
  let metadata;
  try {
    metadata = JSON.parse(contents.toString("utf8"));
  } catch (error) {
    throw new Error(`${archiveLabel}: package.json metadata is invalid: ${errorMessage(error)}`);
  }
  for (const [key, expectedValue] of Object.entries(EXPECTED_APP_METADATA)) {
    if (metadata?.[key] !== expectedValue) {
      throw new Error(
        `${archiveLabel}: package.json metadata ${key} must be ${expectedValue}`,
      );
    }
  }
}

function isAllowedAsarEntry(entry) {
  return ALLOWED_ASAR_DIRECTORIES.has(entry) || ALLOWED_ASAR_FILE.test(entry);
}

async function inspectAsarUnpacked(
  archivePath,
  packageRoot,
  failures,
  expectedFiles,
) {
  const unpackedRoot = `${archivePath}.unpacked`;
  let rootMetadata;
  try {
    rootMetadata = await lstat(unpackedRoot);
  } catch (error) {
    if (error?.code === "ENOENT" && expectedFiles.size === 0) {
      return;
    }
    failures.push(`${relative(packageRoot, unpackedRoot)}: missing unpacked sidecar`);
    return;
  }
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    failures.push(`${relative(packageRoot, unpackedRoot)}: invalid unpacked sidecar`);
    return;
  }

  const actualFiles = new Set();
  for (const entry of await findFilesystemEntries(unpackedRoot)) {
    const unpackedPath = normalizeArchiveEntry(relative(unpackedRoot, entry.path));
    const label = relative(packageRoot, entry.path) || basename(entry.path);
    if (entry.type === "symlink") {
      failures.push(`${label}: forbidden symbolic link`);
      continue;
    }
    if (entry.type === "special") {
      failures.push(`${label}: unsupported filesystem entry`);
      continue;
    }
    actualFiles.add(unpackedPath);
    if (!expectedFiles.has(unpackedPath)) {
      failures.push(`${unpackedPath}: unexpected unpacked entry`);
      continue;
    }
    if (!ALLOWED_UNPACKED_FILE.test(unpackedPath)) {
      failures.push(`${unpackedPath}: unpacked entry is outside Renderer allowlist`);
      continue;
    }
    if (isForbiddenPythonPath(unpackedPath)) {
      failures.push(`${label}: forbidden Python artifact`);
      continue;
    }
    if (isTextPath(unpackedPath) && await fileContainsPython(entry.path)) {
      failures.push(`${label}: forbidden Python invocation`);
    }
  }
  for (const expectedFile of expectedFiles) {
    if (!actualFiles.has(expectedFile)) {
      failures.push(`${expectedFile}: missing unpacked entry`);
    }
  }
}

async function inspectFilesystem(root, packageRoot, failures, inspectText) {
  for (const entry of await findFilesystemEntries(root)) {
    const filePath = entry.path;
    if (basename(filePath) === "app.asar") {
      continue;
    }
    const label = relative(packageRoot, filePath) || basename(filePath);
    if (entry.type === "symlink") {
      if (inspectText || isForbiddenPythonPath(label)) {
        failures.push(`${label}: forbidden symbolic link`);
      }
      continue;
    }
    if (entry.type === "special") {
      failures.push(`${label}: unsupported filesystem entry`);
      continue;
    }
    if (isForbiddenPythonPath(label)) {
      failures.push(`${label}: forbidden Python artifact`);
      continue;
    }
    if (inspectText && isTextPath(label) && await fileContainsPython(filePath)) {
      failures.push(`${label}: forbidden Python invocation`);
    }
  }
}

async function findFilesystemEntries(root) {
  const results = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Unable to inspect package root ${root}: ${errorMessage(error)}`);
  }
  for (const entry of entries) {
    const entryPath = join(root, entry.name);
    if (entry.isDirectory()) {
      results.push(...await findFilesystemEntries(entryPath));
    } else if (entry.isFile()) {
      results.push({ path: entryPath, type: "file" });
    } else if (entry.isSymbolicLink()) {
      results.push({ path: entryPath, type: "symlink" });
    } else {
      results.push({ path: entryPath, type: "special" });
    }
  }
  return results;
}

async function findFiles(root, predicate) {
  const files = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to inspect package root ${root}: ${message}`);
  }
  for (const entry of entries) {
    const entryPath = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await findFiles(entryPath, predicate));
    } else if (entry.isFile() && predicate(entryPath)) {
      files.push(entryPath);
    }
  }
  return files;
}

function normalizeArchiveEntry(entry) {
  return entry.replaceAll("\\", "/").replace(/^\/+/, "");
}

function archiveLookupPath(entry) {
  return entry.replace(/^[/\\]+/, "");
}

function isForbiddenPythonPath(path) {
  return normalizeArchiveEntry(path)
    .split("/")
    .filter(Boolean)
    .some(
      (segment) =>
        PYTHON_SOURCE_NAME.test(segment) ||
        PYTHON_RUNTIME_NAME.test(segment) ||
        PYTHON_RUNTIME_DIRECTORY.test(segment),
    );
}

function isTextPath(path) {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return TEXT_EXTENSIONS.has(extension);
}

function archiveEntryContainsPython(archivePath, entry) {
  return PYTHON_REFERENCE.test(extractFile(archivePath, entry).toString("utf8"));
}

async function fileContainsPython(path) {
  const contents = await readFile(path, "utf8");
  return PYTHON_REFERENCE.test(contents);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function smokeUnpackedApplication(packageRoot) {
  const executable = await findUnpackedExecutable(packageRoot);
  const archivePath = archiveForExecutable(executable);
  await verifyPackage(packageRoot, archivePath);
  const expectedTemplates = await readExpectedTemplateIdentities();
  await verifyPackagedTask16Resources(dirname(archivePath));
  const profilePath = await mkdtemp(join(tmpdir(), "onepix-package-smoke-"));
  const output = [];
  let child;
  let smokeFailure;
  try {
    child = spawn(
      executable,
      ["--remote-debugging-port=0", `--user-data-dir=${profilePath}`],
      {
        detached: process.platform !== "win32",
        env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (chunk) => output.push(chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => output.push(chunk.toString("utf8")));

    const spawnFailure = new Promise((_, reject) => {
      child.once("error", (error) =>
        reject(new Error(`Unable to launch unpacked app: ${errorMessage(error)}`)),
      );
    });
    await Promise.race([
      waitForRendererHealth(child, output, expectedTemplates),
      spawnFailure,
    ]);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Unpacked app exited before the smoke window completed");
    }
    await delay(1_000);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Unpacked app did not remain alive during the smoke window");
    }
  } catch (error) {
    smokeFailure = error;
  }

  let cleanupFailure;
  if (child !== undefined) {
    try {
      await terminateProcessTree(child);
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (cleanupFailure === undefined) {
    await rm(profilePath, { force: true, recursive: true });
  }
  if (
    output.length > 0 &&
    (smokeFailure !== undefined || cleanupFailure !== undefined)
  ) {
    process.stderr.write(output.join(""));
  }
  if (smokeFailure !== undefined && cleanupFailure !== undefined) {
    throw new AggregateError(
      [smokeFailure, cleanupFailure],
      `Unpacked smoke and cleanup failed; profile retained at ${profilePath}`,
    );
  }
  if (cleanupFailure !== undefined) {
    throw new Error(
      `Unpacked smoke cleanup failed; profile retained at ${profilePath}: ${errorMessage(cleanupFailure)}`,
    );
  }
  if (smokeFailure !== undefined) {
    throw smokeFailure;
  }
  console.log(`Native unpacked-app smoke passed for ${executable}.`);
}

async function readExpectedTemplateIdentities() {
  const manifests = await findFiles(
    join(sourceResourcesRoot, "templates", "builtin"),
    (path) => basename(path) === "manifest.json",
  );
  const identities = await Promise.all(
    manifests.map(async (path) => {
      let manifest;
      try {
        manifest = JSON.parse(await readFile(path, "utf8"));
      } catch (error) {
        throw new Error(
          `Unable to read expected template identity ${relative(repositoryRoot, path)}: ${errorMessage(error)}`,
        );
      }
      if (
        typeof manifest?.id !== "string" ||
        typeof manifest?.version !== "string" ||
        typeof manifest?.digest !== "string"
      ) {
        throw new Error(`Expected template manifest has no immutable identity: ${path}`);
      }
      return {
        digest: manifest.digest,
        id: manifest.id,
        version: manifest.version,
      };
    }),
  );
  identities.sort((left, right) =>
    compareUtf8(
      `${left.id}\0${left.version}\0${left.digest}`,
      `${right.id}\0${right.version}\0${right.digest}`,
    )
  );
  if (identities.length !== 31) {
    throw new Error(
      `Expected source catalog to contain 31 template identities, found ${identities.length}`,
    );
  }
  return identities;
}

async function verifyPackagedTask16Resources(packagedResourcesRoot) {
  await compareResourceTrees(
    join(sourceResourcesRoot, "templates"),
    join(packagedResourcesRoot, "templates"),
    "production templates",
  );
  const packagedFontLicenses = join(packagedResourcesRoot, "licenses", "fonts");
  const entries = await findFilesystemEntries(packagedFontLicenses);
  const actualNames = entries
    .map((entry) => normalizeArchiveEntry(relative(packagedFontLicenses, entry.path)))
    .sort(compareUtf8);
  const expectedNames = ["LICENSE.json", "OFL.txt"];
  if (
    entries.some((entry) => entry.type !== "file") ||
    JSON.stringify(actualNames) !== JSON.stringify(expectedNames)
  ) {
    throw new Error(
      `Packaged font licenses differ from the sealed file set: ${actualNames.join(", ")}`,
    );
  }
  for (const name of expectedNames) {
    const [source, packaged] = await Promise.all([
      readFile(join(sourceResourcesRoot, "fonts", name)),
      readFile(join(packagedFontLicenses, name)),
    ]);
    if (!source.equals(packaged)) {
      throw new Error(`Packaged font license differs from source: ${name}`);
    }
  }
}

async function compareResourceTrees(sourceRoot, packagedRoot, label) {
  const [sourceEntries, packagedEntries] = await Promise.all([
    findFilesystemEntries(sourceRoot),
    findFilesystemEntries(packagedRoot),
  ]);
  if (
    sourceEntries.some((entry) => entry.type !== "file") ||
    packagedEntries.some((entry) => entry.type !== "file")
  ) {
    throw new Error(`The ${label} tree must contain only real files`);
  }
  const sourceFiles = sourceEntries
    .map((entry) => normalizeArchiveEntry(relative(sourceRoot, entry.path)))
    .sort(compareUtf8);
  const packagedFiles = packagedEntries
    .map((entry) => normalizeArchiveEntry(relative(packagedRoot, entry.path)))
    .sort(compareUtf8);
  if (JSON.stringify(sourceFiles) !== JSON.stringify(packagedFiles)) {
    throw new Error(`Packaged ${label} file set differs from source`);
  }
  for (const path of sourceFiles) {
    const [source, packaged] = await Promise.all([
      readFile(join(sourceRoot, path)),
      readFile(join(packagedRoot, path)),
    ]);
    if (!source.equals(packaged)) {
      throw new Error(`Packaged ${label} file differs from source: ${path}`);
    }
  }
}

function archiveForExecutable(executable) {
  return process.platform === "win32"
    ? resolve(executable, "..", "resources", "app.asar")
    : resolve(executable, "..", "..", "Resources", "app.asar");
}

async function findUnpackedExecutable(packageRoot) {
  const candidates = await findFiles(packageRoot, (path) => {
    if (process.platform === "win32") {
      return basename(path).toLowerCase() === "onepix.exe";
    }
    return basename(path) === "onePix" && path.includes(`${sep}Contents${sep}MacOS${sep}`);
  });
  if (candidates.length !== 1) {
    throw new Error(`Expected one unpacked native executable, found ${candidates.length}`);
  }
  const executable = candidates[0];
  if (process.platform !== "win32" && ((await stat(executable)).mode & 0o111) === 0) {
    throw new Error(`Unpacked executable is not executable: ${executable}`);
  }
  return executable;
}

async function waitForRendererHealth(child, output, expectedTemplates) {
  const deadline = Date.now() + SMOKE_TIMEOUT_MS;
  let lastProbeError = "DevTools endpoint has not appeared";
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Unpacked app exited before renderer health: ${output.join("")}`);
    }
    try {
      const port = parseDevToolsPort(output.join(""));
      if (port === undefined) {
        throw new Error("DevTools endpoint has not appeared");
      }
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (!response.ok) {
        throw new Error(`DevTools target list returned ${response.status}`);
      }
      const targets = await response.json();
      const target = Array.isArray(targets)
        ? targets.find(
            (candidate) =>
              candidate?.type === "page" &&
              candidate?.url === TRUSTED_APP_URL &&
              typeof candidate?.webSocketDebuggerUrl === "string",
          )
        : undefined;
      if (target !== undefined) {
        const probe = await evaluateRendererProbe(target.webSocketDebuggerUrl);
        validateRendererProbe(probe, expectedTemplates);
        return;
      }
      lastProbeError = "Trusted Renderer target has not appeared";
    } catch (error) {
      lastProbeError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(
    `Timed out waiting for unpacked renderer health (${lastProbeError}): ${output.join("")}`,
  );
}

export function parseDevToolsPort(output) {
  const match = output.match(
    /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\//u,
  );
  if (match === null) {
    return undefined;
  }
  const port = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
}

async function evaluateRendererProbe(webSocketDebuggerUrl) {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("This Node runtime does not provide WebSocket for the CDP smoke probe");
  }
  const expression = `
    (async () => {
      const candidate = globalThis;
      let health;
      let templates = [];
      try {
        await candidate.onePix?.health?.get();
        health = { ok: true };
      } catch (error) {
        health = { ok: false, message: String(error) };
      }
      try {
        const listedTemplates = await candidate.onePix?.templates?.list();
        templates = Array.isArray(listedTemplates)
          ? listedTemplates
              .map(({ digest, id, version }) => ({ digest, id, version }))
              .sort((left, right) => {
                const leftKey = [left.id, left.version, left.digest].join("\\0");
                const rightKey = [right.id, right.version, right.digest].join("\\0");
                return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
              })
          : [];
      } catch {
        templates = [];
      }
      return {
        apiKeys: Object.keys(candidate.onePix ?? {}).sort(),
        electron: typeof candidate.electron,
        health,
        ipcRenderer: typeof candidate.ipcRenderer,
        process: typeof candidate.process,
        require: typeof candidate.require,
        templates,
        title: candidate.document.title,
        url: candidate.location.href,
        workbenchReady:
          candidate.document.querySelector('main[aria-label="onePix workbench"]')
            ?.textContent?.trim().length > 0,
      };
    })()
  `;
  const socket = new WebSocket(webSocketDebuggerUrl);

  return new Promise((resolveProbe, rejectProbe) => {
    let settled = false;
    const finish = (complete) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      try {
        socket.close();
      } catch {
        // The peer may already have closed after process failure.
      }
      complete();
    };
    const timeout = setTimeout(
      () => finish(() => rejectProbe(new Error("CDP Renderer probe timed out"))),
      CDP_TIMEOUT_MS,
    );
    socket.addEventListener(
      "open",
      () => {
        socket.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { awaitPromise: true, expression, returnByValue: true },
          }),
        );
      },
      { once: true },
    );
    socket.addEventListener("message", (event) => {
      try {
        if (typeof event.data !== "string") {
          throw new Error("CDP Renderer probe returned non-text data");
        }
        const message = JSON.parse(event.data);
        if (message?.id !== 1) {
          return;
        }
        if (message.error !== undefined) {
          throw new Error(`CDP Renderer probe failed: ${JSON.stringify(message.error)}`);
        }
        if (message.result?.exceptionDetails !== undefined) {
          throw new Error("CDP Renderer probe evaluation threw");
        }
        finish(() => resolveProbe(message.result?.result?.value));
      } catch (error) {
        finish(() => rejectProbe(error));
      }
    });
    socket.addEventListener(
      "error",
      () => finish(() => rejectProbe(new Error("CDP Renderer probe connection failed"))),
      { once: true },
    );
  });
}

export function validateRendererProbe(probe, expectedTemplates) {
  if (probe === null || typeof probe !== "object") {
    throw new Error("Renderer smoke probe returned no structured result");
  }
  if (probe.url !== TRUSTED_APP_URL) {
    throw new Error(`Renderer smoke probe reached an untrusted URL: ${String(probe.url)}`);
  }
  if (JSON.stringify(probe.apiKeys) !== JSON.stringify(EXPECTED_API_KEYS)) {
    throw new Error("Renderer smoke probe found an unexpected Preload API surface");
  }
  if (probe.health?.ok !== true) {
    throw new Error("Renderer smoke probe could not reach healthy Utility IPC");
  }
  if (
    !Array.isArray(expectedTemplates) ||
    expectedTemplates.length !== 31 ||
    JSON.stringify(probe.templates) !== JSON.stringify(expectedTemplates)
  ) {
    throw new Error("Renderer smoke probe found an unexpected production template catalog");
  }
  if (probe.title !== "onePix / 一素") {
    throw new Error(`Renderer smoke probe found an unexpected title: ${String(probe.title)}`);
  }
  if (probe.workbenchReady !== true) {
    throw new Error("Renderer smoke probe did not find the mounted onePix workbench");
  }
  for (const globalName of ["electron", "ipcRenderer", "process", "require"]) {
    if (probe[globalName] !== "undefined") {
      throw new Error(`Renderer smoke probe exposed forbidden global ${globalName}`);
    }
  }
}

async function terminateProcessTree(child) {
  if (child.pid === undefined) {
    return;
  }
  const pid = child.pid;
  if (process.platform === "win32") {
    await runWindowsProcessTreeCleanup(pid);
    if ((await waitForChildClose(child, PROCESS_EXIT_TIMEOUT_MS)) === undefined) {
      throw new Error(`Windows Electron parent ${pid} did not report exit after cleanup`);
    }
    return;
  }

  signalProcessGroup(child, pid, "SIGTERM");
  if (await waitForPosixProcessTreeExit(child, pid, PROCESS_EXIT_TIMEOUT_MS)) {
    return;
  }
  signalProcessGroup(child, pid, "SIGKILL");
  if (!(await waitForPosixProcessTreeExit(child, pid, PROCESS_EXIT_TIMEOUT_MS))) {
    throw new Error(`POSIX process group ${pid} did not exit after SIGKILL`);
  }
}

async function runWindowsProcessTreeCleanup(pid) {
  const cleanup = spawn(
    "pwsh",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      createWindowsCleanupScript(pid),
    ],
    { stdio: "ignore" },
  );
  const result = await waitForChildClose(cleanup, WINDOWS_CLEANUP_TIMEOUT_MS);
  if (result === undefined) {
    cleanup.kill();
    await waitForChildClose(cleanup, PROCESS_EXIT_TIMEOUT_MS);
    throw new Error(`Windows process-tree cleanup timed out for root ${pid}`);
  }
  if (result !== 0) {
    throw new Error(
      `Windows process-tree cleanup exited with code ${result} for root ${pid}`,
    );
  }
}

export function createWindowsCleanupScript(rootPid) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    throw new Error("Invalid Windows process-tree root PID");
  }
  return `
$ErrorActionPreference = 'Stop'
$owned = [System.Collections.Generic.HashSet[uint32]]::new()
[void]$owned.Add([uint32]${rootPid})

function Expand-OwnedProcesses($processes, $owned) {
  do {
    $changed = $false
    foreach ($candidate in $processes) {
      if ($owned.Contains([uint32]$candidate.ParentProcessId)) {
        if ($owned.Add([uint32]$candidate.ProcessId)) { $changed = $true }
      }
    }
  } while ($changed)
}

for ($round = 0; $round -lt 8; $round++) {
  $processes = @(Get-CimInstance Win32_Process)
  Expand-OwnedProcesses $processes $owned
  foreach ($target in @($processes | Where-Object { $owned.Contains([uint32]$_.ProcessId) })) {
    Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 100
}
$finalProcesses = @(Get-CimInstance Win32_Process)
$ownedCountBeforeFinal = $owned.Count
Expand-OwnedProcesses $finalProcesses $owned
$remaining = @($finalProcesses | Where-Object { $owned.Contains([uint32]$_.ProcessId) })
foreach ($target in $remaining) {
  Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
}
if (($owned.Count -ne $ownedCountBeforeFinal) -or ($remaining.Count -gt 0)) { exit 1 }
exit 0
`.trim();
}

function signalProcessGroup(child, pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH" && !child.kill(signal)) {
      throw new Error(`Unable to send ${signal} to process group ${pid}`);
    }
  }
}

async function waitForPosixProcessTreeExit(child, pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      child.exitCode !== null &&
      !posixProcessGroupExists(pid)
    ) {
      return true;
    }
    if (child.signalCode !== null && !posixProcessGroupExists(pid)) {
      return true;
    }
    await delay(50);
  }
  return false;
}

function posixProcessGroupExists(pid) {
  if (process.platform === "win32") {
    return false;
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  if (child.signalCode !== null) {
    return 0;
  }
  return new Promise((resolveClose) => {
    const finish = (value) => {
      clearTimeout(timeout);
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
      resolveClose(value);
    };
    const onClose = (code) => finish(code ?? 0);
    const onError = () => finish(-1);
    const timeout = setTimeout(() => finish(undefined), timeoutMs);
    child.once("close", onClose);
    child.once("error", onError);
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
