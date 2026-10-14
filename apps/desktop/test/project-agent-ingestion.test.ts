import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FileDocumentStore } from "@onepix/persistence";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ingestProjectAgentDocument } from "../src/main/project-agent-ingestion.js";

describe("project Agent ingestion compensation", () => {
  let root = "";

  afterEach(async () => {
    if (root.length > 0) await rm(root, { force: true, recursive: true });
  });

  it("compensates multiple exact chunks on a real partial failure in reverse order", async () => {
    root = join(tmpdir(), `onepix-project-agent-${crypto.randomUUID()}`);
    await mkdir(root);
    const deletionTrace: string[] = [];
    const store = new FileDocumentStore(root, {
      beforeOwnedDelete: async (identifier) => { deletionTrace.push(identifier); },
    });
    const source = new TextEncoder().encode(`first paragraph ${"a".repeat(16_000)}\n\n${
      "second paragraph ".repeat(1_000)
    }`);
    const deleted: string[] = [];
    const originalDelete = store.deleteIfOwned.bind(store);
    vi.spyOn(store, "deleteIfOwned").mockImplementation(async (receipt) => {
      const directory = join(root, "agent-documents");
      const before = (await readdir(directory)).filter((name) => /^r[a-f0-9]{58}\.json$/u.test(name));
      const result = await originalDelete(receipt);
      const after = new Set(await readdir(directory));
      deleted.push(...before.filter((name) => !after.has(name)));
      return result;
    });

    await expect(ingestProjectAgentDocument(
      store,
      { bytes: source, display_name: "brief.txt", scope: "user:global" },
      async (index) => {
        if (index === 2) throw new Error("injected partial failure");
      },
    )).rejects.toThrow("Agent document unavailable");

    expect(deleted).toHaveLength(2);
    expect(deletionTrace.map((id) => id.slice(-4))).toEqual(["0002", "0001"]);
    expect((await readdir(join(root, "agent-documents"))).filter((name) => /^r[a-f0-9]{58}\.json$/u.test(name)))
      .toEqual([]);
    expect(await readdir(join(root, "agent-documents")))
      .toContain("record-namespace.lock");
  });

  it("preserves a real replacement introduced during exact compensation", async () => {
    root = join(tmpdir(), `onepix-project-agent-${crypto.randomUUID()}`);
    await mkdir(root);
    const store = new FileDocumentStore(root);
    const source = new TextEncoder().encode(`first ${"a".repeat(16_000)}\n\n${
      "second ".repeat(1_000)
    }`);
    const originalDelete = store.deleteIfOwned.bind(store);
    let replacementPath = "";
    vi.spyOn(store, "deleteIfOwned").mockImplementation(async (receipt) => {
      const directory = join(root, "agent-documents");
      const record = (await readdir(directory)).find((name) => /^r[a-f0-9]{58}\.json$/u.test(name))!;
      replacementPath = join(directory, record);
      await rename(replacementPath, `${replacementPath}.owned`);
      await import("node:fs/promises").then(({ writeFile }) =>
        writeFile(replacementPath, "replacement-document-bytes")
      );
      return originalDelete(receipt);
    });

    await expect(ingestProjectAgentDocument(
      store,
      { bytes: source, display_name: "brief.txt", scope: "user:global" },
      async (index) => {
        if (index === 1) throw new Error("injected partial failure");
      },
    )).rejects.toThrow("Agent document unavailable");

    await expect(readFile(replacementPath, "utf8")).resolves.toBe(
      "replacement-document-bytes",
    );
    expect(replacementPath).toContain("agent-documents");
    expect(new TextDecoder().decode(source)).toContain("first");
  });

  it("preserves a real preexisting chunk conflict and the selected source bytes", async () => {
    root = join(tmpdir(), `onepix-project-agent-${crypto.randomUUID()}`);
    await mkdir(root);
    const store = new FileDocumentStore(root);
    const documentId = "doc_01k00000000000000000000000";
    const preexistingContent = "preexisting chunk";
    await store.put({
      content: preexistingContent,
      content_sha256: createHash("sha256").update(preexistingContent).digest("hex"),
      display_label: "existing.txt",
      document_id: documentId,
      id: `${documentId}.chunk-0001`,
      schema_version: 1,
      scope: "user:global",
      source_sha256: "f".repeat(64),
    });
    const source = new TextEncoder().encode("selected source must remain untouched");

    await expect(ingestProjectAgentDocument(
      store,
      { bytes: source, display_name: "selected.txt", scope: "user:global" },
      undefined,
      () => documentId,
    )).rejects.toThrow("Agent document unavailable");

    await expect(store.get(`${documentId}.chunk-0001`)).resolves.toMatchObject({
      content: preexistingContent,
    });
    expect(new TextDecoder().decode(source)).toBe("selected source must remain untouched");
  });
});
