import { createRequire } from "node:module";

import { createStandardPipelineProviderTransport } from "../../scripts/quality/standard-pipeline/network-denial.mjs";

const require = createRequire(import.meta.url);
const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");

const calls = [
  () => globalThis.fetch("https://example.invalid"),
  () => http.request("http://example.invalid"),
  () => http.get("http://example.invalid"),
  () => https.request("https://example.invalid"),
  () => https.get("https://example.invalid"),
  () => net.connect(443, "example.invalid"),
  () => net.createConnection(443, "example.invalid"),
  () => dns.lookup("example.invalid", () => undefined),
  () => dns.resolve("example.invalid", () => undefined),
  () => dns.resolve4("example.invalid", () => undefined),
  () => dns.resolve6("example.invalid", () => undefined),
  () => dns.promises.lookup("example.invalid"),
  () => dns.promises.resolve("example.invalid"),
  () => createStandardPipelineProviderTransport().request({}),
];

for (const call of calls) {
  try {
    await call();
  } catch (error) {
    if (!(error instanceof TypeError) || error.message !== "External I/O forbidden by Standard pipeline gate") {
      throw error;
    }
  }
}
