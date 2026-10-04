import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error Executable production scan intentionally has no declaration file.
import { scanActionTransferPipelineProductionSources } from "../../scripts/run-action-transfer-pipeline-production-scan.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const forbiddenRunnerMaterial = /\.py\b|\bpython(?:3)?\b/iu;

describe("Action Transfer pipeline production scan", () => {
  it("accepts the current provider-task fixture guard", async () => {
    await expect(scanActionTransferPipelineProductionSources(repositoryRoot))
      .resolves.toBe("pass");
  });

  it("keeps the characterization runner and Action Transfer pipeline directory free of Python material", async () => {
    const runner = await readFile(
      resolve(repositoryRoot, "scripts/run-action-transfer-pipeline-characterization.mjs"),
      "utf8",
    );
    const files = await readdir(resolve(repositoryRoot, "scripts/quality/action-transfer-pipeline"));

    expect(runner).not.toMatch(forbiddenRunnerMaterial);
    expect(files).not.toContain("run-action-transfer-python.py");
    expect(files).not.toContainEqual(expect.stringMatching(/\.py$/iu));
    expect("python3 forbidden.py").toMatch(forbiddenRunnerMaterial);
  });
});
