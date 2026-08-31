import { describe, expect, it } from "vitest";

import {
  browserFindResultSchema,
  browserOpenRequestSchema,
  browserPageSnapshotSchema,
} from "../src/index.js";

describe("browser research contracts", () => {
  it.each([
    "http://example.com",
    "https://user:pass@example.com",
    "file:///tmp/a",
    "https://example.com/page#fragment",
  ])("rejects unsafe URL %s", (url) => {
    expect(() => browserOpenRequestSchema.parse({ schema_version: 1, url })).toThrow();
  });

  it("accepts one bounded attributable snapshot", () => {
    const snapshot = browserPageSnapshotSchema.parse({
      canonical_url: "https://example.com/article",
      content_digest: "b".repeat(64),
      links: [{ href: "https://example.com/source", link_id: "link_1", text: "Source" }],
      page_id: "page_0123456789abcdef0123456789abcdef",
      retrieved_at: "2026-08-30T00:00:00.000Z",
      schema_version: 1,
      text: "Visible evidence.",
      title: "Example",
    });

    expect(snapshot.links).toHaveLength(1);
  });

  it("caps find matches at 64", () => {
    expect(() => browserFindResultSchema.parse({
      matches: Array.from({ length: 65 }, (_, index) => ({
        excerpt: `match ${index}`,
        match_id: `match_${index + 1}`,
      })),
      page_id: "page_0123456789abcdef0123456789abcdef",
      query: "match",
      schema_version: 1,
    })).toThrow();
  });
});
