import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

export const M4_NETWORK_AUDIT_ENV = "ONEPIX_M4_NETWORK_AUDIT_FILE";
export const M4_NETWORK_DENIAL_MESSAGE = "External I/O forbidden by M4 gate";

const require = createRequire(import.meta.url);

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
  const deniedLookup = deniedAsync("dns.promises.lookup");

  globalThis.fetch = denied("fetch");
  http.request = denied("http.request");
  http.get = denied("http.get");
  https.request = denied("https.request");
  https.get = denied("https.get");
  net.connect = denied("net.connect");
  net.createConnection = denied("net.createConnection");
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
