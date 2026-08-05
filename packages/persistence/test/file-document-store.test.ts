import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FileDocumentStore } from "@onepix/persistence";
import { sha256Utf8 } from "@onepix/retrieval";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-document-store-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

async function document(
  id: string,
  scope: "episodic:planning" | "project:launch" | "user:owner",
  content: string,
) {
  return {
    content,
    content_sha256: await sha256Utf8(content),
    id,
    schema_version: 1 as const,
    scope,
  };
}

describe("FileDocumentStore", () => {
  test("persists, lists, and clears independently scoped documents", async () => {
    const store = new FileDocumentStore(root);
    const project = await document("launch-brief", "project:launch", "Approved launch brief.");
    const user = await document("voice-guide", "user:owner", "Use concise language.");
    const episode = await document("planning-outcome", "episodic:planning", "Keep the approved plan.");
    await store.put(user);
    await store.put(project);
    await store.put(episode);

    await expect(store.list({
      limit: 10,
      scopes: ["project:launch", "user:owner", "episodic:planning"],
    })).resolves.toEqual([project, episode, user]);
    await expect(store.clearScope("project:launch")).resolves.toBe(1);
    await expect(store.clearScope("episodic:planning")).resolves.toBe(1);
    await expect(store.get("launch-brief")).resolves.toBeUndefined();
    await expect(store.get("planning-outcome")).resolves.toBeUndefined();
    await expect(store.get("voice-guide")).resolves.toEqual(user);
  });

  test("rejects forged content digests and path-shaped document IDs", async () => {
    const store = new FileDocumentStore(root);
    const valid = await document("launch-brief", "project:launch", "Approved launch brief.");

    await expect(store.put({ ...valid, content_sha256: "0".repeat(64) }))
      .rejects.toThrow("document_digest_mismatch");
    await expect(store.get("../../escape")).rejects.toThrow("invalid_identifier");

    await store.put(valid);
    const directory = join(root, "agent-documents");
    const [fileName] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const path = join(directory, fileName!);
    const envelope = JSON.parse(await readFile(path, "utf8"));
    envelope.record.content = "Tampered content.";
    envelope.digest = createHash("sha256")
      .update(JSON.stringify(envelope.record), "utf8")
      .digest("hex");
    await writeFile(path, `${JSON.stringify(envelope)}\n`, { mode: 0o600 });

    await expect(store.get(valid.id)).rejects.toThrow("record_quarantined");
    expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(true);
  });
});
