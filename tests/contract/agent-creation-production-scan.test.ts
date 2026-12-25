import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  runAgentCreationProductionScan,
  scanAgentCreationProductionSources,
} from "../../scripts/quality/agent-creation/production-scan.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function fixtureTree(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-agent-creation-scan-"));
  roots.push(root);
  await mkdir(join(root, "packages", "agent-runtime", "src"), { recursive: true });
  await mkdir(join(root, "packages", "contracts", "src"), { recursive: true });
  await mkdir(join(root, "apps", "desktop", "src", "renderer", "src"), { recursive: true });
  await mkdir(join(root, "apps", "desktop", "src", "main"), { recursive: true });
  await mkdir(join(root, "apps", "desktop", "src", "utility", "agent"), { recursive: true });
  await mkdir(join(root, "resources", "skills"), { recursive: true });
  await cp(
    join(resolve(import.meta.dirname, "../.."), "resources", "compiled-skills"),
    join(root, "resources", "compiled-skills"),
    { recursive: true },
  );
  await writeFile(join(root, "packages", "agent-runtime", "src", "adapter.ts"),
    `export const x = 1;\n`);
  await writeFile(join(root, "packages", "contracts", "src", "agent.ts"),
    `export const y = 2;\n`);
  await writeFile(join(root, "apps", "desktop", "src", "renderer", "src", "App.tsx"),
    `export function App(){return null;}\n`);
  await writeFile(join(root, "apps", "desktop", "src", "main", "index.ts"),
    `export const main = true;\n`);
  await writeFile(join(root, "apps", "desktop", "src", "utility", "agent", "service.ts"),
    `export const service = true;\n`);
  await cp(
    join(resolve(import.meta.dirname, "../.."), "resources", "skills", "script-to-video"),
    join(root, "resources", "skills", "script-to-video"), { recursive: true },
  );
  return root;
}

describe("agent-creation production scan", () => {
  it("accepts the real reviewed production tree", async () => {
    expect(await scanAgentCreationProductionSources(resolve(import.meta.dirname, "../.."))).toEqual([]);
  });

  it("reports no violations for a clean fixture tree", async () => {
    const root = await fixtureTree();
    expect(await scanAgentCreationProductionSources(root)).toEqual([]);
  });

  it("writes candidate-bound canonical scan evidence only for a clean tree", async () => {
    const root = await fixtureTree();
    const outputPath = join(root, "test-results", "agent-creation", "scan-report.json");
    const candidate = "a".repeat(40);

    await expect(runAgentCreationProductionScan({
      candidate,
      outputPath,
      repositoryRoot: root,
    })).resolves.toEqual({
      candidate_sha: candidate,
      local_status: "LOCAL_PASS",
      schema_version: 1,
      violations: [],
    });
    expect(await readFile(outputPath, "utf8")).toBe(
      `${JSON.stringify({
        candidate_sha: candidate,
        local_status: "LOCAL_PASS",
        schema_version: 1,
        violations: [],
      })}\n`,
    );
    if (process.platform !== "win32") {
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
    }

    await writeFile(join(root, "apps", "desktop", "src", "main", "index.ts"),
      `new PipelineRunner();\n`);
    await expect(runAgentCreationProductionScan({
      candidate,
      outputPath,
      repositoryRoot: root,
    })).rejects.toThrow(/production scan|violation/iu);
  });

  it.each([
    ["agent-runtime", 'import type { Context } from "@deepseek-ai/cordis"'],
    ["agent-runtime", 'import("@openai/agents")'],
    ["contracts", "require('@deepseek-ai/dsh-agent-loop')"],
    ["dsh-integration", 'import "@deepseek-ai/dsh-agent-loop/src/internal"'],
  ] as const)("restricts framework access in %s for %s", async (directory, statement) => {
    const root = await fixtureTree();
    const src = join(root, "packages", directory, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "forbidden.ts"), statement);
    expect(await scanAgentCreationProductionSources(root)).toContain("agent_framework_outside_adapter");
  });

  it("rejects the obsolete Agent SDK in the renderer", async () => {
    const root = await fixtureTree();
    await writeFile(join(root, "apps", "desktop", "src", "renderer", "src", "App.tsx"),
      `import "@openai/agents";\nexport function App(){return null;}\n`);
    expect(await scanAgentCreationProductionSources(root)).toContain("agent_framework_outside_adapter");
  });

  it("rejects Main/Renderer agent execution authority outside Utility", async () => {
    const root = await fixtureTree();
    await writeFile(join(root, "apps", "desktop", "src", "main", "index.ts"),
      `new PipelineRunner();\nexport const main = true;\n`);
    expect(await scanAgentCreationProductionSources(root)).toContain("agent_authority_outside_utility");
  });

  it("rejects executable or code-bearing Skill manifests", async () => {
    const root = await fixtureTree();
    await writeFile(join(root, "resources", "skills", "script-to-video", "skill.json"),
      JSON.stringify({
        allowed_tools: [{ id: "media.render", version: "1.0.0" }],
        approval_policy: "explicit-before-start",
        code: "function run(){return 1;}",
        execution: {
          allowed_commands: [{ id: "media.render", version: "1.0.0" }],
          completion_artifact_kinds: ["video"],
          max_retries: 1,
          max_turns: 4,
          worker_role: "script-to-video-worker",
        },
        id: "script-to-video",
        input_schema: { type: "object" },
        instructions: "Plan.",
        output_schema: { type: "object" },
        retrieval_scopes: ["project"],
        schema_version: 1,
        version: "1.0.0",
      }),
    );
    expect(await scanAgentCreationProductionSources(root)).toContain("executable_skill_manifest");
  });

  it("rejects an unexpected compiled Skill inventory entry", async () => {
    const root = await fixtureTree();
    await writeFile(join(root, "resources", "compiled-skills", "unreviewed.v2.json"), "{}\n", "utf8");

    expect(await scanAgentCreationProductionSources(root))
      .toContain("compiled_skill_inventory_invalid");
  });

  it("fails closed when required roots or source reads fail", async () => {
    const root = await fixtureTree();
    await rm(join(root, "packages"), { force: true, recursive: true });
    await expect(scanAgentCreationProductionSources(root)).rejects.toThrow(/packages|scan|source/iu);

    const readable = await fixtureTree();
    await expect(scanAgentCreationProductionSources(readable, {
      readText: async () => {
        const error = new Error("injected EIO") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      },
    })).rejects.toThrow(/EIO|read/iu);

    const malformed = await fixtureTree();
    await writeFile(
      join(malformed, "resources", "skills", "script-to-video", "skill.json"),
      "{malformed",
    );
    await expect(scanAgentCreationProductionSources(malformed)).rejects.toThrow(/JSON|position/iu);
  });

  it("rechecks the clean candidate before writing scan evidence", async () => {
    const root = await fixtureTree();
    const candidate = "a".repeat(40);
    let inspections = 0;
    let writes = 0;
    await expect(runAgentCreationProductionScan({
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
});
