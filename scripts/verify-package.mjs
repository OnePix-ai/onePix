import { access, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { extractFile, listPackage } from "@electron/asar";

const REQUIRED_ASAR_ENTRIES = [
  "package.json",
  "out/main/index.js",
  "out/main/utility.js",
  "out/preload/index.mjs",
  "out/renderer/index.html",
];
const ALLOWED_ASAR_DIRECTORIES = new Set([
  "out",
  "out/main",
  "out/main/chunks",
  "out/preload",
  "out/renderer",
  "out/renderer/assets",
]);
const ALLOWED_ASAR_FILE = /^(?:package\.json|out\/main\/(?:index|utility)\.js|out\/main\/chunks\/[A-Za-z0-9_-]+\.js|out\/preload\/index\.mjs|out\/renderer\/index\.html|out\/renderer\/assets\/[A-Za-z0-9_.-]+\.(?:css|js))$/u;
const PYTHON_PATH = /(^|\/)(?:__pycache__\/|python(?:[._/-]|$)|[^/]+\.py(?:[co])?$)/iu;
const PYTHON_REFERENCE = /\bpython(?:3(?:\.exe)?)?\b/iu;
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
const TRUSTED_APP_URL = "onepix://app/index.html";
const EXPECTED_API_KEYS = ["dialog", "health", "settings", "task"];
const scriptPath = fileURLToPath(import.meta.url);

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

async function verifyPackage(packageRoot) {
  const failures = [];
  const archives = await findFiles(packageRoot, (path) => basename(path) === "app.asar");

  await inspectFilesystem(packageRoot, packageRoot, failures, false);
  if (archives.length === 0) {
    failures.push("missing app.asar");
  }
  for (const archivePath of archives) {
    inspectAsar(archivePath, packageRoot, failures);
    await inspectAsarUnpacked(archivePath, packageRoot, failures);
  }

  if (failures.length > 0) {
    throw new Error(`Package verification failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  }
  console.log(`Verified ${archives.length} app.asar archive(s) under ${packageRoot}.`);
}

function inspectAsar(archivePath, packageRoot, failures) {
  const archiveLabel = relative(packageRoot, archivePath) || basename(archivePath);
  const entries = listPackage(archivePath, { isPack: false }).map(normalizeArchiveEntry);
  for (const requiredEntry of REQUIRED_ASAR_ENTRIES) {
    if (!entries.includes(requiredEntry)) {
      failures.push(`${archiveLabel}: missing required entry ${requiredEntry}`);
    }
  }
  for (const entry of entries) {
    if (!isAllowedAsarEntry(entry)) {
      failures.push(`${archiveLabel}: unexpected app.asar entry ${entry}`);
      continue;
    }
    if (isForbiddenPythonPath(entry)) {
      failures.push(`${archiveLabel}: forbidden Python artifact ${entry}`);
      continue;
    }
    if (isTextPath(entry) && archiveEntryContainsPython(archivePath, entry)) {
      failures.push(`${archiveLabel}: forbidden Python invocation ${entry}`);
    }
  }
}

function isAllowedAsarEntry(entry) {
  return ALLOWED_ASAR_DIRECTORIES.has(entry) || ALLOWED_ASAR_FILE.test(entry);
}

async function inspectAsarUnpacked(archivePath, packageRoot, failures) {
  const unpackedRoot = `${archivePath}.unpacked`;
  try {
    await access(unpackedRoot);
  } catch {
    return;
  }
  await inspectFilesystem(unpackedRoot, packageRoot, failures, true);
}

async function inspectFilesystem(root, packageRoot, failures, inspectText) {
  for (const filePath of await findFiles(root, () => true)) {
    if (basename(filePath) === "app.asar") {
      continue;
    }
    const label = relative(packageRoot, filePath) || basename(filePath);
    if (isForbiddenPythonPath(label)) {
      failures.push(`${label}: forbidden Python artifact`);
      continue;
    }
    if (inspectText && isTextPath(label) && await fileContainsPython(filePath)) {
      failures.push(`${label}: forbidden Python invocation`);
    }
  }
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

function isForbiddenPythonPath(path) {
  return PYTHON_PATH.test(normalizeArchiveEntry(path));
}

function isTextPath(path) {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return TEXT_EXTENSIONS.has(extension);
}

function archiveEntryContainsPython(archivePath, entry) {
  try {
    return PYTHON_REFERENCE.test(extractFile(archivePath, entry).toString("utf8"));
  } catch {
    return false;
  }
}

async function fileContainsPython(path) {
  try {
    const contents = await readFile(path, "utf8");
    return PYTHON_REFERENCE.test(contents);
  } catch {
    return false;
  }
}

async function smokeUnpackedApplication(packageRoot) {
  const executable = await findUnpackedExecutable(packageRoot);
  const remoteDebuggingPort = await reserveTcpPort();
  const profilePath = await mkdtemp(join(tmpdir(), "onepix-package-smoke-"));
  const output = [];
  let child;
  try {
    child = spawn(
      executable,
      [`--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${profilePath}`],
      {
        detached: process.platform !== "win32",
        env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (chunk) => output.push(chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => output.push(chunk.toString("utf8")));

    await waitForRendererHealth(remoteDebuggingPort, child, output);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Unpacked app exited before the smoke window completed");
    }
    await delay(1_000);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Unpacked app did not remain alive during the smoke window");
    }
    console.log(`Native unpacked-app smoke passed for ${executable}.`);
  } finally {
    if (child !== undefined) {
      await terminateProcessTree(child);
    }
    await rm(profilePath, { force: true, recursive: true });
    if (output.length > 0) {
      process.stderr.write(output.join(""));
    }
  }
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

async function reserveTcpPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (typeof address !== "object" || address === null) {
    throw new Error("Unable to reserve a local DevTools port");
  }
  return address.port;
}

async function waitForRendererHealth(port, child, output) {
  const deadline = Date.now() + SMOKE_TIMEOUT_MS;
  let lastProbeError = "Renderer target has not appeared";
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Unpacked app exited before renderer health: ${output.join("")}`);
    }
    try {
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
        validateRendererProbe(probe);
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

async function evaluateRendererProbe(webSocketDebuggerUrl) {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("This Node runtime does not provide WebSocket for the CDP smoke probe");
  }
  const expression = `
    (async () => {
      const candidate = globalThis;
      let health;
      try {
        await candidate.onePix?.health?.get();
        health = { ok: true };
      } catch (error) {
        health = { ok: false, message: String(error) };
      }
      return {
        apiKeys: Object.keys(candidate.onePix ?? {}).sort(),
        electron: typeof candidate.electron,
        health,
        ipcRenderer: typeof candidate.ipcRenderer,
        process: typeof candidate.process,
        require: typeof candidate.require,
        url: candidate.location.href,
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

export function validateRendererProbe(probe) {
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
  for (const globalName of ["electron", "ipcRenderer", "process", "require"]) {
    if (probe[globalName] !== "undefined") {
      throw new Error(`Renderer smoke probe exposed forbidden global ${globalName}`);
    }
  }
}

async function terminateProcessTree(child) {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    await new Promise((resolve) => {
      const taskkill = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      taskkill.once("close", resolve);
      taskkill.once("error", resolve);
    });
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
  await Promise.race([
    new Promise((resolve) => child.once("close", resolve)),
    delay(PROCESS_EXIT_TIMEOUT_MS),
  ]);
  if (child.exitCode === null && child.signalCode === null) {
    if (process.platform === "win32") {
      child.kill();
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }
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
