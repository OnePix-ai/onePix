import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
  citationForResult,
  sha256Utf8,
  verifyCitation,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";
import { beforeEach, describe, expect, test } from "vitest";

const projectScope = "project:launch" as const;
const userScope = "user:owner" as const;

async function importedDocument(input: {
  readonly chunkId: string;
  readonly content: string;
  readonly documentId: string;
  readonly label: string;
  readonly scope: typeof projectScope | typeof userScope;
}): Promise<RetrievalDocumentV1> {
  return {
    content: input.content,
    content_sha256: await sha256Utf8(input.content),
    display_label: input.label,
    document_id: input.documentId,
    id: input.chunkId,
    schema_version: 1,
    scope: input.scope,
    source_sha256: "a".repeat(64),
  };
}

describe("deterministic Agent retrieval", () => {
  let store: InMemoryDocumentStore;

  beforeEach(() => {
    store = new InMemoryDocumentStore();
  });

  test("ties by scope priority, document ID, then chunk ID", async () => {
    for (const document of [
      await importedDocument({
        chunkId: "doc-a.chunk-0002",
        content: "alpha beta",
        documentId: "doc-a",
        label: "A second",
        scope: projectScope,
      }),
      await importedDocument({
        chunkId: "doc-a.chunk-0001",
        content: "alpha beta",
        documentId: "doc-a",
        label: "A first",
        scope: projectScope,
      }),
      await importedDocument({
        chunkId: "doc-0.chunk-0001",
        content: "alpha beta",
        documentId: "doc-0",
        label: "User first",
        scope: userScope,
      }),
    ]) await store.put(document);
    const retriever = new DeterministicTokenRetriever(store);
    const query = {
      limit: 10,
      query: "alpha beta",
      scopes: [projectScope, userScope],
    } as const;

    const first = await retriever.retrieve(query);
    expect(first.map((item) => item.chunk_id)).toEqual([
      "doc-a.chunk-0001",
      "doc-a.chunk-0002",
      "doc-0.chunk-0001",
    ]);
    expect(first[0]).toMatchObject({
      display_label: "A first",
      document_id: "doc-a",
      score: 2,
    });
    expect(first).toEqual(await retriever.retrieve(query));
    expect(Object.isFrozen(first)).toBe(true);
    expect(first.every(Object.isFrozen)).toBe(true);
  });

  test("uses query coverage plus normalized matching term frequency", async () => {
    for (const [chunkId, content] of [
      ["doc-full.chunk-0001", "alpha alpha beta"],
      ["doc-long.chunk-0001", "alpha beta gamma gamma"],
      ["doc-part.chunk-0001", "alpha gamma"],
    ] as const) {
      const documentId = chunkId.split(".chunk-")[0]!;
      await store.put(await importedDocument({
        chunkId,
        content,
        documentId,
        label: documentId,
        scope: projectScope,
      }));
    }

    const results = await new DeterministicTokenRetriever(store).retrieve({
      limit: 10,
      query: "alpha beta",
      scopes: [projectScope],
    });

    expect(results.map(({ chunk_id, score }) => [chunk_id, score])).toEqual([
      ["doc-full.chunk-0001", 2],
      ["doc-long.chunk-0001", 1.5],
      ["doc-part.chunk-0001", 1],
    ]);
  });

  test("creates and verifies citation-complete immutable results", async () => {
    await store.put(await importedDocument({
      chunkId: "doc-a.chunk-0001",
      content: "alpha beta",
      documentId: "doc-a",
      label: "Launch notes",
      scope: projectScope,
    }));
    const results = await new DeterministicTokenRetriever(store).retrieve({
      limit: 10,
      query: "alpha",
      scopes: [projectScope],
    });
    const citation = citationForResult(results[0]!);

    expect(citation).toEqual({
      chunk_id: "doc-a.chunk-0001",
      content_digest: results[0]!.content_sha256,
      display_label: "Launch notes",
      document_id: "doc-a",
      scope: projectScope,
    });
    expect(verifyCitation(citation, results)).toEqual(citation);
    expect(() => verifyCitation({ ...citation, content_digest: "b".repeat(64) }, results))
      .toThrow("citation_digest_mismatch");

    const hostile = Object.defineProperty({ ...citation }, "content_digest", {
      enumerable: true,
      get() {
        throw new Error("raw citation secret");
      },
    });
    expect(() => verifyCitation(hostile, results)).toThrow("invalid_citation");
    expect(() => verifyCitation(hostile, results)).not.toThrow("raw citation secret");
  });
});
