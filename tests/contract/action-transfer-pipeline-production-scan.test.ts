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
  // Includes the inherited whole-repository native evidence scan, not only
  // the local routing checks below (44 seconds on the development host).
  }, 90_000);

  it.each([
    ["local fixture bypass", "actionTransferTaskServices: localTaskFixtures && !providerTaskFixtures", "actionTransferTaskServices: true && !providerTaskFixtures", "provider registration guard"],
    ["provider fixture bypass", "actionTransferTaskServices: localTaskFixtures && !providerTaskFixtures", "actionTransferTaskServices: localTaskFixtures && true", "provider registration guard"],
    ["provider registration", "actionTransferTaskServices: localTaskFixtures && !providerTaskFixtures && fixtureActionTransferTask", "actionTransferTaskServices: fixtureActionTransferTask", "provider registration guard"],
    ["original factory bypass", "...actionTransferTaskServices.create(lease)", "...fixtureActionTransferTask", "provider registration guard"],
    ["retained lease replacement", "actionTransferTaskServices.create(lease)", "actionTransferTaskServices.create({...lease})", "provider registration guard"],
    ["production definition replacement", "services:fixtureActionTransferTask.services", "services:fixtureActionTransferTask.services,definition:fixtureActionTransferTask.definition", "provider registration guard"],
    ["unguarded production fallback", ": actionTransferTaskServices,", ": fixtureActionTransferTask,", "provider registration guard"],
    ["fixture catalog", "runtimeProviderHost = fixtureCapabilities", "runtimeProviderHost = true", "fixture catalog guard"],
    ["Python registration", "", '\nconst forbidden = "run-action-transfer-python";\n', "Python characterization"],
  ])("rejects canonical %s", async (_label, before, after, message) => {
    const target = resolve(repositoryRoot, "packages/node-engine/src/internal/utility/assembly.ts");
    let mutated = false;
    await expect(scanActionTransferPipelineProductionSources(repositoryRoot, {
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

  it("accepts the original composition route in the canonical local task owner", async () => {
    const source = await readFile(resolve(
      repositoryRoot,
      "packages/node-engine/src/internal/utility/assembly.ts",
    ), "utf8");
    expect(source).toContain("const composition = creationCompositionLocal.create(id, version);");
    await expect(scanActionTransferPipelineProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
    })).resolves.toBe("pass");
  });

  it.each(["assetBased", "digitalHuman", "imageToVideo"].flatMap(kind => [
    [kind, "isolation flag"], [kind, "retained lease"],
  ]))("rejects the remaining %s factory's changed %s", async (kind, fault) => {
    const target = resolve(repositoryRoot, "packages/node-engine/src/internal/utility/assembly.ts");
    const service = `${kind}TaskServices`, fixture = `fixture${kind[0]!.toUpperCase()}${kind.slice(1)}Task`;
    let mutated = false;
    await expect(scanActionTransferPipelineProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        if (path !== target) return source;
        const changed = fault === "isolation flag"
          ? source.replace(`${service}: localTaskFixtures && !providerTaskFixtures && ${fixture}`, `${service}: true && !providerTaskFixtures && ${fixture}`)
          : source.replace(`${service}.create(lease)`, `${service}.create({...lease})`);
        expect(changed).not.toBe(source); mutated = true; return changed;
      },
    })).rejects.toThrow("provider registration guard");
    expect(mutated).toBe(true);
  });

  it.each([
    ["action-transfer", "fixtureActionTransferTask"],
    ["image-to-video", "fixtureImageToVideoTask"],
    ["digital-human", "fixtureDigitalHumanTask"],
  ])("rejects an early %s fixture return while retaining the original composition call", async (id, fixture) => {
    const target = resolve(repositoryRoot, "packages/node-engine/src/internal/utility/assembly.ts");
    let mutated = false;
    await expect(scanActionTransferPipelineProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        if (path !== target) return source;
        const guard = "const composition = creationCompositionLocal.create(id, version);";
        const changed = source.replace(
          guard,
          'if (id === "' + id + '") return ' + fixture + ";\n      " + guard,
        );
        expect(changed).not.toBe(source);
        expect(changed).toContain(guard);
        expect(changed).toContain("const composition = creationCompositionLocal.create(id, version);");
        mutated = true;
        return changed;
      },
    })).rejects.toThrow("local-task fixture isolation guard");
    expect(mutated).toBe(true);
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
