import { readFileSync } from "node:fs";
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

  test("loads the packaged library-management Skill with only narrow library Tools", () => {
    const resourcePath = fileURLToPath(new URL(
      "../../resources/skills/library-management.v1.json",
      import.meta.url,
    ));
    const definitions = createLibraryToolDefinitions({
      async list() {
        return [];
      },
      async mutate(input) {
        return { record_id: input.record_id, status: "conflict" };
      },
    });
    const registry = new SkillRegistry(new ToolRegistry(definitions), [readJson(resourcePath)]);
    const manifest = registry.resolve({ id: "library-management", version: "1.0.0" });

    expect(manifest).toMatchObject({
      allowed_tools: [
        { id: "library.read", version: "1.0.0" },
        { id: "library.draft-upsert", version: "1.0.0" },
        { id: "library.change-request", version: "1.0.0" },
      ],
      approval_policy: "explicit-before-start",
      id: "library-management",
      schema_version: 1,
      version: "1.0.0",
    });
  });
});
