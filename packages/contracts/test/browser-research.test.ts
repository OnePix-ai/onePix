import { describe, expect, it } from "vitest";

import {
  browserResearchBridgeRequestSchema,
  browserResearchBridgeResponseSchema,
} from "../src/index.js";

const pageId = `page_${"a".repeat(32)}`;
const requestId = `browser_${"b".repeat(32)}`;
const snapshot = {
  canonical_url: "https://example.com/article",
  content_digest: "c".repeat(64),
  links: [],
  page_id: pageId,
  retrieved_at: "2026-08-30T00:00:00.000Z",
  schema_version: 1,
  text: "Evidence",
  title: "Example",
};

describe("browser research bridge protocol", () => {
  it("accepts a closed correlated open request and response", () => {
    expect(browserResearchBridgeRequestSchema.parse({
      operation: {
        request: { schema_version: 1, url: "https://example.com/" },
        type: "open",
      },
      sequence: 1,
      request_id: requestId,
      schema_version: 1,
    })).toMatchObject({ operation: { type: "open" } });
    expect(browserResearchBridgeResponseSchema.parse({
      operation: "open",
      sequence: 1,
      request_id: requestId,
      result: snapshot,
      schema_version: 1,
      status: "completed",
    })).toMatchObject({ result: snapshot, status: "completed" });
  });

  it("rejects raw browser state and malformed correlation", () => {
    expect(() => browserResearchBridgeResponseSchema.parse({
      cookies: [{ name: "forbidden" }],
      operation: "read",
      raw_html: "<html></html>",
      sequence: 1,
      request_id: requestId,
      result: snapshot,
      schema_version: 1,
      status: "completed",
    })).toThrow();
    expect(() => browserResearchBridgeRequestSchema.parse({
      operation: { request: { schema_version: 1, url: "https://example.com/" }, type: "open" },
      sequence: 1,
      request_id: "browser_short",
      schema_version: 1,
    })).toThrow();
  });
});
