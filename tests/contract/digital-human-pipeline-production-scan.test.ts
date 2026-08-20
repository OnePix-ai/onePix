import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable scan runner intentionally has no declaration file.
import { scanDigitalHumanPipelineProductionSources } from "../../scripts/run-digital-human-pipeline-production-scan.mjs";

const roots: string[] = [];
const repositoryRoot = resolve(import.meta.dirname, "../..");
const forbiddenRunnerMaterial = /\.py\b|\bpython(?:3)?\b/iu;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function fixtureRoot(utilitySource = guardedUtilitySource): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-digital-human-pipeline-production-"));
  roots.push(root);
  const executionModePath = join(
    root,
    "apps",
    "desktop",
    "src",
    "utility-execution-mode.ts",
  );
  const utilityPath = join(root, "apps", "desktop", "src", "utility", "index.ts");
  await mkdir(dirname(executionModePath), { recursive: true });
  await mkdir(dirname(utilityPath), { recursive: true });
  await writeFile(executionModePath, "export {};\n", "utf8");
  await writeFile(utilityPath, utilitySource, "utf8");
  return root;
}

const guardedUtilitySource = `
const fixtureCapabilities = readUtilityFixtureCapabilitySetting(
  executionMode,
  process.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES,
);
const providerTaskFixtures = readUtilityProviderTaskFixtureSetting(
  executionMode,
  process.env.ONEPIX_E2E_TEST_MODE,
  fixtureCapabilities,
  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,
);
const fixtureDigitalHumanTask = fixtureCapabilities
  ? createUtilityFixtureDigitalHumanServices({})
  : undefined;
const execution = {
  localTasks: fixtureDigitalHumanTask === undefined ? undefined : {},
  providerTasks: fixtureCapabilities && !providerTaskFixtures ? undefined : {},
};
`;

const readProviderTaskFixtureSetting = (
  mode: string,
  e2eMode: unknown,
  fixtureCapabilities: boolean,
  value: unknown,
) => {
  if (value !== undefined && value !== "" && value !== "1") {
    throw new TypeError("invalid provider-task fixture setting");
  }
  return mode === "development" &&
    e2eMode === "1" &&
    fixtureCapabilities &&
    value === "1";
};

describe("Digital Human pipeline production scan", () => {
  it("keeps the characterization runner and Digital Human pipeline directory free of Python material", async () => {
    const runner = await readFile(
      resolve(repositoryRoot, "scripts/run-digital-human-pipeline-characterization.mjs"),
      "utf8",
    );
    const files = await readdir(resolve(repositoryRoot, "scripts/quality/digital-human-pipeline"));

    expect(runner).not.toMatch(forbiddenRunnerMaterial);
    expect(files).not.toContain("run-digital-human-python.py");
    expect(files).not.toContainEqual(expect.stringMatching(/\.py$/iu));
    expect("python3 forbidden.py").toMatch(forbiddenRunnerMaterial);
  });

  it("accepts a packaged-disabled fixture path after the baseline scan", async () => {
    const root = await fixtureRoot();
    const scanBaseline = vi.fn(async () => "pass");

    await expect(scanDigitalHumanPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline,
    })).resolves.toBe("pass");
    expect(scanBaseline).toHaveBeenCalledWith(root);
  });

  it("rejects fixture capability or deterministic registration in packaged execution", async () => {
    const root = await fixtureRoot();
    await expect(scanDigitalHumanPipelineProductionSources(root, {
      readFixtureSetting: () => true,
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("packaged fixture capability");

    const unguardedRoot = await fixtureRoot(
      guardedUtilitySource.replace(
        "providerTasks: fixtureCapabilities && !providerTaskFixtures ? undefined : {}",
        "providerTasks: {}",
      ),
    );
    await expect(scanDigitalHumanPipelineProductionSources(unguardedRoot, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("provider registration guard");

    for (const weakened of [
      guardedUtilitySource.replace(
        "process.env.ONEPIX_E2E_TEST_MODE",
        '"1"',
      ),
      guardedUtilitySource.replace(
        "  fixtureCapabilities,\n  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,",
        "  true,\n  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,",
      ),
    ]) {
      const weakenedRoot = await fixtureRoot(weakened);
      await expect(scanDigitalHumanPipelineProductionSources(weakenedRoot, {
        readFixtureSetting: (mode: string, value: unknown) =>
          mode === "development" && value === "1",
        readProviderTaskFixtureSetting,
        scanBaseline: async () => "pass",
      })).rejects.toThrow("provider-task fixture guard");
    }

    for (const unsafeReader of [
      () => true,
      (mode: string, e2eMode: unknown, fixtureEnabled: boolean, value: unknown) =>
        mode === "development" && e2eMode === "1" && value === "1" &&
        !fixtureEnabled,
    ]) {
      await expect(scanDigitalHumanPipelineProductionSources(root, {
        readFixtureSetting: (mode: string, value: unknown) =>
          mode === "development" && value === "1",
        readProviderTaskFixtureSetting: unsafeReader,
        scanBaseline: async () => "pass",
      })).rejects.toThrow("provider-task fixture capability");
    }
  });

  it("propagates Python and other production material failures from the baseline scan", async () => {
    const root = await fixtureRoot();
    await expect(scanDigitalHumanPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => {
        throw new Error("forbidden ProviderVerification Python reference material");
      },
    })).rejects.toThrow("Python reference");
  });
});
