import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const entry = "scripts/onepix-agent.mjs";
const loader = "./scripts/register-typescript-relative-loader.mjs";
const capabilities = ["text", "vision", "image", "video", "speech", "transcription", "workflow"];

function output(status, fields) {
  process.stdout.write(JSON.stringify({ schema_version: 1, status, ...fields }) + "\n");
}

class InvocationError extends Error {
  constructor(code, hint, exitCode = 4) {
    super(hint);
    this.code = code;
    this.exitCode = exitCode;
  }
}

function parseOptions(argv) {
  const flags = new Map();
  const args = [...argv];
  while (args[0]?.startsWith("--")) {
    const flag = args.shift();
    const value = args.shift();
    if (!["--repo", "--data-root", "--credentials", "--credential-fd"].includes(flag) ||
        flags.has(flag) || !value || value.startsWith("--")) {
      throw new InvocationError("INVALID_ARGUMENTS", "See the onePix Skill instructions for command syntax.", 2);
    }
    flags.set(flag, value);
  }
  const rawFd = flags.get("--credential-fd");
  const descriptor = rawFd === undefined ? undefined : Number(rawFd);
  if (!args[0] || (rawFd !== undefined && (!/^\d+$/.test(rawFd) || descriptor < 3 || descriptor > 1024)) ||
      (descriptor !== undefined && flags.has("--credentials"))) {
    throw new InvocationError("INVALID_ARGUMENTS", "Provide a command and at most one local credential source.", 2);
  }
  return { flags, args, descriptor };
}

async function findRepository(explicit) {
  const candidate = explicit || fileURLToPath(new URL("../../../", import.meta.url));
  try {
    const root = await realpath(candidate);
    await access(join(root, entry), constants.R_OK);
    await access(join(root, loader), constants.R_OK);
    return root;
  } catch {
    throw new InvocationError("SOURCE_REPOSITORY_REQUIRED", "Set ONEPIX_REPO or pass --repo with the local onePix source checkout.");
  }
}

async function compiledDesktopExecutable(repo, outputRoot) {
  try {
    if (!(await stat(join(outputRoot, "main", "index.js"))).isFile()) return undefined;
    const electronRoot = join(repo, "node_modules", "electron");
    // Electron's npm entry can trigger a download. Discover the installed binary directly.
    const binaryPath = (await readFile(join(electronRoot, "path.txt"), "utf8")).trim();
    if (!binaryPath || isAbsolute(binaryPath) || binaryPath.split(/[\\/]/u).includes("..")) return undefined;
    const executable = join(electronRoot, "dist", binaryPath);
    await access(executable, constants.X_OK);
    return (await stat(executable)).isFile() ? executable : undefined;
  } catch {
    return undefined;
  }
}

async function sourceRuntime(repo, useDesktop) {
  const appRoot = join(repo, "apps", "desktop");
  const outputRoot = join(appRoot, "out");
  const desktop = useDesktop ? await compiledDesktopExecutable(repo, outputRoot) : undefined;
  return {
    mode: desktop ? "development" : "source",
    executable: desktop ?? process.execPath,
    arguments: desktop ? [appRoot, "--onepix-agent"] : ["--experimental-transform-types", "--import", loader, entry],
    repositoryRoot: repo,
    resourcesRoot: join(repo, "resources"),
    nativeFsGuardResourcesRoot: join(repo, ".cache", "native-fs-guard", `${process.platform}-${process.arch}`),
    documentRuntimeRoot: join(outputRoot, "document-runtime"),
    renderAssetsRoot: desktop ? join(outputRoot, "agent-cli-runtime", "render-host") : join(repo, "packages", "node-engine", "dist", "render-host"),
  };
}

// These commands can dispatch provider work or check the encrypted desktop
// credentials and renderer. Everything else uses the Node host.
const desktopCommands = new Set([
  "production-catalog", "preflight", "start", "generate", "approve", "new-intent",
  "feedback", "continue", "resume", "recover-download", "confirm-review", "skill-validate",
]);

async function needsDesktop([command, path]) {
  if (command !== "create" && command !== "cloud-tasks") return desktopCommands.has(command);
  // An initial agent message starts planning. Leave validation and admission
  // (including duplicate JSON keys) to the same CLI as every other command.
  if (!path) return false;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return false;
    const input = JSON.parse(await readFile(path, "utf8"));
    if (command === "cloud-tasks") return input?.refresh === true;
    return input?.kind === "agent" && input.request?.initial_message !== undefined;
  } catch {
    return false;
  }
}

async function selectRuntime(installed, repo, args) {
  const desktop = await needsDesktop(args);
  if (!installed) return sourceRuntime(await findRepository(repo), desktop);
  if (desktop) return installed;
  const nodeEntry = join(dirname(installed.renderAssetsRoot), "onepix-agent.mjs");
  try {
    await access(nodeEntry, constants.R_OK);
  } catch {
    if (installed.mode === "development") return sourceRuntime(await findRepository(installed.repositoryRoot), false);
    throw new InvocationError("CLI_INSTALLATION_REQUIRED", "Update onePix and reinstall the CLI Skill from Settings.");
  }
  return { ...installed, executable: process.execPath, arguments: [nodeEntry] };
}

async function installedRuntime() {
  const hint = "Open onePix Settings → CLI Skill and reinstall the Skill for the current onePix installation.";
  try {
    const value = JSON.parse(await readFile(new URL("../runtime.json", import.meta.url), "utf8"));
    const absolute = path => typeof path === "string" && !path.includes("\0") && isAbsolute(path) && normalize(path) === path;
    const roots = [value.executable, value.onePixRoot, value.resourcesRoot, value.repositoryRoot, value.nativeFsGuardResourcesRoot, value.documentRuntimeRoot, value.renderAssetsRoot];
    const args = value.arguments;
    if (value.schema_version !== 1 || !roots.every(absolute) || !Array.isArray(args) || args.at(-1) !== "--onepix-agent" ||
        !(value.mode === "packaged" && args.length === 1 || value.mode === "development" && args.length === 2 && absolute(args[0]))) {
      throw new Error("invalid runtime");
    }
    return value;
  } catch (error) {
    if (error.code === "ENOENT" && basename(fileURLToPath(new URL("../", import.meta.url))) !== "onepix-cli") return undefined;
    throw new InvocationError("CLI_INSTALLATION_REQUIRED", hint);
  }
}

async function resolveDataRoot(override) {
  const requested = resolve(override ?? join(homedir(), ".onepix"));
  if (basename(requested) !== ".onepix") {
    throw new InvocationError("INVALID_DATA_ROOT", "Use a path ending in .onepix below an existing local directory.", 2);
  }
  const parent = await realpath(dirname(requested)).catch(() => undefined);
  if (parent === undefined) {
    throw new InvocationError("INVALID_DATA_ROOT", "Create the parent directory of the .onepix data root first.", 2);
  }
  return join(parent, ".onepix");
}

async function listModels(onePixRoot, args) {
  const capability = args[0];
  if (args.length > 1 || (capability !== undefined && !capabilities.includes(capability))) {
    throw new InvocationError("INVALID_ARGUMENTS", "Use models with an optional capability such as text, image, video, or speech.", 2);
  }
  const hint = "Open onePix Settings, enable a provider and configure and verify a compatible model, then try again.";
  let settings;
  try {
    settings = JSON.parse(await readFile(join(onePixRoot, "config", "providers.json"), "utf8"));
    if (!Array.isArray(settings.profiles)) throw new Error("profiles missing");
  } catch (error) {
    if (error.code === "ENOENT") throw new InvocationError("MODEL_CONFIGURATION_REQUIRED", hint);
    throw new InvocationError("MODEL_CONFIGURATION_UNREADABLE", hint);
  }

  const models = [];
  for (const profile of settings.profiles) {
    if (!profile?.enabled || typeof profile.profile_id !== "string" || typeof profile.provider_id !== "string" || !Array.isArray(profile.models)) continue;
    for (const model of profile.models) {
      if (typeof model?.model_id !== "string" || model.catalog_status === "pending" || !Array.isArray(model.capabilities)) continue;
      const available = capabilities.filter(item => model.capabilities.includes(item) && (model.verified === true || item === "text"));
      if (capability === undefined ? available.length === 0 : !available.includes(capability)) continue;
      models.push({
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
        model_id: model.model_id,
        capabilities: available,
        requires_credentials: typeof profile.credential_ref === "string" ||
          (profile.credential_required !== false && profile.credential_kind !== "none"),
      });
    }
  }
  if (models.length === 0) throw new InvocationError("MODEL_CONFIGURATION_REQUIRED", hint);
  output("ready", { command: "models", value: { models } });
  return 0;
}

async function chromiumPath(discover) {
  const configured = process.env.ONEPIX_CHROMIUM;
  if (!configured && !discover) return undefined;
  const applications = ["Google Chrome", "Chromium", "Microsoft Edge"];
  const macPaths = applications.map(app => `/Applications/${app}.app/Contents/MacOS/${app}`);
  const windowsPaths = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
    .filter(Boolean)
    .flatMap(root => [join(root, "Google/Chrome/Application/chrome.exe"), join(root, "Microsoft/Edge/Application/msedge.exe")]);
  const candidates = configured ? [resolve(configured)] : process.platform === "darwin" ? macPaths : windowsPaths;
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue looking for an installed Chromium browser.
    }
  }
  if (configured) {
    throw new InvocationError("CHROMIUM_UNAVAILABLE", "Point ONEPIX_CHROMIUM to an installed Chromium browser executable.");
  }
}

async function runCli(runtime, args, credentialFd) {
  if (runtime.arguments.at(-1) === "--onepix-agent" && process.platform === "darwin" &&
      process.env.CODEX_SANDBOX === "seatbelt") {
    throw new InvocationError("DESKTOP_SESSION_REQUIRED",
      "This command needs a macOS desktop session with window service access. Run it from onePix or an authorized desktop session.");
  }
  if (runtime.mode !== "source") {
    try { await access(runtime.executable, constants.X_OK); }
    catch { throw new InvocationError("CLI_INSTALLATION_REQUIRED", "Open onePix Settings → CLI Skill and reinstall the Skill for the current installation."); }
  }
  const child = spawn(runtime.executable, [...runtime.arguments, ...args], {
    cwd: runtime.repositoryRoot,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "inherit", "inherit", ...(credentialFd === undefined ? [] : [credentialFd])],
  });
  let stopping = false;
  const forward = signal => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  };
  const interrupt = () => forward("SIGINT");
  const terminate = () => forward("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  return new Promise((resolveExit, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === null) output("unknown", { error: "CLI_PROCESS_INTERRUPTED", signal });
      resolveExit(code ?? 13);
    });
  }).finally(() => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  });
}

async function execute() {
  const { flags, args, descriptor } = parseOptions(process.argv.slice(2));
  const installed = await installedRuntime();
  const dataRoot = flags.get("--data-root") ?? installed?.onePixRoot;
  if (args[0] === "models") return listModels(await resolveDataRoot(dataRoot), args.slice(1));
  const requestIndex = args[0] === "validate" ? 2 : 1;
  if (args[requestIndex]) args[requestIndex] = resolve(args[requestIndex]);
  const runtime = await selectRuntime(installed, flags.get("--repo") ?? process.env.ONEPIX_REPO, args);
  if (args[0] === "validate") return runCli(runtime, args);

  const onePixRoot = await resolveDataRoot(dataRoot);
  const executablePath = await chromiumPath(runtime.mode === "source");
  const installation = {
    schema_version: 1,
    executionMode: runtime.mode === "packaged" ? "packaged" : "development",
    onePixRoot,
    repositoryRoot: runtime.repositoryRoot,
    resourcesRoot: runtime.resourcesRoot,
    nativeFsGuardResourcesRoot: runtime.nativeFsGuardResourcesRoot,
    documentRuntimeRoot: runtime.documentRuntimeRoot,
    ...(executablePath ? { render: { executablePath, assetsRoot: runtime.renderAssetsRoot } } : {}),
  };
  const scratch = await mkdtemp(join(tmpdir(), "onepix-skill-"));
  let credentialFile;
  try {
    const host = join(scratch, "installation.json");
    await writeFile(host, JSON.stringify(installation), { mode: 0o600 });
    const credentialPath = flags.get("--credentials") ?? (descriptor === undefined ? process.env.ONEPIX_CREDENTIALS_FILE : undefined);
    if (credentialPath) {
      try {
        credentialFile = await open(credentialPath, "r");
      } catch {
        throw new InvocationError("LOCAL_CREDENTIALS_UNAVAILABLE", "Provide a readable local credentials envelope or inherited file descriptor.");
      }
    }
    const credentialFd = credentialFile?.fd ?? descriptor;
    const authentication = credentialFd === undefined ? [] : ["--credential-fd", "3"];
    return await runCli(runtime, ["--host", host, ...authentication, ...args], credentialFd);
  } finally {
    await Promise.allSettled([credentialFile?.close(), rm(scratch, { recursive: true, force: true })]);
  }
}

try {
  process.exitCode = await execute();
} catch (error) {
  const known = error instanceof InvocationError;
  const code = known ? error.exitCode : 5;
  output(code === 2 ? "invalid" : code === 4 ? "unavailable" : "failed", {
    error: known ? error.code : "CLI_LAUNCH_FAILED",
    ...(known ? { hint: error.message } : {}),
  });
  process.exitCode = code;
}
