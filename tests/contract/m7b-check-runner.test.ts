import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable check runner intentionally has no declaration file.
import { M7B_CHECK_PHASES, runM7BCheck } from "../../scripts/m7b/check.mjs";

const roots: string[] = [];
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("M7B local completion check", () => {
  it("runs the exact local-only phases and writes atomic candidate evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7b-check-"));
    roots.push(root);
    const evidencePath = join(root, "check.json");
    const calls: string[][] = [];
    const candidate = "a".repeat(40);
    let tick = 0;

    const result = await runM7BCheck({
      evidencePath,
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(M7B_CHECK_PHASES.map(({ id }: { id: string }) => id)).toEqual([
      "formatting",
      "typecheck",
      "focused-vitest",
      "build",
      "electron-e2e",
      "responsive-layout",
      "production-scan",
    ]);
    expect(calls).toEqual(M7B_CHECK_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [
        command,
        ...args,
      ],
    ));
    const commands = calls.map((call) => call.join(" ")).join("\n");
    expect(commands).not.toMatch(
      /\bgh\b|git\s+push|workflow[_ -]?dispatch|pnpm\s+test(?:\s|$)|package:current|package-smoke|curl|wget|https?:\/\//iu,
    );
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      check: "m7b",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(7);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
    expect((await readdir(dirname(evidencePath))).filter((entry) => entry.endsWith(".tmp")))
      .toEqual([]);
    if (process.platform !== "win32") {
      expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("stops on the first failed phase and persists the failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7b-check-"));
    roots.push(root);
    let calls = 0;

    const result = await runM7BCheck({
      evidencePath: join(root, "check.json"),
      inspectCandidate: async () => ({ candidate: "b".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => ++calls === 3 ? 9 : 0,
    });

    expect(calls).toBe(3);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toMatchObject([
      { status: "PASS" },
      { status: "PASS" },
      { exit_code: 9, status: "FAIL" },
    ]);
    expect(JSON.parse(await readFile(join(root, "check.json"), "utf8")))
      .toMatchObject({ local_status: "LOCAL_FAIL" });
  });

  it("rejects dirty and malformed candidates before running commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7b-check-"));
    roots.push(root);
    let calls = 0;
    const run = async () => {
      calls += 1;
      return 0;
    };

    await expect(runM7BCheck({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runM7BCheck({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(0);
  });

  it("uses the clean HEAD as the default candidate scope and shell-free spawn", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7b-check-"));
    roots.push(root);
    const candidate = "d".repeat(40);

    await runM7BCheck({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    const evidencePath = join(
      root,
      "test-results",
      "m7b",
      candidate,
      "local",
      "check.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8")))
      .toMatchObject({ candidate, check: "m7b", local_status: "LOCAL_PASS" });
    const source = await readFile(
      join(repositoryRoot, "scripts", "m7b", "check.mjs"),
      "utf8",
    );
    expect(source).toMatch(/spawn\([\s\S]*?shell:\s*false/u);
    expect(source).toMatch(/writeFile\([\s\S]*?mode:\s*0o600/u);
    expect(source).toMatch(/rename\(temporary, path\)/u);
  });
});
