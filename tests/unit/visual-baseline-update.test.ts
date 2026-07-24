import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  recoverDirectorySwap,
  replaceDirectoryWithRollback,
} from "../../scripts/visual-baseline-swap.mjs";

const script = resolve("scripts/update-visual-baselines.mjs");

function run(
  args: readonly string[],
  acceptVisuals: string | undefined,
  environment: Readonly<Record<string, string>> = {},
): ReturnType<typeof spawnSync> {
  const env = { ...process.env };
  delete env.ONEPIX_VISUAL_TEMPLATE_ID;
  if (acceptVisuals === undefined) {
    delete env.ONEPIX_ACCEPT_VISUALS;
  } else {
    env.ONEPIX_ACCEPT_VISUALS = acceptVisuals;
  }
  Object.assign(env, environment);
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env,
  });
}

describe("visual baseline update policy", () => {
  it("requires explicit review acceptance", () => {
    const result = run(["--platform", currentPlatform()], undefined);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ONEPIX_ACCEPT_VISUALS=1");
  });

  it("requires exactly one supported platform argument", () => {
    const missing = run([], "1");
    const invalid = run(["--platform", "linux"], "1");

    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("--platform macos|windows");
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toContain("--platform macos|windows");
  });

  it("rejects a baseline platform that does not match the host", () => {
    const requested = currentPlatform() === "macos" ? "windows" : "macos";
    const result = run(["--platform", requested], "1");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("does not match current");
  });

  it("accepts pnpm's passthrough separator before validating the host", () => {
    const requested = currentPlatform() === "macos" ? "windows" : "macos";
    const result = run(["--", "--platform", requested], "1");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("does not match current");
  });

  it("rejects focused-template debug mode before any baseline update", () => {
    const requested = currentPlatform() === "macos" ? "windows" : "macos";
    const result = run(["--platform", requested], "1", {
      ONEPIX_VISUAL_TEMPLATE_ID: "onepix.1080x1920.static-default",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ONEPIX_VISUAL_TEMPLATE_ID");
  });

  it("launches pnpm through cmd.exe on Windows", async () => {
    const source = await readFile(script, "utf8");

    expect(source).toContain('env.ComSpec ?? env.COMSPEC ?? "cmd.exe"');
    expect(source).toContain('"/d", "/s", "/c", "pnpm.cmd"');
    expect(source).not.toContain(
      'process.platform === "win32" ? "pnpm.cmd" : "pnpm"',
    );
  });

  it("restores the reviewed directory when staged installation fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-visual-swap-"));
    const targetRoot = join(root, "macos");
    const stagedRoot = join(root, "staged");
    const backupRoot = join(root, "backup");
    await Promise.all([
      mkdir(targetRoot),
      mkdir(stagedRoot),
    ]);
    await Promise.all([
      writeFile(join(targetRoot, "manifest.json"), "reviewed\n"),
      writeFile(join(stagedRoot, "manifest.json"), "candidate\n"),
    ]);

    try {
      await expect(
        replaceDirectoryWithRollback(
          { backupRoot, stagedRoot, targetRoot },
          {
            rename: async (source, destination) => {
              if (source === stagedRoot) {
                throw new Error("injected staged install failure");
              }
              await rename(source, destination);
            },
            rm,
          },
        ),
      ).rejects.toThrow("injected staged install failure");
      await expect(
        readFile(join(targetRoot, "manifest.json"), "utf8"),
      ).resolves.toBe("reviewed\n");
      await expect(
        readFile(join(stagedRoot, "manifest.json"), "utf8"),
      ).resolves.toBe("candidate\n");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("preserves a failed rollback and recovers it on the next update", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-visual-recovery-"));
    const temporaryRoot = join(root, ".update-candidate");
    const targetRoot = join(root, "macos");
    const stagedRoot = join(temporaryRoot, "macos");
    const backupRoot = join(root, ".macos-reviewed-backup");
    await Promise.all([
      mkdir(targetRoot),
      mkdir(stagedRoot, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(targetRoot, "manifest.json"), "reviewed\n"),
      writeFile(join(stagedRoot, "manifest.json"), "candidate\n"),
    ]);
    let injectedFailures = 0;

    try {
      await expect(
        replaceDirectoryWithRollback(
          { backupRoot, stagedRoot, targetRoot },
          {
            rename: async (source, destination) => {
              if (
                source === stagedRoot ||
                (source === backupRoot && injectedFailures > 0)
              ) {
                injectedFailures += 1;
                throw new Error(`injected rename failure ${injectedFailures}`);
              }
              await rename(source, destination);
            },
            rm,
          },
        ),
      ).rejects.toThrow("installation and rollback failed");
      await rm(temporaryRoot, { force: true, recursive: true });
      await expect(
        readFile(join(backupRoot, "manifest.json"), "utf8"),
      ).resolves.toBe("reviewed\n");

      await recoverDirectorySwap({ backupRoot, targetRoot });

      await expect(
        readFile(join(targetRoot, "manifest.json"), "utf8"),
      ).resolves.toBe("reviewed\n");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

function currentPlatform(): "macos" | "windows" {
  return process.platform === "win32" ? "windows" : "macos";
}
