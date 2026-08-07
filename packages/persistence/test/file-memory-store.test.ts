import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FileMemoryStore } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-memory-store-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

const entries = [
  { id: "episodic-note", schema_version: 1 as const, scope: "episodic:planning" as const, value: { text: "Prior planning outcome" } },
  { id: "project-note", schema_version: 1 as const, scope: "project:launch" as const, value: { text: "Launch brief" } },
  { id: "run-note", schema_version: 1 as const, scope: "run:task_agent_run" as const, value: { text: "Transient" } },
  { id: "user-note", schema_version: 1 as const, scope: "user:owner" as const, value: { text: "Use concise copy" } },
];

describe("FileMemoryStore", () => {
  test("lists scopes deterministically and deletes run memory independently", async () => {
    const store = new FileMemoryStore(root);
    for (const entry of [...entries].reverse()) await store.put(entry);

    await expect(store.list({
      limit: 10,
      scopes: ["user:owner", "project:launch", "run:task_agent_run", "episodic:planning"],
    })).resolves.toEqual(entries);
    await expect(store.clearScope("run:task_agent_run")).resolves.toBe(1);
    await expect(store.clearScope("episodic:planning")).resolves.toBe(1);
    await expect(store.list({ limit: 10, scopes: ["run:task_agent_run"] })).resolves.toEqual([]);
    await expect(store.list({ limit: 10, scopes: ["episodic:planning"] })).resolves.toEqual([]);
    await expect(store.get("project-note")).resolves.toEqual(entries[1]);
    await expect(store.delete("project-note")).resolves.toBe(true);
    await expect(store.delete("project-note")).resolves.toBe(false);
  });

  test("quarantines digest-mismatched records and confines IDs", async () => {
    const store = new FileMemoryStore(root);
    await store.put(entries[1]!);
    const directory = join(root, "agent-memory");
    const [fileName] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const path = join(directory, fileName!);
    const envelope = JSON.parse(await readFile(path, "utf8"));
    envelope.record.value.text = "tampered";
    await writeFile(path, `${JSON.stringify(envelope)}\n`, { mode: 0o600 });

    await expect(store.get("project-note")).rejects.toThrow("record_quarantined");
    expect((await readdir(directory)).some((name) => name.endsWith(".bad"))).toBe(true);
    await expect(store.get("../../escape")).rejects.toThrow("invalid_identifier");
  });
});
