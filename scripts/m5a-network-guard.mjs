import { spawn } from "node:child_process";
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
import { platform as hostPlatform, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const M5A_NETWORK_AUDIT_ENV = "ONEPIX_M5A_NETWORK_AUDIT_FILE";
export const M5A_NETWORK_SESSION_ENV = "ONEPIX_M5A_NETWORK_SESSION";
export const M5A_NETWORK_DENIAL_MESSAGE = "M5A external network denied";
export const M5A_CHILD_DENIAL_MESSAGE = "M5A child process denied";
export const M5A_NETWORK_HANDOFF_ENV = "ONEPIX_M5A_NETWORK_HANDOFF";

const M5A_NETWORK_AUTH_ENV = "ONEPIX_M5A_NETWORK_AUTH";
const M5A_NETWORK_PARENT_AUDIT_ENV = "ONEPIX_M5A_NETWORK_PARENT_AUDIT";
const M5A_NETWORK_PARENT_SESSION_ENV = "ONEPIX_M5A_NETWORK_PARENT_SESSION";
const M5A_ALLOWED_EXECUTABLES_ENV = "ONEPIX_M5A_ALLOWED_EXECUTABLES";
const require = createRequire(import.meta.url);
const guardPath = fileURLToPath(import.meta.url);
const guardImport = `--import=${pathToFileURL(guardPath).href}`;
const sessionPattern = /^[A-Za-z0-9._-]{8,128}$/u;
const authKeyPattern = /^[a-f0-9]{64}$/u;
const handoffPattern = /^[a-f0-9]{64}$/u;
const dnsOperationPattern = /^(?:lookup|lookupService|reverse|resolve)/u;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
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
    "m5a-nested-handoff-v2",
    parentSession,
    parentAuditSha256,
    childSession,
    childAuditSha256,
  ].join("\0");
}

function nestedSummaryPayload(record) {
  return [
    "m5a-nested-summary-v2",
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

function processAudit(path, session) {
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
    throw new TypeError(M5A_NETWORK_DENIAL_MESSAGE);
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
    throw new TypeError(M5A_NETWORK_DENIAL_MESSAGE);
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
        ? value.protocol === "https:" ? 443 : 80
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
    authorizeTestTarget(host, port, audit, boundary);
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
      throw new TypeError(M5A_NETWORK_DENIAL_MESSAGE);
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

function defaultAllowedExecutables(additional = []) {
  const candidates = [process.execPath, ...additional];
  try {
    const electron = require("electron");
    if (typeof electron === "string") candidates.push(electron);
  } catch {
    // Electron is optional outside the desktop workspace.
  }
  const nativeEsbuildSpecifiers = [
    "@esbuild/darwin-arm64/bin/esbuild",
    "@esbuild/darwin-x64/bin/esbuild",
    "@esbuild/linux-arm64/bin/esbuild",
    "@esbuild/linux-x64/bin/esbuild",
    "@esbuild/win32-arm64/esbuild.exe",
    "@esbuild/win32-x64/esbuild.exe",
  ];
  const esbuildOwners = [require];
  try {
    esbuildOwners.push(
      createRequire(require.resolve("electron-vite/package.json")),
    );
  } catch {
    // Electron Vite is optional outside the desktop workspace.
  }
  for (const ownerRequire of esbuildOwners) {
    let esbuildRequire;
    try {
      esbuildRequire = createRequire(
        ownerRequire.resolve("esbuild/package.json"),
      );
    } catch {
      continue;
    }
    for (const specifier of [
      "esbuild/bin/esbuild",
      ...nativeEsbuildSpecifiers,
    ]) {
      try {
        candidates.push(esbuildRequire.resolve(specifier));
      } catch {
        // Platform-specific optional packages are expected to be absent.
      }
    }
  }
  const resolved = [];
  for (const candidate of candidates) {
    try {
      const exact = exactExecutable(candidate);
      if (exact !== undefined) resolved.push(exact);
    } catch {
      if (additional.includes(candidate)) {
        throw new TypeError(`M5A approved executable is invalid: ${candidate}`);
      }
    }
  }
  return [...new Set(resolved)].sort();
}

function denyChild(context, boundary, command) {
  context.audit.external(boundary, String(command), 0);
  throw new TypeError(M5A_CHILD_DENIAL_MESSAGE);
}

function authorizeChildExecutable(context, boundary, command, options) {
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
    resolved === undefined ||
    !context.allowedExecutables.has(resolved)
  ) {
    denyChild(context, boundary, command);
  }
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
}

function assertNoSymlinkPackagePath(packageRoot, target) {
  const child = relative(packageRoot, target);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("M5A fork tooling package identity is invalid");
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
      throw new TypeError("M5A fork tooling package identity is invalid");
    }
    if (metadata.isSymbolicLink()) {
      throw new TypeError(
        "M5A fork tooling path cannot contain symbolic links",
      );
    }
    if (
      (index < paths.length - 1 && !metadata.isDirectory()) ||
      (index === paths.length - 1 && !metadata.isFile())
    ) {
      throw new TypeError("M5A fork tooling package identity is invalid");
    }
  }
}

function nearestPackageIdentity(path) {
  let directory = dirname(path);
  while (true) {
    const manifestPath = join(directory, "package.json");
    try {
      const metadata = lstatSync(manifestPath);
      if (metadata.isFile() && !metadata.isSymbolicLink()) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        return {
          name: manifest.name,
          root: directory,
          version: manifest.version,
        };
      }
    } catch {
      // Continue to the next package ancestor.
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

let installedForkPackages;

function installedForkPackageIdentities() {
  if (installedForkPackages !== undefined) return installedForkPackages;
  const identities = new Map();
  const addPackage = (name, ownerRequire, expectedVersion) => {
    let manifestPath;
    try {
      manifestPath = ownerRequire.resolve(`${name}/package.json`);
    } catch {
      return undefined;
    }
    const root = dirname(manifestPath);
    assertNoSymlinkPackagePath(root, manifestPath);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (
      manifest.name !== name ||
      typeof manifest.version !== "string" ||
      (expectedVersion !== undefined && manifest.version !== expectedVersion)
    ) {
      throw new TypeError("M5A fork tooling package identity is invalid");
    }
    const identity = { name, root, version: manifest.version };
    identities.set(root, identity);
    return { manifestPath };
  };

  const repositoryManifest = JSON.parse(
    readFileSync(join(dirname(guardPath), "..", "package.json"), "utf8"),
  );
  for (const name of ["vitest", "@playwright/test"]) {
    const expectedVersion =
      repositoryManifest.dependencies?.[name] ??
      repositoryManifest.devDependencies?.[name];
    if (typeof expectedVersion !== "string") continue;
    const installed = addPackage(name, require, expectedVersion);
    if (installed === undefined) continue;
    const ownerManifest = JSON.parse(
      readFileSync(installed.manifestPath, "utf8"),
    );
    const transitiveName = name === "vitest" ? "tinypool" : "playwright";
    const transitiveVersion = ownerManifest.dependencies?.[transitiveName];
    if (
      typeof transitiveVersion === "string" &&
      /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(
        transitiveVersion,
      )
    ) {
      addPackage(
        transitiveName,
        createRequire(installed.manifestPath),
        transitiveVersion,
      );
    }
  }
  installedForkPackages = identities;
  return installedForkPackages;
}

export function assertM5AForkToolingOwnership(modulePath, preloadPath) {
  if (
    typeof modulePath !== "string" ||
    !isAbsolute(modulePath) ||
    typeof preloadPath !== "string" ||
    !isAbsolute(preloadPath)
  ) {
    throw new TypeError("M5A fork tooling package identity is invalid");
  }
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
    : installedForkPackageIdentities().get(moduleOwner.root);
  if (
    trusted === undefined ||
    preloadOwner === undefined ||
    preloadOwner.root !== moduleOwner.root ||
    moduleOwner.name !== trusted.name ||
    moduleOwner.version !== trusted.version ||
    preloadOwner.name !== trusted.name ||
    preloadOwner.version !== trusted.version
  ) {
    throw new TypeError("M5A fork tooling package identity is invalid");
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
    assertM5AForkToolingOwnership(modulePath, preloadPath);
  } catch {
    denyChild(context, boundary, value);
  }
}

function authorizeForkExecArgv(context, boundary, execArgv, modulePath) {
  if (execArgv === undefined) return;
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

function environmentWithGuard(env, context, boundary) {
  const requested = { ...(env ?? process.env) };
  const requestedAudit = requested[M5A_NETWORK_AUDIT_ENV];
  const requestedSession = requested[M5A_NETWORK_SESSION_ENV];
  const isNested =
    requestedAudit !== undefined &&
    requestedSession !== undefined &&
    (requestedAudit !== context.auditPath ||
      requestedSession !== context.session);
  if (isNested) {
    const token = requested[M5A_NETWORK_HANDOFF_ENV];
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
      requested[M5A_NETWORK_PARENT_AUDIT_ENV] !== context.auditPath ||
      requested[M5A_NETWORK_PARENT_SESSION_ENV] !== context.session ||
      !sessionPattern.test(requestedSession) ||
      typeof requestedAudit !== "string" ||
      requestedAudit === "" ||
      !handoffPattern.test(token ?? "") ||
      !sameHex(token, expected) ||
      context.usedHandoffs.has(token)
    ) {
      throw new TypeError("M5A nested network session handoff invalid");
    }
    context.usedHandoffs.add(token);
    appendRecord(context.auditPath, {
      auditSha256: sha256(requestedAudit),
      boundary,
      childSession: requestedSession,
      handoff: token,
      kind: "handoff",
      pid: process.pid,
      session: context.session,
    });
    return {
      ...requested,
      NODE_OPTIONS: context.nodeOptions,
      [M5A_ALLOWED_EXECUTABLES_ENV]: context.allowedExecutablesJson,
      [M5A_NETWORK_AUTH_ENV]: context.authKey,
    };
  }
  delete requested[M5A_NETWORK_HANDOFF_ENV];
  delete requested[M5A_NETWORK_PARENT_AUDIT_ENV];
  delete requested[M5A_NETWORK_PARENT_SESSION_ENV];
  return {
    ...requested,
    NODE_OPTIONS: context.nodeOptions,
    [M5A_ALLOWED_EXECUTABLES_ENV]: context.allowedExecutablesJson,
    [M5A_NETWORK_AUDIT_ENV]: context.auditPath,
    [M5A_NETWORK_AUTH_ENV]: context.authKey,
    [M5A_NETWORK_SESSION_ENV]: context.session,
  };
}

function guardedChildOptions(options, context, boundary) {
  return {
    ...(options ?? {}),
    env: environmentWithGuard(options?.env, context, boundary),
    shell: false,
  };
}

function patchChildProcesses(childProcess, context, originals) {
  childProcess.spawn = function guardedSpawn(command, args, options) {
    const boundary = "child_process.spawn";
    authorizeChildExecutable(
      context,
      boundary,
      command,
      Array.isArray(args) ? options : args,
    );
    if (!Array.isArray(args)) {
      return originals.spawn(
        command,
        guardedChildOptions(args, context, boundary),
      );
    }
    return originals.spawn(
      command,
      args,
      guardedChildOptions(options, context, boundary),
    );
  };
  childProcess.spawnSync = function guardedSpawnSync(command, args, options) {
    const boundary = "child_process.spawnSync";
    authorizeChildExecutable(
      context,
      boundary,
      command,
      Array.isArray(args) ? options : args,
    );
    if (!Array.isArray(args)) {
      return originals.spawnSync(
        command,
        guardedChildOptions(args, context, boundary),
      );
    }
    return originals.spawnSync(
      command,
      args,
      guardedChildOptions(options, context, boundary),
    );
  };
  childProcess.execFile = function guardedExecFile(file, args, options, callback) {
    const boundary = "child_process.execFile";
    authorizeChildExecutable(
      context,
      boundary,
      file,
      Array.isArray(args) ? options : args,
    );
    if (!Array.isArray(args)) {
      if (typeof args === "function") {
        return originals.execFile(
          file,
          guardedChildOptions(undefined, context, boundary),
          args,
        );
      }
      return originals.execFile(
        file,
        guardedChildOptions(args, context, boundary),
        options,
      );
    }
    if (typeof options === "function") {
      return originals.execFile(
        file,
        args,
        guardedChildOptions(undefined, context, boundary),
        options,
      );
    }
    return originals.execFile(
      file,
      args,
      guardedChildOptions(options, context, boundary),
      callback,
    );
  };
  childProcess.execFileSync = function guardedExecFileSync(file, args, options) {
    const boundary = "child_process.execFileSync";
    authorizeChildExecutable(
      context,
      boundary,
      file,
      Array.isArray(args) ? options : args,
    );
    if (!Array.isArray(args)) {
      return originals.execFileSync(
        file,
        guardedChildOptions(args, context, boundary),
      );
    }
    return originals.execFileSync(
      file,
      args,
      guardedChildOptions(options, context, boundary),
    );
  };
  childProcess.fork = function guardedFork(modulePath, args, options) {
    const boundary = "child_process.fork";
    const activeOptions = Array.isArray(args) ? options : args;
    const effectiveExecArgv = activeOptions?.execArgv ?? process.execArgv;
    authorizeChildExecutable(
      context,
      boundary,
      activeOptions?.execPath ?? process.execPath,
      activeOptions,
    );
    authorizeForkModule(context, boundary, modulePath);
    authorizeForkExecArgv(
      context,
      boundary,
      effectiveExecArgv,
      modulePath,
    );
    const forkOptions = {
      ...(activeOptions ?? {}),
      execArgv: [...effectiveExecArgv],
    };
    if (!Array.isArray(args)) {
      return originals.fork(
        modulePath,
        [],
        guardedChildOptions(forkOptions, context, boundary),
      );
    }
    return originals.fork(
      modulePath,
      args,
      guardedChildOptions(forkOptions, context, boundary),
    );
  };
  childProcess.exec = function forbiddenExec() {
    denyChild(context, "child_process.exec", "<shell>");
  };
  childProcess.execSync = function forbiddenExecSync() {
    denyChild(context, "child_process.execSync", "<shell>");
  };
}

export function installM5ANetworkGuard(audit, options = {}) {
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
  const allowedExecutablesJson =
    options.allowedExecutablesJson ??
    process.env[M5A_ALLOWED_EXECUTABLES_ENV];
  let allowedExecutables;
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
    throw new TypeError("M5A executable policy is invalid");
  }
  const context = {
    allowedExecutables,
    allowedExecutablesJson,
    audit,
    auditPath: options.auditPath ?? process.env[M5A_NETWORK_AUDIT_ENV],
    authKey: options.authKey ?? process.env[M5A_NETWORK_AUTH_ENV],
    nodeOptions: process.env.NODE_OPTIONS,
    session: options.session ?? process.env[M5A_NETWORK_SESSION_ENV],
    usedHandoffs: new Set(),
  };
  if (
    typeof context.auditPath !== "string" ||
    !authKeyPattern.test(context.authKey ?? "") ||
    !sessionPattern.test(context.session ?? "")
  ) {
    throw new TypeError("M5A authenticated network session is invalid");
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

  return () => {
    globalThis.fetch = originalFetch;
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
  const tokens = value?.trim() === "" || value === undefined
    ? []
    : value.trim().split(/\s+/u);
  if (tokens[0] === guardImport) tokens.shift();
  if (tokens.some((token) =>
    token === "-r" ||
    token === "--require" ||
    token.startsWith("--require=") ||
    token === "--import" ||
    token.startsWith("--import=")
  )) {
    throw new TypeError("M5A rejects pre-existing Node preload hooks");
  }
  return tokens.join(" ");
}

export function createM5ANetworkEnvironment({
  allowedExecutables = [],
  auditPath,
  authKey,
  baseEnv = process.env,
  session,
}) {
  if (typeof auditPath !== "string" || auditPath === "") {
    throw new TypeError("M5A network audit path is required");
  }
  if (typeof session !== "string" || !sessionPattern.test(session)) {
    throw new TypeError("M5A network audit session is invalid");
  }
  const retained = withoutGuardNodeOptions(baseEnv.NODE_OPTIONS);
  const activeAuth = authKey ?? baseEnv[M5A_NETWORK_AUTH_ENV] ??
    randomBytes(32).toString("hex");
  if (!authKeyPattern.test(activeAuth)) {
    throw new TypeError("M5A network authentication key is invalid");
  }
  const inheritedAllowed = baseEnv[M5A_ALLOWED_EXECUTABLES_ENV];
  const exactAllowed = inheritedAllowed === undefined
    ? defaultAllowedExecutables(allowedExecutables)
    : JSON.parse(inheritedAllowed);
  if (!Array.isArray(exactAllowed) || exactAllowed.length === 0) {
    throw new TypeError("M5A executable policy is invalid");
  }
  const allowedExecutablesJson = JSON.stringify(exactAllowed);
  const environment = {
    ...baseEnv,
    npm_config_shell_emulator: "true",
    NODE_OPTIONS: retained === "" ? guardImport : `${guardImport} ${retained}`,
    [M5A_ALLOWED_EXECUTABLES_ENV]: allowedExecutablesJson,
    [M5A_NETWORK_AUDIT_ENV]: auditPath,
    [M5A_NETWORK_AUTH_ENV]: activeAuth,
    [M5A_NETWORK_SESSION_ENV]: session,
  };
  const parentAuditPath = baseEnv[M5A_NETWORK_AUDIT_ENV];
  const parentSession = baseEnv[M5A_NETWORK_SESSION_ENV];
  if (
    typeof parentAuditPath === "string" &&
    parentAuditPath !== "" &&
    typeof parentSession === "string" &&
    sessionPattern.test(parentSession) &&
    (parentAuditPath !== auditPath || parentSession !== session)
  ) {
    environment[M5A_NETWORK_HANDOFF_ENV] = hmac(
      activeAuth,
      handoffPayload(
        parentSession,
        sha256(parentAuditPath),
        session,
        sha256(auditPath),
      ),
    );
    environment[M5A_NETWORK_PARENT_AUDIT_ENV] = parentAuditPath;
    environment[M5A_NETWORK_PARENT_SESSION_ENV] = parentSession;
  } else {
    delete environment[M5A_NETWORK_HANDOFF_ENV];
    delete environment[M5A_NETWORK_PARENT_AUDIT_ENV];
    delete environment[M5A_NETWORK_PARENT_SESSION_ENV];
  }
  return environment;
}

export async function readM5ANetworkAudit(path) {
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

export function assertM5ANetworkAudit(records, session, options = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new TypeError("M5A network guard audit evidence is absent");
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
      throw new TypeError("M5A network guard audit evidence is invalid");
    }
  }
  const readyProcesses = new Set(
    records.filter(({ kind }) => kind === "ready").map(({ pid }) => pid),
  ).size;
  if (readyProcesses === 0) {
    throw new TypeError("M5A network guard audit evidence is absent");
  }
  const handoffs = records.filter(({ kind }) => kind === "handoff");
  const nested = records.filter(({ kind }) => kind === "nested");
  if (handoffs.length !== nested.length) {
    throw new TypeError("M5A nested network audit evidence is incomplete");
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
      throw new TypeError("M5A nested network audit evidence is invalid");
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
      throw new TypeError("M5A nested network audit evidence is invalid");
    }
  }
  const externalConnections =
    records.filter(({ kind }) => kind === "external").length +
    nested.reduce((count, record) => count + record.externalConnections, 0);
  if (externalConnections !== 0) {
    throw new TypeError(
      `M5A network guard recorded ${externalConnections} external connection attempt${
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

export function resolvePnpmInvocation(args, options = {}) {
  const repositoryRoot =
    options.repositoryRoot ?? dirname(dirname(guardPath));
  let repositoryManifest;
  try {
    repositoryManifest = JSON.parse(
      readFileSync(join(repositoryRoot, "package.json"), "utf8"),
    );
  } catch {
    throw new TypeError("M5A repository package-manager identity is invalid");
  }
  const declaredVersion =
    /^pnpm@([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)$/u.exec(
      repositoryManifest.packageManager ?? "",
    )?.[1];
  if (declaredVersion === undefined) {
    throw new TypeError("M5A repository package-manager identity is invalid");
  }
  const trustedNpmExecPath =
    options.trustedNpmExecPath ?? process.env.npm_execpath;
  const npmExecPath = options.npmExecPath ?? trustedNpmExecPath;
  if (
    typeof npmExecPath !== "string" ||
    !isAbsolute(npmExecPath) ||
    !/\.(?:c|m)?js$/iu.test(npmExecPath)
  ) {
    throw new TypeError("M5A requires an authenticated absolute pnpm CLI");
  }
  if (
    typeof trustedNpmExecPath !== "string" ||
    !isAbsolute(trustedNpmExecPath) ||
    !/\.(?:c|m)?js$/iu.test(trustedNpmExecPath)
  ) {
    throw new TypeError("M5A trusted pnpm installation is unavailable");
  }
  let manifestPath;
  try {
    if (options.resolvePnpmPackage !== undefined) {
      manifestPath = options.resolvePnpmPackage();
    } else {
      const trustedOwner = nearestPackageIdentity(trustedNpmExecPath);
      manifestPath = trustedOwner === undefined
        ? undefined
        : join(trustedOwner.root, "package.json");
    }
  } catch {
    throw new TypeError("M5A trusted pnpm installation is unavailable");
  }
  if (typeof manifestPath !== "string" || !isAbsolute(manifestPath)) {
    throw new TypeError("M5A trusted pnpm installation is unavailable");
  }
  let manifestMetadata;
  let manifest;
  try {
    manifestMetadata = lstatSync(manifestPath);
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    throw new TypeError("M5A trusted pnpm installation is unavailable");
  }
  if (!manifestMetadata.isFile() || manifestMetadata.isSymbolicLink()) {
    throw new TypeError("M5A trusted pnpm installation is unavailable");
  }
  if (manifest.name !== "pnpm" || typeof manifest.version !== "string") {
    throw new TypeError("M5A pnpm CLI package identity is invalid");
  }
  if (manifest.version !== declaredVersion) {
    throw new TypeError(
      `M5A installed pnpm ${manifest.version} does not match repository packageManager pnpm@${declaredVersion}`,
    );
  }
  const userAgent = options.userAgent ?? process.env.npm_config_user_agent;
  const versionMatch =
    typeof userAgent === "string"
      ? /^pnpm\/([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)(?:\s|$)/u
        .exec(userAgent)
      : null;
  if (versionMatch?.[1] !== manifest.version) {
    throw new TypeError(
      "M5A pnpm user agent does not match the trusted installation",
    );
  }
  const packageRoot = dirname(manifestPath);
  const declared = manifest.bin?.pnpm;
  if (
    typeof declared !== "string" ||
    declared === "" ||
    isAbsolute(declared) ||
    declared.split(/[\\/]/u).includes("..")
  ) {
    throw new TypeError("M5A pnpm CLI declaration is invalid");
  }
  const trustedCliPath = resolve(packageRoot, declared);
  const child = relative(packageRoot, trustedCliPath);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("M5A pnpm CLI declaration is invalid");
  }
  if (
    trustedNpmExecPath !== trustedCliPath ||
    npmExecPath !== trustedCliPath
  ) {
    throw new TypeError("M5A pnpm CLI is outside the trusted installation");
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
      throw new TypeError("M5A pnpm CLI path is invalid");
    }
    if (metadata.isSymbolicLink()) {
      throw new TypeError("M5A pnpm CLI path cannot contain symbolic links");
    }
    if (
      (index < paths.length - 1 && !metadata.isDirectory()) ||
      (index === paths.length - 1 && !metadata.isFile())
    ) {
      throw new TypeError("M5A pnpm CLI path is invalid");
    }
  }
  const nearestOwner = nearestPackageIdentity(trustedCliPath);
  if (
    nearestOwner?.root !== packageRoot ||
    nearestOwner.name !== "pnpm" ||
    nearestOwner.version !== manifest.version
  ) {
    throw new TypeError("M5A pnpm CLI nearest package root is invalid");
  }
  const executable = options.execPath ?? process.execPath;
  if (exactExecutable(executable) === undefined) {
    throw new TypeError("M5A Node executable is invalid");
  }
  return { args: [npmExecPath, ...args], executable };
}

export function resolveNodeCliInvocation(
  packageName,
  binName,
  args,
  options = {},
) {
  let packageJsonPath;
  try {
    packageJsonPath = (options.resolvePackage ?? require.resolve)(
      `${packageName}/package.json`,
    );
  } catch {
    throw new TypeError("M5A Node CLI package is unavailable");
  }
  let manifest;
  try {
    manifest = JSON.parse(
      (options.readFileSync ?? readFileSync)(packageJsonPath, "utf8"),
    );
  } catch {
    throw new TypeError("M5A Node CLI manifest is invalid");
  }
  const declared =
    typeof manifest.bin === "string" && binName === packageName.split("/").at(-1)
      ? manifest.bin
      : manifest.bin?.[binName];
  if (typeof declared !== "string" || declared === "" || isAbsolute(declared)) {
    throw new TypeError("M5A Node CLI declaration is invalid");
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
    throw new TypeError("M5A Node CLI declaration is invalid");
  }
  let cliMetadata;
  try {
    cliMetadata = lstatSync(cliPath);
  } catch {
    throw new TypeError("M5A Node CLI declaration is invalid");
  }
  if (!cliMetadata.isFile() || cliMetadata.isSymbolicLink()) {
    throw new TypeError("M5A Node CLI declaration is invalid");
  }
  const executable = options.execPath ?? process.execPath;
  if (exactExecutable(executable) === undefined) {
    throw new TypeError("M5A Node executable is invalid");
  }
  return { args: [cliPath, ...args], executable };
}

export async function runWithM5ANetworkAudit(run, options = {}) {
  const session = options.session ?? `m5a-${process.pid}-${randomUUID()}`;
  const auditPath = options.auditPath ??
    join(tmpdir(), `onepix-m5a-network-${process.pid}-${randomUUID()}.jsonl`);
  if (options.auditRecords === undefined) {
    await (options.prepareAudit?.() ?? rm(auditPath, { force: true }));
  }
  const env = createM5ANetworkEnvironment({
    allowedExecutables: options.allowedExecutables,
    auditPath,
    authKey: options.authKey,
    baseEnv: options.env ?? process.env,
    session,
  });
  const authKey = env[M5A_NETWORK_AUTH_ENV];
  const parentAuditPath = env[M5A_NETWORK_PARENT_AUDIT_ENV];
  const parentSession = env[M5A_NETWORK_PARENT_SESSION_ENV];
  try {
    const value = await run(env);
    const records = options.auditRecords ??
      await (options.readAudit?.() ?? readM5ANetworkAudit(auditPath));
    const audit = assertM5ANetworkAudit(records, session, {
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
        handoff: env[M5A_NETWORK_HANDOFF_ENV],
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

function execute(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, options);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`M5A guarded process terminated by ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

export async function executeGuardedPnpm(args, dependencies = {}) {
  const invocation = dependencies.pnpmInvocation?.(args) ??
    resolvePnpmInvocation(args, dependencies);
  const { audit, value } = await runWithM5ANetworkAudit(
    (env) =>
      dependencies.execute?.(
        invocation.executable,
        invocation.args,
        { env, shell: false, stdio: "inherit" },
      ) ?? execute(
        invocation.executable,
        invocation.args,
        { env, shell: false, stdio: "inherit" },
      ),
    dependencies,
  );
  return { audit, exitCode: value };
}

const activeAuditPath = process.env[M5A_NETWORK_AUDIT_ENV];
const activeSession = process.env[M5A_NETWORK_SESSION_ENV];
if (
  typeof activeAuditPath === "string" &&
  activeAuditPath !== "" &&
  typeof activeSession === "string" &&
  sessionPattern.test(activeSession)
) {
  appendRecord(activeAuditPath, {
    kind: "ready",
    pid: process.pid,
    session: activeSession,
  });
  installM5ANetworkGuard(processAudit(activeAuditPath, activeSession));
}
