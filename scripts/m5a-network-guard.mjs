import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { platform as hostPlatform, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const M5A_NETWORK_AUDIT_ENV = "ONEPIX_M5A_NETWORK_AUDIT_FILE";
export const M5A_NETWORK_SESSION_ENV = "ONEPIX_M5A_NETWORK_SESSION";
export const M5A_NETWORK_DENIAL_MESSAGE = "M5A external network denied";

const require = createRequire(import.meta.url);
const guardPath = fileURLToPath(import.meta.url);
const guardImport = `--import=${pathToFileURL(guardPath).href}`;
const sessionPattern = /^[A-Za-z0-9._-]{8,128}$/u;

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
        host,
        kind: "external",
        pid: process.pid,
        port,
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

function guardDns(audit, boundary, original) {
  return function guardedDns(hostname, ...args) {
    authorizeTestTarget(hostname, 53, audit, boundary);
    return Reflect.apply(original, this, [hostname, ...args]);
  };
}

function environmentWithGuard(env) {
  return {
    ...(env ?? process.env),
    NODE_OPTIONS: process.env.NODE_OPTIONS,
    [M5A_NETWORK_AUDIT_ENV]: process.env[M5A_NETWORK_AUDIT_ENV],
    [M5A_NETWORK_SESSION_ENV]: process.env[M5A_NETWORK_SESSION_ENV],
  };
}

function childOptions(options) {
  return {
    ...(options ?? {}),
    env: environmentWithGuard(options?.env),
    shell: false,
  };
}

function patchChildProcesses(childProcess, audit, originals) {
  childProcess.spawn = function guardedSpawn(command, args, options) {
    if (!Array.isArray(args)) {
      return originals.spawn(command, childOptions(args));
    }
    return originals.spawn(command, args, childOptions(options));
  };
  childProcess.spawnSync = function guardedSpawnSync(command, args, options) {
    if (!Array.isArray(args)) {
      return originals.spawnSync(command, childOptions(args));
    }
    return originals.spawnSync(command, args, childOptions(options));
  };
  childProcess.execFile = function guardedExecFile(file, args, options, callback) {
    if (!Array.isArray(args)) {
      return originals.execFile(file, childOptions(args), options);
    }
    if (typeof options === "function") {
      return originals.execFile(file, args, childOptions(undefined), options);
    }
    return originals.execFile(file, args, childOptions(options), callback);
  };
  childProcess.execFileSync = function guardedExecFileSync(file, args, options) {
    if (!Array.isArray(args)) {
      return originals.execFileSync(file, childOptions(args));
    }
    return originals.execFileSync(file, args, childOptions(options));
  };
  childProcess.fork = function guardedFork(modulePath, args, options) {
    if (!Array.isArray(args)) {
      return originals.fork(modulePath, [], childOptions(args));
    }
    return originals.fork(modulePath, args, childOptions(options));
  };
  childProcess.exec = function forbiddenExec() {
    audit.external("child_process.exec", "<shell>", 0);
    throw new TypeError(M5A_NETWORK_DENIAL_MESSAGE);
  };
  childProcess.execSync = function forbiddenExecSync() {
    audit.external("child_process.execSync", "<shell>", 0);
    throw new TypeError(M5A_NETWORK_DENIAL_MESSAGE);
  };
}

export function installM5ANetworkGuard(audit) {
  const childProcess = require("node:child_process");
  const dgram = require("node:dgram");
  const dns = require("node:dns");
  const http = require("node:http");
  const http2 = require("node:http2");
  const https = require("node:https");
  const net = require("node:net");
  const tls = require("node:tls");
  const originalFetch = globalThis.fetch;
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
  const dnsMethods = [
    "lookup",
    "lookupService",
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCaa",
    "resolveCname",
    "resolveMx",
    "resolveNaptr",
    "resolveNs",
    "resolvePtr",
    "resolveSoa",
    "resolveSrv",
    "resolveTxt",
    "reverse",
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

  for (const method of dnsMethods) {
    if (typeof dns[method] === "function") {
      dnsOriginals.set(`dns.${method}`, dns[method]);
      dns[method] = guardDns(audit, `dns.${method}`, dns[method]);
    }
    if (typeof dns.promises?.[method] === "function") {
      dnsOriginals.set(`dns.promises.${method}`, dns.promises[method]);
      dns.promises[method] = guardDns(
        audit,
        `dns.promises.${method}`,
        dns.promises[method],
      );
    }
    if (typeof dns.Resolver?.prototype?.[method] === "function") {
      dnsOriginals.set(
        `dns.Resolver.${method}`,
        dns.Resolver.prototype[method],
      );
      dns.Resolver.prototype[method] = guardDns(
        audit,
        `dns.Resolver.${method}`,
        dns.Resolver.prototype[method],
      );
    }
  }

  patchChildProcesses(childProcess, audit, {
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
      if (scope === "dns.promises") dns.promises[method] = original;
      if (scope === "dns.Resolver") dns.Resolver.prototype[method] = original;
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
  auditPath,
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
  return {
    ...baseEnv,
    NODE_OPTIONS: retained === "" ? guardImport : `${guardImport} ${retained}`,
    [M5A_NETWORK_AUDIT_ENV]: auditPath,
    [M5A_NETWORK_SESSION_ENV]: session,
  };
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

export function assertM5ANetworkAudit(records, session) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new TypeError("M5A network guard audit evidence is absent");
  }
  for (const record of records) {
    if (
      record === null ||
      typeof record !== "object" ||
      !Number.isSafeInteger(record.pid) ||
      record.session !== session ||
      !["ready", "bind", "loopback", "external"].includes(record.kind)
    ) {
      throw new TypeError("M5A network guard audit evidence is invalid");
    }
  }
  const readyProcesses = new Set(
    records.filter(({ kind }) => kind === "ready").map(({ pid }) => pid),
  ).size;
  if (readyProcesses === 0) {
    throw new TypeError("M5A network guard audit evidence is absent");
  }
  const externalConnections = records.filter(({ kind }) => kind === "external").length;
  if (externalConnections !== 0) {
    throw new TypeError(
      `M5A network guard recorded ${externalConnections} external connection attempt${
        externalConnections === 1 ? "" : "s"
      }`,
    );
  }
  return {
    externalConnections,
    loopbackConnections: records.filter(({ kind }) => kind === "loopback").length,
    readyProcesses,
  };
}

export function resolvePnpmInvocation(args, options = {}) {
  const platform = options.platform ?? hostPlatform();
  const npmExecPath = options.npmExecPath ?? process.env.npm_execpath;
  if (
    typeof npmExecPath === "string" &&
    /\.(?:c|m)?js$/iu.test(npmExecPath)
  ) {
    return { args: [npmExecPath, ...args], executable: options.execPath ?? process.execPath };
  }
  if (platform === "win32") {
    throw new TypeError(
      "M5A requires npm_execpath to resolve the native pnpm CLI on Windows",
    );
  }
  return { args: [...args], executable: "pnpm" };
}

export async function runWithM5ANetworkAudit(run, options = {}) {
  const session = options.session ?? `m5a-${process.pid}-${randomUUID()}`;
  const auditPath = options.auditPath ??
    join(tmpdir(), `onepix-m5a-network-${process.pid}-${randomUUID()}.jsonl`);
  if (options.auditRecords === undefined) {
    await (options.prepareAudit?.() ?? rm(auditPath, { force: true }));
  }
  const env = createM5ANetworkEnvironment({
    auditPath,
    baseEnv: options.env ?? process.env,
    session,
  });
  try {
    const value = await run(env);
    const records = options.auditRecords ??
      await (options.readAudit?.() ?? readM5ANetworkAudit(auditPath));
    return { audit: assertM5ANetworkAudit(records, session), value };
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
