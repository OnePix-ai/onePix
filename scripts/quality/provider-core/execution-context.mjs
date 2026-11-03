import { realpathSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

const environmentName = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const windowsDirectoryEnvironmentNames = new Set(["programfiles(x86)", "commonprogramfiles(x86)"]);
const processEnvironmentPrototype = Object.getPrototypeOf(process.env);

function invalidBootstrapEnvironment() {
  throw new TypeError("PROVIDER_CORE bootstrap environment is invalid");
}

function invalidExecutionContext() {
  throw new TypeError("PROVIDER_CORE execution context is invalid");
}

function dataProperty(value, key, error) {
  if (value === null || typeof value !== "object") error();
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    error();
  }
  return descriptor.value;
}

function optionalDataProperty(value, key, error) {
  if (value === null || typeof value !== "object") error();
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor) || !descriptor.enumerable) error();
  return descriptor.value;
}

function snapshotStringArray(value, error) {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).some((key) => typeof key === "symbol")
  ) {
    error();
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  ) {
    error();
  }
  const length = value.length;
  if (length !== lengthDescriptor.value) error();
  const snapshot = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    const entry = value[index];
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "string" ||
      typeof entry !== "string"
    ) {
      error();
    }
    snapshot.push(entry);
  }
  return Object.freeze(snapshot);
}

export function snapshotEnvironment(environment, platform = process.platform) {
  if (environment === null || typeof environment !== "object") {
    invalidBootstrapEnvironment();
  }
  const prototype = Object.getPrototypeOf(environment);
  if (
    prototype !== Object.prototype &&
    prototype !== null &&
    prototype !== processEnvironmentPrototype
  ) {
    invalidBootstrapEnvironment();
  }
  const snapshot = {};
  const windows = platform === "win32";
  for (const key of Reflect.ownKeys(environment)) {
    if (typeof key !== "string") invalidBootstrapEnvironment();
    const descriptor = Object.getOwnPropertyDescriptor(environment, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      invalidBootstrapEnvironment();
    }
    if (!descriptor.enumerable) continue;
    const validName = environmentName.test(key) ||
      (windows && windowsDirectoryEnvironmentNames.has(key.toLowerCase()));
    if (!validName || typeof descriptor.value !== "string" || descriptor.value.includes("\0")) {
      invalidBootstrapEnvironment();
    }
    if (!(windows ? key.toUpperCase() : key).startsWith("GIT_")) snapshot[key] = descriptor.value;
  }
  return Object.freeze(snapshot);
}

export function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const entry of value) deepFreeze(entry);
    return Object.freeze(value);
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) deepFreeze(entry);
    return Object.freeze(value);
  }
  return value;
}

export function captureProviderCoreBootstrapSnapshot(runtime = process, dependencies = {}) {
  const resolveRealpath = dependencies.realpathSync ?? realpathSync;
  const architectureValue = runtime.arch;
  const nodeExecutableValue = runtime.execPath;
  const argvValue = snapshotStringArray(runtime.argv, invalidExecutionContext);
  const execArgvValue = snapshotStringArray(runtime.execArgv, invalidExecutionContext);
  const platformValue = runtime.platform;
  const environmentValue = snapshotEnvironment(runtime.env, platformValue);
  const pidValue = runtime.pid;
  if (
    typeof architectureValue !== "string" ||
    typeof nodeExecutableValue !== "string" ||
    !isAbsolute(nodeExecutableValue) ||
    !Number.isInteger(pidValue) ||
    typeof platformValue !== "string"
  ) {
    invalidExecutionContext();
  }
  return deepFreeze({
    architecture: architectureValue,
    argv: argvValue,
    execArgv: execArgvValue,
    environment: environmentValue,
    nodeExecutable: resolveRealpath(nodeExecutableValue),
    pid: pidValue,
    platform: platformValue,
  });
}

export function createProviderCoreGitEnvironment(environment, platform = process.platform) {
  const nullDevice = platform === "win32" ? "NUL" : "/dev/null";
  return deepFreeze({
    ...snapshotEnvironment(environment, platform),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_CONFIG_KEY_0: "color.ui",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_VALUE_0: "false",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LANG: "C",
    LC_ALL: "C",
  });
}

async function defaultResolveGitExecutable(platform = process.platform) {
  const candidates = platform === "win32"
    ? [
      "C:\\Program Files\\Git\\cmd\\git.exe",
      "C:\\Program Files\\Git\\bin\\git.exe",
    ]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];
  for (const candidate of candidates) {
    try {
      return realpathSync(candidate);
    } catch {
      // The next fixed candidate remains within the trusted bootstrap set.
    }
  }
  throw new TypeError("PROVIDER_CORE Git executable is unavailable");
}

async function defaultResolveGitHubExecutable(platform, environment) {
  const pathValue = environment.PATH;
  if (typeof pathValue !== "string") {
    throw new TypeError("PROVIDER_CORE GitHub CLI executable is unavailable");
  }
  const executableNames = platform === "win32" ? ["gh.exe", "gh"] : ["gh"];
  for (const directory of pathValue.split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    for (const name of executableNames) {
      try {
        return realpathSync(join(directory, name));
      } catch {
        // Resolution is restricted to the bootstrap-captured PATH entries.
      }
    }
  }
  throw new TypeError("PROVIDER_CORE GitHub CLI executable is unavailable");
}

export async function createProviderCoreExecutionContext(input, dependencies = {}) {
  const resolveRealpath = dependencies.realpathSync ?? realpathSync;
  const resolveGit = dependencies.resolveGitExecutable ?? defaultResolveGitExecutable;
  const resolveGitHub = dependencies.resolveGitHubExecutable ??
    defaultResolveGitHubExecutable;
  const repositoryRootValue = dataProperty(
    input,
    "repositoryRoot",
    invalidExecutionContext,
  );
  const snapshot = dataProperty(input, "snapshot", invalidExecutionContext);
  const requireGitHubCli = optionalDataProperty(
    input,
    "requireGitHubCli",
    invalidExecutionContext,
  );
  if (
    typeof repositoryRootValue !== "string" ||
    !isAbsolute(repositoryRootValue) ||
    snapshot === null ||
    typeof snapshot !== "object" ||
    ![undefined, true, false].includes(requireGitHubCli)
  ) {
    invalidExecutionContext();
  }
  const repositoryRoot = resolveRealpath(repositoryRootValue);
  const environment = dataProperty(snapshot, "environment", invalidExecutionContext);
  const platform = dataProperty(snapshot, "platform", invalidExecutionContext);
  if (typeof platform !== "string") invalidExecutionContext();
  const gitExecutableValue = await resolveGit(platform);
  if (typeof gitExecutableValue !== "string" || !isAbsolute(gitExecutableValue)) {
    invalidExecutionContext();
  }
  const gitExecutable = resolveRealpath(gitExecutableValue);
  let ghExecutable;
  if (requireGitHubCli === true) {
    try {
      const ghExecutableValue = await resolveGitHub(platform, environment);
      if (typeof ghExecutableValue !== "string" || !isAbsolute(ghExecutableValue)) {
        throw new TypeError("invalid GitHub CLI executable");
      }
      ghExecutable = resolveRealpath(ghExecutableValue);
      if (!isAbsolute(ghExecutable)) {
        throw new TypeError("invalid GitHub CLI executable");
      }
    } catch {
      throw new TypeError("PROVIDER_CORE GitHub CLI executable is invalid");
    }
  }
  return deepFreeze({
    ...snapshot,
    ...(ghExecutable === undefined ? {} : { ghExecutable }),
    gitEnvironment: createProviderCoreGitEnvironment(environment, platform),
    gitExecutable,
    repositoryRoot,
  });
}
