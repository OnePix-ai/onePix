import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import {
  M4_REFERENCE_SCENARIOS,
  createM4ExternalIoAudit,
  installM4NetworkDenial,
  runM4Fixture,
} from "../support/m4-fixtures.js";

const require = createRequire(import.meta.url);
const dns = require("node:dns") as typeof import("node:dns");
const http = require("node:http") as typeof import("node:http");
const https = require("node:https") as typeof import("node:https");
const net = require("node:net") as typeof import("node:net");

describe("M4 external I/O denial", () => {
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
