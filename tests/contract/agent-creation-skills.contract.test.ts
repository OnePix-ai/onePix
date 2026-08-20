import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { SkillRegistry } from "@onepix/skills";
import {
  ToolRegistry,
  createLibraryToolDefinitions,
  createConfigurationToolDefinitions,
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
  "configuration-management",
  "digital-human",
  "image-to-video",
  "library-management",
  "script-to-video",
];

const mediaExecution = {
  allowed_commands: [
    { id: "pipeline.execute", version: "1.0.0" },
    { id: "workspace.list", version: "1.0.0" },
    { id: "workspace.read-text", version: "1.0.0" },
    { id: "workspace.write-text", version: "1.0.0" },
  ],
  completion_artifact_kinds: ["pipeline-task"],
  max_retries: 1,
  max_turns: 8,
} as const;

const expectedExecution = {
  "action-transfer": { ...mediaExecution, worker_role: "action-transfer-worker" },
  "asset-based": { ...mediaExecution, worker_role: "asset-based-worker" },
  batch: { ...mediaExecution, worker_role: "batch-worker" },
  "configuration-management": {
    allowed_commands: [
      { id: "task-template.list", version: "1.0.0" },
      { id: "task-template.create", version: "1.0.0" },
      { id: "task-template.update", version: "1.0.0" },
      { id: "task-template.remove", version: "1.0.0" },
      { id: "render-style.list", version: "1.0.0" },
      { id: "render-style.create", version: "1.0.0" },
      { id: "render-style.update", version: "1.0.0" },
      { id: "render-style.remove", version: "1.0.0" },
      { id: "library.read", version: "1.0.0" },
      { id: "library.draft-upsert", version: "1.0.0" },
      { id: "library.change-request", version: "1.0.0" },
    ],
    completion_artifact_kinds: ["configuration-receipt"],
    max_retries: 1,
    max_turns: 8,
    worker_role: "configuration-management-worker",
  },
  "digital-human": { ...mediaExecution, worker_role: "digital-human-worker" },
  "image-to-video": { ...mediaExecution, worker_role: "image-to-video-worker" },
  "library-management": {
    allowed_commands: [
      { id: "library.read", version: "1.0.0" },
      { id: "library.draft-upsert", version: "1.0.0" },
      { id: "library.change-request", version: "1.0.0" },
    ],
    completion_artifact_kinds: ["configuration-receipt"],
    max_retries: 1,
    max_turns: 8,
    worker_role: "library-management-worker",
  },
  "script-to-video": { ...mediaExecution, worker_role: "script-to-video-worker" },
} as const;

describe("reviewed built-in Agent Skills", () => {
  test("compiles the exact canonical declarative catalog", async () => {
    const result = await compileAgentSkills({
      mode: "check",
      repositoryRoot: resolve(import.meta.dirname, "../.."),
    });

    expect(result.manifests.map(({ id }) => id)).toEqual(expectedCatalog);
    expect(Object.fromEntries(result.manifests.map((manifest) => [manifest.id, manifest.execution])))
      .toEqual(expectedExecution);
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
        ["configuration-management", undefined],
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
      ...createConfigurationToolDefinitions({
        async createRenderStyle() { throw new Error("not called"); },
        async createTaskTemplate() { throw new Error("not called"); },
        async listRenderStyles() { return { builtins: [], managed: [] }; },
        async listTaskTemplates() { return []; },
        async removeRenderStyle() { return { removed: true as const }; },
        async removeTaskTemplate() { return { removed: true as const }; },
        async updateRenderStyle() { throw new Error("not called"); },
        async updateTaskTemplate() { throw new Error("not called"); },
      }),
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
          : manifest.id === "configuration-management"
          ? "onepix.configuration-management.request.v1"
          : `onepix.execution.${manifest.id}.v1`,
      );
      expect(manifest.output_schema_id).toBe("onepix.agent.plan-candidate.v2");
      expect(manifest.retrieval_scopes).toEqual(
        manifest.id === "library-management"
          ? undefined
          : manifest.id === "configuration-management"
          ? []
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

  test("rejects every reviewed execution-policy deviation", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-agent-skills-"));
    await cp(join(repositoryRoot, "resources"), join(temporaryRoot, "resources"), { recursive: true });

    try {
      const target = join(temporaryRoot, "resources/skills/library-management.v1.json");
      const manifest = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
      manifest.execution = {
        ...expectedExecution["library-management"],
        max_turns: 7,
      };
      await writeFile(target, `${JSON.stringify(manifest)}\n`, "utf8");

      await expect(compileAgentSkills({
        acceptReviewedOutput: true,
        mode: "write",
        repositoryRoot: temporaryRoot,
      }))
        .rejects.toThrow("reviewed catalog");
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });
});
