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
    "packages",
    "node-engine",
    "src",
    "internal",
    "utility-execution-mode.ts",
  );
  const utilityPath = join(root, "packages", "node-engine", "src", "internal", "utility", "assembly.ts");
  await mkdir(dirname(executionModePath), { recursive: true });
  await mkdir(dirname(utilityPath), { recursive: true });
  await writeFile(executionModePath, "export {};\n", "utf8");
  await writeFile(utilityPath, utilitySource, "utf8");
  return root;
}

const guardedUtilitySource = await readFile(resolve(
  repositoryRoot, "packages/node-engine/src/internal/utility/assembly.ts",
), "utf8");

const readProviderTaskFixtureSetting = (
  mode: string,
  e2eMode: unknown,
  fixtureCapabilities: boolean,
  value: unknown,
) => {
  if (mode !== "development" || e2eMode !== "1" || !fixtureCapabilities) return false;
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
        "digitalHumanTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureDigitalHumanTask",
        "digitalHumanTaskServices: fixtureDigitalHumanTask",
      ),
    );
    await expect(scanDigitalHumanPipelineProductionSources(unguardedRoot, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("provider registration guard");

    for (const [before, after] of [
      [
        "  process.env.ONEPIX_E2E_TEST_MODE,\n  fixtureCapabilities,\n  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,",
        '  "1",\n  fixtureCapabilities,\n  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,',
      ],
      [
        "  fixtureCapabilities,\n  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,",
        "  true,\n  process.env.ONEPIX_PROVIDER_TASK_FIXTURES,",
      ],
    ]) {
      const weakened = guardedUtilitySource.replace(before!, after!);
      expect(weakened).not.toBe(guardedUtilitySource);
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

  it.each([
    ["forced local fixture setting", "process.env.ONEPIX_LOCAL_TASK_FIXTURES", '"1"', "local-task fixture isolation guard"],
    ["unvalidated frame cuts", "frameCutInputSchema.safeParse(input).success", "true", "local-task fixture isolation guard"],
    ["frame cuts routed for another pipeline", 'id==="creation.compose" && version==="1.0.0"', 'version==="1.0.0"', "local-task fixture isolation guard"],
    ["frame cuts routed to a fixture", "return frameCuts.task;", "return fixtureDigitalHumanTask;", "local-task fixture isolation guard"],
    ["disabled local fixture bypass", "digitalHumanTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureDigitalHumanTask", "digitalHumanTaskServices: true && !providerTaskFixtures && fixtureDigitalHumanTask", "provider registration guard"],
    ["provider-task fixture bypass", "digitalHumanTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureDigitalHumanTask", "digitalHumanTaskServices: localTaskFixtures && true && fixtureDigitalHumanTask", "provider registration guard"],
    ["replaced retained lease", "digitalHumanTaskServices.create(lease)", 'digitalHumanTaskServices.create({...lease, pipeline_version:"2.0.0"})', "provider registration guard"],
  ])("rejects %s at the canonical provider factory", async (_label, before, after, message) => {
    const changed = guardedUtilitySource.replace(before, after);
    expect(changed).not.toBe(guardedUtilitySource);
    const root = await fixtureRoot(changed);
    await expect(scanDigitalHumanPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow(message);
  });

  it("accepts both validated frame cuts and the original composition route in the canonical owner", async () => {
    const source = await readFile(resolve(
      repositoryRoot,
      "packages/node-engine/src/internal/utility/assembly.ts",
    ), "utf8");
    expect(source).toContain("const composition = creationCompositionLocal.create(id, version);");
    const root = await fixtureRoot(source);
    await expect(scanDigitalHumanPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).resolves.toBe("pass");
  });

  it.each([
    ["action-transfer", "fixtureActionTransferTask"],
    ["image-to-video", "fixtureImageToVideoTask"],
    ["digital-human", "fixtureDigitalHumanTask"],
  ])("rejects an early %s fixture return while retaining the original composition call", async (id, fixture) => {
    const guard = "const composition = creationCompositionLocal.create(id, version);";
    const changed = guardedUtilitySource.replace(
      guard,
      'if (id === "' + id + '") return ' + fixture + ";\n      " + guard,
    );
    expect(changed).not.toBe(guardedUtilitySource);
    expect(changed).toContain(guard);
    expect(changed).toContain("const composition = creationCompositionLocal.create(id, version);");
    const root = await fixtureRoot(changed);
    await expect(scanDigitalHumanPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("local-task fixture isolation guard");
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
