import { expect, test } from "vitest";
import * as retrieval from "@onepix/retrieval";
import type { EmbeddingPort, RetrievalDocumentV1 } from "@onepix/retrieval";
async function fixture() {
 const store = new retrieval.InMemoryDocumentStore();
 for (const [id, content, scope] of [["doc-a", "automobile", "user:global"], ["doc-b", "car care", "user:global"], ["doc-z", "mountains", "project:private"]] as const) await store.put({ schema_version: 1, id, content, content_sha256: await retrieval.sha256Utf8(content), scope });
 return store;
}
const query = { limit: 8, query: "car", scopes: ["user:global"] as const };
test("fuses injected semantic-only matches with keyword results in a repeatable order", async () => {
 expect(retrieval.HybridRetriever).toBeTypeOf("function");
 const store = await fixture();
 const vectors: Record<string, number[]> = { car: [1, 0], automobile: [1, 0], "car care": [0.8, 0.6] };
 const embedding: EmbeddingPort = { embed: async texts => texts.map(text => { const vector = vectors[text]; if (!vector) throw Error("Unadmitted text reached embedding"); return vector; }) };
 const hybrid = new retrieval.HybridRetriever({ documents: store, embedding });
 const result = await hybrid.retrieveWithReport(query);
 expect(result.mode).toBe("hybrid");
 expect(result.results.map(item => item.chunk_id)).toEqual(["doc-b", "doc-a"]);
 expect(await hybrid.retrieve(query)).toEqual(result.results);
});
test.each(["missing", "failure", "dimensions", "nonfinite"] as const)("returns marked keyword fallback for %s embedding", async mode => {
 expect(retrieval.HybridRetriever).toBeTypeOf("function");
 const store = await fixture();
 const embedding: EmbeddingPort | undefined = mode === "missing" ? undefined : { embed: async texts => {
  if (mode === "failure") throw Error("backend unavailable");
  return texts.map((_, index) => mode === "dimensions" && index === 1 ? [1, 0, 0] : [1, mode === "nonfinite" ? Number.NaN : 0]);
 } };
 const hybrid = new retrieval.HybridRetriever({ documents: store, ...(embedding ? { embedding } : {}) });
 const result = await hybrid.retrieveWithReport(query);
 expect(result).toMatchObject({ mode: "keyword_only", fallback_reason: mode === "missing" ? "embedding_unconfigured" : mode === "failure" ? "embedding_failed" : "invalid_embedding" });
 expect(result.results).toEqual(await new retrieval.DeterministicTokenRetriever(store).retrieve(query));
});
test("never embeds unselected or unauthorized source chunks and rejects changed admitted proof", async () => {
 expect(retrieval.HybridRetriever).toBeTypeOf("function");
 const store = await fixture();
 const source = (await store.get("doc-a"))!;
 const embedding: EmbeddingPort = { embed: async texts => { expect(texts).not.toContain("car care"); expect(texts).not.toContain("mountains"); return texts.map(() => [1, 0]); } };
 const hybrid = new retrieval.HybridRetriever({ documents: store, embedding });
 const selected = await hybrid.retrieveWithReport({ ...query, chunk_ids: ["doc-a"] });
 expect(selected.results.map(item => item.chunk_id)).toEqual(["doc-a"]);
 await expect(hybrid.retrieve({ ...query, chunk_ids: ["doc-z"] })).rejects.toMatchObject({ code: "INPUT_INVALID" });
 const admitted: RetrievalDocumentV1 = { ...source, id: "source-a.chunk-0001", document_id: "source-a", source_sha256: "a".repeat(64), display_label: "Original" };
 await store.put(admitted);
 await expect(hybrid.retrieve({ ...query, admitted_chunks: [{ chunk_id: "source-a.chunk-0001", document_id: "source-a", source_sha256: "a".repeat(64), content_digest: "b".repeat(64), byte_length: 10, scope: "user:global", display_label: "Original" }] })).rejects.toMatchObject({ code: "INPUT_INVALID" });
});
