import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { appendFileSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  captureProviderCoreBootstrapSnapshot,
  createProviderCoreExecutionContext,
} from "./execution-context.mjs";
import { resolveInstalledToolingIdentity } from "./installed-tooling.mjs";
import { isProviderCoreElectronInspectionPhase } from "./process-policy.mjs";
import {
  isProviderCoreWindowsCleanupInvocation,
  resolveProviderCoreWindowsCleanupExecutable,
} from "./process-tree.mjs";
import { POLICY_ROOTS } from "./toolchain-policy.mjs";

export {
  createProviderCoreGuardedChildProcessApi,
  prepareForkDispatch,
} from "./process-policy.mjs";

export const PROVIDER_CORE_NETWORK_AUDIT_ENV = "ONEPIX_PROVIDER_CORE_NETWORK_AUDIT_FILE";
export const PROVIDER_CORE_NETWORK_SESSION_ENV = "ONEPIX_PROVIDER_CORE_NETWORK_SESSION";
export const PROVIDER_CORE_NETWORK_DENIAL_MESSAGE = "PROVIDER_CORE external network denied";
export const PROVIDER_CORE_CHILD_DENIAL_MESSAGE = "PROVIDER_CORE child process denied";
export const PROVIDER_CORE_NETWORK_HANDOFF_ENV = "ONEPIX_PROVIDER_CORE_NETWORK_HANDOFF";
export const PROVIDER_CORE_PHASE_ENV = "ONEPIX_PROVIDER_CORE_PHASE";

const PROVIDER_CORE_NETWORK_AUTH_ENV = "ONEPIX_PROVIDER_CORE_NETWORK_AUTH";
const PROVIDER_CORE_NETWORK_PARENT_AUDIT_ENV = "ONEPIX_PROVIDER_CORE_NETWORK_PARENT_AUDIT";
const PROVIDER_CORE_NETWORK_PARENT_SESSION_ENV = "ONEPIX_PROVIDER_CORE_NETWORK_PARENT_SESSION";
const PROVIDER_CORE_ALLOWED_EXECUTABLES_ENV = "ONEPIX_PROVIDER_CORE_ALLOWED_EXECUTABLES";
const PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS_ENV =
  "ONEPIX_PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS";
const PROVIDER_CORE_MEDIA_RUNTIME_EXECUTABLES_ENV =
  "ONEPIX_PROVIDER_CORE_MEDIA_RUNTIME_EXECUTABLES";
const PROVIDER_CORE_PACKAGE_SMOKE_EXECUTABLE_ENV =
  "ONEPIX_PROVIDER_CORE_PACKAGE_SMOKE_EXECUTABLE";
const xattrExecutablePath = "/usr/bin/xattr";
const packageProbeExecutablePaths = Object.freeze({
  ps: "/bin/ps",
  pwd: "/bin/pwd",
});
const guardPath = fileURLToPath(
  new URL("./network-guard.mjs", import.meta.url),
);
const repositoryRoot = realpathSync(dirname(dirname(dirname(dirname(guardPath)))));
const require = createRequire(join(repositoryRoot, "package.json"));
const guardImport = `--import=${pathToFileURL(guardPath).href}`;
const sessionPattern = /^[A-Za-z0-9._-]{8,128}$/u;
const authKeyPattern = /^[a-f0-9]{64}$/u;
const handoffPattern = /^[a-f0-9]{64}$/u;
const dnsOperationPattern = /^(?:lookup|lookupService|reverse|resolve)/u;
const repeatCandidatePattern = /^[a-f0-9]{40}$/u;
const repeatAttemptPattern = /^(?:[1-9]|1[0-9]|20)$/u;
const repeatGenerationPattern =
  /^provider-core-generation-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const repeatNoncePattern = /^[a-z0-9]{8,32}$/u;
const providerCoreQuickCreateE2EProfileNames = Object.freeze([
  "quick-create-direct-tts",
  "quick-create-named-llm",
  "quick-create-profile",
  "quick-create-provider-instances",
]);
const providerCoreProjectDirectoryEnumerationScript = Object.freeze([
  "const fs=require('node:fs');",
  "const first=fs.statSync('.');",
  "fs.writeSync(1,JSON.stringify({dev:String(first.dev),ino:String(first.ino)})+'\\n');",
  "const directory=fs.opendirSync('.');let count=0;let entry;",
  "while((entry=directory.readSync())!==null){",
  "if(++count>5000){directory.closeSync();process.exit(76);}",
  "fs.writeSync(1,JSON.stringify(entry.name)+'\\n');}",
  "directory.closeSync();",
  "const second=fs.statSync('.');",
  "if(first.dev!==second.dev||first.ino!==second.ino)process.exit(75);",
]).join("");
const repeatWrapperPath = join(
  repositoryRoot,
  "scripts",
  "run-provider-core-repeat.mjs",
);
const repeatRuntimePath = join(
  repositoryRoot,
  "scripts",
  "run-provider-core-repeat.runtime.mjs",
);
const canonicalWrapperPath = join(
  repositoryRoot,
  "scripts",
  "run-provider-core-canonical.mjs",
);
const canonicalRuntimePath = join(
  repositoryRoot,
  "scripts",
  "run-provider-core-canonical.runtime.mjs",
);
let authenticatedYamlParser;
let activeGuardState;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function loadAuthenticatedYamlParser() {
  const manifestPath = join(repositoryRoot, "package.json");
  const lockfilePath = join(repositoryRoot, "pnpm-lock.yaml");
  let manifest;
  let lockfile;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    lockfile = readFileSync(lockfilePath, "utf8");
  } catch {
    throw new TypeError("PROVIDER_CORE YAML parser policy is invalid");
  }
  const version = manifest.devDependencies?.yaml;
  const escapedVersion = typeof version === "string"
    ? version.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    : "";
  const rootEntry = new RegExp(
    `(?:^|\\n)      yaml:\\r?\\n        specifier: ${escapedVersion}\\r?\\n        version: ${escapedVersion}(?:\\r?\\n|$)`,
    "u",
  );
  const packageEntry = new RegExp(
    `(?:^|\\n)  yaml@${escapedVersion}:\\r?\\n    resolution: \\{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\\}`,
    "u",
  );
  if (
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(version ?? "") ||
    !rootEntry.test(lockfile) ||
    packageEntry.exec(lockfile)?.[1] === undefined
  ) {
    throw new TypeError("PROVIDER_CORE YAML parser policy is invalid");
  }
  try {
    const installed = resolveInstalledToolingIdentity({
      lockfile: lockfilePath,
      repositoryRoot,
    }, "yaml");
    const packageRequire = createRequire(installed.manifestPath);
    const resolvedManifest = packageRequire.resolve("yaml/package.json");
    if (
      realpathSync(resolvedManifest) !== installed.manifestPath ||
      installed.version !== version
    ) {
      throw new TypeError("invalid parser");
    }
    return packageRequire("yaml");
  } catch {
    throw new TypeError("PROVIDER_CORE YAML parser policy is invalid");
  }
}

function parseAuthenticatedYaml(source, options) {
  if (authenticatedYamlParser === undefined) {
    authenticatedYamlParser = loadAuthenticatedYamlParser().parse;
  }
  return authenticatedYamlParser(source, options);
}

function hmac(key, value) {
  return createHmac("sha256", Buffer.from(key, "hex")).update(value).digest("hex");
}

function sameHex(left, right) {
  if (
    typeof left !== "string" ||
    typeof right !== "string" ||
    left.length !== right.length
  ) {
    return false;
  }
  return timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function handoffPayload(
  parentSession,
  parentAuditSha256,
  childSession,
  childAuditSha256,
) {
  return [
    "provider-core-nested-handoff-v2",
    parentSession,
    parentAuditSha256,
    childSession,
    childAuditSha256,
  ].join("\0");
}

function nestedSummaryPayload(record) {
  return [
    "provider-core-nested-summary-v2",
    record.session,
    record.childSession,
    record.auditSha256,
    record.handoff,
    record.readyProcesses,
    record.loopbackConnections,
    record.externalConnections,
  ].join("\0");
}

function appendRecord(path, record) {
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
}

export function createProviderCoreProcessAudit(path, session) {
  return {
    externalAttempts: 0,
    loopbackAttempts: 0,
    bind(boundary, host, port) {
      appendRecord(path, {
        boundary,
        host,
        kind: "bind",
        pid: process.pid,
        port,
        session,
      });
    },
    external(boundary, host, port) {
      this.externalAttempts += 1;
      appendRecord(path, {
        boundary,
        host: String(host),
        kind: "external",
        pid: process.pid,
        port: Number.isSafeInteger(port) && port >= 0 && port <= 65_535
          ? port
          : 0,
        session,
      });
    },
    loopback(boundary, host, port) {
      this.loopbackAttempts += 1;
      appendRecord(path, {
        boundary,
        host,
        kind: "loopback",
        pid: process.pid,
        port,
        session,
      });
    },
  };
}

export function authorizeTestTarget(
  host,
  port,
  audit,
  boundary = "network",
) {
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1) {
    if (typeof audit?.external === "function") {
      audit.external(boundary, String(host), port);
    } else if (audit !== undefined) {
      audit.externalAttempts += 1;
    }
    throw new TypeError(PROVIDER_CORE_NETWORK_DENIAL_MESSAGE);
  }
  if (typeof audit?.loopback === "function") {
    audit.loopback(boundary, host, port);
  } else if (audit !== undefined) {
    audit.loopbackAttempts += 1;
  }
}

function authorizeFixtureBind(host, port, audit, boundary) {
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 0) {
    if (typeof audit?.external === "function") {
      audit.external(boundary, String(host), port);
    } else if (audit !== undefined) {
      audit.externalAttempts += 1;
    }
    throw new TypeError(PROVIDER_CORE_NETWORK_DENIAL_MESSAGE);
  }
  audit?.bind?.(boundary, host, port);
}

function hostAndPortFromConnect(args) {
  const first = args[0];
  if (Array.isArray(first)) {
    const normalized = hostAndPortFromConnect(first);
    return {
      ...normalized,
      port:
        typeof normalized.port === "string" &&
          /^[1-9][0-9]*$/u.test(normalized.port)
          ? Number(normalized.port)
          : normalized.port,
    };
  }
  if (typeof first === "number") {
    return {
      host: typeof args[1] === "string" ? args[1] : undefined,
      port: first,
    };
  }
  if (first !== null && typeof first === "object") {
    return { host: first.host, port: first.port };
  }
  return { host: undefined, port: undefined };
}

function hostAndPortFromListen(args) {
  const first = args[0];
  if (typeof first === "number") {
    return {
      host: typeof args[1] === "string" ? args[1] : undefined,
      port: first,
    };
  }
  if (first !== null && typeof first === "object") {
    return { host: first.host, port: first.port };
  }
  return { host: undefined, port: undefined };
}

function hostAndPortFromRequest(input, options) {
  let host;
  let port;
  const apply = (value) => {
    if (value instanceof URL) {
      host = value.hostname;
      port = value.port === ""
        ? ["https:", "wss:"].includes(value.protocol) ? 443 : 80
        : Number(value.port);
      return;
    }
    if (typeof value === "string") {
      try {
        apply(new URL(value));
      } catch {
        host = undefined;
        port = undefined;
      }
      return;
    }
    if (value !== null && typeof value === "object") {
      host = value.hostname ?? value.host ?? host;
      port = Number(value.port ?? port);
      if (!Number.isInteger(port)) {
        port = value.protocol === "https:" ? 443 : 80;
      }
    }
  };
  apply(input);
  apply(options);
  return { host, port };
}

function guardRequest(audit, boundary, original) {
  return function guardedRequest(...args) {
    const { host, port } = hostAndPortFromRequest(args[0], args[1]);
    authorizeTestTarget(host, port, audit, boundary);
    return Reflect.apply(original, this, args);
  };
}

function guardConnect(audit, boundary, original) {
  return function guardedConnect(...args) {
    const { host, port } = hostAndPortFromConnect(args);
    authorizeTestTarget(
      host,
      host === "127.0.0.1" && (!Number.isInteger(port) || port < 1)
        ? 443
        : port,
      audit,
      boundary,
    );
    return Reflect.apply(original, this, args);
  };
}

function guardListen(audit, boundary, original) {
  return function guardedListen(...args) {
    const { host, port } = hostAndPortFromListen(args);
    authorizeFixtureBind(host, port, audit, boundary);
    return Reflect.apply(original, this, args);
  };
}

function guardDns(audit, boundary, original, allowLiteralLookup = false) {
  return function guardedDns(hostname, ...args) {
    if (allowLiteralLookup && hostname === "127.0.0.1") {
      authorizeTestTarget(hostname, 53, audit, boundary);
    } else {
      audit.external(boundary, String(hostname), 53);
      throw new TypeError(PROVIDER_CORE_NETWORK_DENIAL_MESSAGE);
    }
    return Reflect.apply(original, this, [hostname, ...args]);
  };
}

function exactExecutable(path) {
  if (typeof path !== "string" || !isAbsolute(path)) return undefined;
  const metadata = lstatSync(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) return undefined;
  return realpathSync(path);
}

function capturedPackageManagerExecutable(context) {
  if (
    context.phase !== "package-build" ||
    context.platform === "win32" ||
    typeof context.environment.PATH !== "string"
  ) return undefined;
  for (const directory of context.environment.PATH.split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    try {
      const executable = exactExecutable(join(directory, "pnpm"));
      if (executable !== undefined) return executable;
    } catch {
      // Continue through the frozen PATH until an exact regular file is found.
    }
  }
  return undefined;
}

function capturedPackageProbeExecutables(context) {
  const executables = new Map();
  if (context.phase !== "package-build" || context.platform !== "darwin") {
    return executables;
  }
  for (const [role, path] of Object.entries(packageProbeExecutablePaths)) {
    const executable = exactExecutable(path);
    if (executable === undefined) {
      throw new TypeError(`PROVIDER_CORE package ${role} probe executable is invalid`);
    }
    executables.set(executable, role);
  }
  return executables;
}

function defaultAllowedExecutables(
  additional = [],
  nodeExecutable = process.execPath,
  platform = process.platform,
  architecture = process.arch,
  policyRoot = repositoryRoot,
) {
  const candidates = [
    nodeExecutable,
    ...additional,
    ...installedEsbuildExecutables({
      architecture,
      platform,
      repositoryRoot: policyRoot,
    }).keys(),
    ...provisionedMediaRuntimeExecutables(platform, architecture).keys(),
  ];
  if (platform === "darwin") {
    candidates.push(xattrExecutablePath);
  }
  try {
    candidates.push(lockedElectronExecutable());
  } catch {
    // Electron is optional outside the desktop workspace.
  }
  const resolved = [];
  for (const candidate of candidates) {
    try {
      const exact = exactExecutable(candidate);
      if (exact !== undefined) resolved.push(exact);
    } catch {
      if (additional.includes(candidate)) {
        throw new TypeError(`PROVIDER_CORE approved executable is invalid: ${candidate}`);
      }
    }
  }
  return [...new Set(resolved)].sort();
}

function exactNodeEntrypoint(path) {
  if (typeof path !== "string" || !isAbsolute(path)) return undefined;
  const metadata = lstatSync(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) return undefined;
  return realpathSync(path);
}

function exactEntrypoint(path) {
  try {
    return exactNodeEntrypoint(path);
  } catch {
    return undefined;
  }
}

function exactBinary(path) {
  try {
    return exactExecutable(path);
  } catch {
    return undefined;
  }
}

function hasExactNodeRuntime(context, path) {
  const entrypoint = exactEntrypoint(path);
  return entrypoint !== undefined &&
    context.allowedNodeEntrypoints.has(entrypoint);
}

function hasAuthenticatedGuardEnvironment(context) {
  return (
    authKeyPattern.test(context.authKey ?? "") &&
    sessionPattern.test(context.session ?? "") &&
    context.environment?.NODE_OPTIONS === context.nodeOptions &&
    context.environment?.[PROVIDER_CORE_NETWORK_AUTH_ENV] === context.authKey &&
    context.environment?.[PROVIDER_CORE_NETWORK_AUDIT_ENV] === context.auditPath &&
    context.environment?.[PROVIDER_CORE_NETWORK_SESSION_ENV] === context.session
  );
}

function hasCapturedNodeArgv(context) {
  return (
    Array.isArray(context.argv) &&
    exactBinary(context.argv[0]) === context.nodeExecutable
  );
}

function isAuthenticatedRepeatContext(context) {
  return (
    hasAuthenticatedGuardEnvironment(context) &&
    hasCapturedNodeArgv(context) &&
    context.argv.length === 2 &&
    exactEntrypoint(context.argv[1]) === exactEntrypoint(repeatWrapperPath) &&
    hasExactNodeRuntime(context, repeatRuntimePath)
  );
}

function parseRepeatCanonicalInvocation(args) {
  if (
    !Array.isArray(args) ||
    args.length !== 9 ||
    exactEntrypoint(args[0]) !== exactEntrypoint(canonicalWrapperPath) ||
    args[1] !== "--expected-candidate" ||
    !repeatCandidatePattern.test(args[2] ?? "") ||
    args[3] !== "--repeat-attempt" ||
    !repeatAttemptPattern.test(args[4] ?? "") ||
    args[5] !== "--generation-id" ||
    !repeatGenerationPattern.test(args[6] ?? "") ||
    args[7] !== "--run-id"
  ) {
    return undefined;
  }
  const attempt = Number(args[4]);
  const match = /^repeat-([0-9]{2})-([a-z0-9]{8,32})$/u.exec(
    args[8] ?? "",
  );
  if (
    match === null ||
    !repeatNoncePattern.test(match[2]) ||
    match[1] !== String(attempt).padStart(2, "0")
  ) {
    return undefined;
  }
  return Object.freeze({ attempt, nonce: match[2] });
}

function isAuthenticatedRepeatCanonicalContext(context) {
  return (
    hasAuthenticatedGuardEnvironment(context) &&
    hasCapturedNodeArgv(context) &&
    hasExactNodeRuntime(context, repeatRuntimePath) &&
    parseRepeatCanonicalInvocation(context.argv.slice(1)) !== undefined
  );
}

function defaultAllowedNodeEntrypoints(
  additional = [],
  nodeExecutable = process.execPath,
) {
  const candidates = [
    join(repositoryRoot, "scripts", "quality", "provider-core", "toolchain-policy.mjs"),
    join(repositoryRoot, "scripts", "run-provider-core-coverage.mjs"),
    join(repositoryRoot, "scripts", "run-provider-core-coverage.runtime.mjs"),
    join(repositoryRoot, "scripts", "run-provider-core-tests.mjs"),
    join(repositoryRoot, "scripts", "run-provider-core-tests.runtime.mjs"),
    join(repositoryRoot, "scripts", "verify-package.mjs"),
    join(repositoryRoot, "scripts", "verify-package.runtime.mjs"),
    join(
      repositoryRoot,
      "apps",
      "desktop",
      "test",
      "fixtures",
      "renderer-layout-electron-main.cjs",
    ),
    ...additional,
  ];
  for (const [packageName, binName] of [
    ["typescript", "tsc"],
    ["vitest", "vitest"],
    ["electron-vite", "electron-vite"],
    ["@playwright/test", "playwright"],
    ["electron-builder", "electron-builder"],
  ]) {
    try {
      candidates.push(
        resolveNodeCliInvocation(packageName, binName, [], {
          execPath: nodeExecutable,
        }).args[0],
      );
    } catch {
      // Optional package entry points are absent outside their workspaces.
    }
  }
  const resolved = [];
  for (const candidate of candidates) {
    try {
      const exact = exactNodeEntrypoint(candidate);
      if (exact !== undefined) resolved.push(exact);
    } catch {
      if (additional.includes(candidate)) {
        throw new TypeError(
          `PROVIDER_CORE approved Node entry point is invalid: ${candidate}`,
        );
      }
    }
  }
  return [...new Set(resolved)].sort();
}

function denyChild(context, boundary, command) {
  context.audit.external(boundary, String(command), 0);
  throw new TypeError(PROVIDER_CORE_CHILD_DENIAL_MESSAGE);
}

const childOptionEnvironmentSource =
  Symbol("PROVIDER_CORE child option environment source");
const childOptionOwnKeys = Symbol("PROVIDER_CORE child option own keys");
const repeatCanonicalOptionKeys = Object.freeze([
  "cwd",
  "env",
  "shell",
  "signal",
  "stdio",
]);

function authorizeRepeatCanonicalInvocation(
  context,
  boundary,
  args,
  options,
) {
  const ownKeys = options[childOptionOwnKeys];
  if (
    parseRepeatCanonicalInvocation(args) === undefined ||
    !Array.isArray(ownKeys) ||
    ownKeys.some((key) => typeof key !== "string") ||
    !sameArguments([...ownKeys].sort(), repeatCanonicalOptionKeys) ||
    !sameArguments(Object.keys(options).sort(), repeatCanonicalOptionKeys) ||
    options.cwd !== context.repositoryRoot ||
    !exactRepositoryCwd(context, options) ||
    !Object.isFrozen(context.environment) ||
    options[childOptionEnvironmentSource] !== context.environment ||
    !sameEnvironment(options.env, context.environment) ||
    options.shell !== false ||
    !(options.signal instanceof AbortSignal) ||
    options.stdio !== "inherit"
  ) {
    denyChild(context, boundary, "<repeat canonical arguments>");
  }
}

function authorizeElectronArguments(
  context,
  boundary,
  args,
  options,
) {
  if (isProviderCoreQuickCreateElectronInvocationAllowed(context, args, options)) {
    return;
  }
  let entrypoint;
  let cwd;
  try {
    entrypoint = exactNodeEntrypoint(args[2]);
    cwd = options.cwd === undefined
      ? join(repositoryRoot, "apps", "desktop")
      : realpathSync(options.cwd);
  } catch {
    denyChild(context, boundary, "<electron arguments>");
  }
  if (
    !isProviderCoreElectronInspectionPhase(context.phase) ||
    args.length !== 7 ||
    args[0] !== "--inspect=0" ||
    args[1] !== "--remote-debugging-port=0" ||
    entrypoint !== context.electronFixtureLauncher ||
    !context.allowedNodeEntrypoints.has(entrypoint) ||
    cwd !== context.electronFixtureWorkingDirectory ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(args[3]) ||
    !isAbsolute(args[4]) ||
    !/^[1-9][0-9]{1,4}$/u.test(args[5]) ||
    !/^[1-9][0-9]{1,4}$/u.test(args[6])
  ) {
    denyChild(context, boundary, "<electron arguments>");
  }
}

function isExactPathDescendant(root, candidate) {
  if (
    !isAbsolute(root) ||
    !isAbsolute(candidate) ||
    resolve(root) !== root ||
    resolve(candidate) !== candidate
  ) {
    return false;
  }
  const child = relative(root, candidate);
  return child !== "" &&
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child);
}

function hasOnlyNonSymlinkDirectories(root, candidate) {
  if (!isExactPathDescendant(root, candidate)) return false;
  const child = relative(root, candidate);
  let current = root;
  for (const segment of child.split(sep)) {
    current = join(current, segment);
    const metadata = lstatSync(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return false;
  }
  return true;
}

function isMissingOrExactNonSymlinkDirectory(path, expectedRealpath) {
  try {
    const metadata = lstatSync(path);
    return metadata.isDirectory() &&
      !metadata.isSymbolicLink() &&
      realpathSync(path) === expectedRealpath;
  } catch (error) {
    return error !== null &&
      typeof error === "object" &&
      error.code === "ENOENT";
  }
}

export function isProviderCoreQuickCreateElectronInvocationAllowed(context, args, options) {
  if (
    context?.phase !== "e2e" ||
    !Array.isArray(args) ||
    args[0] !== "--inspect=0" ||
    args[1] !== "--remote-debugging-port=0" ||
    args[2] !== "--force-color-profile=srgb" ||
    args[3] !== "--lang=en-US" ||
    options?.env?.ONEPIX_E2E_TEST_MODE !== "1" ||
    options?.env?.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES !== "1"
  ) {
    return false;
  }
  if (args.length === 7) {
    try {
      const repository = realpathSync(context.repositoryRoot);
      const fixture = join(
        repository,
        "tests",
        "e2e",
        "fixtures",
        "onepix-home-electron-main.cjs",
      );
      const exactFixture = exactNodeEntrypoint(args[4]);
      const cwd = realpathSync(options.cwd);
      const home = args[5];
      const userData = args[6];
      if (
        typeof home !== "string" ||
        typeof userData !== "string" ||
        !isAbsolute(home) ||
        !isAbsolute(userData) ||
        resolve(home) !== home ||
        resolve(userData) !== userData
      ) {
        return false;
      }
      const storageRoot = dirname(home);
      const playwrightRootPath = join(repository, "test-results", "playwright");
      const playwrightRoot = realpathSync(playwrightRootPath);
      const exactStorageRoot = realpathSync(storageRoot);
      const storageMetadata = lstatSync(storageRoot);
      return args[4] === fixture &&
        exactFixture === fixture &&
        options.cwd === repository &&
        cwd === repository &&
        home === join(storageRoot, "home") &&
        userData === join(storageRoot, "electron-user-data") &&
        isExactPathDescendant(playwrightRootPath, storageRoot) &&
        hasOnlyNonSymlinkDirectories(repository, storageRoot) &&
        storageMetadata.isDirectory() &&
        !storageMetadata.isSymbolicLink() &&
        isExactPathDescendant(playwrightRoot, exactStorageRoot) &&
        isMissingOrExactNonSymlinkDirectory(
          home,
          join(exactStorageRoot, "home"),
        ) &&
        isMissingOrExactNonSymlinkDirectory(
          userData,
          join(exactStorageRoot, "electron-user-data"),
        );
    } catch {
      return false;
    }
  }
  if (args.length !== 6) return false;
  const profileArgument = args[5];
  if (typeof profileArgument !== "string" || !profileArgument.startsWith("--user-data-dir=")) {
    return false;
  }
  try {
    const repository = realpathSync(context.repositoryRoot);
    const appsRoot = join(repository, "apps");
    const expectedAppRoot = join(appsRoot, "desktop");
    const appsMetadata = lstatSync(appsRoot);
    const appMetadata = lstatSync(expectedAppRoot);
    const appRoot = realpathSync(args[4]);
    const cwd = realpathSync(options.cwd);
    const profile = profileArgument.slice("--user-data-dir=".length);
    const profileRootPath = join(repository, "test-results", "playwright");
    const profileRoot = realpathSync(profileRootPath);
    const exactProfile = realpathSync(profile);
    const profileMetadata = lstatSync(profile);
    const profileChild = relative(profileRoot, exactProfile);
    return args[4] === expectedAppRoot &&
      options.cwd === repository &&
      appsMetadata.isDirectory() &&
      !appsMetadata.isSymbolicLink() &&
      appMetadata.isDirectory() &&
      !appMetadata.isSymbolicLink() &&
      appRoot === realpathSync(expectedAppRoot) &&
      cwd === repository &&
      isExactPathDescendant(profileRootPath, profile) &&
      hasOnlyNonSymlinkDirectories(repository, profile) &&
      profileMetadata.isDirectory() &&
      !profileMetadata.isSymbolicLink() &&
      profileChild !== "" &&
      profileChild !== ".." &&
      !profileChild.startsWith(`..${sep}`) &&
      !isAbsolute(profileChild);
  } catch {
    return false;
  }
}

export function isProviderCoreOwnedDirectoryScanInvocationAllowed(context, args, options) {
  try {
    const capturedOptionKeys = options?.[childOptionOwnKeys];
    const optionKeys = Array.isArray(capturedOptionKeys)
      ? capturedOptionKeys
      : Reflect.ownKeys(options ?? {});
    if (
      context?.phase !== "e2e" ||
      !Array.isArray(args) ||
      args.length !== 2 ||
      args[0] !== "-e" ||
      args[1] !== providerCoreProjectDirectoryEnumerationScript ||
      optionKeys.some((key) => typeof key !== "string") ||
      !sameArguments([...optionKeys].sort(), [
        "cwd",
        "encoding",
        "env",
        "maxBuffer",
        "timeout",
      ]) ||
      options.encoding !== "utf8" ||
      options.maxBuffer !== 2 * 1_024 * 1_024 ||
      options.timeout !== 30_000 ||
      typeof options.cwd !== "string" ||
      !sameEnvironment(options.env, {
        ...context.environment,
        ELECTRON_RUN_AS_NODE: "1",
      })
    ) {
      return false;
    }
    const repository = realpathSync(context.repositoryRoot);
    if (repository !== context.repositoryRoot) return false;
    const playwrightRoot = join(repository, "test-results", "playwright");
    const cwd = realpathSync(options.cwd);
    if (cwd !== options.cwd || !isExactPathDescendant(playwrightRoot, cwd)) {
      return false;
    }
    const segments = relative(playwrightRoot, cwd).split(sep);
    return segments.length >= 6 &&
      /^e2e-quick-create\.electron-[A-Za-z0-9._-]+$/u.test(segments[0] ?? "") &&
      providerCoreQuickCreateE2EProfileNames.includes(segments[1]) &&
      segments[2] === "home" &&
      segments[3] === ".onepix" &&
      segments[4] === "data" &&
      segments[5] === "workspace" &&
      hasOnlyNonSymlinkDirectories(repository, cwd);
  } catch {
    return false;
  }
}

function authorizeEsbuildArguments(
  context,
  boundary,
  executable,
  args,
) {
  const version = context.esbuildExecutables.get(executable);
  if (
    version === undefined ||
    (
      JSON.stringify(args) !== JSON.stringify([`--service=${version}`]) &&
      JSON.stringify(args) !==
        JSON.stringify([`--service=${version}`, "--ping"])
    )
  ) {
    denyChild(context, boundary, "<esbuild arguments>");
  }
}

function provisionedMediaRuntimeExecutables(
  platform = process.platform,
  architecture = process.arch,
) {
  const executables = new Map();
  if (
    platform !== "darwin" ||
    !["arm64", "x64"].includes(architecture)
  ) {
    return executables;
  }
  const runtimeRoot = join(
    repositoryRoot,
    ".cache",
    "ffmpeg",
    `darwin-${architecture}`,
  );
  for (const role of ["ffmpeg", "ffprobe"]) {
    try {
      const executable = exactExecutable(join(runtimeRoot, role));
      if (executable !== undefined) executables.set(executable, role);
    } catch {
      // An unavailable runtime remains outside the child allowlist.
    }
  }
  return executables;
}

function sameArguments(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function containedTemporaryPath(path) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    resolve(path) !== path
  ) {
    return false;
  }
  const roots = [resolve(tmpdir())];
  try {
    roots.push(realpathSync(tmpdir()));
  } catch {
    return false;
  }
  return roots.some((root) => {
    const child = relative(root, path);
    return (
      child !== "" &&
      child !== ".." &&
      !child.startsWith(`..${sep}`) &&
      !isAbsolute(child)
    );
  });
}

function existingTemporaryFile(path) {
  if (!containedTemporaryPath(path)) return false;
  try {
    const metadata = lstatSync(path);
    return metadata.isFile() && !metadata.isSymbolicLink();
  } catch {
    return false;
  }
}

function temporaryOutput(path, expectedBasename) {
  if (
    !containedTemporaryPath(path) ||
    basename(path) !== expectedBasename
  ) {
    return false;
  }
  try {
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || parent.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  try {
    const target = lstatSync(path);
    return target.isFile() && !target.isSymbolicLink();
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

function ownedE2EMediaPath(context, path, options = {}) {
  if (context?.phase !== "e2e" || typeof path !== "string" || !isAbsolute(path)) {
    return false;
  }
  try {
    const root = realpathSync(join(
      context.repositoryRoot,
      "test-results",
      "playwright",
    ));
    const candidate = options.output === true || options.candidate === true;
    const exact = options.output === true
      ? join(realpathSync(dirname(path)), basename(path))
      : realpathSync(path);
    const child = relative(root, exact);
    const segments = child.split(sep);
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
    const homeLayout = segments.length === 9 &&
      providerCoreQuickCreateE2EProfileNames.includes(segments[1]) &&
      segments[2] === "home" &&
      segments[3] === ".onepix" &&
      segments[4] === "cache" &&
      segments[5] === "media";
    if (
      child === "" ||
      child === ".." ||
      child.startsWith(`..${sep}`) ||
      isAbsolute(child) ||
      !homeLayout ||
      !segments[6]?.startsWith("media-task-") ||
      !uuid.test(segments[6].slice("media-task-".length))
    ) {
      return false;
    }
    if (candidate) {
      if (
        !segments[7]?.startsWith("candidate-") ||
        !uuid.test(segments[7].slice("candidate-".length)) ||
        basename(path) !== options.basename
      ) {
        return false;
      }
      if (options.candidate === true) {
        const target = lstatSync(path);
        return target.isFile() && !target.isSymbolicLink();
      }
      try {
        const target = lstatSync(path);
        return target.isFile() && !target.isSymbolicLink();
      } catch (error) {
        return error?.code === "ENOENT";
      }
    }
    if (segments[7] !== "inputs") return false;
    const metadata = lstatSync(path);
    return metadata.isFile() && !metadata.isSymbolicLink();
  } catch {
    return false;
  }
}

function existingOwnedMediaFile(path, context) {
  return existingTemporaryFile(path) || ownedE2EMediaPath(context, path);
}

function existingOwnedProbeFile(path, context) {
  return existingOwnedMediaFile(path, context) || ownedE2EMediaPath(context, path, {
    basename: "output.mp4",
    candidate: true,
  });
}

function ownedMediaOutput(path, basename, context) {
  return temporaryOutput(path, basename) || ownedE2EMediaPath(context, path, {
    basename,
    output: true,
  });
}

const ffprobeMediaArguments = Object.freeze([
  "-v",
  "error",
  "-show_entries",
  "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration",
  "-of",
  "json",
]);

function authorizedFfprobeArguments(args, context) {
  if (sameArguments(args, ["-version"])) return true;
  if (
    args.length === 8 &&
    sameArguments(args.slice(0, -1), [
      "-v",
      "error",
      "-count_frames",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
    ]) &&
    basename(args.at(-1)) === "one-frame.mp4" &&
    existingTemporaryFile(args.at(-1))
  ) {
    return true;
  }
  return (
    args.length === ffprobeMediaArguments.length + 1 &&
    sameArguments(args.slice(0, -1), ffprobeMediaArguments) &&
    (args.at(-1) === "pipe:0" || existingOwnedProbeFile(args.at(-1), context))
  );
}

const ffmpegSpeechDurationArguments = Object.freeze([
  "-nostdin",
  "-hide_banner",
  "-loglevel",
  "error",
  "-i",
  "pipe:0",
  "-map",
  "0:a:0",
  "-f",
  "null",
  "-",
  "-progress",
  "pipe:1",
  "-nostats",
]);
const ffmpegSpeechPrefix = Object.freeze([
  "-nostdin",
  "-hide_banner",
  "-loglevel",
  "error",
  "-i",
  "pipe:0",
  "-map_metadata",
  "-1",
  "-vn",
  "-sn",
  "-dn",
]);
const ffmpegSpeechWavCodec = Object.freeze([
  "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le",
]);
const ffmpegSpeechMp3Codec = Object.freeze([
  "-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "96k",
]);

function authorizedFfmpegSpeechConversion(args, context) {
  if (!sameArguments(args.slice(0, ffmpegSpeechPrefix.length), ffmpegSpeechPrefix)) {
    return false;
  }
  const output = args.at(-1);
  const codec = args.slice(ffmpegSpeechPrefix.length, -1);
  return (
    sameArguments(codec, ffmpegSpeechWavCodec) && ownedMediaOutput(output, "output.wav", context)
  ) || (
    sameArguments(codec, ffmpegSpeechMp3Codec) && ownedMediaOutput(output, "output.mp3", context)
  );
}

const ffmpegSegmentArgumentsBeforeInputs = Object.freeze([
  "-hide_banner",
  "-loglevel",
  "error",
  "-y",
  "-loop",
  "1",
  "-i",
]);
const ffmpegSegmentArgumentsAfterDuration = Object.freeze([
  "-map",
  "0:v:0",
  "-map",
  "1:a:0",
  "-vf",
  "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
  "-af",
  "aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,apad",
  "-c:v",
  "libx264",
  "-preset",
  "medium",
  "-crf",
  "23",
  "-pix_fmt",
  "yuv420p",
  "-r",
  "30",
  "-c:a",
  "aac",
  "-ar",
  "48000",
  "-ac",
  "1",
  "-movflags",
  "+faststart",
]);

function boundedMediaDuration(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,3})\.\d{3}$/u.test(value)) {
    return false;
  }
  const duration = Number(value);
  return duration >= 0.001 && duration <= 7_200;
}

function authorizedFfmpegSegment(args, context) {
  return (
    args.length ===
      ffmpegSegmentArgumentsBeforeInputs.length +
        ffmpegSegmentArgumentsAfterDuration.length + 6 &&
    sameArguments(
      args.slice(0, ffmpegSegmentArgumentsBeforeInputs.length),
      ffmpegSegmentArgumentsBeforeInputs,
    ) &&
    existingOwnedMediaFile(args[7], context) &&
    args[8] === "-i" &&
    existingOwnedMediaFile(args[9], context) &&
    args[10] === "-t" &&
    boundedMediaDuration(args[11]) &&
    sameArguments(
      args.slice(12, -1),
      ffmpegSegmentArgumentsAfterDuration,
    ) &&
    ownedMediaOutput(args.at(-1), "output.mp4", context)
  );
}

function authorizedFfmpegBgm(args, context) {
  const duration = args[17];
  if (
    !boundedMediaDuration(duration) ||
    !existingOwnedMediaFile(args[5], context) ||
    !existingOwnedMediaFile(args[9], context) ||
    !ownedMediaOutput(args.at(-1), "output.mp4", context)
  ) {
    return false;
  }
  const filter = [
    `[0:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[base]`,
    "[1:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,volume=0.2[music]",
    `[base][music]amix=inputs=2:duration=first:dropout_transition=0,atrim=duration=${duration}[a]`,
  ].join(";");
  return sameArguments(args, [
    "-hide_banner", "-loglevel", "error", "-y", "-i", args[5],
    "-stream_loop", "-1", "-i", args[9],
    "-filter_complex", filter,
    "-map", "0:v:0", "-map", "[a]", "-t", duration,
    "-c:v", "copy", "-c:a", "aac", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", args.at(-1),
  ]);
}

function authorizedFfmpegArguments(args, context) {
  if (
    sameArguments(args, ["-version"]) ||
    [
      "-decoders",
      "-encoders",
      "-filters",
      "-formats",
    ].some((operation) =>
      sameArguments(args, ["-hide_banner", operation]))
  ) {
    return true;
  }
  if (
    args.length === 16 &&
    sameArguments(args.slice(0, -1), [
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
    ]) &&
    temporaryOutput(args.at(-1), "one-frame.mp4")
  ) {
    return true;
  }
  return sameArguments(args, ffmpegSpeechDurationArguments) ||
    authorizedFfmpegSpeechConversion(args, context) ||
    authorizedFfmpegSegment(args, context) ||
    authorizedFfmpegBgm(args, context);
}

export function isProviderCoreMediaRuntimeInvocationAllowed(role, args, context) {
  return role === "ffmpeg"
    ? authorizedFfmpegArguments(args, context)
    : role === "ffprobe" && authorizedFfprobeArguments(args, context);
}

function authorizeMediaRuntimeArguments(
  context,
  boundary,
  executable,
  args,
) {
  const role = context.mediaRuntimeExecutables.get(executable);
  const authorized = isProviderCoreMediaRuntimeInvocationAllowed(role, args, context);
  if (!authorized) {
    denyChild(context, boundary, "<media runtime arguments>");
  }
}

function authorizePackageSmokeArguments(context, boundary, args, options) {
  const profileArgument = args?.[2];
  const profilePath = typeof profileArgument === "string" &&
      profileArgument.startsWith("--user-data-dir=")
    ? profileArgument.slice("--user-data-dir=".length)
    : undefined;
  let profileMetadata;
  try {
    profileMetadata = profilePath === undefined
      ? undefined
      : lstatSync(profilePath);
  } catch {
    profileMetadata = undefined;
  }
  if (
    args.length !== 3 ||
    options.detached !== false ||
    args[0] !== "--force-color-profile=srgb" ||
    args[1] !== "--remote-debugging-port=0" ||
    profilePath === undefined ||
    !containedTemporaryPath(profilePath) ||
    !basename(profilePath).startsWith("onepix-package-smoke-") ||
    profileMetadata === undefined ||
    !profileMetadata.isDirectory() ||
    profileMetadata.isSymbolicLink()
  ) {
    denyChild(context, boundary, "<package smoke arguments>");
  }
}

function authorizePackageManagerArguments(context, boundary, args, options) {
  const optionKeys = Object.keys(options).sort();
  const allowedKeys = new Set(["cwd", "env", "shell", "stdio", "windowsHide"]);
  let cwd;
  try {
    cwd = typeof options.cwd === "string" && isAbsolute(options.cwd)
      ? realpathSync(options.cwd)
      : undefined;
  } catch {
    cwd = undefined;
  }
  const environment = options.env;
  const environmentMatches = environment === undefined ||
    (
      environment !== null &&
      typeof environment === "object" &&
      environment.PATH === context.environment.PATH &&
      Object.values(environment).every((value) => typeof value === "string")
    );
  const validStdio = options.stdio === undefined ||
    sameArguments(options.stdio, ["ignore", "pipe", "ignore"]);
  const validArguments = [
    ["--workspace-root", "exec", "pwd"],
    ["config", "list"],
    ["--version"],
    [
      "list",
      "--prod",
      "--json",
      "--depth",
      "Infinity",
      "--silent",
      "--loglevel=error",
    ],
  ].some((expected) => sameArguments(args, expected));
  if (
    context.phase !== "package-build" ||
    optionKeys.some((key) => !allowedKeys.has(key)) ||
    !new Set([
      context.repositoryRoot,
      context.electronFixtureWorkingDirectory,
    ]).has(cwd) ||
    !environmentMatches ||
    ![undefined, false].includes(options.shell) ||
    ![undefined, true].includes(options.windowsHide) ||
    !validStdio ||
    !validArguments
  ) denyChild(context, boundary, "<package manager arguments>");
}

const packagePwdOptionKeys = Object.freeze([
  "all",
  "buffer",
  "cleanup",
  "cwd",
  "encoding",
  "env",
  "extendEnv",
  "forceKillAfterDelay",
  "gracefulCancel",
  "ipc",
  "ipcInput",
  "killSignal",
  "lines",
  "localDirectory",
  "maxBuffer",
  "node",
  "nodePath",
  "preferLocal",
  "reject",
  "serialization",
  "shell",
  "stdio",
  "stripFinalNewline",
  "timeoutDuration",
  "verbose",
  "windowsHide",
]);
const packagePwdExtraOptionKeys = Object.freeze([
  "all",
  "buffer",
  "cleanup",
  "extendEnv",
  "forceKillAfterDelay",
  "gracefulCancel",
  "ipc",
  "ipcInput",
  "lines",
  "localDirectory",
  "node",
  "nodePath",
  "preferLocal",
  "reject",
  "stripFinalNewline",
  "timeoutDuration",
  "verbose",
]);
const packagePwdArrayOptionKeys = new Set([
  "buffer",
  "lines",
  "maxBuffer",
  "stdio",
  "stripFinalNewline",
  "verbose",
]);

function exactPackagePwdEnvironment(context, environment) {
  if (
    typeof context.environment.PATH !== "string" ||
    environment === null ||
    typeof environment !== "object" ||
    Array.isArray(environment)
  ) return false;
  const match =
    /^pnpm\/([^ ]+) npm\/\? node\/([^ ]+) ([^ ]+) ([^ ]+)$/u.exec(
      environment.npm_config_user_agent ?? "",
    );
  const { npm_config_user_agent: userAgent, ...baseEnvironment } = environment;
  const {
    npm_config_user_agent: _capturedUserAgent,
    ...capturedEnvironment
  } = context.environment;
  if (
    match === null ||
    !/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(match[1]) ||
    match[2] !== `v${process.versions.node}` ||
    match[3] !== context.platform ||
    match[4] !== context.architecture ||
    userAgent !== match[0]
  ) return false;
  const prefix = [
    `.${sep}node_modules${sep}.bin`,
    join(context.repositoryRoot, "node_modules", ".bin"),
  ].join(delimiter) + delimiter;
  const path = context.environment.PATH.startsWith(prefix)
    ? context.environment.PATH
    : `${prefix}${context.environment.PATH}`;
  return sameEnvironment(baseEnvironment, {
    ...capturedEnvironment,
    PATH: path,
    PNPM_PACKAGE_NAME: "onepix",
    npm_command: "exec",
    pnpm_config_verify_deps_before_run: "false",
  });
}

function exactPackagePwdOptions(context, options) {
  const ownKeys = options[childOptionOwnKeys];
  return Array.isArray(ownKeys) &&
    ownKeys.every((key) => typeof key === "string") &&
    sameArguments([...ownKeys].sort(), packagePwdOptionKeys) &&
    exactRepositoryCwd(context, options) &&
    exactRepositoryCwd(context, { cwd: options.localDirectory }) &&
    exactPackagePwdEnvironment(context, options.env) &&
    options.all === false &&
    sameArguments(options.buffer, [true, true, true, true]) &&
    options.cleanup === true &&
    options.encoding === "utf8" &&
    options.extendEnv === true &&
    options.forceKillAfterDelay === 5_000 &&
    options.gracefulCancel === false &&
    options.ipc === false &&
    options.ipcInput === undefined &&
    options.killSignal === "SIGTERM" &&
    sameArguments(options.lines, [false, false, false, false]) &&
    sameArguments(options.maxBuffer, [
      100_000_000,
      100_000_000,
      100_000_000,
      100_000_000,
    ]) &&
    options.node === false &&
    options.nodePath === context.nodeExecutable &&
    options.preferLocal === false &&
    options.reject === true &&
    options.serialization === "advanced" &&
    options.shell === false &&
    sameArguments(options.stdio, ["inherit", "inherit", "inherit"]) &&
    sameArguments(options.stripFinalNewline, [true, true, true, true]) &&
    options.timeoutDuration === undefined &&
    sameArguments(options.verbose, ["none", "none", "none", "none"]) &&
    options.windowsHide === true;
}

function authorizePackageProbeArguments(
  context,
  boundary,
  executable,
  args,
  options,
) {
  const role = context.packageProbeExecutables.get(executable);
  const optionKeys = Object.keys(options).sort();
  const validPwd = role === "pwd" &&
    args.length === 0 &&
    exactPackagePwdOptions(context, options);
  const validPs = role === "ps" &&
    sameArguments(args, ["-A", "-o", "ppid,pid"]) &&
    optionKeys.length === 0;
  if (
    context.phase !== "package-build" ||
    (!validPwd && !validPs)
  ) denyChild(context, boundary, `<package ${role ?? "unknown"} probe arguments>`);
}

function authorizeXattrArguments(context, boundary, args) {
  const approvedTargets = new Set([
    ...["darwin-x64", "darwin-arm64"].flatMap((target) =>
      ["ffmpeg", "ffprobe"].map((executable) =>
        join(repositoryRoot, ".cache", "ffmpeg", target, executable))),
    ...context.mediaRuntimeExecutables.keys(),
  ]);
  const requestedTarget = typeof args?.[0] === "string"
    ? resolve(args[0])
    : undefined;
  let target;
  let metadata;
  try {
    metadata = requestedTarget === undefined
      ? undefined
      : lstatSync(requestedTarget);
    target = requestedTarget === undefined
      ? undefined
      : realpathSync(requestedTarget);
  } catch {
    metadata = undefined;
    target = undefined;
  }
  if (
    context.platform !== "darwin" ||
    args.length !== 1 ||
    !approvedTargets.has(target) ||
    metadata === undefined ||
    !metadata.isFile() ||
    metadata.isSymbolicLink()
  ) {
    denyChild(context, boundary, "<xattr arguments>");
  }
}

function sameEnvironment(actual, expected) {
  if (
    actual === null ||
    typeof actual !== "object" ||
    expected === null ||
    typeof expected !== "object"
  ) {
    return false;
  }
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return sameArguments(actualKeys, expectedKeys) &&
    actualKeys.every((key) =>
      typeof actual[key] === "string" && actual[key] === expected[key]);
}

function exactRepositoryCwd(context, options) {
  if (typeof options.cwd !== "string" || !isAbsolute(options.cwd)) {
    return false;
  }
  try {
    return realpathSync(options.cwd) === context.repositoryRoot;
  } catch {
    return false;
  }
}

function exactGitArguments(context, args) {
  const prefix = ["-C", context.repositoryRoot];
  return sameArguments(args, [...prefix, "rev-parse", "HEAD"]) ||
    sameArguments(args, [
      ...prefix,
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ]) ||
    sameArguments(args, [...prefix, "ls-files", "-s", "-z"]) ||
    (
      args.length === 7 + POLICY_ROOTS.length &&
      sameArguments(args.slice(0, 6), [
        ...prefix,
        "ls-tree",
        "-rz",
        "-l",
        args[5],
      ]) &&
      /^[a-f0-9]{40}$/u.test(args[5]) &&
      args[6] === "--" &&
      sameArguments(args.slice(7), POLICY_ROOTS)
    ) ||
    sameArguments(args, [...prefix, "cat-file", "--batch"]);
}

function authorizeGitArguments(context, boundary, args, options) {
  const optionKeys = Object.keys(options).sort();
  const allowedKeys = new Set([
    "cwd",
    "detached",
    "encoding",
    "env",
    "shell",
    "stdio",
    "windowsHide",
  ]);
  const validStdio = options.stdio === undefined ||
    sameArguments(options.stdio, ["ignore", "pipe", "pipe"]) ||
    sameArguments(options.stdio, ["pipe", "pipe", "pipe"]);
  const validProcessTreeOptions =
    (options.detached === undefined && options.windowsHide === undefined) ||
    (
      options.detached === (context.platform !== "win32") &&
      options.windowsHide === true
    );
  if (
    optionKeys.some((key) => !allowedKeys.has(key)) ||
    !exactRepositoryCwd(context, options) ||
    !sameEnvironment(options.env, context.gitEnvironment) ||
    ![undefined, false].includes(options.shell) ||
    ![undefined, "utf8"].includes(options.encoding) ||
    !validProcessTreeOptions ||
    !validStdio ||
    !exactGitArguments(context, args)
  ) {
    denyChild(context, boundary, "<git arguments>");
  }
}

function authorizeGitHubArguments(context, boundary, args, options) {
  const optionKeys = Object.keys(options).sort();
  const allowedKeys = new Set([
    "cwd",
    "encoding",
    "env",
    "maxBuffer",
    "shell",
  ]);
  const repository = args[4];
  const subjectPath = args[2];
  let subjectMetadata;
  try {
    subjectMetadata = typeof subjectPath === "string" && isAbsolute(subjectPath)
      ? lstatSync(subjectPath)
      : undefined;
  } catch {
    subjectMetadata = undefined;
  }
  if (
    optionKeys.some((key) => !allowedKeys.has(key)) ||
    args.length !== 14 ||
    args[0] !== "attestation" ||
    args[1] !== "verify" ||
    subjectMetadata === undefined ||
    !subjectMetadata.isFile() ||
    subjectMetadata.isSymbolicLink() ||
    args[3] !== "--repo" ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository ?? "") ||
    args[5] !== "--signer-workflow" ||
    args[6] !==
      `github.com/${repository}/.github/workflows/desktop-build.yml` ||
    args[7] !== "--signer-digest" ||
    !/^[a-f0-9]{40}$/u.test(args[8] ?? "") ||
    args[9] !== "--source-digest" ||
    args[10] !== args[8] ||
    args[11] !== "--deny-self-hosted-runners" ||
    args[12] !== "--format" ||
    args[13] !== "json" ||
    !exactRepositoryCwd(context, options) ||
    !sameEnvironment(options.env, context.environment) ||
    ![undefined, false].includes(options.shell) ||
    options.encoding !== "utf8" ||
    options.maxBuffer !== 16 * 1_024 * 1_024
  ) {
    denyChild(context, boundary, "<GitHub CLI arguments>");
  }
}

function authorizeChildExecutable(
  context,
  boundary,
  command,
  options,
  nodeArgs,
) {
  if (options?.shell !== undefined && options.shell !== false) {
    denyChild(context, boundary, command);
  }
  let resolved;
  try {
    resolved = exactExecutable(command);
  } catch {
    resolved = undefined;
  }
  if (
    resolved === undefined &&
    command === "pnpm" &&
    context.packageManagerExecutable !== undefined
  ) resolved = context.packageManagerExecutable;
  if (resolved === undefined && typeof command === "string") {
    for (const [executable, role] of context.packageProbeExecutables) {
      if (command === role) {
        resolved = executable;
        break;
      }
    }
  }
  if (
    resolved === undefined ||
    !context.allowedExecutables.has(resolved)
  ) {
    denyChild(context, boundary, command);
  }
  const nodeExecutable = context.nodeExecutable;
  if (nodeArgs === undefined) {
    if (resolved !== nodeExecutable) {
      denyChild(context, boundary, "<fork executable>");
    }
    return resolved;
  }
  if (resolved === nodeExecutable) {
    if (isAuthenticatedRepeatContext(context)) {
      authorizeRepeatCanonicalInvocation(
        context,
        boundary,
        nodeArgs,
        options,
      );
      return resolved;
    }
    if (
      boundary === "child_process.execFile" &&
      isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        nodeArgs,
        options,
      )
    ) {
      return resolved;
    }
    if (
      !Array.isArray(nodeArgs) ||
      typeof nodeArgs[0] !== "string" ||
      !isAbsolute(nodeArgs[0]) ||
      nodeArgs[0].startsWith("-") ||
      !context.allowedNodeEntrypoints.has(
        (() => {
          try {
            return exactNodeEntrypoint(nodeArgs[0]);
          } catch {
            return undefined;
          }
        })(),
      )
    ) {
      denyChild(context, boundary, "<node arguments>");
    }
    return resolved;
  }
  if (resolved === context.gitExecutable) {
    authorizeGitArguments(context, boundary, nodeArgs, options);
    return resolved;
  }
  if (
    context.ghExecutable !== undefined &&
    resolved === context.ghExecutable
  ) {
    authorizeGitHubArguments(context, boundary, nodeArgs, options);
    return resolved;
  }
  if (resolved === context.electronExecutable) {
    authorizeElectronArguments(context, boundary, nodeArgs, options);
    return resolved;
  }
  if (context.esbuildExecutables.has(resolved)) {
    authorizeEsbuildArguments(context, boundary, resolved, nodeArgs);
    return resolved;
  }
  if (context.mediaRuntimeExecutables.has(resolved)) {
    authorizeMediaRuntimeArguments(
      context,
      boundary,
      resolved,
      nodeArgs,
    );
    return resolved;
  }
  if (resolved === context.packageSmokeExecutable) {
    authorizePackageSmokeArguments(context, boundary, nodeArgs, options);
    return resolved;
  }
  if (resolved === context.processTreeCleanupExecutable) {
    if (!isProviderCoreWindowsCleanupInvocation(nodeArgs, options)) {
      denyChild(context, boundary, "<Windows cleanup arguments>");
    }
    return resolved;
  }
  if (resolved === context.packageManagerExecutable) {
    authorizePackageManagerArguments(context, boundary, nodeArgs, options);
    return resolved;
  }
  if (context.packageProbeExecutables.has(resolved)) {
    authorizePackageProbeArguments(context, boundary, resolved, nodeArgs, options);
    return resolved;
  }
  if (
    context.platform === "darwin" &&
    resolved === exactExecutable(xattrExecutablePath)
  ) {
    authorizeXattrArguments(context, boundary, nodeArgs);
    return resolved;
  }
  denyChild(context, boundary, command);
}

function authorizeForkModule(context, boundary, modulePath) {
  if (typeof modulePath !== "string" || !isAbsolute(modulePath)) {
    denyChild(context, boundary, modulePath);
  }
  let metadata;
  try {
    metadata = lstatSync(modulePath);
  } catch {
    denyChild(context, boundary, modulePath);
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    denyChild(context, boundary, modulePath);
  }
  let exact;
  try {
    exact = exactNodeEntrypoint(modulePath);
  } catch {
    exact = undefined;
  }
  let packageOwned = false;
  if (!context.allowedNodeEntrypoints.has(exact)) {
    try {
      const owner = nearestPackageIdentity(exact);
      packageOwned =
        owner !== undefined &&
        installedForkPackageIdentities().has(realpathSync(owner.root));
    } catch {
      packageOwned = false;
    }
  }
  if (!context.allowedNodeEntrypoints.has(exact) && !packageOwned) {
    denyChild(context, boundary, modulePath);
  }
}

function assertNoSymlinkPackagePath(packageRoot, target) {
  const child = relative(packageRoot, target);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
  }
  const paths = [
    packageRoot,
    ...child.split(sep).filter(Boolean).map((_segment, index, segments) =>
      join(packageRoot, ...segments.slice(0, index + 1))),
  ];
  for (const [index, path] of paths.entries()) {
    let metadata;
    try {
      metadata = lstatSync(path);
    } catch {
      throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
    }
    if (metadata.isSymbolicLink()) {
      throw new TypeError(
        "PROVIDER_CORE fork tooling path cannot contain symbolic links",
      );
    }
    if (
      (index < paths.length - 1 && !metadata.isDirectory()) ||
      (index === paths.length - 1 && !metadata.isFile())
    ) {
      throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
    }
  }
}

function nearestPackageIdentity(path) {
  let directory = dirname(path);
  while (true) {
    const manifestPath = join(directory, "package.json");
    let metadata;
    try {
      metadata = lstatSync(manifestPath);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
      continue;
    }
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
    }
    if (
      manifest === null ||
      typeof manifest !== "object" ||
      typeof manifest.name !== "string" ||
      manifest.name === "" ||
      typeof manifest.version !== "string" ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(
        manifest.version,
      )
    ) {
      throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
    }
    return {
      name: manifest.name,
      root: directory,
      version: manifest.version,
    };
  }
  return undefined;
}

let installedForkPackages;

function readForkToolingRepositoryPolicy(root) {
  const manifestPath = join(root, "package.json");
  const lockfilePath = join(root, "pnpm-lock.yaml");
  const virtualLockfilePath = join(
    root,
    "node_modules",
    ".pnpm",
    "lock.yaml",
  );
  assertNoSymlinkPackagePath(root, manifestPath);
  assertNoSymlinkPackagePath(root, lockfilePath);
  assertNoSymlinkPackagePath(root, virtualLockfilePath);
  let manifest;
  let lockfile;
  try {
    const lockfileSource = readFileSync(lockfilePath, "utf8");
    if (readFileSync(virtualLockfilePath, "utf8") !== lockfileSource) {
      throw new TypeError("virtual store lock mismatch");
    }
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    lockfile = parseAuthenticatedYaml(lockfileSource, {
      maxAliasCount: 0,
    });
  } catch {
    throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    lockfile === null ||
    typeof lockfile !== "object"
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
  }
  return { lockfile, manifest };
}

function exactLockedVersion(value) {
  if (typeof value !== "string" || value.length > 8_192) return undefined;
  let cursor = 0;
  let peerCount = 0;
  const readVersion = () => {
    const match = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?/u
      .exec(value.slice(cursor));
    if (match === null) return undefined;
    cursor += match[0].length;
    return match[0];
  };
  const readPeer = (depth) => {
    peerCount += 1;
    if (depth > 32 || peerCount > 128 || value[cursor] !== "(") return false;
    cursor += 1;
    const name = /^(?:@[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+|[A-Za-z0-9._~-]+)@/u
      .exec(value.slice(cursor));
    if (name === null) return false;
    cursor += name[0].length;
    if (readVersion() === undefined) return false;
    while (value[cursor] === "(") {
      if (!readPeer(depth + 1)) return false;
    }
    if (value[cursor] !== ")") return false;
    cursor += 1;
    return true;
  };
  const version = readVersion();
  if (version === undefined) return undefined;
  while (cursor < value.length) {
    if (!readPeer(0)) return undefined;
  }
  return version;
}

function rootLockedReference(policy, name, expectedVersion) {
  const importer = policy.lockfile.importers?.["."];
  const lockEntry =
    importer?.dependencies?.[name] ??
    importer?.devDependencies?.[name];
  if (
    lockEntry === null ||
    typeof lockEntry !== "object" ||
    lockEntry.specifier !== expectedVersion ||
    exactLockedVersion(lockEntry.version) !== expectedVersion
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
  }
  return lockEntry.version;
}

function lockedPackage(policy, name, lockReference) {
  const expectedVersion = exactLockedVersion(lockReference);
  const packageEntry =
    policy.lockfile.packages?.[`${name}@${expectedVersion}`];
  const snapshotKey = `${name}@${lockReference}`;
  const snapshot = policy.lockfile.snapshots?.[snapshotKey];
  if (
    expectedVersion === undefined ||
    packageEntry === null ||
    typeof packageEntry !== "object" ||
    typeof packageEntry.resolution?.integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(
      packageEntry.resolution.integrity,
    ) ||
    snapshot === null ||
    typeof snapshot !== "object"
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
  }
  return { expectedVersion, snapshot, snapshotKey };
}

function addLockedPackageIdentity(
  identities,
  policy,
  root,
  name,
  lockReference,
  ownerRequire,
) {
  const { expectedVersion, snapshot } =
    lockedPackage(policy, name, lockReference);
  let resolved;
  let manifest;
  try {
    resolved = resolveInstalledToolingIdentity({
      lockfile: join(root, "pnpm-lock.yaml"),
      repositoryRoot: root,
    }, name, {
      createRequire: () => ownerRequire,
      readLockedIdentity: () => ({ name, version: expectedVersion }),
    });
    manifest = JSON.parse(readFileSync(resolved.manifestPath, "utf8"));
  } catch {
    throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
  }
  if (
    manifest.name !== name ||
    manifest.version !== expectedVersion
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
  }
  const identity = {
    lockReference,
    name,
    root: resolved.root,
    snapshot,
    version: expectedVersion,
  };
  identities.set(resolved.root, identity);
  return { identity, manifest, manifestPath: resolved.manifestPath };
}

const installedRootPackageCache = new Map();

function installedLockedRootPackage(name, options = {}) {
  const root = realpathSync(options.repositoryRoot ?? repositoryRoot);
  const cacheKey = `${root}\0${name}`;
  if (
    options.repositoryRoot === undefined &&
    installedRootPackageCache.has(cacheKey)
  ) {
    return installedRootPackageCache.get(cacheKey);
  }
  const policy = readForkToolingRepositoryPolicy(root);
  const expectedVersion =
    policy.manifest.dependencies?.[name] ??
    policy.manifest.devDependencies?.[name];
  if (
    typeof expectedVersion !== "string" ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(expectedVersion)
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
  }
  const installed = addLockedPackageIdentity(
    new Map(),
    policy,
    root,
    name,
    rootLockedReference(policy, name, expectedVersion),
    createRequire(join(root, "package.json")),
  );
  if (options.repositoryRoot === undefined) {
    installedRootPackageCache.set(cacheKey, installed);
  }
  return installed;
}

let electronExecutableCache;

function lockedElectronExecutable() {
  if (electronExecutableCache !== undefined) return electronExecutableCache;
  const installed = installedLockedRootPackage("electron");
  const packageRequire = createRequire(installed.manifestPath);
  let indexPath;
  let executable;
  try {
    indexPath = packageRequire.resolve("electron");
    assertNoSymlinkPackagePath(installed.identity.root, indexPath);
    executable = packageRequire("electron");
  } catch {
    throw new TypeError("PROVIDER_CORE Electron package identity is invalid");
  }
  const exact = exactExecutable(executable);
  const child = relative(installed.identity.root, indexPath);
  if (
    exact === undefined ||
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("PROVIDER_CORE Electron package identity is invalid");
  }
  electronExecutableCache = exact;
  return exact;
}

const esbuildExecutableCache = new Map();

function installedEsbuildExecutables({
  architecture = process.arch,
  platform = process.platform,
  repositoryRoot: requestedRepositoryRoot = repositoryRoot,
} = {}) {
  const root = realpathSync(requestedRepositoryRoot);
  const cacheKey = `${root}\0${platform}\0${architecture}`;
  if (esbuildExecutableCache.has(cacheKey)) {
    return esbuildExecutableCache.get(cacheKey);
  }
  const policy = readForkToolingRepositoryPolicy(root);
  const platformPackage = platform === "darwin"
    ? `@esbuild/darwin-${architecture}`
    : platform === "linux"
      ? `@esbuild/linux-${architecture}`
      : platform === "win32"
        ? `@esbuild/win32-${architecture}`
        : undefined;
  if (platformPackage === undefined) {
    throw new TypeError("PROVIDER_CORE esbuild platform is unsupported");
  }
  const identities = new Map();
  const rootRequire = createRequire(join(root, "package.json"));
  const addRoot = (name) => {
    const version =
      policy.manifest.dependencies?.[name] ??
      policy.manifest.devDependencies?.[name];
    if (typeof version !== "string") {
      throw new TypeError("PROVIDER_CORE esbuild package identity is invalid");
    }
    return addLockedPackageIdentity(
      identities,
      policy,
      root,
      name,
      rootLockedReference(policy, name, version),
      rootRequire,
    );
  };
  const esbuildPackages = [addRoot("esbuild")];
  const electronVite = addRoot("electron-vite");
  const nestedReference =
    electronVite.identity.snapshot.dependencies?.esbuild;
  if (exactLockedVersion(nestedReference) === undefined) {
    throw new TypeError("PROVIDER_CORE esbuild package identity is invalid");
  }
  esbuildPackages.push(addLockedPackageIdentity(
    identities,
    policy,
    root,
    "esbuild",
    nestedReference,
    createRequire(electronVite.manifestPath),
  ));

  const executables = new Map();
  for (const esbuild of esbuildPackages) {
    const platformReference =
      esbuild.identity.snapshot.optionalDependencies?.[platformPackage];
    if (
      exactLockedVersion(platformReference) !== esbuild.identity.version
    ) {
      throw new TypeError("PROVIDER_CORE esbuild package identity is invalid");
    }
    const platformIdentity = addLockedPackageIdentity(
      identities,
      policy,
      root,
      platformPackage,
      platformReference,
      createRequire(esbuild.manifestPath),
    );
    const executable = join(
      platformIdentity.identity.root,
      ...(platform === "win32"
        ? ["esbuild.exe"]
        : ["bin", "esbuild"]),
    );
    const exact = exactExecutable(executable);
    if (exact === undefined) {
      throw new TypeError("PROVIDER_CORE esbuild package identity is invalid");
    }
    executables.set(exact, esbuild.identity.version);
  }
  esbuildExecutableCache.set(cacheKey, executables);
  return executables;
}

function installedForkPackageIdentities(options = {}) {
  const root = realpathSync(options.repositoryRoot ?? repositoryRoot);
  const useCache = options.repositoryRoot === undefined;
  if (useCache && installedForkPackages !== undefined) {
    return installedForkPackages;
  }
  const policy = readForkToolingRepositoryPolicy(root);
  const rootRequire = createRequire(join(root, "package.json"));
  const identities = new Map();

  for (const name of ["vitest", "@playwright/test"]) {
    const expectedVersion =
      policy.manifest.dependencies?.[name] ??
      policy.manifest.devDependencies?.[name];
    if (
      typeof expectedVersion !== "string" ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(expectedVersion)
    ) {
      throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
    }
    const lockReference =
      rootLockedReference(policy, name, expectedVersion);
    const installed = addLockedPackageIdentity(
      identities,
      policy,
      root,
      name,
      lockReference,
      rootRequire,
    );
    const transitiveName = name === "vitest" ? "tinypool" : "playwright";
    const transitiveVersion = installed.manifest.dependencies?.[transitiveName];
    if (
      typeof transitiveVersion === "string" &&
      /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(
        transitiveVersion,
      )
    ) {
      const transitiveReference =
        installed.identity.snapshot.dependencies?.[transitiveName];
      if (
        exactLockedVersion(transitiveReference) !== transitiveVersion
      ) {
        throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
      }
      addLockedPackageIdentity(
        identities,
        policy,
        root,
        transitiveName,
        transitiveReference,
        createRequire(installed.manifestPath),
      );
    }
  }
  const electronBuilderVersion =
    policy.manifest.dependencies?.["electron-builder"] ??
    policy.manifest.devDependencies?.["electron-builder"];
  if (electronBuilderVersion !== undefined) {
    if (
      typeof electronBuilderVersion !== "string" ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(
        electronBuilderVersion,
      )
    ) {
      throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
    }
    const electronBuilder = addLockedPackageIdentity(
      identities,
      policy,
      root,
      "electron-builder",
      rootLockedReference(
        policy,
        "electron-builder",
        electronBuilderVersion,
      ),
      rootRequire,
    );
    const appBuilderVersion =
      electronBuilder.manifest.dependencies?.["app-builder-lib"];
    const appBuilderReference =
      electronBuilder.identity.snapshot.dependencies?.["app-builder-lib"];
    if (
      typeof appBuilderVersion !== "string" ||
      exactLockedVersion(appBuilderReference) !== appBuilderVersion
    ) {
      throw new TypeError("PROVIDER_CORE fork tooling repository policy is invalid");
    }
    addLockedPackageIdentity(
      identities,
      policy,
      root,
      "app-builder-lib",
      appBuilderReference,
      createRequire(electronBuilder.manifestPath),
    );
  }
  if (useCache) installedForkPackages = identities;
  return identities;
}

export function assertProviderCoreForkToolingOwnership(
  modulePath,
  preloadPath,
  options = {},
) {
  if (
    typeof modulePath !== "string" ||
    !isAbsolute(modulePath) ||
    typeof preloadPath !== "string" ||
    !isAbsolute(preloadPath)
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
  }
  const root = realpathSync(options.repositoryRoot ?? repositoryRoot);
  assertNoSymlinkPackagePath(root, modulePath);
  assertNoSymlinkPackagePath(root, preloadPath);
  const moduleOwner = nearestPackageIdentity(modulePath);
  const preloadOwner = nearestPackageIdentity(preloadPath);
  if (moduleOwner !== undefined) {
    assertNoSymlinkPackagePath(moduleOwner.root, modulePath);
  }
  if (preloadOwner !== undefined) {
    assertNoSymlinkPackagePath(preloadOwner.root, preloadPath);
  }
  const trusted = moduleOwner === undefined
    ? undefined
    : installedForkPackageIdentities(options).get(
        realpathSync(moduleOwner.root),
      );
  if (
    trusted === undefined ||
    preloadOwner === undefined ||
    preloadOwner.root !== moduleOwner.root ||
    moduleOwner.name !== trusted.name ||
    moduleOwner.version !== trusted.version ||
    preloadOwner.name !== trusted.name ||
    preloadOwner.version !== trusted.version
  ) {
    throw new TypeError("PROVIDER_CORE fork tooling package identity is invalid");
  }
}

function authorizeForkPreload(context, boundary, modulePath, value) {
  let preloadPath = value;
  if (typeof preloadPath === "string" && preloadPath.startsWith("file:")) {
    try {
      preloadPath = fileURLToPath(preloadPath);
    } catch {
      denyChild(context, boundary, value);
    }
  }
  if (typeof preloadPath !== "string" || !isAbsolute(preloadPath)) {
    denyChild(context, boundary, value);
  }
  try {
    assertProviderCoreForkToolingOwnership(modulePath, preloadPath);
  } catch {
    denyChild(context, boundary, value);
  }
}

function authorizeForkExecArgv(context, boundary, execArgv, modulePath) {
  if (
    !Array.isArray(execArgv) ||
    execArgv.some((value) => typeof value !== "string")
  ) {
    denyChild(context, boundary, "<invalid execArgv>");
  }
  for (let index = 0; index < execArgv.length; index += 1) {
    const value = execArgv[index];
    if (/^(?:-e|-p|--eval(?:=|$)|--print(?:=|$))/u.test(value)) {
      denyChild(context, boundary, "<fork eval>");
    }
    const separated =
      value === "-r" ||
      value === "--require" ||
      value === "--import" ||
      value === "--loader" ||
      value === "--experimental-loader";
    const inline = /^(?:--require|--import|--loader|--experimental-loader)=(.+)$/u
      .exec(value);
    if (separated) {
      authorizeForkPreload(
        context,
        boundary,
        modulePath,
        execArgv[++index],
      );
      continue;
    } else if (inline !== null) {
      authorizeForkPreload(context, boundary, modulePath, inline[1]);
      continue;
    }
    if (
      value === "--experimental-import-meta-resolve" ||
      value === "--experimental-vm-modules" ||
      /^(?:--cpu-prof|--heap-prof|--diagnostic-dir)(?:=|$)/u.test(value) ||
      /^--conditions=.+/u.test(value)
    ) {
      continue;
    }
    if (
      value === "--conditions" &&
      typeof execArgv[index + 1] === "string" &&
      execArgv[index + 1] !== "" &&
      !execArgv[index + 1].startsWith("-")
    ) {
      index += 1;
      continue;
    }
    denyChild(context, boundary, value);
  }
}

const childOptionKeys = Object.freeze([
  "argv0",
  "cwd",
  "detached",
  "encoding",
  "env",
  "execArgv",
  "execPath",
  "gid",
  "killSignal",
  "maxBuffer",
  "serialization",
  "shell",
  "signal",
  "silent",
  "stdio",
  "timeout",
  "uid",
  "windowsHide",
  "windowsVerbatimArguments",
]);

function snapshotStringArray(context, boundary, source, label) {
  if (!Array.isArray(source)) {
    denyChild(context, boundary, `<invalid ${label}>`);
  }
  let snapshot;
  try {
    snapshot = Array.from(source);
  } catch {
    denyChild(context, boundary, `<invalid ${label}>`);
  }
  if (snapshot.some((value) => typeof value !== "string")) {
    denyChild(context, boundary, `<invalid ${label}>`);
  }
  return Object.freeze(snapshot);
}

function snapshotEnvironment(context, boundary, source) {
  if (source === null || typeof source !== "object") {
    denyChild(context, boundary, "<invalid child environment>");
  }
  const snapshot = {};
  try {
    for (const key of Object.keys(source)) {
      snapshot[key] = source[key];
    }
  } catch {
    denyChild(context, boundary, "<invalid child environment>");
  }
  return Object.freeze(snapshot);
}

function snapshotChildOptions(context, boundary, source) {
  if (source === undefined || source === null) {
    return Object.freeze({});
  }
  if (typeof source !== "object") {
    denyChild(context, boundary, "<invalid child options>");
  }
  const snapshot = {};
  try {
    const ownKeys = Reflect.ownKeys(source);
    Object.defineProperty(snapshot, childOptionOwnKeys, {
      value: Object.freeze(ownKeys),
    });
    for (const key of childOptionKeys) {
      const value = source[key];
      if (value === undefined) continue;
      if (key === "env") {
        Object.defineProperty(snapshot, childOptionEnvironmentSource, {
          value,
        });
        snapshot.env = snapshotEnvironment(context, boundary, value);
      } else if (key === "execArgv") {
        snapshot.execArgv = snapshotStringArray(
          context,
          boundary,
          value,
          "execArgv",
        );
      } else if (packagePwdArrayOptionKeys.has(key) && Array.isArray(value)) {
        snapshot[key] = Object.freeze(Array.from(value));
      } else {
        snapshot[key] = value;
      }
    }
    for (const key of packagePwdExtraOptionKeys) {
      if (!ownKeys.includes(key)) continue;
      const value = source[key];
      if (value === undefined) continue;
      snapshot[key] = packagePwdArrayOptionKeys.has(key) && Array.isArray(value)
        ? Object.freeze(Array.from(value))
        : value;
    }
  } catch {
    denyChild(context, boundary, "<invalid child options>");
  }
  return Object.freeze(snapshot);
}

function snapshotChildArguments(context, boundary, source) {
  return snapshotStringArray(context, boundary, source, "child arguments");
}

function snapshotForkExecArgv(context, boundary, options) {
  if (options.execArgv !== undefined) return options.execArgv;
  return snapshotStringArray(
    context,
    boundary,
    context.execArgv,
    "execArgv",
  );
}

function forkOptionsWithExecArgvSnapshot(options, execArgv, execPath) {
  return Object.freeze({ ...options, execArgv, execPath });
}

function environmentWithGuard(env, context, boundary) {
  const requested = { ...(env ?? context.environment) };
  const requestedAudit = requested[PROVIDER_CORE_NETWORK_AUDIT_ENV];
  const requestedSession = requested[PROVIDER_CORE_NETWORK_SESSION_ENV];
  const isNested =
    requestedAudit !== undefined &&
    requestedSession !== undefined &&
    (requestedAudit !== context.auditPath ||
      requestedSession !== context.session);
  if (isNested) {
    const token = requested[PROVIDER_CORE_NETWORK_HANDOFF_ENV];
    const expected = hmac(
      context.authKey,
      handoffPayload(
        context.session,
        sha256(context.auditPath),
        requestedSession,
        sha256(requestedAudit),
      ),
    );
    if (
      requested[PROVIDER_CORE_NETWORK_PARENT_AUDIT_ENV] !== context.auditPath ||
      requested[PROVIDER_CORE_NETWORK_PARENT_SESSION_ENV] !== context.session ||
      !sessionPattern.test(requestedSession) ||
      typeof requestedAudit !== "string" ||
      requestedAudit === "" ||
      !handoffPattern.test(token ?? "") ||
      !sameHex(token, expected) ||
      context.usedHandoffs.has(token)
    ) {
      throw new TypeError("PROVIDER_CORE nested network session handoff invalid");
    }
    context.usedHandoffs.add(token);
    appendRecord(context.auditPath, {
      auditSha256: sha256(requestedAudit),
      boundary,
      childSession: requestedSession,
      handoff: token,
      kind: "handoff",
      pid: context.pid,
      session: context.session,
    });
    return {
      ...requested,
      NODE_OPTIONS: context.nodeOptions,
      [PROVIDER_CORE_ALLOWED_EXECUTABLES_ENV]: context.allowedExecutablesJson,
      [PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS_ENV]:
        context.allowedNodeEntrypointsJson,
      [PROVIDER_CORE_NETWORK_AUTH_ENV]: context.authKey,
    };
  }
  delete requested[PROVIDER_CORE_NETWORK_HANDOFF_ENV];
  delete requested[PROVIDER_CORE_NETWORK_PARENT_AUDIT_ENV];
  delete requested[PROVIDER_CORE_NETWORK_PARENT_SESSION_ENV];
  return {
    ...requested,
    NODE_OPTIONS: context.nodeOptions,
    [PROVIDER_CORE_ALLOWED_EXECUTABLES_ENV]: context.allowedExecutablesJson,
    [PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS_ENV]: context.allowedNodeEntrypointsJson,
    [PROVIDER_CORE_NETWORK_AUDIT_ENV]: context.auditPath,
    [PROVIDER_CORE_NETWORK_AUTH_ENV]: context.authKey,
    [PROVIDER_CORE_NETWORK_SESSION_ENV]: context.session,
  };
}

function guardedChildOptions(options, context, boundary, executable) {
  if (
    executable === context.gitExecutable ||
    executable === context.ghExecutable
  ) {
    return Object.freeze({ ...options, shell: false });
  }
  return Object.freeze({
    ...options,
    env: environmentWithGuard(options?.env, context, boundary),
    shell: false,
  });
}

function patchChildProcesses(childProcess, context, originals) {
  childProcess.spawn = function guardedSpawn(command, args, options) {
    const boundary = "child_process.spawn";
    const activeArgs = Array.isArray(args) ? args : [];
    const activeOptions = Array.isArray(args) ? options : args;
    const argsSnapshot = snapshotChildArguments(
      context,
      boundary,
      activeArgs,
    );
    const optionsSnapshot = snapshotChildOptions(
      context,
      boundary,
      activeOptions,
    );
    const executable = authorizeChildExecutable(
      context,
      boundary,
      command,
      optionsSnapshot,
      argsSnapshot,
    );
    return originals.spawn(
      executable,
      argsSnapshot,
      guardedChildOptions(optionsSnapshot, context, boundary, executable),
    );
  };
  childProcess.spawnSync = function guardedSpawnSync(command, args, options) {
    const boundary = "child_process.spawnSync";
    const activeArgs = Array.isArray(args) ? args : [];
    const activeOptions = Array.isArray(args) ? options : args;
    const argsSnapshot = snapshotChildArguments(
      context,
      boundary,
      activeArgs,
    );
    const optionsSnapshot = snapshotChildOptions(
      context,
      boundary,
      activeOptions,
    );
    const executable = authorizeChildExecutable(
      context,
      boundary,
      command,
      optionsSnapshot,
      argsSnapshot,
    );
    return originals.spawnSync(
      executable,
      argsSnapshot,
      guardedChildOptions(optionsSnapshot, context, boundary, executable),
    );
  };
  const guardedExecFile = function guardedExecFile(
    file,
    args,
    options,
    callback,
  ) {
    const boundary = "child_process.execFile";
    const hasArgs = Array.isArray(args);
    const activeArgs = hasArgs ? args : [];
    const activeOptions = hasArgs
      ? typeof options === "function" ? undefined : options
      : typeof args === "function" ? undefined : args;
    const activeCallback = hasArgs
      ? typeof options === "function" ? options : callback
      : typeof args === "function" ? args : options;
    const argsSnapshot = snapshotChildArguments(
      context,
      boundary,
      activeArgs,
    );
    const optionsSnapshot = snapshotChildOptions(
      context,
      boundary,
      activeOptions,
    );
    const executable = authorizeChildExecutable(
      context,
      boundary,
      file,
      optionsSnapshot,
      argsSnapshot,
    );
    return originals.execFile(
      executable,
      argsSnapshot,
      guardedChildOptions(optionsSnapshot, context, boundary, executable),
      activeCallback,
    );
  };
  Object.defineProperty(guardedExecFile, promisify.custom, {
    value: (...args) => {
      let child;
      const promise = new Promise((resolvePromise, rejectPromise) => {
        child = guardedExecFile(
          ...args,
          (error, stdout, stderr) => {
            if (error) {
              error.stdout = stdout;
              error.stderr = stderr;
              rejectPromise(error);
              return;
            }
            resolvePromise({ stderr, stdout });
          },
        );
      });
      promise.child = child;
      return promise;
    },
  });
  childProcess.execFile = guardedExecFile;
  childProcess.execFileSync = function guardedExecFileSync(file, args, options) {
    const boundary = "child_process.execFileSync";
    const activeArgs = Array.isArray(args) ? args : [];
    const activeOptions = Array.isArray(args) ? options : args;
    const argsSnapshot = snapshotChildArguments(
      context,
      boundary,
      activeArgs,
    );
    const optionsSnapshot = snapshotChildOptions(
      context,
      boundary,
      activeOptions,
    );
    const executable = authorizeChildExecutable(
      context,
      boundary,
      file,
      optionsSnapshot,
      argsSnapshot,
    );
    return originals.execFileSync(
      executable,
      argsSnapshot,
      guardedChildOptions(optionsSnapshot, context, boundary, executable),
    );
  };
  childProcess.fork = function guardedFork(modulePath, args, options) {
    const boundary = "child_process.fork";
    const activeArgs = Array.isArray(args) ? args : [];
    const activeOptions = Array.isArray(args) ? options : args;
    const argsSnapshot = snapshotChildArguments(
      context,
      boundary,
      activeArgs,
    );
    const optionsSnapshot = snapshotChildOptions(
      context,
      boundary,
      activeOptions,
    );
    const effectiveExecArgv = snapshotForkExecArgv(
      context,
      boundary,
      optionsSnapshot,
    );
    if (optionsSnapshot.execPath !== undefined) {
      let requestedExecutable;
      try {
        requestedExecutable = exactExecutable(optionsSnapshot.execPath);
      } catch {
        denyChild(context, boundary, String(optionsSnapshot.execPath));
      }
      if (requestedExecutable !== context.nodeExecutable) {
        denyChild(context, boundary, String(optionsSnapshot.execPath));
      }
    }
    const forkOptions = forkOptionsWithExecArgvSnapshot(
      optionsSnapshot,
      effectiveExecArgv,
      context.nodeExecutable,
    );
    const executable = authorizeChildExecutable(
      context,
      boundary,
      context.nodeExecutable,
      forkOptions,
    );
    authorizeForkModule(context, boundary, modulePath);
    authorizeForkExecArgv(
      context,
      boundary,
      effectiveExecArgv,
      modulePath,
    );
    return originals.fork(
      modulePath,
      argsSnapshot,
      guardedChildOptions(forkOptions, context, boundary, executable),
    );
  };
  childProcess.exec = function forbiddenExec() {
    denyChild(context, "child_process.exec", "<shell>");
  };
  childProcess.execSync = function forbiddenExecSync() {
    denyChild(context, "child_process.execSync", "<shell>");
  };
}

export function installProviderCoreNetworkGuard(audit, options = {}) {
  if (activeGuardState !== undefined) {
    throw new TypeError("PROVIDER_CORE network guard is already installed");
  }
  const childProcess = require("node:child_process");
  const dgram = require("node:dgram");
  const dns = require("node:dns");
  const dnsPromises = require("node:dns/promises");
  const http = require("node:http");
  const http2 = require("node:http2");
  const https = require("node:https");
  const net = require("node:net");
  const tls = require("node:tls");
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const executionContext = options.context;
  if (
    executionContext === null ||
    typeof executionContext !== "object" ||
    !Object.isFrozen(executionContext) ||
    !Array.isArray(executionContext.argv) ||
    !Array.isArray(executionContext.execArgv) ||
    executionContext.environment === null ||
    typeof executionContext.environment !== "object" ||
    typeof executionContext.repositoryRoot !== "string" ||
    typeof executionContext.gitExecutable !== "string" ||
    typeof executionContext.nodeExecutable !== "string" ||
    typeof executionContext.platform !== "string" ||
    typeof executionContext.architecture !== "string" ||
    !Number.isInteger(executionContext.pid)
  ) {
    throw new TypeError("PROVIDER_CORE execution context is invalid");
  }
  const nodeExecutable = exactExecutable(executionContext.nodeExecutable);
  if (
    nodeExecutable === undefined ||
    nodeExecutable !== executionContext.nodeExecutable
  ) {
    throw new TypeError("PROVIDER_CORE Node executable is invalid");
  }
  const allowedExecutablesJson = options.allowedExecutablesJson;
  const allowedNodeEntrypointsJson = options.allowedNodeEntrypointsJson;
  let allowedExecutables;
  let allowedNodeEntrypoints;
  try {
    const parsed = JSON.parse(allowedExecutablesJson);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new TypeError("invalid executable policy");
    }
    allowedExecutables = new Set(parsed.map((path) => {
      const exact = exactExecutable(path);
      if (exact === undefined || exact !== path) {
        throw new TypeError("invalid executable policy");
      }
      return exact;
    }));
  } catch {
    throw new TypeError("PROVIDER_CORE executable policy is invalid");
  }
  try {
    const parsed = JSON.parse(allowedNodeEntrypointsJson);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new TypeError("invalid Node entry point policy");
    }
    allowedNodeEntrypoints = new Set(parsed.map((path) => {
      const exact = exactNodeEntrypoint(path);
      if (exact === undefined || exact !== path) {
        throw new TypeError("invalid Node entry point policy");
      }
      return exact;
    }));
  } catch {
    throw new TypeError("PROVIDER_CORE Node entry point policy is invalid");
  }
  let electronFixtureLauncher;
  let electronFixtureWorkingDirectory;
  try {
    electronFixtureLauncher = exactNodeEntrypoint(
      options.electronFixtureLauncher ??
        join(
          executionContext.repositoryRoot,
          "apps",
          "desktop",
          "test",
          "fixtures",
          "renderer-layout-electron-main.cjs",
        ),
    );
    electronFixtureWorkingDirectory = realpathSync(
      options.electronFixtureWorkingDirectory ??
        join(executionContext.repositoryRoot, "apps", "desktop"),
    );
  } catch {
    throw new TypeError("PROVIDER_CORE Electron fixture policy is invalid");
  }
  if (
    electronFixtureLauncher === undefined ||
    (
      isProviderCoreElectronInspectionPhase(options.phase) &&
      !allowedNodeEntrypoints.has(electronFixtureLauncher)
    )
  ) {
    throw new TypeError("PROVIDER_CORE Electron fixture policy is invalid");
  }
  const context = {
    architecture: executionContext.architecture,
    allowedExecutables,
    allowedExecutablesJson,
    allowedNodeEntrypoints,
    allowedNodeEntrypointsJson,
    audit,
    auditPath: options.auditPath,
    authKey: options.authKey,
    electronExecutable: undefined,
    electronFixtureLauncher,
    electronFixtureWorkingDirectory,
    environment: executionContext.environment,
    esbuildExecutables: new Map(),
    argv: executionContext.argv,
    execArgv: executionContext.execArgv,
    ghExecutable: executionContext.ghExecutable,
    gitEnvironment: executionContext.gitEnvironment,
    gitExecutable: executionContext.gitExecutable,
    mediaRuntimeExecutables: new Map(),
    nodeExecutable,
    nodeOptions: options.nodeOptions ?? guardImport,
    packageManagerExecutable: undefined,
    packageProbeExecutables: new Map(),
    phase: options.phase,
    pid: executionContext.pid,
    platform: executionContext.platform,
    packageSmokeExecutable: undefined,
    processTreeCleanupExecutable: undefined,
    repositoryRoot: executionContext.repositoryRoot,
    session: options.session,
    usedHandoffs: new Set(),
  };
  if (
    typeof context.auditPath !== "string" ||
    !authKeyPattern.test(context.authKey ?? "") ||
    !sessionPattern.test(context.session ?? "")
  ) {
    throw new TypeError("PROVIDER_CORE authenticated network session is invalid");
  }
  if (context.platform === "win32" && process.platform === "win32") {
    context.processTreeCleanupExecutable =
      resolveProviderCoreWindowsCleanupExecutable(context.environment);
    context.allowedExecutables.add(context.processTreeCleanupExecutable);
    context.allowedExecutablesJson = JSON.stringify(
      [...context.allowedExecutables].sort(),
    );
  }
  const packageMediaRuntimeExecutables = new Map();
  const packageMediaPolicy = options.mediaRuntimeExecutables ?? {};
  if (
    packageMediaPolicy === null ||
    typeof packageMediaPolicy !== "object" ||
    Array.isArray(packageMediaPolicy) ||
    Object.getPrototypeOf(packageMediaPolicy) !== Object.prototype ||
    Object.keys(packageMediaPolicy).length > 2
  ) {
    throw new TypeError("PROVIDER_CORE packaged media runtime policy is invalid");
  }
  for (const [path, role] of Object.entries(packageMediaPolicy)) {
    let exact;
    try {
      exact = exactExecutable(path);
    } catch {
      exact = undefined;
    }
    if (
      exact === undefined ||
      exact !== path ||
      !["ffmpeg", "ffprobe"].includes(role) ||
      packageMediaRuntimeExecutables.has(exact)
    ) {
      throw new TypeError("PROVIDER_CORE packaged media runtime policy is invalid");
    }
    packageMediaRuntimeExecutables.set(exact, role);
    context.allowedExecutables.add(exact);
  }
  if (options.packageSmokeExecutable !== undefined) {
    let exact;
    try {
      exact = exactExecutable(options.packageSmokeExecutable);
    } catch {
      exact = undefined;
    }
    if (exact === undefined || exact !== options.packageSmokeExecutable) {
      throw new TypeError("PROVIDER_CORE package smoke executable is invalid");
    }
    context.packageSmokeExecutable = exact;
    context.allowedExecutables.add(exact);
  }
  context.packageManagerExecutable = capturedPackageManagerExecutable(context);
  if (context.packageManagerExecutable !== undefined) {
    context.allowedExecutables.add(context.packageManagerExecutable);
    context.allowedExecutablesJson = JSON.stringify(
      [...context.allowedExecutables].sort(),
    );
  }
  context.packageProbeExecutables = capturedPackageProbeExecutables(context);
  for (const executable of context.packageProbeExecutables.keys()) {
    context.allowedExecutables.add(executable);
  }
  if (context.packageProbeExecutables.size > 0) {
    context.allowedExecutablesJson = JSON.stringify(
      [...context.allowedExecutables].sort(),
    );
  }
  const originals = {
    childExec: childProcess.exec,
    childExecFile: childProcess.execFile,
    childExecFileSync: childProcess.execFileSync,
    childExecSync: childProcess.execSync,
    childFork: childProcess.fork,
    childSpawn: childProcess.spawn,
    childSpawnSync: childProcess.spawnSync,
    dgramBind: dgram.Socket.prototype.bind,
    dgramConnect: dgram.Socket.prototype.connect,
    dgramSend: dgram.Socket.prototype.send,
    http2Connect: http2.connect,
    httpGet: http.get,
    httpRequest: http.request,
    httpsGet: https.get,
    httpsRequest: https.request,
    netConnect: net.Socket.prototype.connect,
    netListen: net.Server.prototype.listen,
    tlsConnect: tls.connect,
  };
  const dnsOriginals = new Map();
  const dnsScopes = [
    ["dns", dns],
    ["dns.promises", dnsPromises],
  ];
  const resolverScopes = [
    ["dns.Resolver", dns.Resolver],
    ["dns.promises.Resolver", dnsPromises.Resolver],
  ];

  net.Socket.prototype.connect = guardConnect(
    audit,
    "net.Socket.connect",
    originals.netConnect,
  );
  net.Server.prototype.listen = guardListen(
    audit,
    "net.Server.listen",
    originals.netListen,
  );
  http.request = guardRequest(audit, "http.request", originals.httpRequest);
  http.get = guardRequest(audit, "http.get", originals.httpGet);
  https.request = guardRequest(audit, "https.request", originals.httpsRequest);
  https.get = guardRequest(audit, "https.get", originals.httpsGet);
  http2.connect = function guardedHttp2(authority, ...args) {
    const { host, port } = hostAndPortFromRequest(authority);
    authorizeTestTarget(host, port, audit, "http2.connect");
    return Reflect.apply(originals.http2Connect, this, [authority, ...args]);
  };
  tls.connect = guardConnect(audit, "tls.connect", originals.tlsConnect);
  if (typeof originalFetch === "function") {
    globalThis.fetch = function guardedFetch(input, options) {
      const { host, port } = hostAndPortFromRequest(input, options);
      authorizeTestTarget(host, port, audit, "fetch");
      return Reflect.apply(originalFetch, this, [input, options]);
    };
  }
  if (typeof originalWebSocket === "function") {
    globalThis.WebSocket = class GuardedWebSocket extends originalWebSocket {
      constructor(url, protocols) {
        const { host, port } = hostAndPortFromRequest(url);
        authorizeTestTarget(host, port, audit, "WebSocket");
        if (protocols === undefined) {
          super(url);
        } else {
          super(url, protocols);
        }
      }
    };
  }

  dgram.Socket.prototype.connect = function guardedDgramConnect(port, address, ...args) {
    authorizeTestTarget(address, port, audit, "dgram.Socket.connect");
    return Reflect.apply(originals.dgramConnect, this, [port, address, ...args]);
  };
  dgram.Socket.prototype.send = function guardedDgramSend(...args) {
    const address = args.findLast((value) => typeof value === "string");
    const addressIndex = args.lastIndexOf(address);
    const port = addressIndex > 0 ? args[addressIndex - 1] : undefined;
    authorizeTestTarget(address, port, audit, "dgram.Socket.send");
    return Reflect.apply(originals.dgramSend, this, args);
  };
  dgram.Socket.prototype.bind = function guardedDgramBind(...args) {
    const { host, port } = hostAndPortFromListen(args);
    authorizeFixtureBind(host, port, audit, "dgram.Socket.bind");
    return Reflect.apply(originals.dgramBind, this, args);
  };

  for (const [scope, dnsApi] of dnsScopes) {
    for (const method of Object.keys(dnsApi).filter((name) =>
      dnsOperationPattern.test(name))) {
      if (typeof dnsApi[method] !== "function") continue;
      dnsOriginals.set(`${scope}.${method}`, dnsApi[method]);
      dnsApi[method] = guardDns(
        audit,
        `${scope}.${method}`,
        dnsApi[method],
        method === "lookup",
      );
    }
  }
  for (const [scope, Resolver] of resolverScopes) {
    for (const method of Object.getOwnPropertyNames(Resolver.prototype)
      .filter((name) => dnsOperationPattern.test(name))) {
      if (typeof Resolver.prototype[method] !== "function") continue;
      dnsOriginals.set(`${scope}.${method}`, Resolver.prototype[method]);
      Resolver.prototype[method] = guardDns(
        audit,
        `${scope}.${method}`,
        Resolver.prototype[method],
      );
    }
  }

  patchChildProcesses(childProcess, context, {
    exec: originals.childExec,
    execFile: originals.childExecFile,
    execFileSync: originals.childExecFileSync,
    execSync: originals.childExecSync,
    fork: originals.childFork,
    spawn: originals.childSpawn,
    spawnSync: originals.childSpawnSync,
  });
  syncBuiltinESMExports();

  // Package identity resolution begins only after built-in process and network
  // controls have been patched above.
  try {
    context.electronExecutable = lockedElectronExecutable();
  } catch {
    // Electron is optional outside the desktop workspace.
  }
  try {
    context.esbuildExecutables = installedEsbuildExecutables(context);
  } catch {
    // Esbuild is optional outside its build workspaces.
  }
  context.mediaRuntimeExecutables = new Map([
    ...provisionedMediaRuntimeExecutables(
      context.platform,
      context.architecture,
    ),
    ...packageMediaRuntimeExecutables,
  ]);
  if (options.expandInstalledPolicy === true) {
    for (const executable of defaultAllowedExecutables(
      [context.nodeExecutable],
      context.nodeExecutable,
      context.platform,
      context.architecture,
      context.repositoryRoot,
    )) {
      context.allowedExecutables.add(executable);
    }
    for (const entrypoint of defaultAllowedNodeEntrypoints(
      [],
      context.nodeExecutable,
    )) {
      context.allowedNodeEntrypoints.add(entrypoint);
    }
    context.allowedExecutablesJson = JSON.stringify(
      [...context.allowedExecutables].sort(),
    );
    context.allowedNodeEntrypointsJson = JSON.stringify(
      [...context.allowedNodeEntrypoints].sort(),
    );
  }

  const guardState = Object.freeze({
    allowedNodeEntrypoints: context.allowedNodeEntrypoints,
    audit,
    auditPath: context.auditPath,
    authKey: context.authKey,
    context: executionContext,
    policyContext: context,
    session: context.session,
  });
  activeGuardState = guardState;

  return () => {
    if (activeGuardState === guardState) activeGuardState = undefined;
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
    net.Socket.prototype.connect = originals.netConnect;
    net.Server.prototype.listen = originals.netListen;
    http.request = originals.httpRequest;
    http.get = originals.httpGet;
    https.request = originals.httpsRequest;
    https.get = originals.httpsGet;
    http2.connect = originals.http2Connect;
    tls.connect = originals.tlsConnect;
    dgram.Socket.prototype.bind = originals.dgramBind;
    dgram.Socket.prototype.connect = originals.dgramConnect;
    dgram.Socket.prototype.send = originals.dgramSend;
    for (const [key, original] of dnsOriginals) {
      const [scope, method] = key.split(/\.(?=[^.]+$)/u);
      if (scope === "dns") dns[method] = original;
      if (scope === "dns.promises") dnsPromises[method] = original;
      if (scope === "dns.Resolver") dns.Resolver.prototype[method] = original;
      if (scope === "dns.promises.Resolver") {
        dnsPromises.Resolver.prototype[method] = original;
      }
    }
    childProcess.exec = originals.childExec;
    childProcess.execFile = originals.childExecFile;
    childProcess.execFileSync = originals.childExecFileSync;
    childProcess.execSync = originals.childExecSync;
    childProcess.fork = originals.childFork;
    childProcess.spawn = originals.childSpawn;
    childProcess.spawnSync = originals.childSpawnSync;
    syncBuiltinESMExports();
  };
}

function withoutGuardNodeOptions(value) {
  if (value === undefined || value === "") {
    return "";
  }
  if (value === guardImport) {
    return "";
  }
  throw new TypeError("PROVIDER_CORE rejects pre-existing Node options");
}

export function createProviderCoreNetworkEnvironment({
  allowedExecutables = [],
  allowedNodeEntrypoints = [],
  auditPath,
  authKey,
  baseEnv = process.env,
  executionContext,
  mediaRuntimeExecutables,
  packageSmokeExecutable,
  phase,
  session,
}) {
  if (typeof auditPath !== "string" || auditPath === "") {
    throw new TypeError("PROVIDER_CORE network audit path is required");
  }
  if (typeof session !== "string" || !sessionPattern.test(session)) {
    throw new TypeError("PROVIDER_CORE network audit session is invalid");
  }
  const retained = withoutGuardNodeOptions(baseEnv.NODE_OPTIONS);
  const activeAuth = authKey ?? baseEnv[PROVIDER_CORE_NETWORK_AUTH_ENV] ??
    randomBytes(32).toString("hex");
  if (!authKeyPattern.test(activeAuth)) {
    throw new TypeError("PROVIDER_CORE network authentication key is invalid");
  }
  const nodeExecutable = executionContext?.nodeExecutable ?? process.execPath;
  const platform = executionContext?.platform ?? process.platform;
  const architecture = executionContext?.architecture ?? process.arch;
  const exactAllowed = defaultAllowedExecutables(
    allowedExecutables,
    nodeExecutable,
    platform,
    architecture,
  );
  if (!Array.isArray(exactAllowed) || exactAllowed.length === 0) {
    throw new TypeError("PROVIDER_CORE executable policy is invalid");
  }
  const exactNodeEntrypoints =
    defaultAllowedNodeEntrypoints(allowedNodeEntrypoints, nodeExecutable);
  if (exactNodeEntrypoints.length === 0) {
    throw new TypeError("PROVIDER_CORE Node entry point policy is invalid");
  }
  const allowedExecutablesJson = JSON.stringify(exactAllowed);
  const allowedNodeEntrypointsJson = JSON.stringify(exactNodeEntrypoints);
  const environment = {
    ...baseEnv,
    npm_config_shell_emulator: "true",
    NODE_OPTIONS: retained === "" ? guardImport : `${guardImport} ${retained}`,
    [PROVIDER_CORE_ALLOWED_EXECUTABLES_ENV]: allowedExecutablesJson,
    [PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS_ENV]: allowedNodeEntrypointsJson,
    [PROVIDER_CORE_NETWORK_AUDIT_ENV]: auditPath,
    [PROVIDER_CORE_NETWORK_AUTH_ENV]: activeAuth,
    [PROVIDER_CORE_NETWORK_SESSION_ENV]: session,
  };
  if (mediaRuntimeExecutables === undefined) {
    delete environment[PROVIDER_CORE_MEDIA_RUNTIME_EXECUTABLES_ENV];
  } else if (
    mediaRuntimeExecutables === null ||
    typeof mediaRuntimeExecutables !== "object" ||
    Array.isArray(mediaRuntimeExecutables) ||
    Object.getPrototypeOf(mediaRuntimeExecutables) !== Object.prototype ||
    Object.keys(mediaRuntimeExecutables).length > 2 ||
    Object.entries(mediaRuntimeExecutables).some(([path, role]) =>
      !isAbsolute(path) || !["ffmpeg", "ffprobe"].includes(role))
  ) {
    throw new TypeError("PROVIDER_CORE packaged media runtime policy is invalid");
  } else {
    environment[PROVIDER_CORE_MEDIA_RUNTIME_EXECUTABLES_ENV] =
      JSON.stringify(mediaRuntimeExecutables);
  }
  if (packageSmokeExecutable === undefined) {
    delete environment[PROVIDER_CORE_PACKAGE_SMOKE_EXECUTABLE_ENV];
  } else if (
    typeof packageSmokeExecutable !== "string" ||
    !isAbsolute(packageSmokeExecutable)
  ) {
    throw new TypeError("PROVIDER_CORE package smoke executable is invalid");
  } else {
    environment[PROVIDER_CORE_PACKAGE_SMOKE_EXECUTABLE_ENV] = packageSmokeExecutable;
  }
  const activePhase = phase ?? baseEnv[PROVIDER_CORE_PHASE_ENV];
  if (activePhase === undefined) {
    delete environment[PROVIDER_CORE_PHASE_ENV];
  } else {
    environment[PROVIDER_CORE_PHASE_ENV] = activePhase;
  }
  const parentAuditPath = baseEnv[PROVIDER_CORE_NETWORK_AUDIT_ENV];
  const parentSession = baseEnv[PROVIDER_CORE_NETWORK_SESSION_ENV];
  if (
    typeof parentAuditPath === "string" &&
    parentAuditPath !== "" &&
    typeof parentSession === "string" &&
    sessionPattern.test(parentSession) &&
    (parentAuditPath !== auditPath || parentSession !== session)
  ) {
    environment[PROVIDER_CORE_NETWORK_HANDOFF_ENV] = hmac(
      activeAuth,
      handoffPayload(
        parentSession,
        sha256(parentAuditPath),
        session,
        sha256(auditPath),
      ),
    );
    environment[PROVIDER_CORE_NETWORK_PARENT_AUDIT_ENV] = parentAuditPath;
    environment[PROVIDER_CORE_NETWORK_PARENT_SESSION_ENV] = parentSession;
  } else {
    delete environment[PROVIDER_CORE_NETWORK_HANDOFF_ENV];
    delete environment[PROVIDER_CORE_NETWORK_PARENT_AUDIT_ENV];
    delete environment[PROVIDER_CORE_NETWORK_PARENT_SESSION_ENV];
  }
  return environment;
}

export async function readProviderCoreNetworkAudit(path) {
  try {
    const source = await readFile(path, "utf8");
    return source.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error !== null && typeof error === "object" && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    JSON.stringify(Object.keys(value).sort()) ===
      JSON.stringify([...keys].sort())
  );
}

function validBoundary(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 200;
}

function validPid(value) {
  return Number.isSafeInteger(value) && value >= 1;
}

function validPort(value, allowZero) {
  return (
    Number.isSafeInteger(value) &&
    value >= (allowZero ? 0 : 1) &&
    value <= 65_535
  );
}

export function assertProviderCoreNetworkAudit(records, session, options = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new TypeError("PROVIDER_CORE network guard audit evidence is absent");
  }
  for (const record of records) {
    let valid = record?.session === session && validPid(record?.pid);
    if (record?.kind === "ready") {
      valid &&= exactKeys(record, ["kind", "pid", "session"]);
    } else if (record?.kind === "bind") {
      valid &&=
        exactKeys(record, [
          "boundary",
          "host",
          "kind",
          "pid",
          "port",
          "session",
        ]) &&
        validBoundary(record.boundary) &&
        record.host === "127.0.0.1" &&
        validPort(record.port, true);
    } else if (record?.kind === "loopback") {
      valid &&=
        exactKeys(record, [
          "boundary",
          "host",
          "kind",
          "pid",
          "port",
          "session",
        ]) &&
        validBoundary(record.boundary) &&
        record.host === "127.0.0.1" &&
        validPort(record.port, false);
    } else if (record?.kind === "external") {
      valid &&=
        exactKeys(record, [
          "boundary",
          "host",
          "kind",
          "pid",
          "port",
          "session",
        ]) &&
        validBoundary(record.boundary) &&
        typeof record.host === "string" &&
        record.host.length >= 1 &&
        record.host.length <= 1_024 &&
        validPort(record.port, true) &&
        !(record.host === "127.0.0.1" && record.port > 0);
    } else if (record?.kind === "handoff") {
      valid &&=
        exactKeys(record, [
          "auditSha256",
          "boundary",
          "childSession",
          "handoff",
          "kind",
          "pid",
          "session",
        ]) &&
        /^[a-f0-9]{64}$/u.test(record.auditSha256) &&
        validBoundary(record.boundary) &&
        sessionPattern.test(record.childSession) &&
        handoffPattern.test(record.handoff);
    } else if (record?.kind === "nested") {
      valid &&=
        exactKeys(record, [
          "auditSha256",
          "childSession",
          "externalConnections",
          "handoff",
          "kind",
          "loopbackConnections",
          "pid",
          "readyProcesses",
          "session",
          "summaryHmac",
        ]) &&
        /^[a-f0-9]{64}$/u.test(record.auditSha256) &&
        sessionPattern.test(record.childSession) &&
        Number.isSafeInteger(record.externalConnections) &&
        record.externalConnections >= 0 &&
        handoffPattern.test(record.handoff) &&
        Number.isSafeInteger(record.loopbackConnections) &&
        record.loopbackConnections >= 0 &&
        Number.isSafeInteger(record.readyProcesses) &&
        record.readyProcesses >= 1 &&
        handoffPattern.test(record.summaryHmac);
    } else {
      valid = false;
    }
    if (!valid) {
      throw new TypeError("PROVIDER_CORE network guard audit evidence is invalid");
    }
  }
  const readyProcesses = new Set(
    records.filter(({ kind }) => kind === "ready").map(({ pid }) => pid),
  ).size;
  if (readyProcesses === 0) {
    throw new TypeError("PROVIDER_CORE network guard audit evidence is absent");
  }
  const handoffs = records.filter(({ kind }) => kind === "handoff");
  const nested = records.filter(({ kind }) => kind === "nested");
  if (handoffs.length !== nested.length) {
    throw new TypeError("PROVIDER_CORE nested network audit evidence is incomplete");
  }
  const authKey = options.authKey;
  const auditPath = options.auditPath;
  const usedNested = new Set();
  const handoffTokens = new Set();
  const childSessions = new Set();
  const childAudits = new Set();
  for (const handoff of handoffs) {
    const matches = nested.filter((record) =>
      record.childSession === handoff.childSession &&
      record.auditSha256 === handoff.auditSha256 &&
      record.handoff === handoff.handoff);
    if (
      matches.length !== 1 ||
      usedNested.has(matches[0]) ||
      handoffTokens.has(handoff.handoff) ||
      childSessions.has(handoff.childSession) ||
      childAudits.has(handoff.auditSha256) ||
      typeof auditPath !== "string" ||
      auditPath === "" ||
      !authKeyPattern.test(authKey ?? "") ||
      !sameHex(
        handoff.handoff,
        hmac(
          authKey,
          handoffPayload(
            session,
            sha256(auditPath),
            handoff.childSession,
            handoff.auditSha256,
          ),
        ),
      )
    ) {
      throw new TypeError("PROVIDER_CORE nested network audit evidence is invalid");
    }
    const summary = matches[0];
    usedNested.add(summary);
    handoffTokens.add(handoff.handoff);
    childSessions.add(handoff.childSession);
    childAudits.add(handoff.auditSha256);
    if (
      !authKeyPattern.test(authKey ?? "") ||
      !sameHex(
        summary.summaryHmac,
        hmac(authKey, nestedSummaryPayload(summary)),
      )
    ) {
      throw new TypeError("PROVIDER_CORE nested network audit evidence is invalid");
    }
  }
  const externalConnections =
    records.filter(({ kind }) => kind === "external").length +
    nested.reduce((count, record) => count + record.externalConnections, 0);
  if (externalConnections !== 0) {
    throw new TypeError(
      `PROVIDER_CORE network guard recorded ${externalConnections} external connection attempt${
        externalConnections === 1 ? "" : "s"
      }`,
    );
  }
  return {
    externalConnections,
    loopbackConnections:
      records.filter(({ kind }) => kind === "loopback").length +
      nested.reduce((count, record) => count + record.loopbackConnections, 0),
    nestedSessions: nested.length,
    readyProcesses,
  };
}

export function resolveNodeCliInvocation(
  packageName,
  binName,
  args,
  options = {},
) {
  let packageJsonPath;
  let manifest;
  try {
    if (options.resolvePackage !== undefined) {
      packageJsonPath = options.resolvePackage(`${packageName}/package.json`);
    } else {
      const installed = installedLockedRootPackage(packageName, options);
      packageJsonPath = installed.manifestPath;
      manifest = installed.manifest;
    }
  } catch {
    throw new TypeError("PROVIDER_CORE Node CLI package is unavailable");
  }
  if (manifest === undefined) {
    try {
      manifest = JSON.parse(
        (options.readFileSync ?? readFileSync)(packageJsonPath, "utf8"),
      );
    } catch {
      throw new TypeError("PROVIDER_CORE Node CLI manifest is invalid");
    }
  }
  const declared =
    typeof manifest.bin === "string" && binName === packageName.split("/").at(-1)
      ? manifest.bin
      : manifest.bin?.[binName];
  if (typeof declared !== "string" || declared === "" || isAbsolute(declared)) {
    throw new TypeError("PROVIDER_CORE Node CLI declaration is invalid");
  }
  const packageRoot = dirname(packageJsonPath);
  const cliPath = resolve(packageRoot, declared);
  const child = relative(packageRoot, cliPath);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("PROVIDER_CORE Node CLI declaration is invalid");
  }
  try {
    assertNoSymlinkPackagePath(packageRoot, cliPath);
  } catch {
    throw new TypeError("PROVIDER_CORE Node CLI declaration is invalid");
  }
  let cliMetadata;
  try {
    cliMetadata = lstatSync(cliPath);
  } catch {
    throw new TypeError("PROVIDER_CORE Node CLI declaration is invalid");
  }
  if (!cliMetadata.isFile() || cliMetadata.isSymbolicLink()) {
    throw new TypeError("PROVIDER_CORE Node CLI declaration is invalid");
  }
  const executable = options.execPath ?? process.execPath;
  if (exactExecutable(executable) === undefined) {
    throw new TypeError("PROVIDER_CORE Node executable is invalid");
  }
  return { args: [cliPath, ...args], executable };
}

export async function runWithProviderCoreNetworkAudit(run, options = {}) {
  const session = options.session ?? `provider-core-${process.pid}-${randomUUID()}`;
  const auditPath = options.auditPath ??
    join(tmpdir(), `onepix-provider-core-network-${process.pid}-${randomUUID()}.jsonl`);
  if (options.auditRecords === undefined) {
    await (options.prepareAudit?.() ?? rm(auditPath, { force: true }));
  }
  const env = createProviderCoreNetworkEnvironment({
    allowedExecutables: options.allowedExecutables,
    allowedNodeEntrypoints: options.allowedNodeEntrypoints,
    auditPath,
    authKey: options.authKey,
    baseEnv: options.env ?? process.env,
    executionContext: options.context ?? options.executionContext,
    mediaRuntimeExecutables: options.mediaRuntimeExecutables,
    packageSmokeExecutable: options.packageSmokeExecutable,
    phase: options.phase,
    session,
  });
  const authKey = env[PROVIDER_CORE_NETWORK_AUTH_ENV];
  const parentAuditPath = env[PROVIDER_CORE_NETWORK_PARENT_AUDIT_ENV];
  const parentSession = env[PROVIDER_CORE_NETWORK_PARENT_SESSION_ENV];
  try {
    const value = await run(env);
    const records = options.auditRecords ??
      await (options.readAudit?.() ?? readProviderCoreNetworkAudit(auditPath));
    const audit = assertProviderCoreNetworkAudit(records, session, {
      auditPath,
      authKey,
    });
    if (
      typeof parentAuditPath === "string" &&
      typeof parentSession === "string"
    ) {
      const nestedRecord = {
        auditSha256: sha256(auditPath),
        childSession: session,
        externalConnections: audit.externalConnections,
        handoff: env[PROVIDER_CORE_NETWORK_HANDOFF_ENV],
        kind: "nested",
        loopbackConnections: audit.loopbackConnections,
        pid: process.pid,
        readyProcesses: audit.readyProcesses,
        session: parentSession,
        summaryHmac: "",
      };
      nestedRecord.summaryHmac = hmac(
        authKey,
        nestedSummaryPayload(nestedRecord),
      );
      appendRecord(parentAuditPath, nestedRecord);
    }
    return { audit, value };
  } finally {
    if (options.auditRecords === undefined) {
      await (options.removeAudit?.() ?? rm(auditPath, { force: true }));
    }
  }
}

export function getActiveProviderCoreGuard(runtimeUrl) {
  if (activeGuardState === undefined) return undefined;
  let entrypoint;
  try {
    entrypoint = exactNodeEntrypoint(fileURLToPath(runtimeUrl));
  } catch {
    entrypoint = undefined;
  }
  const context = activeGuardState.policyContext;
  const expectedRuntime = isAuthenticatedRepeatContext(context)
    ? exactEntrypoint(repeatRuntimePath)
    : isAuthenticatedRepeatCanonicalContext(context)
      ? exactEntrypoint(canonicalRuntimePath)
      : undefined;
  const allowed = expectedRuntime === undefined
    ? activeGuardState.allowedNodeEntrypoints.has(entrypoint)
    : entrypoint === expectedRuntime;
  if (!allowed) {
    denyChild(
      context,
      "provider-core.public-entrypoint",
      String(entrypoint),
    );
  }
  return Object.freeze({
    audit: activeGuardState.audit,
    auditPath: activeGuardState.auditPath,
    authKey: activeGuardState.authKey,
    context: activeGuardState.context,
    session: activeGuardState.session,
  });
}

export async function activateProviderCorePreload() {
  if (activeGuardState !== undefined) return;
  const snapshot = captureProviderCoreBootstrapSnapshot(process);
  const activeAuditPath = snapshot.environment[PROVIDER_CORE_NETWORK_AUDIT_ENV];
  const activeSession = snapshot.environment[PROVIDER_CORE_NETWORK_SESSION_ENV];
  if (
    typeof activeAuditPath !== "string" ||
    activeAuditPath === "" ||
    typeof activeSession !== "string" ||
    !sessionPattern.test(activeSession)
  ) {
    return;
  }
  const context = await createProviderCoreExecutionContext({
    repositoryRoot,
    snapshot,
  });
  let allowedExecutables;
  try {
    allowedExecutables = JSON.parse(
      snapshot.environment[PROVIDER_CORE_ALLOWED_EXECUTABLES_ENV],
    );
    if (!Array.isArray(allowedExecutables)) throw new TypeError("invalid");
  } catch {
    throw new TypeError("PROVIDER_CORE executable policy is invalid");
  }
  const allowedExecutablesJson = JSON.stringify([
    ...new Set([
      ...allowedExecutables,
      context.nodeExecutable,
      context.gitExecutable,
    ]),
  ].sort());
  let mediaRuntimeExecutables;
  try {
    mediaRuntimeExecutables = snapshot.environment[
      PROVIDER_CORE_MEDIA_RUNTIME_EXECUTABLES_ENV
    ] === undefined
      ? undefined
      : JSON.parse(snapshot.environment[PROVIDER_CORE_MEDIA_RUNTIME_EXECUTABLES_ENV]);
  } catch {
    throw new TypeError("PROVIDER_CORE packaged media runtime policy is invalid");
  }
  appendRecord(activeAuditPath, {
    kind: "ready",
    pid: context.pid,
    session: activeSession,
  });
  installProviderCoreNetworkGuard(
    createProviderCoreProcessAudit(activeAuditPath, activeSession),
    {
      allowedExecutablesJson,
      allowedNodeEntrypointsJson:
        snapshot.environment[PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS_ENV],
      auditPath: activeAuditPath,
      authKey: snapshot.environment[PROVIDER_CORE_NETWORK_AUTH_ENV],
      context,
      mediaRuntimeExecutables,
      nodeOptions: snapshot.environment.NODE_OPTIONS ?? guardImport,
      packageSmokeExecutable:
        snapshot.environment[PROVIDER_CORE_PACKAGE_SMOKE_EXECUTABLE_ENV],
      phase: snapshot.environment[PROVIDER_CORE_PHASE_ENV],
      session: activeSession,
    },
  );
}
