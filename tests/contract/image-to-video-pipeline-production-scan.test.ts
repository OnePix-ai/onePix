import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable scan runner intentionally has no declaration file.
import { scanImageToVideoPipelineProductionSources } from "../../scripts/run-image-to-video-pipeline-production-scan.mjs";

const roots: string[] = [];
const repositoryRoot = resolve(import.meta.dirname, "../..");
const forbiddenRunnerMaterial = /\.py\b|\bpython(?:3)?\b/iu;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function fixtureRoot(utilitySource = guardedUtilitySource): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-image-to-video-pipeline-production-"));
  roots.push(root);
  const utilityPath = join(root, "packages", "node-engine", "src", "internal", "utility", "assembly.ts");
  await mkdir(dirname(utilityPath), { recursive: true });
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

describe("Image-to-Video pipeline production scan", () => {
  it("keeps the characterization runner and Image-to-Video pipeline directory free of Python material", async () => {
    const runner = await readFile(
      resolve(repositoryRoot, "scripts/run-image-to-video-pipeline-characterization.mjs"),
      "utf8",
    );
    const files = await readdir(resolve(repositoryRoot, "scripts/quality/image-to-video-pipeline"));

    expect(runner).not.toMatch(forbiddenRunnerMaterial);
    expect(files).not.toContain("run-image-to-video-python.py");
    expect(files).not.toContainEqual(expect.stringMatching(/\.py$/iu));
    expect("python3 forbidden.py").toMatch(forbiddenRunnerMaterial);
  });

  it("accepts a packaged-disabled I2V fixture path after the Digital Human pipeline baseline", async () => {
    const root = await fixtureRoot();
    const scanBaseline = vi.fn(async () => "pass");

    await expect(scanImageToVideoPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline,
    })).resolves.toBe("pass");
    expect(scanBaseline).toHaveBeenCalledWith(root);
  });

  it("rejects an unguarded I2V fixture or provider registration", async () => {
    const fixtureRootPath = await fixtureRoot(
      guardedUtilitySource.replace(
        "const fixtureVideoBytes = fixtureCapabilities",
        "const fixtureVideoBytes = true",
      ),
    );
    await expect(scanImageToVideoPipelineProductionSources(fixtureRootPath, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("fixture media guard");

    const providerRoot = await fixtureRoot(
      guardedUtilitySource.replace(
        "imageToVideoTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureImageToVideoTask",
        "imageToVideoTaskServices: fixtureImageToVideoTask",
      ),
    );
    await expect(scanImageToVideoPipelineProductionSources(providerRoot, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("provider registration guard");

    const weakenedProviderTaskRoot = await fixtureRoot(
      guardedUtilitySource.replace(
        "process.env.ONEPIX_PROVIDER_TASK_FIXTURES",
        '"1"',
      ),
    );
    await expect(scanImageToVideoPipelineProductionSources(
      weakenedProviderTaskRoot,
      {
        readFixtureSetting: (mode: string, value: unknown) =>
          mode === "development" && value === "1",
        readProviderTaskFixtureSetting,
        scanBaseline: async () => "pass",
      },
    )).rejects.toThrow("provider-task fixture guard");
  });

  it.each([
    ["forced local fixture setting", "process.env.ONEPIX_LOCAL_TASK_FIXTURES", '"1"', "local-task fixture isolation guard"],
    ["disabled local fixture bypass", "imageToVideoTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureImageToVideoTask", "imageToVideoTaskServices: true && !providerTaskFixtures && fixtureImageToVideoTask", "provider registration guard"],
    ["provider-task fixture bypass", "imageToVideoTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureImageToVideoTask", "imageToVideoTaskServices: localTaskFixtures && true && fixtureImageToVideoTask", "provider registration guard"],
    ["replaced retained lease", "imageToVideoTaskServices.create(lease)", 'imageToVideoTaskServices.create({...lease, pipeline_version:"2.0.0"})', "provider registration guard"],
  ])("rejects %s at the canonical provider factory", async (_label, before, after, message) => {
    const changed = guardedUtilitySource.replace(before, after);
    expect(changed).not.toBe(guardedUtilitySource);
    const root = await fixtureRoot(changed);
    await expect(scanImageToVideoPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow(message);
  });

  it("accepts the original composition route in the actual canonical owner", async () => {
    const source = await readFile(resolve(
      repositoryRoot,
      "packages/node-engine/src/internal/utility/assembly.ts",
    ), "utf8");
    expect(source).toContain("const composition = creationCompositionLocal.create(id, version);");
    const root = await fixtureRoot(source);
    await expect(scanImageToVideoPipelineProductionSources(root, {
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
    await expect(scanImageToVideoPipelineProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      readProviderTaskFixtureSetting,
      scanBaseline: async () => "pass",
    })).rejects.toThrow("local-task fixture isolation guard");
  });

  it("propagates Python, fixture, secret, and URL failures from the baseline", async () => {
    const root = await fixtureRoot();
    for (const message of [
      "forbidden ProviderVerification Python reference material",
      "forbidden Digital Human pipeline deterministic fixture material",
      "forbidden ProviderVerification secret key material",
      "forbidden Speech providers URL material",
    ]) {
      await expect(scanImageToVideoPipelineProductionSources(root, {
        readFixtureSetting: (mode: string, value: unknown) =>
          mode === "development" && value === "1",
        readProviderTaskFixtureSetting,
        scanBaseline: async () => {
          throw new Error(message);
        },
      })).rejects.toThrow(message);
    }
  });
});
