import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

export const M4_NETWORK_AUDIT_ENV = "ONEPIX_M4_NETWORK_AUDIT_FILE";
export const M4_NETWORK_DENIAL_MESSAGE = "External I/O forbidden by M4 gate";

const require = createRequire(import.meta.url);

export function isM4LoopbackTarget(value) {
  return value === "localhost" ||
    value === "127.0.0.1" ||
    value === "::1" ||
    value === "[::1]";
}

function normalizedRequestHost(value) {
  if (typeof value !== "string") return undefined;
  if (isM4LoopbackTarget(value)) return value;
  try {
    return new URL(`http://${value}`).hostname;
  } catch {
    return value;
  }
}

export function isM4LoopbackHttpRequest(input, requestOptions) {
  let host;
  if (input instanceof URL) {
    host = input.hostname;
  } else if (typeof input === "string") {
    try {
      host = new URL(input).hostname;
    } catch {
      host = undefined;
    }
  } else if (input !== null && typeof input === "object") {
    host = input.hostname ?? input.host;
  }
  if (
    requestOptions !== null &&
    typeof requestOptions === "object" &&
    !(requestOptions instanceof URL)
  ) {
    host = requestOptions.hostname ?? requestOptions.host ?? host;
  }
  return isM4LoopbackTarget(normalizedRequestHost(host));
}

function localNetConnection(args) {
  const target = args[0];
  if (typeof target === "string") return true;
  if (typeof target === "number") {
    return isM4LoopbackTarget(
      typeof args[1] === "string" ? args[1] : "localhost",
    );
  }
  if (target !== null && typeof target === "object") {
    if (typeof target.path === "string") return true;
    return isM4LoopbackTarget(target.host ?? "localhost");
  }
  return false;
}

function processAudit(path) {
  return {
    deny(boundary) {
      appendFileSync(
        path,
        `${JSON.stringify({ boundary, kind: "attempt", pid: process.pid })}\n`,
        "utf8",
      );
      throw new TypeError(M4_NETWORK_DENIAL_MESSAGE);
    },
  };
}

export function createM4MemoryAudit() {
  const attempts = [];
  const audit = {
    attempts,
    get count() {
      return attempts.length;
    },
    deny(boundary) {
      attempts.push(boundary);
      throw new TypeError(M4_NETWORK_DENIAL_MESSAGE);
    },
    providerTransport: undefined,
  };
  audit.providerTransport = createM4ProviderTransport(audit);
  return audit;
}

export function createM4ProviderTransport(audit = activeProcessAudit) {
  return {
    async request() {
      if (audit === undefined) {
        throw new TypeError("M4 provider transport requires an active audit");
      }
      return audit.deny("provider.transport");
    },
  };
}

export function installM4NetworkDenial(audit, options = {}) {
  const dns = require("node:dns");
  const http = require("node:http");
  const https = require("node:https");
  const net = require("node:net");
  const originalFetch = globalThis.fetch;
  const originals = {
    dnsLookup: dns.lookup,
    dnsResolve: dns.resolve,
    dnsResolve4: dns.resolve4,
    dnsResolve6: dns.resolve6,
    dnsPromisesLookup: dns.promises.lookup,
    dnsPromisesResolve: dns.promises.resolve,
    httpGet: http.get,
    httpRequest: http.request,
    httpsGet: https.get,
    httpsRequest: https.request,
    netConnect: net.connect,
    netCreateConnection: net.createConnection,
  };
  const denied = (boundary) => function forbidden() {
    return audit.deny(boundary);
  };
  const deniedAsync = (boundary) => async function forbiddenAsync() {
    return audit.deny(boundary);
  };
  const deniedExternalNet = (boundary, original) =>
    function guardedConnection(...args) {
      if (localNetConnection(args)) {
        return Reflect.apply(original, this, args);
      }
      return audit.deny(boundary);
    };
  const deniedExternalHttp = (boundary, original) =>
    function guardedRequest(...args) {
      if (isM4LoopbackHttpRequest(args[0], args[1])) {
        return Reflect.apply(original, this, args);
      }
      return audit.deny(boundary);
    };
  const deniedLookup = deniedAsync("dns.promises.lookup");

  globalThis.fetch = denied("fetch");
  http.request = deniedExternalHttp("http.request", originals.httpRequest);
  http.get = deniedExternalHttp("http.get", originals.httpGet);
  https.request = deniedExternalHttp("https.request", originals.httpsRequest);
  https.get = deniedExternalHttp("https.get", originals.httpsGet);
  net.connect = deniedExternalNet("net.connect", originals.netConnect);
  net.createConnection = deniedExternalNet(
    "net.createConnection",
    originals.netCreateConnection,
  );
  dns.lookup = denied("dns.lookup");
  dns.resolve = denied("dns.resolve");
  dns.resolve4 = denied("dns.resolve4");
  dns.resolve6 = denied("dns.resolve6");
  dns.promises.lookup = async (hostname, lookupOptions) => {
    if (options.allowLocalhostDns === true && hostname === "localhost") {
      return lookupOptions !== null &&
          typeof lookupOptions === "object" &&
          lookupOptions.all === true
        ? [{ address: "127.0.0.1", family: 4 }]
        : { address: "127.0.0.1", family: 4 };
    }
    return deniedLookup();
  };
  dns.promises.resolve = deniedAsync("dns.promises.resolve");

  return () => {
    globalThis.fetch = originalFetch;
    http.request = originals.httpRequest;
    http.get = originals.httpGet;
    https.request = originals.httpsRequest;
    https.get = originals.httpsGet;
    net.connect = originals.netConnect;
    net.createConnection = originals.netCreateConnection;
    dns.lookup = originals.dnsLookup;
    dns.resolve = originals.dnsResolve;
    dns.resolve4 = originals.dnsResolve4;
    dns.resolve6 = originals.dnsResolve6;
    dns.promises.lookup = originals.dnsPromisesLookup;
    dns.promises.resolve = originals.dnsPromisesResolve;
  };
}

const auditPath = process.env[M4_NETWORK_AUDIT_ENV];
const activeProcessAudit = typeof auditPath === "string" && auditPath !== ""
  ? processAudit(auditPath)
  : undefined;

if (activeProcessAudit !== undefined) {
  appendFileSync(
    auditPath,
    `${JSON.stringify({ kind: "ready", pid: process.pid })}\n`,
    "utf8",
  );
  installM4NetworkDenial(activeProcessAudit, { allowLocalhostDns: true });
}
