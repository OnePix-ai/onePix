import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

type Owner = { owner_pid: number; thread_id: number };
type Read = { bytes: Buffer; encoding: string };
const { createOriginalJournal, readOriginalJournal } = createRequire(import.meta.url)(
  "./e2e/fixtures/observer-jsonl.cjs",
) as {
  createOriginalJournal(file: string, identity: Owner, reuse: boolean): {
    append(value: Owner & { sequence: number; text: string }): void;
    verify(): Read;
  };
  readOriginalJournal(file: string): Read;
};
const owner = { owner_pid: process.pid, thread_id: 0 };
function fixture() {
  const file = join(mkdtempSync(join(tmpdir(), "onepix-observer-journal-")), "originals.jsonl");
  return { file, writer: createOriginalJournal(file, owner, true), chunk: file + ".chunk-000000.gz" };
}

it("keeps records synchronously readable between calls without replacing the active chunk on each event", () => {
  const { file, writer, chunk } = fixture();
  let expected = "";
  let first: bigint | undefined;
  const index = statSync(file + ".manifest.json", { bigint: true }).ino;
  for (const sequence of [0, 1, 2, 3, 4]) {
    const record = { ...owner, sequence, text: "素材".repeat(sequence === 2 ? 5400 : 50) };
    writer.append(record);
    const inode = statSync(chunk, { bigint: true }).ino;
    first ??= inode;
    expect(inode).toBe(first);
    expect(statSync(file + ".manifest.json", { bigint: true }).ino).toBe(index);
    expected += JSON.stringify(record) + "\n";
    expect(readOriginalJournal(file).bytes.toString()).toEqual(expected);
    if (sequence === 3) expect(writer.verify().bytes.toString()).toEqual(expected);
  }
  expect(writer.verify()).toMatchObject({ encoding: "gzip-jsonl-chunks-v1" });
});

it("rejects a previously valid chunk and manifest rolled back together", () => {
  const { file, writer, chunk } = fixture();
  writer.append({ ...owner, sequence: 0, text: "first" });
  const manifest = file + ".manifest.json";
  const prior = [chunk, manifest].map(name => ({ name, bytes: readFileSync(name) }));
  writer.append({ ...owner, sequence: 1, text: "next" });
  for (const { name, bytes } of prior) writeFileSync(name, bytes);
  expect(() => writer.verify()).toThrow();
});

it.each(["chunk", "manifest"])("refuses a replaced %s and never writes to its substitute", name => {
  const { file, writer, chunk } = fixture();
  writer.append({ ...owner, sequence: 0, text: "first" });
  const target = name === "chunk" ? chunk : file + ".manifest.json";
  renameSync(target, target + ".original");
  writeFileSync(target, "unrelated");
  expect(() => writer.append({ ...owner, sequence: 1, text: "next" })).toThrow();
  expect(readFileSync(target, "utf8")).toBe("unrelated");
  expect(() => writer.verify()).toThrow();
});

it("rejects torn writes and owner or sequence changes", () => {
  const { file, writer, chunk } = fixture();
  writer.append({ ...owner, sequence: 0, text: "first" });
  writeFileSync(chunk, readFileSync(chunk).subarray(0, 10));
  expect(() => readOriginalJournal(file)).toThrow();
  expect(() => writer.verify()).toThrow();
  for (const update of [{ sequence: 1 }, { thread_id: 1 }]) {
    const another = fixture();
    expect(() => another.writer.append({ ...owner, sequence: 0, text: "invalid", ...update })).toThrow();
  }
});
