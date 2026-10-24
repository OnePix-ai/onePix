import { describe, expect, test } from "vitest";

import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
  NullDocumentStore,
  NullRetriever,
  sha256Utf8,
  tokenizeRetrievalText,
  type RetrievalDocumentV1,
  type DocumentStore,
} from "@onepix/retrieval";

const PROJECT_P1 = "project:p1" as const;

async function document(
  id: string,
  content: string,
  scope = PROJECT_P1 as string,
): Promise<Record<string, unknown>> {
  return {
    content,
    content_sha256: await sha256Utf8(content),
    id,
    schema_version: 1,
    scope,
  };
}

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

async function documentAtBytes(targetBytes: number, unit: string): Promise<Record<string, unknown>> {
  const base = await document("doc-sized", "");
  const baseBytes = jsonBytes(base);
  const unitBytes = jsonBytes(unit) - 2;
  const payloadBytes = targetBytes - baseBytes;
  const count = Math.floor(payloadBytes / unitBytes);
  const remainder = payloadBytes - count * unitBytes;
  const padded = await document("doc-sized", unit.repeat(count) + "a".repeat(remainder));
  expect(jsonBytes(padded)).toBe(targetBytes);
  return padded;
}

async function expectInputInvalid(promise: Promise<unknown>, forbidden?: string): Promise<void> {
  const failure = await promise.then(
    () => ({ unexpected: "success" }),
    (error: unknown) => error,
  );
  expect(failure).toMatchObject({ code: "INPUT_INVALID", retryable: false });
  expect(Object.isFrozen(failure)).toBe(true);
  if (forbidden !== undefined) expect(JSON.stringify(failure)).not.toContain(forbidden);
}

describe("Retrieval document hashes", () => {
  test.each([
    ["quiet sea", "740199d10ca160186a5f5c46d1561453e7f3a15165164b9604673a3a84616921"],
    ["海🌊", "aea72df6b57d83ff567c09f26ee90f76bde3887b44db254dcbb91891c40a95a8"],
    ["é", "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c"],
    ["e\u0301", "bf12767b0f2a56b2190075bae8169f656e3ce8d6357d4aff184bc6c7ea48f9f6"],
    ["line1\r\nline2", "d14a91a6d1c6ee83bf0c774ebecbee6d8b393b395dae29eea839c354d6fba9c0"],
  ])("hashes exact UTF-8 bytes without normalization: %j", async (content, expected) => {
    await expect(sha256Utf8(content)).resolves.toBe(expected);
  });

  test("rejects a one-bit declared-hash mismatch without storing", async () => {
    const store = new InMemoryDocumentStore();
    const raw = await document("doc-a", "quiet sea");
    raw.content_sha256 = `${String(raw.content_sha256).slice(0, -1)}0`;
    await expectInputInvalid(store.put(raw));
    expect(await store.get("doc-a")).toBeUndefined();
  });
});

describe("InMemoryDocumentStore", () => {
  test("upserts globally, moves scope, orders by ID, and isolates exact scopes", async () => {
    const store = new InMemoryDocumentStore();
    await store.put(await document("doc-z", "z"));
    await store.put(await document("doc-a", "a"));
    await store.put(await document("doc-p10", "p10", "project:p10"));
    await store.put(await document("doc-run", "run", "run:task_fixture"));
    await store.put(await document("doc-z", "moved", "user:u1"));

    expect((await store.list({ limit: 64, scopes: [PROJECT_P1] })).map(({ id }) => id)).toEqual(["doc-a"]);
    expect((await store.list({ limit: 64, scopes: ["user:u1"] })).map(({ id }) => id)).toEqual(["doc-z"]);
    expect(await store.clearScope("project:p1")).toBe(1);
    expect(await store.clearScope("project:p1")).toBe(0);
    expect(await store.delete("doc-z")).toBe(true);
    expect(await store.delete("doc-z")).toBe(false);
  });

  test.each(["界", "\n"])("enforces the exact document byte boundary with %j padding", async (unit) => {
    const store = new InMemoryDocumentStore();
    await expect(store.put(await documentAtBytes(65_536, unit))).resolves.toBeUndefined();
    await expectInputInvalid(store.put(await documentAtBytes(65_537, unit)));
  });

  test("returns fresh deeply frozen documents and isolates caller mutation", async () => {
    const store = new InMemoryDocumentStore();
    const raw = await document("doc-a", "original");
    const pending = store.put(raw);
    raw.content = "mutated";
    await pending;
    const first = await store.get("doc-a") as RetrievalDocumentV1;
    const second = await store.get("doc-a") as RetrievalDocumentV1;
    expect(first).not.toBe(second);
    expect(first.content).toBe("original");
    expect(Object.isFrozen(first)).toBe(true);
  });

  test("requires complete source metadata bound to the imported document ID", async () => {
    const store = new InMemoryDocumentStore();
    const raw = await document("doc-a.chunk-0001", "original");
    await expectInputInvalid(store.put({
      ...raw,
      document_id: "doc-a",
    }));
    await expectInputInvalid(store.put({
      ...raw,
      display_label: "notes.txt",
      document_id: "doc-b",
      source_sha256: "a".repeat(64),
    }));
    await expectInputInvalid(store.put({
      ...raw,
      display_label: "notes.txt",
      document_id: "doc-a.chunk-0001",
      id: "doc-a.chunk-0001.chunk-invalid",
      source_sha256: "a".repeat(64),
    }));
    await expect(store.put({
      ...raw,
      display_label: "notes.txt",
      document_id: "doc-a",
      source_sha256: "a".repeat(64),
    })).resolves.toBeUndefined();
  });

  test("rejects credential syntax through every document-store ingress", async () => {
    const store = new InMemoryDocumentStore();
    const token = "sk-proj-abcdefghijklmnop";
    await expectInputInvalid(store.put(await document(token, "safe")), token);
    await expectInputInvalid(store.put(await document("doc-a", "safe", `project:${token}`)), token);
    await expectInputInvalid(store.get(token), token);
    await expectInputInvalid(store.delete(token), token);
    await expectInputInvalid(store.clearScope(`project:${token}`), token);
    await expectInputInvalid(store.list({ limit: 1, scopes: [`project:${token}`] }), token);
  });
});

describe("DeterministicTokenRetriever", () => {
  test("sanitizes direct tokenizer type errors at the public boundary", () => {
    let failure: unknown;
    try {
      tokenizeRetrievalText(42 as never);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: "INPUT_INVALID", retryable: false });
    expect(Object.isFrozen(failure)).toBe(true);
  });

  test("scores unique Unicode token overlap, excludes zero, and ties by ASCII ID", async () => {
    const store = new InMemoryDocumentStore();
    for (const [id, content] of [
      ["doc-b", "quiet wind sea"],
      ["doc-zero", "mountain"],
      ["doc-a", "quiet quiet sea"],
      ["doc-c", "quiet"],
    ] as const) {
      await store.put(await document(id, content));
    }
    const retriever = new DeterministicTokenRetriever(store);
    const results = await retriever.retrieve({ limit: 64, query: "QUIET, sea quiet!!!", scopes: [PROJECT_P1] });

    expect(results.map(({ document_id, score }) => [document_id, score])).toEqual([
      ["doc-a", 2],
      ["doc-b", 1.666667],
      ["doc-c", 1.5],
    ]);
    expect(results.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(results)).toBe(true);
  });

  test("handles CJK, emoji boundaries, combining marks, punctuation, and empty tokens literally", async () => {
    const store = new InMemoryDocumentStore();
    await store.put(await document("doc-cjk", "海 风"));
    await store.put(await document("doc-composed", "café"));
    await store.put(await document("doc-decomposed", "cafe\u0301"));
    const retriever = new DeterministicTokenRetriever(store);

    expect((await retriever.retrieve({ limit: 64, query: "海🌊风", scopes: [PROJECT_P1] }))[0]).toMatchObject({
      document_id: "doc-cjk",
      score: 2,
    });
    expect((await retriever.retrieve({ limit: 64, query: "cafe\u0301", scopes: [PROJECT_P1] })).map(({ document_id }) => document_id)).toEqual([
      "doc-decomposed",
    ]);
    expect(await retriever.retrieve({ limit: 64, query: "😀!!!", scopes: [PROJECT_P1] })).toEqual([]);
  });

  test("recalls unsegmented Chinese phrases inside longer requests without matching unrelated text", async () => {
    const store = new InMemoryDocumentStore();
    await store.put(await document("doc-captions", "请保持简短字幕，并控制每行长度。"));
    await store.put(await document("doc-mountains", "群山日出，雾气弥漫。"));
    const results = await new DeterministicTokenRetriever(store).retrieve({
      limit: 8, query: "生成一个使用简短字幕的产品视频", scopes: [PROJECT_P1],
    });
    expect(results.map(item => item.document_id)).toEqual(["doc-captions"]);
  });

  test("applies exact scope filtering and result limits after deterministic scoring", async () => {
    const store = new InMemoryDocumentStore();
    await store.put(await document("doc-a", "quiet sea"));
    await store.put(await document("doc-b", "quiet sea"));
    await store.put(await document("doc-p10", "quiet sea", "project:p10"));
    const retriever = new DeterministicTokenRetriever(store);
    expect((await retriever.retrieve({ limit: 1, query: "quiet sea", scopes: [PROJECT_P1] })).map(({ document_id }) => document_id)).toEqual(["doc-a"]);
    expect((await retriever.retrieve({ limit: 64, query: "quiet sea", scopes: ["project:p10"] })).map(({ document_id }) => document_id)).toEqual(["doc-p10"]);
  });

  test.each([0, 65, 1.5, Number.POSITIVE_INFINITY])("rejects invalid retrieval limit %s", async (limit) => {
    await expectInputInvalid(new DeterministicTokenRetriever(new InMemoryDocumentStore()).retrieve({
      limit,
      query: "quiet",
      scopes: [PROJECT_P1],
    }));
  });

  test("rejects credential-bearing document and query ingress with generic errors", async () => {
    const store = new InMemoryDocumentStore();
    const secret = "sk-proj-abcdefghijklmnop";
    await expectInputInvalid(store.put(await document("doc-secret", secret)), secret);
    await expectInputInvalid(new DeterministicTokenRetriever(store).retrieve({
      limit: 1,
      query: "https://provider.test/file?signature=secret-value",
      scopes: [PROJECT_P1],
    }));
  });

  test("normalizes failures from an external DocumentStore", async () => {
    const rawSecret = "raw provider response: private upstream body";
    const hostileStore = {
      async list() {
        throw new Error(rawSecret);
      },
    } as unknown as DocumentStore;
    await expectInputInvalid(new DeterministicTokenRetriever(hostileStore).retrieve({
      limit: 1,
      query: "quiet",
      scopes: [PROJECT_P1],
    }), rawSecret);
  });
});

describe("Null retrieval adapters", () => {
  test("validate inputs while storing and returning nothing", async () => {
    const documents = new NullDocumentStore();
    const valid = await document("doc-a", "quiet sea");
    await expect(documents.put(valid)).resolves.toBeUndefined();
    expect(await documents.get("doc-a")).toBeUndefined();
    const listed = await documents.list({ limit: 64, scopes: [PROJECT_P1] });
    const listedAgain = await documents.list({ limit: 64, scopes: [PROJECT_P1] });
    expect(listed).toEqual([]);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(listed).not.toBe(listedAgain);
    expect(await documents.delete("doc-a")).toBe(false);
    expect(await documents.clearScope(PROJECT_P1)).toBe(0);

    const retrieved = await new NullRetriever().retrieve({ limit: 64, query: "quiet", scopes: [PROJECT_P1] });
    const retrievedAgain = await new NullRetriever().retrieve({ limit: 64, query: "quiet", scopes: [PROJECT_P1] });
    expect(retrieved).toEqual([]);
    expect(Object.isFrozen(retrieved)).toBe(true);
    expect(retrieved).not.toBe(retrievedAgain);
    await expectInputInvalid(documents.put({ ...valid, content_sha256: "0".repeat(64) }));
    await expectInputInvalid(new NullRetriever().retrieve({ limit: 0, query: "quiet", scopes: [PROJECT_P1] }));
  });
});
