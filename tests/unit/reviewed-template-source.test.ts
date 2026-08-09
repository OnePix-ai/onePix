import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeReviewedTemplateSource } from "../support/reviewed-template-source.js";

describe("reviewed template source decoder", () => {
  it("rejects gzip expansion beyond the reviewed source limit", () => {
    const compressed = gzipSync(Buffer.alloc(70 * 1024));
    expect(() => decodeReviewedTemplateSource({
      path: "templates/1080x1920/video_default.html",
      sha256: "0".repeat(64),
      source_gzip_base64: compressed.toString("base64"),
      source_size: 70 * 1024,
    })).toThrow(/size|large|length/iu);
  });
});
