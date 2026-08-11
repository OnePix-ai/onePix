import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable scan runner intentionally has no declaration file.
import { scanM6CProductionSources } from "../../scripts/run-m6c-production-scan.mjs";

const roots: string[] = [];
const repositoryRoot = resolve(import.meta.dirname, "../..");
const forbiddenRunnerMaterial = /\.py\b|\bpython(?:3)?\b/iu;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function fixtureRoot(utilitySource = guardedUtilitySource): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-m6c-production-"));
  roots.push(root);
  const utilityPath = join(root, "apps", "desktop", "src", "utility", "index.ts");
  await mkdir(dirname(utilityPath), { recursive: true });
  await writeFile(utilityPath, utilitySource, "utf8");
  return root;
}

const guardedUtilitySource = `
const fixtureCapabilities = readUtilityFixtureCapabilitySetting(
  executionMode,
  process.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES,
);
const fixtureVideoBytes = fixtureCapabilities
  ? new Uint8Array(readFileSync("input.mp4"))
  : undefined;
const imageToVideoTaskServices = createUtilityImageToVideoTaskServiceFactory({});
const fixtureImageToVideoTask = fixtureVideoBytes === undefined
  ? undefined
  : Object.freeze({
      definition: createImageToVideoDefinition(),
      services: createUtilityFixtureImageToVideoServices({}),
    });
const execution = {
  localTasks: fixtureImageToVideoTask === undefined
    ? undefined
    : { create(id) { if (id === "image-to-video") return fixtureImageToVideoTask; } },
  providerTasks: fixtureCapabilities
    ? undefined
    : { imageToVideoTaskServices },
};
`;

describe("M6C production scan", () => {
  it("keeps the characterization runner and M6C directory free of Python material", async () => {
    const runner = await readFile(
      resolve(repositoryRoot, "scripts/run-m6c-characterization.mjs"),
      "utf8",
    );
    const files = await readdir(resolve(repositoryRoot, "scripts/m6c"));

    expect(runner).not.toMatch(forbiddenRunnerMaterial);
    expect(files).not.toContain("run-image-to-video-python.py");
    expect(files).not.toContainEqual(expect.stringMatching(/\.py$/iu));
    expect("python3 forbidden.py").toMatch(forbiddenRunnerMaterial);
  });

  it("accepts a packaged-disabled I2V fixture path after the M6B baseline", async () => {
    const root = await fixtureRoot();
    const scanBaseline = vi.fn(async () => "pass");

    await expect(scanM6CProductionSources(root, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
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
    await expect(scanM6CProductionSources(fixtureRootPath, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      scanBaseline: async () => "pass",
    })).rejects.toThrow("fixture media guard");

    const providerRoot = await fixtureRoot(
      guardedUtilitySource.replace(
        "providerTasks: fixtureCapabilities\n    ? undefined\n    : { imageToVideoTaskServices }",
        "providerTasks: { imageToVideoTaskServices }",
      ),
    );
    await expect(scanM6CProductionSources(providerRoot, {
      readFixtureSetting: (mode: string, value: unknown) =>
        mode === "development" && value === "1",
      scanBaseline: async () => "pass",
    })).rejects.toThrow("provider registration guard");
  });

  it("propagates Python, fixture, secret, and URL failures from the baseline", async () => {
    const root = await fixtureRoot();
    for (const message of [
      "forbidden ProviderVerification Python reference material",
      "forbidden M6B deterministic fixture material",
      "forbidden ProviderVerification secret key material",
      "forbidden Speech providers URL material",
    ]) {
      await expect(scanM6CProductionSources(root, {
        readFixtureSetting: (mode: string, value: unknown) =>
          mode === "development" && value === "1",
        scanBaseline: async () => {
          throw new Error(message);
        },
      })).rejects.toThrow(message);
    }
  });
});
