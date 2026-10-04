import { createHash } from "node:crypto";

import {
  MAX_AGENT_CHUNK_BYTES,
  MAX_AGENT_DOCUMENT_BYTES,
  ingestAgentDocument,
} from "@onepix/retrieval";
import { describe, expect, test } from "vitest";

const encoder = new TextEncoder();
const documentId = `doc_${"a".repeat(32)}`;

function input(displayName: string, content: string | Uint8Array) {
  return {
    bytes: typeof content === "string" ? encoder.encode(content) : content,
    display_name: displayName,
    document_id: documentId,
    scope: "project:launch" as const,
  };
}

describe("ingestAgentDocument", () => {
  test("normalizes and hashes bounded paragraph chunks without retaining a path", () => {
    const result = ingestAgentDocument(input(
      "launch-notes.md",
      "First paragraph.\r\n\r\nSecond paragraph.\r\n",
    ));

    expect(result).toMatchObject({
      display_label: "launch-notes.md",
      document_id: documentId,
      schema_version: 1,
      scope: "project:launch",
      source_sha256: createHash("sha256")
        .update("First paragraph.\n\nSecond paragraph.\n", "utf8")
        .digest("hex"),
    });
    expect(result.chunks.map((chunk) => chunk.content)).toEqual([
      "First paragraph.",
      "Second paragraph.",
    ]);
    expect(result.chunks.map((chunk) => chunk.chunk_id)).toEqual([
      `${documentId}.chunk-0001`,
      `${documentId}.chunk-0002`,
    ]);
    expect(result.chunks[0]?.content_sha256).toBe(
      createHash("sha256").update("First paragraph.", "utf8").digest("hex"),
    );
    expect(JSON.stringify(result)).not.toContain("path");
  });

  test("chunks SRT and VTT on cue boundaries with bounded timeline labels", () => {
    const srt = ingestAgentDocument(input(
      "captions.srt",
      "1\r\n00:00:01,000 --> 00:00:03,000\r\nOpening line.\r\n\r\n"
        + "2\r\n00:00:04,000 --> 00:00:06,000\r\nSecond line.\r\n",
    ));
    expect(srt.chunks).toHaveLength(2);
    expect(srt.chunks[0]).toMatchObject({
      content: "Opening line.",
      label: "captions.srt · 00:00:01,000 --> 00:00:03,000",
    });

    const vtt = ingestAgentDocument(input(
      "captions.vtt",
      "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nOpening line.\n",
    ));
    expect(vtt.chunks).toHaveLength(1);
    expect(vtt.chunks[0]?.label).toContain("00:00:01.000");
  });

  test("splits oversized paragraphs only at UTF-8-safe boundaries", () => {
    const result = ingestAgentDocument(input(
      "long.txt",
      `${"内容 ".repeat(MAX_AGENT_CHUNK_BYTES / 3)}tail`,
    ));

    expect(result.chunks.length).toBeGreaterThan(1);
    expect(result.chunks.every((chunk) =>
      encoder.encode(chunk.content).byteLength <= MAX_AGENT_CHUNK_BYTES
    )).toBe(true);
    expect(result.chunks.map((chunk) => chunk.content).join(" ")).toContain("tail");
  });

  test("rejects unsupported, binary, malformed, oversized, and empty inputs", () => {
    expect(() => ingestAgentDocument(input("notes.pdf", "text")))
      .toThrow("unsupported_document_type");
    expect(() => ingestAgentDocument(input("notes.txt", Uint8Array.of(65, 0, 66))))
      .toThrow("binary_document");
    expect(() => ingestAgentDocument(input("notes.txt", Uint8Array.of(0xc3, 0x28))))
      .toThrow("malformed_utf8");
    expect(() => ingestAgentDocument(input(
      "notes.txt",
      new Uint8Array(MAX_AGENT_DOCUMENT_BYTES + 1),
    ))).toThrow("document_too_large");
    expect(() => ingestAgentDocument(input("notes.txt", " \r\n\t")))
      .toThrow("empty_document");
  });
});
