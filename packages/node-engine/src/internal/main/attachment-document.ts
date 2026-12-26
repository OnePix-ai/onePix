import { createHash } from "node:crypto";
import { UtilityDocumentExtraction } from "../utility/document-runtime.js";
import type { NativeSourceReader } from "../native-fs-guard/source-client.js";

export const attachmentDocumentLimit = 20 * 1024 * 1024;
export const attachmentTextLimit = 262144;

export function isAttachmentDocument(extension: string) {
  return extension === ".pdf" || extension === ".docx";
}

/** Keep the original source pinned while reading its bounded text projection.
 * The task consumes the text digest, never a binary document labelled as UTF-8. */
export async function extractAttachmentText(runtimeRoot: string | undefined, extension: string,
  original: NativeSourceReader, signal: AbortSignal) {
  if (!runtimeRoot) throw Error("attachment_document_failed");
  if (original.size > attachmentDocumentLimit) throw Error("attachment_too_large");
  try {
    const bytes = new Uint8Array(original.size);
    for (let offset = 0; offset < bytes.length;) {
      signal.throwIfAborted();
      const { bytesRead } = await original.read(bytes, offset, Math.min(65536, bytes.length - offset), offset);
      if (!bytesRead) throw Error("document_truncated");
      offset += bytesRead;
    }
    const result = await new UtilityDocumentExtraction(runtimeRoot).extract({
      schema_version: 1, bytes,
      media_type: extension === ".pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      max_pages: 100, max_visual_pages: 0, max_text_bytes: attachmentTextLimit, timeout_ms: 30000,
    }, signal);
    const data = Buffer.from(result.text, "utf8");
    if (result.source_digest !== original.sha256 || !result.text.trim() || result.text.includes("\0") ||
        data.length > attachmentTextLimit || result.coverage === "partial-pages") throw Error("document_text_unavailable");
    return {
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
      async stat() { return { identity: original.identity, nlink: 1 as const, size: data.length, isFile: () => true as const }; },
      async read(buffer: Uint8Array, offset: number, length: number, position: number) {
        const slice = data.subarray(position, position + length);
        buffer.set(slice, offset);
        return { bytesRead: slice.length };
      },
    };
  } catch (error) {
    signal.throwIfAborted();
    throw Error(error instanceof Error && error.message === "document_text_limit" ? "attachment_too_large" : "attachment_document_failed");
  }
}
