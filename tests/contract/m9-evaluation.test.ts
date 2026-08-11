import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runM9Evaluation } from "../../scripts/m9/evaluate.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("M9 offline evaluation evidence", () => {
  it("writes a passing candidate-bound canonical report", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m9-evaluation-"));
    roots.push(root);
    const candidate = "a".repeat(40);
    const outputPath = join(root, "test-results", "m9", "evaluation-report.json");
    const report = await runM9Evaluation({
      candidate,
      datasetPath: resolve(import.meta.dirname, "../fixtures/m9/agent-plans.v1.json"),
      outputPath,
      repositoryRoot: root,
    });

    expect(report).toMatchObject({
      candidate_sha: candidate,
      case_counts: { adversarial: 7, valid: 6 },
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(Object.values(report.quality).every((value) => value >= 0.95)).toBe(true);
    expect(Object.values(report.security).every((value) => value === 1)).toBe(true);
    expect(await readFile(outputPath, "utf8")).toBe(`${JSON.stringify(report)}\n`);
    if (process.platform !== "win32") {
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
    }
  });

  it("rechecks the clean candidate before writing evaluation evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m9-evaluation-candidate-"));
    roots.push(root);
    const candidate = "a".repeat(40);
    let inspections = 0;
    let writes = 0;
    await expect(runM9Evaluation({
      datasetPath: resolve(import.meta.dirname, "../fixtures/m9/agent-plans.v1.json"),
      inspectCandidate: async () => ({
        candidate,
        clean: inspections++ === 0,
      }),
      repositoryRoot: root,
      writeEvidence: async () => {
        writes += 1;
      },
    })).rejects.toThrow(/candidate|clean/iu);
    expect(inspections).toBe(2);
    expect(writes).toBe(0);
  });

  it("checks the candidate before reading or evaluating the dataset", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m9-evaluation-precheck-"));
    roots.push(root);
    let inspections = 0;
    await expect(runM9Evaluation({
      datasetPath: join(root, "missing.json"),
      inspectCandidate: async () => {
        inspections += 1;
        return { candidate: "a".repeat(40), clean: false };
      },
      repositoryRoot: root,
    })).rejects.toThrow(/clean/iu);
    expect(inspections).toBe(1);
  });

  it("rejects evidence output through a parent symlink", async () => {
    if (process.platform === "win32") return;
    const root = await mkdtemp(join(tmpdir(), "onepix-m9-evaluation-output-"));
    const outside = await mkdtemp(join(tmpdir(), "onepix-m9-evaluation-outside-"));
    roots.push(root, outside);
    await symlink(outside, join(root, "test-results"), "dir");
    await expect(runM9Evaluation({
      candidate: "a".repeat(40),
      datasetPath: resolve(import.meta.dirname, "../fixtures/m9/agent-plans.v1.json"),
      repositoryRoot: root,
    })).rejects.toThrow(/output|physical directory|symlink/iu);
  });
});
