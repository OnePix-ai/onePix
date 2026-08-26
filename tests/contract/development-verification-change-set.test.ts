import { describe, expect, it } from "vitest";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { collectDevelopmentChangeSet, parseNameStatusZ, resolveDevelopmentBase } from "../../scripts/quality/development-verification/change-set.mjs";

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
      ["rev-parse\0--verify\0--quiet\0--end-of-options\0origin/main^{commit}", Buffer.from("b".repeat(40) + "\n")],
      ["merge-base\0HEAD\0" + "b".repeat(40), Buffer.from("c".repeat(40) + "\n")],
      ["rev-parse\0--verify\0--end-of-options\0HEAD^{commit}", Buffer.from("a".repeat(40) + "\n")],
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
        if (args.join("\0") === "rev-parse\0--verify\0--end-of-options\0HEAD^{commit}") return Buffer.from(` ${sha}\n`);
        if (args[0] === "merge-base") return Buffer.from(`${sha}\n`);
        if (args[0] === "rev-parse") return Buffer.from(`${sha}\n`);
        return Buffer.alloc(0);
      },
      repositoryRoot: "/repo",
    })).rejects.toThrow();
  });

  it("canonicalizes an explicit ref before passing it to merge-base", async () => {
    const baseSha = "b".repeat(40);
    const mergeBase = "c".repeat(40);
    const calls: string[][] = [];
    const result = await resolveDevelopmentBase({
      base: "feature/ref",
      git: async (args: string[]) => {
        calls.push(args);
        if (args[0] === "rev-parse") return Buffer.from(`${baseSha}\n`);
        if (args[0] === "merge-base") return Buffer.from(`${mergeBase}\n`);
        throw new Error("unexpected Git command");
      },
      repositoryRoot: "/repo",
    });

    expect(calls).toEqual([
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "feature/ref^{commit}"],
      ["merge-base", "HEAD", baseSha],
    ]);
    expect(result).toEqual({ base: "feature/ref", mergeBase });
  });

  it.each(["-option", "base\nref", "base\0ref", "x".repeat(1025)])(
    "rejects unsafe explicit base %s before invoking Git",
    async (base) => {
      const git = async () => { throw new Error("must not run"); };
      await expect(resolveDevelopmentBase({ base, git, repositoryRoot: "/repo" })).rejects.toThrow(/base/u);
    },
  );

  it("falls back only when a fallback ref is missing", async () => {
    const mainSha = "b".repeat(40);
    const mergeBase = "c".repeat(40);
    const calls: string[][] = [];
    const result = await resolveDevelopmentBase({
      git: async (args: string[]) => {
        calls.push(args);
        if (args.at(-1) === "origin/main^{commit}") {
          throw Object.assign(new Error("unknown revision"), { code: 1 });
        }
        if (args.at(-1) === "main^{commit}") return Buffer.from(`${mainSha}\n`);
        if (args[0] === "merge-base") return Buffer.from(`${mergeBase}\n`);
        throw new Error("unexpected Git command");
      },
      repositoryRoot: "/repo",
    });
    expect(result).toEqual({ base: "main", mergeBase });
    expect(calls).toEqual([
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "origin/main^{commit}"],
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "main^{commit}"],
      ["merge-base", "HEAD", mainSha],
    ]);
  });

  it("does not interpret an operational Git exit 128 as a missing fallback ref", async () => {
    const calls: string[][] = [];
    await expect(resolveDevelopmentBase({
      git: async (args: string[]) => {
        calls.push(args);
        if (args.at(-1) === "origin/main^{commit}") {
          throw Object.assign(new Error("Git repository is unavailable"), { code: 128 });
        }
        return Buffer.from(`${"b".repeat(40)}\n`);
      },
      repositoryRoot: "/repo",
    })).rejects.toThrow("Git repository is unavailable");
    expect(calls.some((args) => args.at(-1) === "main^{commit}")).toBe(false);
  });

  it("keeps a missing explicit base fatal under the quiet lookup protocol", async () => {
    const calls: string[][] = [];
    await expect(resolveDevelopmentBase({
      base: "missing/ref",
      git: async (args: string[]) => {
        calls.push(args);
        throw Object.assign(new Error("unknown revision"), { code: 1 });
      },
      repositoryRoot: "/repo",
    })).rejects.toThrow("unknown revision");
    expect(calls).toEqual([
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "missing/ref^{commit}"],
    ]);
  });

  it.each([
    ["malformed ref output", Buffer.from("not-a-commit\n")],
    ["bounded ref output", Buffer.alloc(1024 * 1024 + 1, 0x61)],
  ])("does not treat %s as a missing fallback ref", async (_label, output) => {
    const calls: string[][] = [];
    await expect(collectDevelopmentChangeSet({
      git: async (args: string[]) => {
        calls.push(args);
        if (args.at(-1) === "origin/main^{commit}") return output;
        if (args.at(-1) === "main^{commit}") return Buffer.from(`${"b".repeat(40)}\n`);
        return Buffer.from(`${"c".repeat(40)}\n`);
      },
      repositoryRoot: "/repo",
    })).rejects.toThrow();
    expect(calls.some((args) => args.at(-1) === "main^{commit}")).toBe(false);
  });

  it("does not hide malformed merge-base output behind a fallback", async () => {
    const calls: string[][] = [];
    await expect(resolveDevelopmentBase({
      git: async (args: string[]) => {
        calls.push(args);
        if (args.at(-1) === "origin/main^{commit}") return Buffer.from(`${"b".repeat(40)}\n`);
        if (args[0] === "merge-base") return Buffer.from("malformed\n");
        return Buffer.from(`${"c".repeat(40)}\n`);
      },
      repositoryRoot: "/repo",
    })).rejects.toThrow(/merge base/u);
    expect(calls.some((args) => args.at(-1) === "main^{commit}")).toBe(false);
  });

  it("sorts collected non-BMP paths by Unicode code point", async () => {
    const privateUse = "docs/\uE000.md";
    const emoji = "docs/\u{1F600}.md";
    const sha = "a".repeat(40);
    const result = await collectDevelopmentChangeSet({
      git: async (args: string[]) => {
        if (args[0] === "rev-parse") return Buffer.from(`${sha}\n`);
        if (args[0] === "merge-base") return Buffer.from(`${sha}\n`);
        if (args[0] === "ls-files") return Buffer.from(`${emoji}\0${privateUse}\0`);
        return Buffer.alloc(0);
      },
      repositoryRoot: "/repo",
    });
    expect(result.paths).toEqual([privateUse, emoji]);
  });
});
