import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { releaseCandidateManifestV1Schema } from "@onepix/release/identity";

import { canonicalJson } from "../../scripts/release/canonical-json.mjs";
import {
  parseCandidateArgs,
  writeReleaseCandidate,
} from "../../scripts/release/candidate.mjs";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, {
    cwd: root,
    encoding: "utf8",
  });
  return result.stdout.trim();
}

async function createGitFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-release-candidate-"));
  roots.push(root);
  await mkdir(join(root, "apps", "desktop"), { recursive: true });
  await writeFile(join(root, ".gitignore"), "test-results/\n");
  await writeFile(join(root, "package.json"), `${JSON.stringify({
    name: "onepix",
    version: "0.1.0",
  }, null, 2)}\n`);
  await writeFile(join(root, "apps", "desktop", "package.json"), `${JSON.stringify({
    name: "@onepix/desktop",
    version: "0.1.0",
  }, null, 2)}\n`);
  await git(root, "init", "--quiet");
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=onePix Test",
    "-c",
    "user.email=onepix-test@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

describe("release candidate command", () => {
  it("accepts the pnpm argument separator without weakening flag parsing", () => {
    expect(parseCandidateArgs([
      "--",
      "--channel",
      "stable",
      "--output",
      "test-results/release-hardening/candidate.json",
    ])).toEqual({
      channel: "stable",
      outputPath: "test-results/release-hardening/candidate.json",
    });
  });

  it("writes deterministic canonical mode-0600 evidence for clean HEAD", async () => {
    const root = await createGitFixture();
    const firstPath = join(root, "test-results", "first.json");
    const secondPath = join(root, "test-results", "second.json");
    const now = () => new Date("2026-08-04T08:00:00.000Z");

    const first = await writeReleaseCandidate({
      channel: "stable",
      now,
      outputPath: firstPath,
      repositoryRoot: root,
    });
    const second = await writeReleaseCandidate({
      channel: "stable",
      now,
      outputPath: secondPath,
      repositoryRoot: root,
    });
    const bytes = await readFile(firstPath, "utf8");

    expect(first).toEqual(second);
    expect(first.candidate_sha).toBe(await git(root, "rev-parse", "HEAD"));
    expect(releaseCandidateManifestV1Schema.parse(first)).toEqual(first);
    expect(bytes).toBe(`${canonicalJson(first)}\n`);
    expect(await readFile(secondPath, "utf8")).toBe(bytes);
    if (process.platform !== "win32") {
      expect((await stat(firstPath)).mode & 0o777).toBe(0o600);
    }
    expect((await readdir(dirname(firstPath))).filter((entry) =>
      entry.startsWith(".onepix-release-candidate-")
    )).toEqual([]);
  });

  it("rejects dirty and malformed candidate state before writing", async () => {
    const root = await createGitFixture();
    const outputPath = join(root, "test-results", "candidate.json");
    await writeFile(join(root, "dirty.txt"), "dirty\n");

    await expect(writeReleaseCandidate({
      channel: "stable",
      now: () => new Date("2026-08-04T08:00:00.000Z"),
      outputPath,
      repositoryRoot: root,
    })).rejects.toThrow("clean committed HEAD");
    await expect(readFile(outputPath)).rejects.toThrow();
  });

  it("requires the exact v-version tag when protected tag binding is enabled", async () => {
    const root = await createGitFixture();
    const outputPath = join(root, "test-results", "candidate.json");

    await expect(writeReleaseCandidate({
      channel: "stable",
      now: () => new Date("2026-08-04T08:00:00.000Z"),
      outputPath,
      repositoryRoot: root,
      requireTag: true,
    })).rejects.toThrow("v0.1.0");

    await git(root, "tag", "v0.1.0");
    await expect(writeReleaseCandidate({
      channel: "stable",
      now: () => new Date("2026-08-04T08:00:00.000Z"),
      outputPath,
      repositoryRoot: root,
      requireTag: true,
    })).resolves.toMatchObject({ version: "0.1.0" });

    await writeFile(join(root, "revision.txt"), "second commit\n");
    await git(root, "add", "revision.txt");
    await git(
      root,
      "-c",
      "user.name=onePix Test",
      "-c",
      "user.email=onepix-test@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "second fixture commit",
    );
    await expect(writeReleaseCandidate({
      channel: "stable",
      now: () => new Date("2026-08-04T08:00:00.000Z"),
      outputPath,
      repositoryRoot: root,
      requireTag: true,
    })).rejects.toThrow("does not resolve to candidate");
  });

  it("rejects output paths outside the candidate repository", async () => {
    const root = await createGitFixture();

    await expect(writeReleaseCandidate({
      channel: "stable",
      now: () => new Date("2026-08-04T08:00:00.000Z"),
      outputPath: join(dirname(root), "escaped-candidate.json"),
      repositoryRoot: root,
    })).rejects.toThrow("inside the repository");
  });
});
