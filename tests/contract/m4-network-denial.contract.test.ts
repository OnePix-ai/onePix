import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { isM4LoopbackHttpRequest, isM4LoopbackTarget } from "../../scripts/m4-network-denial.mjs";
import {
  M4_REFERENCE_SCENARIOS,
  createM4ExternalIoAudit,
  installM4NetworkDenial,
  runM4Fixture,
} from "../support/m4-fixtures.js";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const dns = require("node:dns") as typeof import("node:dns");
const http = require("node:http") as typeof import("node:http");
const https = require("node:https") as typeof import("node:https");
const net = require("node:net") as typeof import("node:net");

describe("M4 external I/O denial", () => {
  it("allows only explicit loopback targets needed by the Electron test control plane", () => {
    expect(isM4LoopbackTarget("localhost")).toBe(true);
    expect(isM4LoopbackTarget("127.0.0.1")).toBe(true);
    expect(isM4LoopbackTarget("::1")).toBe(true);
    expect(isM4LoopbackTarget("[::1]")).toBe(true);
    expect(isM4LoopbackTarget("example.invalid")).toBe(false);
    expect(isM4LoopbackTarget("127.0.0.2")).toBe(false);
    expect(isM4LoopbackHttpRequest(
      new URL("http://127.0.0.1:57149/devtools"),
    )).toBe(true);
    expect(isM4LoopbackHttpRequest({
      hostname: "::1",
      port: 57149,
    })).toBe(true);
    expect(isM4LoopbackHttpRequest(
      new URL("https://example.invalid"),
    )).toBe(false);
  });

  it("patches every promised boundary in a real preloaded child process", async () => {
    const auditPath = join(tmpdir(), `onepix-m4-probe-${process.pid}.jsonl`);
    const preload = fileURLToPath(new URL(
      "../../scripts/m4-network-denial.mjs",
      import.meta.url,
    ));
    const probe = fileURLToPath(new URL(
      "../support/m4-network-probe.mjs",
      import.meta.url,
    ));
    await rm(auditPath, { force: true });
    try {
      await execFileAsync(process.execPath, [probe], {
        env: {
          ...process.env,
          NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
          ONEPIX_M4_NETWORK_AUDIT_FILE: auditPath,
        },
      });
      const records = (await readFile(auditPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { boundary?: string; kind: string });
      expect(records.filter(({ kind }) => kind === "ready")).toHaveLength(1);
      expect(records.filter(({ kind }) => kind === "attempt").map(
        ({ boundary }) => boundary,
      )).toEqual([
        "fetch",
        "http.request",
        "http.get",
        "https.request",
        "https.get",
        "net.connect",
        "net.createConnection",
        "dns.lookup",
        "dns.resolve",
        "dns.resolve4",
        "dns.resolve6",
        "dns.promises.lookup",
        "dns.promises.resolve",
        "provider.transport",
      ]);
    } finally {
      await rm(auditPath, { force: true });
    }
  });

  it(
    "runs every M4 semantic fixture with a zero external-I/O audit count",
    async () => {
      const audit = createM4ExternalIoAudit();
      const restore = installM4NetworkDenial(audit);
      try {
        for (const scenarioId of M4_REFERENCE_SCENARIOS) {
          await runM4Fixture(scenarioId, {
            externalIoAudit: audit,
            seed: 1,
          });
        }
        expect(audit.attempts).toEqual([]);
        expect(audit.count).toBe(0);
      } finally {
        restore();
      }
    },
    30_000,
  );

  it("patches fetch, HTTP, HTTPS, net, DNS, and provider transports with the exact denial", async () => {
    const audit = createM4ExternalIoAudit();
    const restore = installM4NetworkDenial(audit);
    const message = "External I/O forbidden by M4 gate";
    try {
      expect(() => globalThis.fetch("https://example.invalid")).toThrow(message);
      expect(() => http.request("http://example.invalid")).toThrow(message);
      expect(() => http.get("http://example.invalid")).toThrow(message);
      expect(() => https.request("https://example.invalid")).toThrow(message);
      expect(() => https.get("https://example.invalid")).toThrow(message);
      expect(() => net.connect(443, "example.invalid")).toThrow(message);
      expect(() => net.createConnection(443, "example.invalid")).toThrow(message);
      expect(() => dns.lookup("example.invalid", () => undefined)).toThrow(message);
      expect(() => dns.resolve("example.invalid", () => undefined)).toThrow(message);
      expect(() => dns.resolve4("example.invalid", () => undefined)).toThrow(message);
      expect(() => dns.resolve6("example.invalid", () => undefined)).toThrow(message);
      await expect(dns.promises.lookup("example.invalid")).rejects.toThrow(message);
      await expect(dns.promises.resolve("example.invalid")).rejects.toThrow(message);
      await expect(audit.providerTransport.request({})).rejects.toThrow(message);
      expect(audit.count).toBe(14);
    } finally {
      restore();
    }
  });
});
