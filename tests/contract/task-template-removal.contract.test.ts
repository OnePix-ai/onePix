import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SOURCE_ROOTS = [
  "apps/desktop/src",
  "packages/agent-contracts/src",
  "packages/agent-execution/src",
  "packages/application/src",
  "packages/contracts/src",
  "packages/domain/src",
  "packages/persistence/src",
  "packages/tools/src",
  "resources/skills",
  "scripts",
] as const;
const BANNED = /TaskTemplate|taskTemplates|task[_-]templates?/iu;

async function sourceFiles(relativeRoot: string): Promise<string[]> {
  const root = join(ROOT, relativeRoot);
  const files: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (/\.(?:json|mjs|ts|tsx)$/u.test(entry.name)) files.push(path);
    }
  };
  await visit(root);
  return files;
}

describe("task template removal", () => {
  it("removes the task-template domain, storage, IPC, renderer, and Agent surfaces", async () => {
    const offenders: string[] = [];
    for (const root of SOURCE_ROOTS) {
      for (const file of await sourceFiles(root)) {
        if (BANNED.test(await readFile(file, "utf8"))) {
          offenders.push(file.slice(ROOT.length + 1));
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
