import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { toolReferenceSchema, type ContractVersion } from "@onepix/domain";
import { describe, expect, test } from "vitest";

import {
  createLibraryToolDefinitions,
  ToolExecutor,
  ToolRegistry,
  toolExecutionRequestSchema,
  type RegisteredToolDefinition,
  type ToolApplicationArtifactWriterPort,
  type ToolArtifactWriterCapability,
  type ToolCancellationToken,
  type ToolContext,
  type ToolDefinition,
  type ToolSchema,
} from "@onepix/tools";
import { SkillRegistry, type SkillManifestV1 } from "@onepix/skills";

const rootPackageJsonPath = fileURLToPath(new URL("../../package.json", import.meta.url));
const toolsPackageJsonPath = fileURLToPath(new URL("../../packages/tools/package.json", import.meta.url));
const skillsPackageJsonPath = fileURLToPath(new URL("../../packages/skills/package.json", import.meta.url));

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("Tool boundary contract for downstream Skill registry", () => {
  test("publishes only framework-neutral dependencies", () => {
    const rootPackage = readJson(rootPackageJsonPath) as { devDependencies?: Record<string, string> };
    const toolsPackage = readJson(toolsPackageJsonPath) as { dependencies?: Record<string, string> };

    expect(rootPackage.devDependencies?.["@onepix/tools"]).toBe("workspace:*");
    expect(toolsPackage.dependencies).toEqual({
      "@onepix/agent-contracts": "workspace:*",
      "@onepix/application": "workspace:*",
      "@onepix/domain": "workspace:*",
      zod: "4.4.3",
    });
  });

  test("exports exact Tool references and executable definitions without internals", async () => {
    type Reference = { readonly id: string; readonly version: ContractVersion };
    const definition: ToolDefinition<Reference, Reference> = {
      approval: "never",
      async execute(input) {
        return input;
      },
      id: "skill.visible",
      idempotency: "safe",
      inputSchema: toolReferenceSchema,
      outputSchema: toolReferenceSchema,
      sideEffect: "none",
      version: "1.0.0",
    };
    const registry = new ToolRegistry([definition]);

    expect(registry.keys()).toEqual(["skill.visible@1.0.0"]);
    expect(registry.list()).toEqual([{ id: "skill.visible", version: "1.0.0" }]);
    const resolved: RegisteredToolDefinition<Reference, Reference> = registry.resolve({
      id: "skill.visible",
      version: "1.0.0",
    }) as RegisteredToolDefinition<Reference, Reference>;
    const inputSnapshot: ToolSchema<Reference> = resolved.inputSchema;
    expect("safeParse" in inputSnapshot).toBe(false);
    if (false) {
      // @ts-expect-error Registered schema snapshots intentionally expose only their real parse method.
      void inputSnapshot.safeParse;
      // @ts-expect-error Registered schema snapshots are immutable.
      inputSnapshot.parse = () => ({ id: "mutated", version: "1.0.0" });
      // @ts-expect-error Registered execution adapters are immutable.
      resolved.execute = async (input) => input;
    }
    await expect(resolved.execute({ id: "skill.visible", version: "1.0.0" }, {} as never)).resolves.toEqual({
      id: "skill.visible",
      version: "1.0.0",
    });
  });

  test("separates the private Application signal port from the Tool cancellation capability", () => {
    const token: ToolCancellationToken = Object.freeze({
      aborted: false,
      throwIfAborted() {},
    });
    const toolWriter: ToolArtifactWriterCapability = {
      async write(_path, suppliedToken) {
        expect(suppliedToken).toBe(token);
      },
    };
    const applicationWriter: ToolApplicationArtifactWriterPort = {
      async write(_path, signal) {
        expect(signal).toBeInstanceOf(AbortSignal);
      },
    };

    expect(toolWriter.write).toBeTypeOf("function");
    expect(applicationWriter.write).toBeTypeOf("function");
    if (false) {
      const context = {} as ToolContext;
      // @ts-expect-error Native AbortSignal is not part of the Tool context.
      void context.signal;
      // @ts-expect-error Tool cancellation does not expose EventTarget operations.
      token.addEventListener("abort", () => undefined);
      // @ts-expect-error Tool cancellation does not expose a reason.
      void token.reason;
    }
  });

  test("keeps the strict public request shape closed and ready for exact Skill Tool calls", () => {
    const valid = {
      budget: {
        consumption: {
          approval_requests: 0,
          cost_microunits: 1,
          time_ms: 1,
          tool_calls: 1,
        },
        policy: {
          max_approval_points: 1,
          max_cost_microunits: 10,
          max_time_ms: 10,
          max_tool_calls: 1,
        },
      },
      input: { value: "ok" },
      model: {
        id: "local-model",
        prompt_hash: "a".repeat(64),
        prompt_version: "1.0.0",
      },
      pipeline_task_id: "task_a",
      replay: "none",
      schema_version: 1,
      signal: new AbortController().signal,
      skill: { id: "storyboard.skill", version: "1.0.0" },
      tool: { id: "skill.visible", version: "1.0.0" },
    } as const;

    expect(toolExecutionRequestSchema.parse(valid)).toEqual(valid);
    expect(() => toolExecutionRequestSchema.parse({ ...valid, tool: { ...valid.tool, version: "1" } })).toThrow();
    expect(() => toolExecutionRequestSchema.parse({ ...valid, replay: "auto", idempotency_key: "key", extra: true })).toThrow();
    expect(ToolExecutor).toBeTypeOf("function");
  });
});

describe("declarative Skill boundary", () => {
  test("publishes only the approved data-contract dependencies", () => {
    const rootPackage = readJson(rootPackageJsonPath) as { devDependencies?: Record<string, string> };
    const skillsPackage = readJson(skillsPackageJsonPath) as { dependencies?: Record<string, string> };

    expect(rootPackage.devDependencies?.["@onepix/skills"]).toBe("workspace:*");
    expect(skillsPackage.dependencies).toEqual({
      "@onepix/agent-contracts": "workspace:*",
      "@onepix/domain": "workspace:*",
      "@onepix/tools": "workspace:*",
      zod: "4.4.3",
    });
  });

  test("exports immutable data-only manifests without Tool execution surfaces", () => {
    type Reference = { readonly id: string; readonly version: ContractVersion };
    const definition: ToolDefinition<Reference, Reference> = {
      approval: "never",
      async execute(input) {
        return input;
      },
      id: "text.generate",
      idempotency: "safe",
      inputSchema: toolReferenceSchema,
      outputSchema: toolReferenceSchema,
      sideEffect: "none",
      version: "1.0.0",
    };
    const manifest = {
      allowed_tools: [{ id: "text.generate", version: "1.0.0" }],
      execution: {
        allowed_commands: [{ id: "text.generate", version: "1.0.0" }],
        completion_artifact_kinds: ["storyboard"],
        max_retries: 1,
        max_turns: 4,
        worker_role: "storyboard-worker",
      },
      id: "storyboard.compose",
      input_schema: { type: "string" },
      instructions: "Compose a storyboard.",
      output_schema: { type: "string" },
      schema_version: 1,
      version: "1.0.0",
    } as const;
    const registry = new SkillRegistry(new ToolRegistry([definition]), [manifest]);
    const resolved: SkillManifestV1 = registry.resolve({
      id: "storyboard.compose",
      version: "1.0.0",
    }) as SkillManifestV1;

    expect(resolved).toEqual(manifest);
    expect("execute" in resolved).toBe(false);
    expect("inputSchema" in resolved).toBe(false);
    expect("outputSchema" in resolved).toBe(false);
    expect(Object.isFrozen(resolved)).toBe(true);
    if (false) {
      // @ts-expect-error Skills are declarative and expose no execution function.
      void resolved.execute;
      // @ts-expect-error Registered Skill snapshots are immutable.
      resolved.instructions = "mutated";
    }
  });

  test("keeps retired defaults unpackaged while registering an explicit user Skill with narrow library Tools", () => {
    const skillsRoot = new URL("../../resources/skills/", import.meta.url);
    const sourceNames = readdirSync(skillsRoot);
    const sourceIds = sourceNames.map(name => (readJson(fileURLToPath(new URL(`${name}/skill.json`, skillsRoot))) as { id: string }).id);
    const bundleNames = sourceNames;
    const compiled = readJson(fileURLToPath(new URL(
      "../../resources/compiled-skills/index.v2.json", import.meta.url,
    ))) as { schema_version: number; entries: { id: string }[] };
    expect(compiled.schema_version).toBe(2);
    for (const retired of ["library-management", "configuration-management"]) {
      expect(sourceNames).not.toContain(retired);
      expect(sourceIds).not.toContain(retired);
      expect(bundleNames).not.toContain(retired);
      expect(compiled.entries.map(({ id }) => id)).not.toContain(retired);
    }

    let portCalls = 0;
    const definitions = createLibraryToolDefinitions({
      async list() {
        portCalls += 1;
        return [];
      },
      async mutate(input) {
        portCalls += 1;
        return { record_id: input.record_id, status: "conflict" };
      },
    });
    const allowedTools = [
      { id: "library.read", version: "1.0.0" },
      { id: "library.draft-upsert", version: "1.0.0" },
      { id: "library.change-request", version: "1.0.0" },
    ] as const;
    const tools = new ToolRegistry(definitions);
    expect(tools.keys()).toEqual([
      "library.change-request@1.0.0",
      "library.draft-upsert@1.0.0",
      "library.read@1.0.0",
    ]);
    // This local data-only user fixture is not a packaged default or runtime bundle.
    const userSkill: SkillManifestV1 = {
      allowed_tools: allowedTools,
      approval_policy: "explicit-before-start",
      execution: {
        allowed_commands: allowedTools,
        completion_artifact_kinds: ["library-record"],
        max_retries: 0,
        max_turns: 1,
        worker_role: "test-user-library-worker",
      },
      id: "test.user-library",
      input_schema: { type: "string" },
      instructions: "Inspect the selected library record and request only its declared change.",
      output_schema: { type: "string" },
      schema_version: 1,
      version: "1.0.0",
    };
    const registry = new SkillRegistry(tools, [userSkill], allowedTools);
    const reference = { id: userSkill.id, version: userSkill.version };
    const manifest = registry.resolve(reference);
    expect(registry.keys()).toEqual(["test.user-library@1.0.0"]);
    expect(manifest).toEqual(userSkill);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(manifest).not.toHaveProperty("execute");
    expect(registry.resolveRuntime(reference)).toBeUndefined();

    for (const forbidden of [
      { id: "library.write", version: "1.0.0" },
      { id: "library.read", version: "2.0.0" },
      { id: "configuration.update", version: "1.0.0" },
    ] as const) {
      expect(() => registry.register({
        ...userSkill,
        id: "test.invalid-user-library",
        allowed_tools: [...allowedTools, forbidden],
      })).toThrow("Unknown Tool");
    }
    expect(() => registry.register({
      ...userSkill,
      id: "test.invalid-user-command",
      execution: {
        ...userSkill.execution,
        allowed_commands: [
          ...allowedTools,
          { id: "workspace.write-text", version: "1.0.0" },
        ],
      },
    })).toThrow("Unknown Agent command");
    expect(portCalls).toBe(0);
  });
});
