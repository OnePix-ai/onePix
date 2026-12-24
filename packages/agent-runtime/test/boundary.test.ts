import { readdir, readFile } from "node:fs/promises";

import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

const root = new URL("../../../", import.meta.url);

describe("@onepix/agent-runtime package boundary", () => {
  test("pins only the reviewed runtime dependencies and stays root-development-only", async () => {
    const [runtimeSource, rootSource] = await Promise.all([
      readFile(new URL("packages/agent-runtime/package.json", root), "utf8"),
      readFile(new URL("package.json", root), "utf8"),
    ]);
    const runtime = JSON.parse(runtimeSource) as {
      dependencies?: Record<string, string>;
      exports?: Record<string, string>;
      name?: string;
      private?: boolean;
    };
    const workspace = JSON.parse(rootSource) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(runtime).toMatchObject({
      exports: { ".": "./src/index.ts" },
      name: "@onepix/agent-runtime",
      private: true,
    });
    expect(runtime.dependencies).toEqual({
      "@onepix/agent-contracts": "workspace:*",
      "@onepix/domain": "workspace:*",
      "@onepix/model-ports": "workspace:*",
      zod: "4.6.7",
    });
    expect(workspace.dependencies?.["@onepix/agent-runtime"]).toBeUndefined();
    expect(workspace.devDependencies?.["@onepix/agent-runtime"]).toBe("workspace:*");
  });

  test("exposes bounded onePix model ports without an SDK import", async () => {
    const sources = new URL("packages/agent-runtime/src/", root);
    for (const file of await readdir(sources, {recursive:true})) {
      if (!file.endsWith(".ts")) continue;
      const source=await readFile(new URL(file,sources),"utf8");
      expect(source,file).not.toMatch(/["']@openai\/agents(?:[-/][^"']*)?["']|new\s+(?:Agent|Runner)\s*\(/u);
    }
    const publicEntry = await import("../src/index.js");

    expect(publicEntry.AGENT_RUNTIME_ADAPTER_IDENTITY.id).toBe("onepix-model-port");
    expect(Object.keys(publicEntry).sort()).toEqual([
      "AGENT_RUNTIME_ADAPTER_IDENTITY",
      "AgentConversationJsonStreamDecoder",
      "BoundedSeriesScriptAdapter",
      "OnePixAgentsModelProvider",
      "OpenAiAgentsConfigurationPlanningAdapter",
      "OpenAiAgentsConversationAdapter",
      "OpenAiAgentsCreationAdapter",
      "OpenAiAgentsPlanningAdapter",
      "OpenAiAgentsRenderStyleAdapter",
      "OpenAiPlanningResearchAdapter",
      "RenderStyleAgentAdapterError",
      "createOnePixAgentsModelProvider",
      "portableJsonSchemaFromZod",
    ]);
  });

  test("locks the isolated importer to the same runtime ports as the package", async () => {
    const lockSource = await readFile(new URL("pnpm-lock.yaml", root), "utf8");
    const lockfile = parseYaml(lockSource) as {
      importers?: Record<string, {
        dependencies?: Record<string, { specifier?: string; version?: string }>;
      }>;
    };
    const dependencies = lockfile.importers?.["packages/agent-runtime"]?.dependencies ?? {};
    const manifest = JSON.parse(await readFile(new URL("packages/agent-runtime/package.json",root),"utf8"));
    expect(Object.fromEntries(Object.entries(dependencies).map(([key,row]) => [key,row.specifier]))).toEqual(manifest.dependencies);
    expect(dependencies).not.toHaveProperty("@openai/agents");
  });
});
