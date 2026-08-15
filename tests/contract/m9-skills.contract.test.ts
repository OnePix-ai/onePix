import { resolve } from "node:path";

import { SkillRegistry } from "@onepix/skills";
import {
  ToolRegistry,
  createLibraryToolDefinitions,
  createMediaToolDefinitions,
} from "@onepix/tools";
import { describe, expect, test } from "vitest";

import {
  compileAgentSkills,
  scanExecutableSyntax,
} from "../../scripts/compile-agent-skills.mjs";

const expectedCatalog = [
  "action-transfer",
  "asset-based",
  "batch",
  "digital-human",
  "image-to-video",
  "library-management",
  "script-to-video",
];

describe("reviewed built-in Agent Skills", () => {
  test("compiles the exact canonical declarative catalog", async () => {
    const result = await compileAgentSkills({
      mode: "check",
      repositoryRoot: resolve(import.meta.dirname, "../.."),
    });

    expect(result.manifests.map(({ id }) => id)).toEqual(expectedCatalog);
    expect(result.manifests.every((manifest) => manifest.version === "1.0.0"))
      .toBe(true);
    expect(result.manifests.every((manifest) =>
      manifest.approval_policy === "explicit-before-start"
    )).toBe(true);
    expect(result.manifests.map((manifest) => [manifest.id, manifest.pipeline?.id]))
      .toEqual([
        ["action-transfer", "action-transfer"],
        ["asset-based", "asset-based"],
        ["batch", "standard"],
        ["digital-human", "digital-human"],
        ["image-to-video", "image-to-video"],
        ["library-management", undefined],
        ["script-to-video", "standard"],
      ]);
    expect(scanExecutableSyntax(result.manifests)).toEqual([]);
  });

  test("resolves every allowlisted Tool against the production metadata registry", async () => {
    const result = await compileAgentSkills({
      mode: "check",
      repositoryRoot: resolve(import.meta.dirname, "../.."),
    });
    const tools = new ToolRegistry([
      ...createMediaToolDefinitions(),
      ...createLibraryToolDefinitions({
        async list() {
          return [];
        },
        async mutate(input) {
          return { record_id: input.record_id, status: "conflict" };
        },
      }),
    ]);
    const registry = new SkillRegistry(tools, result.manifests);

    expect(registry.list().map(({ id }) => id)).toEqual(expectedCatalog);
    expect(result.manifests.every((manifest) =>
      manifest.allowed_tools.every((tool) => tools.resolve(tool) !== undefined)
    )).toBe(true);
  });

  test("pins schema IDs, retrieval scope categories, and approval boundaries", async () => {
    const result = await compileAgentSkills({
      mode: "check",
      repositoryRoot: resolve(import.meta.dirname, "../.."),
    });

    for (const manifest of result.manifests) {
      expect(manifest.input_schema_id).toBe(
        manifest.id === "library-management"
          ? "onepix.library-management.request.v1"
          : `onepix.execution.${manifest.id}.v1`,
      );
      expect(manifest.output_schema_id).toBe("onepix.agent.plan-candidate.v2");
      expect(manifest.retrieval_scopes).toEqual(
        manifest.id === "library-management"
          ? undefined
          : ["run", "project", "user", "episodic"],
      );
      expect(manifest.schema_version).toBe(1);
      expect(manifest.plan_template).toContain("approval");
    }
  });

  test("requires explicit reviewed-output acceptance for every write entrypoint", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");
    await expect(compileAgentSkills({ mode: "write", repositoryRoot }))
      .rejects.toThrow("accept-reviewed-output");
    expect(scanExecutableSyntax([{ instructions: "require('node:fs')" }]))
      .toEqual(["0.instructions"]);
  });
});
