import { describe, expect, it } from "vitest";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { collectDevelopmentChangeSet, parseNameStatusZ } from "../../scripts/quality/development-verification/change-set.mjs";

describe("development verification change collection", () => {
  it("keeps both sides of renames and deleted paths", () => {
    expect(parseNameStatusZ(Buffer.from(
      "M\0apps/desktop/src/main/index.ts\0" +
      "D\0packages/domain/src/old.ts\0" +
      "R100\0old/name.ts\0new/name.ts\0",
    ))).toEqual([
      "apps/desktop/src/main/index.ts",
      "packages/domain/src/old.ts",
      "old/name.ts",
      "new/name.ts",
    ]);
  });

  it("unites committed, staged, unstaged, and untracked paths", async () => {
    const outputs = new Map<string, Buffer>([
      ["rev-parse\0--verify\0origin/main^{commit}", Buffer.from("b".repeat(40) + "\n")],
      ["merge-base\0HEAD\0origin/main", Buffer.from("c".repeat(40) + "\n")],
      ["rev-parse\0--verify\0HEAD^{commit}", Buffer.from("a".repeat(40) + "\n")],
      ["diff\0--name-status\0-z\0--find-renames\0" + "c".repeat(40) + "..HEAD", Buffer.from("M\0packages/domain/src/a.ts\0")],
      ["diff\0--name-status\0-z\0--find-renames\0--cached", Buffer.from("A\0packages/domain/test/a.test.ts\0")],
      ["diff\0--name-status\0-z\0--find-renames", Buffer.from("M\0README.md\0")],
      ["ls-files\0--others\0--exclude-standard\0-z", Buffer.from("docs/new.md\0")],
    ]);
    const result = await collectDevelopmentChangeSet({
      git: async (args: string[]) => outputs.get(args.join("\0")) ?? Buffer.alloc(0),
      repositoryRoot: "/repo",
    });
    expect(result).toEqual({
      base: "origin/main",
      dirty: true,
      head: "a".repeat(40),
      paths: ["README.md", "docs/new.md", "packages/domain/src/a.ts", "packages/domain/test/a.test.ts"],
    });
  });

  it.each(["/absolute.ts", "C:/escape.ts", "../escape.ts", "a/../../escape.ts", "", "a\\b.ts"])(
    "rejects unsafe path %s",
    (path) => expect(() => parseNameStatusZ(Buffer.from(`M\0${path}\0`))).toThrow(),
  );

  it("fails when path count or byte bounds are exceeded", () => {
    expect(() => parseNameStatusZ(Buffer.from(`M\0${"x".repeat(4097)}\0`), {
      maximumBytes: 1024,
      maximumPaths: 2,
    })).toThrow();
  });

  it("does not let caller options weaken the mandatory parser limits", () => {
    expect(() => parseNameStatusZ(Buffer.from("M\0a\0".repeat(4097)), {
      maximumBytes: 2 * 1024 * 1024,
      maximumPaths: 5_000,
    })).toThrow();
    expect(() => parseNameStatusZ(Buffer.from("M\0a\0".repeat(262_145)), {
      maximumBytes: 2 * 1024 * 1024,
      maximumPaths: 300_000,
    })).toThrow();
  });

  it("rejects noncanonical whitespace around HEAD commit output", async () => {
    const sha = "a".repeat(40);
    await expect(collectDevelopmentChangeSet({
      git: async (args: string[]) => {
        if (args.join("\0") === "rev-parse\0--verify\0HEAD^{commit}") return Buffer.from(` ${sha}\n`);
        if (args[0] === "merge-base") return Buffer.from(`${sha}\n`);
        if (args[0] === "rev-parse") return Buffer.from(`${sha}\n`);
        return Buffer.alloc(0);
      },
      repositoryRoot: "/repo",
    })).rejects.toThrow();
  });
});
