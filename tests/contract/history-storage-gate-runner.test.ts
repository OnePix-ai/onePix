import { } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable gate runner intentionally has no declaration file.
import { HISTORY_STORAGE_GATE_PHASES, runHistoryStorageGate } from "../../scripts/quality/history-storage/gate.mjs";

// @ts-expect-error Executable production scan intentionally has no declaration file.
import { scanHistoryStorageProductionSources } from "../../scripts/run-history-storage-production-scan.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("History Storage local gate runner", () => {
  it("accepts the semantic history fixture protocol in production Main", async () => {
    await expect(scanHistoryStorageProductionSources(join(import.meta.dirname, "../.."), {
      scanBaseline: async () => "pass",
    })).resolves.toBe("pass");
  });

  it.each([
    ["missing manifest", 'addBuffer("onepix-export.json"', 'addBuffer("removed.json"', "export allowlist is incomplete"],
    ["sensitive state", "", '\naddBuffer("credential.json", secret);\n', "runtime-only or sensitive state"],
  ])("rejects canonical history %s", async (_label, before, after, message) => {
    const repositoryRoot = join(import.meta.dirname, "../..");
    const target = join(repositoryRoot, "packages/node-engine/src/internal/utility/history/export-service.ts");
    let mutated = false;
    await expect(scanHistoryStorageProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        if (path !== target) return source;
        const changed = before === "" ? source + after : source.replace(before, after);
        expect(changed).not.toBe(source);
        mutated = true;
        return changed;
      },
    })).rejects.toThrow(message);
    expect(mutated).toBe(true);
  });


  it("runs the fixed local-only phases and writes candidate-bound evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-history-storage-gate-"));
    roots.push(root);
    const evidencePath = join(root, "gate.json");
    const calls: string[][] = [];
    const candidate = "a".repeat(40);
    let tick = 0;

    const result = await runHistoryStorageGate({
      evidencePath,
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(calls).toEqual(HISTORY_STORAGE_GATE_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [command, ...args],
    ));
    expect(calls.flat()).not.toContain("gh");
    expect(calls.map((call) => call.join(" ")).join("\n")).not.toMatch(
      /git\s+push|workflow[_ -]?dispatch/iu,
    );
    expect(HISTORY_STORAGE_GATE_PHASES.map(({ id }: { id: string }) => id)).toEqual([
      "formatting",
      "typecheck",
      "full-vitest",
      "import-export-security",
      "build",
      "electron-e2e",
      "production-scan",
      "package-smoke",
      "pnpm-check",
    ]);
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      gate: "history-storage",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(HISTORY_STORAGE_GATE_PHASES.length);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("stops after the first failed phase and persists the failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-history-storage-gate-"));
    roots.push(root);
    let calls = 0;

    const result = await runHistoryStorageGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "b".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => ++calls === 3 ? 7 : 0,
    });

    expect(calls).toBe(3);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toMatchObject([
      { status: "PASS" },
      { status: "PASS" },
      { exit_code: 7, status: "FAIL" },
    ]);
    expect(JSON.parse(await readFile(join(root, "gate.json"), "utf8")))
      .toMatchObject({ local_status: "LOCAL_FAIL" });
  });

  it("rejects a dirty or malformed candidate before any phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-history-storage-gate-"));
    roots.push(root);
    let calls = 0;
    const run = async () => {
      calls += 1;
      return 0;
    };

    await expect(runHistoryStorageGate({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runHistoryStorageGate({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(0);
  });

  it("uses the History Storage candidate-scoped default evidence path", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-history-storage-gate-"));
    roots.push(root);
    const candidate = "d".repeat(40);

    await runHistoryStorageGate({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    const evidencePath = join(
      root,
      "test-results",
      "history-storage",
      candidate,
      "local",
      "gate.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8")))
      .toMatchObject({ candidate, gate: "history-storage", local_status: "LOCAL_PASS" });
  });
});
