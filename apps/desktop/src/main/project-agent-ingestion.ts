import { randomUUID } from "node:crypto";

import {
  agentDocumentViewSchema,
  type AgentDocumentViewV1,
} from "@onepix/contracts";
import {
  FileDocumentStore,
  type DocumentCreationReceipt,
} from "@onepix/persistence";
import { ingestAgentDocument } from "@onepix/retrieval";

export async function ingestProjectAgentDocument(
  documents: FileDocumentStore,
  input: {
    readonly bytes: Uint8Array;
    readonly display_name: string;
    readonly scope: `project:${string}` | "user:global";
  },
  beforeChunk?: (index: number) => Promise<void>,
  nextDocumentId: () => string = () => `doc_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
): Promise<{
  readonly ownership: DocumentCreationReceipt;
  readonly view: AgentDocumentViewV1;
}> {
  const document = ingestAgentDocument({
    ...input,
    document_id: nextDocumentId(),
  });
  const stored: Array<Parameters<FileDocumentStore["createReceipt"]>[1][number]> = [];
  try {
    for (const chunk of document.chunks) {
      if (await documents.get(chunk.chunk_id) !== undefined) {
        throw new Error("Agent document unavailable");
      }
    }
    for (const [index, chunk] of document.chunks.entries()) {
      await beforeChunk?.(index);
      const outcome = await documents.putOwned({
        content: chunk.content,
        content_sha256: chunk.content_sha256,
        display_label: chunk.label,
        document_id: document.document_id,
        id: chunk.chunk_id,
        schema_version: 1,
        scope: document.scope,
        source_sha256: document.source_sha256,
      });
      if (outcome.ownership !== undefined) stored.push(outcome.ownership);
      if (outcome.status === "failed") throw outcome.error;
    }
    const separator = document.scope.indexOf(":");
    const kind = document.scope.slice(0, separator);
    const id = document.scope.slice(separator + 1);
    if ((kind !== "project" && kind !== "user") || id.length === 0) {
      throw new Error("Agent document unavailable");
    }
    const view = agentDocumentViewSchema.parse({
      display_label: document.display_label,
      document_id: document.document_id,
      scope: { id, kind },
      source_sha256: document.source_sha256,
    });
    return Object.freeze({
      ownership: documents.createReceipt(document.document_id, stored),
      view,
    });
  } catch {
    await documents.deleteIfOwned(
      documents.createReceipt(document.document_id, stored),
    ).catch(() => undefined);
    throw new Error("Agent document unavailable");
  }
}
