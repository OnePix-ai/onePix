import { expect, it } from "vitest";
import { signVolcengineRequest } from "../src/node/volcengine-signature.js";

it("matches the official raw-SK HMAC derivation and canonical POST signature vector", () => {
  const envelope = new TextEncoder().encode(JSON.stringify({ schema_version: 1, kind: "volcengine-access-secret", access_key: "AKLTYWViMTVmZGYzM2E0NDI5Mzk2MDZjNjFmMjc2MjRjMzg", secret_key: "WkRZeE1EQmxPVGhsWWpWak5HVmtNbUUxTXpZeU9UVXlOMlE1TmpZeVlqTQ==" }));
  const result = signVolcengineRequest(envelope, { now: Date.parse("2025-03-29T18:09:37Z"), host: "billing.volcengineapi.com", method: "POST", path: "/", query: { Action: "ListBill", Version: "2022-01-01" }, body: new TextEncoder().encode('{"Limit":10,"BillPeriod":"2023-08"}'), region: "cn-beijing", service: "billing" });
  expect(result.headers["x-date"]).toBe("20250329T180937Z");
  expect(result.authorization).toBe("HMAC-SHA256 Credential=AKLTYWViMTVmZGYzM2E0NDI5Mzk2MDZjNjFmMjc2MjRjMzg/20250329/cn-beijing/billing/request, SignedHeaders=host;x-date, Signature=5e8480ceea12d0000a23c054151c50dd02c1a7dec835004057d19f13d53a7658");
  expect(envelope.every(value => value === 0)).toBe(true);
});
