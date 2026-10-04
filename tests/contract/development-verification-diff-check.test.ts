import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { checkDevelopmentDiff } from "../../scripts/quality/development-verification/check-diff.mjs";

const execFileAsync = promisify(execFile);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

async function git(repositoryRoot: string, args: string[]) {
  const { stdout } = await execFileAsync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
}

async function repository() {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-development-diff-"));
  temporaryDirectories.push(repositoryRoot);
  await git(repositoryRoot, ["init", "--quiet"]);
  await git(repositoryRoot, ["config", "user.email", "test@onepix.invalid"]);
  await git(repositoryRoot, ["config", "user.name", "onePix test"]);
  await writeFile(join(repositoryRoot, "tracked.txt"), "clean\n", "utf8");
  await git(repositoryRoot, ["add", "tracked.txt"]);
  await git(repositoryRoot, ["commit", "--quiet", "-m", "baseline"]);
  const base = await git(repositoryRoot, ["rev-parse", "HEAD"]);
  return { base, repositoryRoot };
}

describe("development diff checker", () => {
  it.each(["committed", "staged", "unstaged", "untracked"])(
    "rejects whitespace errors on the %s change surface",
    async (surface) => {
      const { base, repositoryRoot } = await repository();
      const path = surface === "untracked" ? "untracked.txt" : "tracked.txt";
      await writeFile(join(repositoryRoot, path), "trailing whitespace \n", "utf8");
      if (surface === "staged" || surface === "committed") {
        await git(repositoryRoot, ["add", path]);
      }
      if (surface === "committed") {
        await git(repositoryRoot, ["commit", "--quiet", "-m", "bad whitespace"]);
      }

      await expect(checkDevelopmentDiff({ base, repositoryRoot })).rejects.toThrow(/whitespace/u);
    },
  );

  it("passes a clean union of committed, staged, unstaged, and untracked files", async () => {
    const { base, repositoryRoot } = await repository();
    await writeFile(join(repositoryRoot, "committed.txt"), "committed\n", "utf8");
    await git(repositoryRoot, ["add", "committed.txt"]);
    await git(repositoryRoot, ["commit", "--quiet", "-m", "committed surface"]);
    await writeFile(join(repositoryRoot, "staged.txt"), "staged\n", "utf8");
    await git(repositoryRoot, ["add", "staged.txt"]);
    await writeFile(join(repositoryRoot, "tracked.txt"), "unstaged\n", "utf8");
    await writeFile(join(repositoryRoot, "untracked.txt"), "untracked\n", "utf8");

    await expect(checkDevelopmentDiff({ base, repositoryRoot })).resolves.toEqual({
      base,
      mergeBase: base,
      untrackedPaths: ["untracked.txt"],
    });
  });

  it.each(["-option", "base\nref", "x".repeat(1025)])(
    "rejects unsafe base %s before running Git",
    async (base) => {
      const { repositoryRoot } = await repository();
      let called = false;
      await expect(checkDevelopmentDiff({
        base,
        git: async () => {
          called = true;
          throw new Error("must not run");
        },
        repositoryRoot,
      })).rejects.toThrow(/base/u);
      expect(called).toBe(false);
    },
  );
});
