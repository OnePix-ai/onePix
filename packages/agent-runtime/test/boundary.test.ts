import { readFile } from "node:fs/promises";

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
      "@openai/agents": "0.13.5",
      zod: "4.6.7",
    });
    expect(workspace.dependencies?.["@onepix/agent-runtime"]).toBeUndefined();
    expect(workspace.devDependencies?.["@onepix/agent-runtime"]).toBe("workspace:*");
  });

  test("owns the SDK import without re-exporting SDK symbols", async () => {
    const source = await readFile(new URL("packages/agent-runtime/src/index.ts", root), "utf8");
    const publicEntry = await import("../src/index.js");

    expect(source).toMatch(/from\s+["']@openai\/agents["']/u);
    expect(source).not.toMatch(/export\s+(?:type\s+)?\{[^}]*\}\s+from\s+["']@openai\/agents["']/su);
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

  test("locks the isolated importer and records the SDK in reviewed supply-chain data", async () => {
    const [lockSource, sbomSource] = await Promise.all([
      readFile(new URL("pnpm-lock.yaml", root), "utf8"),
      readFile(new URL("resources/third-party/release/third-party.cdx.json", root), "utf8"),
    ]);
    const lockfile = parseYaml(lockSource) as {
      importers?: Record<string, {
        dependencies?: Record<string, { specifier?: string; version?: string }>;
      }>;
    };
    const sbom = JSON.parse(sbomSource) as {
      components?: readonly { name?: string; version?: string }[];
    };

    const lockedSdk = lockfile.importers?.["packages/agent-runtime"]
      ?.dependencies?.["@openai/agents"];
    expect(lockedSdk?.specifier).toBe("0.13.5");
    expect(lockedSdk?.version).toMatch(/^0\.13\.5(?:\(|$)/u);
    expect(sbom.components).toContainEqual(expect.objectContaining({
      name: "@openai/agents",
      version: "0.13.5",
    }));
  });
});
