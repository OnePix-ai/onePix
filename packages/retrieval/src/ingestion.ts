import { createHash } from "node:crypto";

import type { MemoryScopeV1 } from "@onepix/memory";

import {
  snapshotDocumentIdInput,
  snapshotDocumentScopeInput,
  type Sha256,
} from "./document-store.js";

export const MAX_AGENT_DOCUMENT_BYTES = 262_144;
export const MAX_AGENT_CHUNK_BYTES = 16_384;
export const MAX_AGENT_DOCUMENT_CHUNKS = 128;
export const MAX_AGENT_DOCUMENT_LABEL_BYTES = 192;

const supportedExtensions = new Set([".md", ".srt", ".txt", ".vtt"]);
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();
const subtitleTimeline = /^(\d{2}:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2}[,.]\d{3})(?:\s+.*)?$/u;

export class AgentDocumentIngestionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "AgentDocumentIngestionError";
  }
}

export interface AgentDocumentImportInput {
  readonly bytes: Uint8Array;
  readonly display_name: string;
  readonly document_id: string;
  readonly scope: MemoryScopeV1;
}

export interface IngestedAgentDocumentChunkV1 {
  readonly chunk_id: string;
  readonly content: string;
  readonly content_sha256: Sha256;
  readonly label: string;
  readonly schema_version: 1;
}

export interface IngestedAgentDocumentV1 {
  readonly chunks: readonly IngestedAgentDocumentChunkV1[];
  readonly display_label: string;
  readonly document_id: string;
  readonly schema_version: 1;
  readonly scope: MemoryScopeV1;
  readonly source_sha256: Sha256;
}

interface ParsedInput {
  readonly bytes: Uint8Array;
  readonly displayName: string;
  readonly documentId: string;
  readonly extension: string;
  readonly scope: MemoryScopeV1;
}

interface RawChunk {
  readonly content: string;
  readonly label: string;
}

export function ingestAgentDocument(input: AgentDocumentImportInput): IngestedAgentDocumentV1 {
  const parsed = parseInput(input);
  const text = decodeDocument(parsed.bytes);
  const rawChunks = parsed.extension === ".srt" || parsed.extension === ".vtt"
    ? subtitleChunks(text, parsed.displayName, parsed.extension)
    : paragraphChunks(text, parsed.displayName);
  if (rawChunks.length === 0) throw new AgentDocumentIngestionError("empty_document");
  if (rawChunks.length > MAX_AGENT_DOCUMENT_CHUNKS) {
    throw new AgentDocumentIngestionError("document_too_many_chunks");
  }
  const chunks = Object.freeze(rawChunks.map((chunk, index) => Object.freeze({
    chunk_id: `${parsed.documentId}.chunk-${String(index + 1).padStart(4, "0")}`,
    content: chunk.content,
    content_sha256: sha256(chunk.content),
    label: boundedLabel(chunk.label),
    schema_version: 1 as const,
  })));
  return Object.freeze({
    chunks,
    display_label: parsed.displayName,
    document_id: parsed.documentId,
    schema_version: 1,
    scope: parsed.scope,
    source_sha256: sha256(text),
  });
}

function parseInput(value: unknown): ParsedInput {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentDocumentIngestionError("invalid_import_input");
  }
  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors).sort();
  if (
    prototype !== Object.prototype ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    keys.join("\u0000") !== "bytes\u0000display_name\u0000document_id\u0000scope" ||
    keys.some((key) => {
      const descriptor = descriptors[key]!;
      return !("value" in descriptor) || !descriptor.enumerable;
    })
  ) {
    throw new AgentDocumentIngestionError("invalid_import_input");
  }
  const raw = value as Record<string, unknown>;
  if (!(raw.bytes instanceof Uint8Array)) {
    throw new AgentDocumentIngestionError("invalid_import_input");
  }
  if (raw.bytes.byteLength > MAX_AGENT_DOCUMENT_BYTES) {
    throw new AgentDocumentIngestionError("document_too_large");
  }
  if (typeof raw.display_name !== "string") {
    throw new AgentDocumentIngestionError("invalid_display_name");
  }
  const displayName = raw.display_name;
  if (
    displayName.length === 0 ||
    displayName.includes("\u0000") ||
    displayName.includes("/") ||
    displayName.includes("\\") ||
    displayName === "." ||
    displayName === ".." ||
    utf8Encoder.encode(displayName).byteLength > MAX_AGENT_DOCUMENT_LABEL_BYTES ||
    utf8Decoder.decode(utf8Encoder.encode(displayName)) !== displayName
  ) {
    throw new AgentDocumentIngestionError("invalid_display_name");
  }
  const dot = displayName.lastIndexOf(".");
  const extension = dot < 0 ? "" : displayName.slice(dot).toLowerCase();
  if (!supportedExtensions.has(extension)) {
    throw new AgentDocumentIngestionError("unsupported_document_type");
  }
  let documentId: string;
  let scope: MemoryScopeV1;
  try {
    documentId = snapshotDocumentIdInput(raw.document_id);
    scope = snapshotDocumentScopeInput(raw.scope);
  } catch {
    throw new AgentDocumentIngestionError("invalid_import_input");
  }
  if (utf8Encoder.encode(documentId).byteLength > 96) {
    throw new AgentDocumentIngestionError("invalid_import_input");
  }
  return {
    bytes: new Uint8Array(raw.bytes),
    displayName,
    documentId,
    extension,
    scope,
  };
}

function decodeDocument(bytes: Uint8Array): string {
  let decoded: string;
  try {
    decoded = utf8Decoder.decode(bytes);
  } catch {
    throw new AgentDocumentIngestionError("malformed_utf8");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(decoded)) {
    throw new AgentDocumentIngestionError("binary_document");
  }
  const normalized = decoded.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (normalized.trim().length === 0) {
    throw new AgentDocumentIngestionError("empty_document");
  }
  return normalized;
}

function paragraphChunks(text: string, displayName: string): readonly RawChunk[] {
  const paragraphs = text.split(/\n[ \t]*\n+/u).map((part) => part.trim()).filter(Boolean);
  const chunks: RawChunk[] = [];
  for (const paragraph of paragraphs) {
    const parts = splitUtf8Bounded(paragraph);
    for (const [index, content] of parts.entries()) {
      chunks.push({
        content,
        label: parts.length === 1 ? displayName : `${displayName} · part ${index + 1}`,
      });
    }
  }
  return chunks;
}

function subtitleChunks(
  text: string,
  displayName: string,
  extension: ".srt" | ".vtt",
): readonly RawChunk[] {
  const blocks = text.split(/\n[ \t]*\n+/u).map((part) => part.trim()).filter(Boolean);
  if (extension === ".vtt" && blocks[0]?.startsWith("WEBVTT")) blocks.shift();
  const chunks: RawChunk[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    if (extension === ".srt" && /^\d+$/u.test(lines[0] ?? "")) lines.shift();
    if (lines.length > 1 && !subtitleTimeline.test(lines[0] ?? "")) lines.shift();
    const timeline = subtitleTimeline.exec(lines.shift() ?? "");
    const content = lines.join("\n").trim();
    if (timeline === null || content.length === 0) {
      throw new AgentDocumentIngestionError("invalid_subtitle_document");
    }
    const label = `${displayName} · ${timeline[1]} --> ${timeline[2]}`;
    const parts = splitUtf8Bounded(content);
    for (const [index, part] of parts.entries()) {
      chunks.push({
        content: part,
        label: parts.length === 1 ? label : `${label} · part ${index + 1}`,
      });
    }
  }
  return chunks;
}

function splitUtf8Bounded(value: string): readonly string[] {
  const chunks: string[] = [];
  let remaining = value.trim();
  while (utf8Encoder.encode(remaining).byteLength > MAX_AGENT_CHUNK_BYTES) {
    let bytes = 0;
    let end = 0;
    let preferredEnd = 0;
    for (const character of remaining) {
      const nextBytes = utf8Encoder.encode(character).byteLength;
      if (bytes + nextBytes > MAX_AGENT_CHUNK_BYTES) break;
      bytes += nextBytes;
      end += character.length;
      if (/\s/u.test(character) && bytes >= MAX_AGENT_CHUNK_BYTES / 2) {
        preferredEnd = end;
      }
    }
    const splitAt = preferredEnd > 0 ? preferredEnd : end;
    if (splitAt === 0) throw new AgentDocumentIngestionError("document_chunk_failed");
    const chunk = remaining.slice(0, splitAt).trim();
    if (chunk.length > 0) chunks.push(chunk);
    remaining = remaining.slice(splitAt).trim();
    if (chunks.length >= MAX_AGENT_DOCUMENT_CHUNKS) {
      throw new AgentDocumentIngestionError("document_too_many_chunks");
    }
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

function boundedLabel(value: string): string {
  if (utf8Encoder.encode(value).byteLength > MAX_AGENT_DOCUMENT_LABEL_BYTES) {
    throw new AgentDocumentIngestionError("document_label_too_large");
  }
  return value;
}

function sha256(value: string): Sha256 {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
