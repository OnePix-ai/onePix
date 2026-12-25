import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { SkillRegistry } from "@onepix/skills";
import {
  ToolRegistry,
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
  "asset-preparation",
  "audio-transcription",
  "batch",
  "digital-human",
  "image-to-video",
  "script-to-video",
  "series-production",
  "short-drama",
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
  "asset-preparation": { ...mediaExecution, worker_role: "asset-preparation-worker" },
  "short-drama": { ...mediaExecution, worker_role: "short-drama-worker" },
  "series-production": { ...mediaExecution, worker_role: "series-production-worker" },
  "audio-transcription": {
    allowed_commands: [
      { id: "pipeline.execute", version: "1.0.0" },
    ],
    completion_artifact_kinds: ["pipeline-task"],
    max_retries: 1,
    max_turns: 8,
    worker_role: "audio-transcription-worker",
  },
  batch: { ...mediaExecution, worker_role: "batch-worker" },

  "digital-human": { ...mediaExecution, worker_role: "digital-human-worker" },
  "image-to-video": { ...mediaExecution, worker_role: "image-to-video-worker" },

  "script-to-video": { ...mediaExecution, worker_role: "script-to-video-worker" },
} as const;

async function copySkillCompilerResources(
  repositoryRoot: string,
  temporaryRoot: string,
): Promise<void> {
  const resourcesRoot = join(temporaryRoot, "resources");
  await mkdir(resourcesRoot, { recursive: true });
  await Promise.all(["skills", "compiled-skills"].map(async (directory) => {
    await cp(
      join(repositoryRoot, "resources", directory),
      join(resourcesRoot, directory),
      { recursive: true },
    );
  }));
}

describe("reviewed built-in Agent Skills", () => {
  test("compiles V1 manifests and V2 directories into one exact reviewed inventory", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-agent-skills-v2-"));
    await copySkillCompilerResources(repositoryRoot, temporaryRoot);
    const bundleRoot = join(temporaryRoot, "resources", "skills", "web-research");
    await mkdir(bundleRoot, { recursive: true });
    await writeFile(join(bundleRoot, "SKILL.md"), [
      "---",
      "name: web-research",
      "description: Research public sources.",
      "---",
      "# Research",
      "",
    ].join("\n"), "utf8");
    await writeFile(join(bundleRoot, "skill.json"), `${JSON.stringify({
      capabilities: ["research.web"],
      dependencies: { commands: [{ id: "web.search", version: "1.0.0" }], skills: [] },
      description: "Research public sources.",
      execution: {
        completion_artifact_kinds: ["research-dossier"],
        max_retries: 1,
        max_turns: 8,
        worker_role: "web-research-worker",
      },
      id: "web-research",
      permissions: {
        browser: false,
        credential_slots: [],
        network_hosts: [],
        scripts: false,
        workspace_prefixes: ["research/"],
      },
      schema_version: 2,
      version: "1.0.0",
    })}\n`, "utf8");

    try {
      const result = await compileAgentSkills({
        acceptReviewedOutput: true,
        mode: "write",
        repositoryRoot: temporaryRoot,
      });

      expect(result.index.entries.map(({ id, source }) => [id, source])).toEqual([
        ["action-transfer", "bundle-v2"],
        ["asset-based", "bundle-v2"],
        ["asset-preparation", "bundle-v2"],
        ["audio-transcription", "bundle-v2"],
        ["batch", "bundle-v2"],
        ["browser-research", "bundle-v2"],
        ["cinematography", "bundle-v2"],
        ["digital-human", "bundle-v2"],
        ["exa-search-connector", "bundle-v2"],
        ["ffmpeg", "bundle-v2"],
        ["film-directing", "bundle-v2"],
        ["image-to-video", "bundle-v2"],
        ["research-synthesis", "bundle-v2"],
        ["screenplay-writing", "bundle-v2"],
        ["screenwriting", "bundle-v2"],
        ["script-to-video", "bundle-v2"],
        ["series-production", "bundle-v2"],
        ["short-drama", "bundle-v2"],
        ["tavily-search-connector", "bundle-v2"],
        ["video-production-planning", "bundle-v2"],
        ["web-research", "bundle-v2"],
        ["workspace-authoring", "bundle-v2"],
      ]);
      expect(result.index.inventory_digest).toMatch(/^[a-f0-9]{64}$/u);

      const bundle = result.index.entries.find(({ id }) => id === "web-research");
      expect(bundle).toBeDefined();
      await writeFile(join(temporaryRoot, "resources", "compiled-skills", bundle!.path), "{}\n", "utf8");
      await expect(compileAgentSkills({ mode: "check", repositoryRoot: temporaryRoot }))
        .rejects.toThrow(/compiled|digest|inventory/iu);

      await compileAgentSkills({
        acceptReviewedOutput: true,
        mode: "write",
        repositoryRoot: temporaryRoot,
      });
      await writeFile(join(temporaryRoot, "resources", "compiled-skills", "unexpected.json"), "{}\n", "utf8");
      await expect(compileAgentSkills({ mode: "check", repositoryRoot: temporaryRoot }))
        .rejects.toThrow(/compiled|inventory|unexpected/iu);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  test("compiles the exact canonical declarative catalog", async () => {
    const result = await compileAgentSkills({
      mode: "check",
      repositoryRoot: resolve(import.meta.dirname, "../.."),
    });

    expect(result.manifests.map(({ id }) => id)).toEqual(expectedCatalog);
    expect(Object.fromEntries(result.manifests.map((manifest) => [manifest.id, manifest.execution])))
      .toEqual(expectedExecution);
    expect(result.manifests.map(({ id, version }) => [id, version]))
      .toEqual(expectedCatalog.map(id => [id, id === "short-drama" ? "2.0.0" : "1.0.0"]));
    expect(result.manifests.every((manifest) =>
      manifest.approval_policy === (["asset-preparation","short-drama","series-production","script-to-video"].includes(manifest.id)?undefined:"explicit-before-start")
    )).toBe(true);
    expect(result.manifests.map((manifest) => [manifest.id, manifest.pipeline?.id]))
      .toEqual([
        ["action-transfer", "action-transfer"],
        ["asset-based", "asset-based"],
        ["asset-preparation", "asset-preparation"],
        ["audio-transcription", "audio-transcription"],
        ["batch", "standard"],
        ["digital-human", "digital-human"],
        ["image-to-video", "image-to-video"],
        ["script-to-video", "standard"],
        ["series-production", "series-production"],
        ["short-drama", "short-drama"],
      ]);
    expect(scanExecutableSyntax(result.manifests)).toEqual([]);
  });

  test("resolves every allowlisted Tool against the production metadata registry", async () => {
    const result = await compileAgentSkills({
      mode: "check",
      repositoryRoot: resolve(import.meta.dirname, "../.."),
    });
    const tools = new ToolRegistry(createMediaToolDefinitions());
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
      const version = manifest.id === "short-drama" ? "v2" : "v1";
      expect(manifest.input_schema_id).toBe(`onepix.execution.${manifest.id}.${version}`);
      expect(manifest.output_schema_id).toBe("onepix.agent.plan-candidate.v2");
      expect(manifest.retrieval_scopes).toEqual(["run", "project", "user", "episodic"]);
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
    await copySkillCompilerResources(repositoryRoot, temporaryRoot);

    try {
      const target = join(temporaryRoot, "resources/skills/script-to-video/skill.json");
      const manifest = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
      manifest.execution = {
        ...(manifest.execution as Record<string,unknown>),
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
