import {
  DynamicSkillCatalog,
  SkillRegistry,
} from "@onepix/skills";
import {
  ToolRegistry,
  type ToolDefinition,
} from "@onepix/tools";
import { describe, expect, test } from "vitest";
import { z } from "zod";

const toolDefinition: ToolDefinition<{ value: string }, { value: string }> = {
  approval: "never",
  async execute(input) {
    return input;
  },
  id: "content.generate",
  idempotency: "safe",
  inputSchema: z.object({ value: z.string() }).strict(),
  outputSchema: z.object({ value: z.string() }).strict(),
  sideEffect: "none",
  version: "1.0.0",
};

function manifest(id: string, version = "1.0.0") {
  return {
    allowed_tools: [{ id: toolDefinition.id, version: toolDefinition.version }],
    execution: {
      allowed_commands: [{ id: toolDefinition.id, version: toolDefinition.version }],
      completion_artifact_kinds: ["generated-content"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "content-generation-worker",
    },
    id,
    input_schema: { type: "string" },
    instructions: `Use ${id} declaratively.`,
    output_schema: { type: "string" },
    retrieval_scopes: ["project"],
    schema_version: 1,
    version,
  } as const;
}

describe("DynamicSkillCatalog", () => {
  test("exposes the initial immutable registry with deterministic sorted lookup", () => {
    const tools = new ToolRegistry([toolDefinition]);
    const catalog = new DynamicSkillCatalog(new SkillRegistry(tools, [
      manifest("zeta.skill"),
      manifest("alpha.skill"),
    ]));

    expect(catalog.list()).toEqual([
      { id: "alpha.skill", version: "1.0.0" },
      { id: "zeta.skill", version: "1.0.0" },
    ]);
    expect(catalog.resolve({ id: "alpha.skill", version: "1.0.0" }))
      .toMatchObject({ instructions: "Use alpha.skill declaratively." });
  });

  test("replaces the complete registry atomically", () => {
    const tools = new ToolRegistry([toolDefinition]);
    const catalog = new DynamicSkillCatalog(new SkillRegistry(tools, [manifest("alpha.skill")]));
    const replacement = new SkillRegistry(tools, [manifest("beta.skill", "2.0.0")]);

    catalog.replace(replacement);

    expect(catalog.list()).toEqual([{ id: "beta.skill", version: "2.0.0" }]);
    expect(catalog.resolve({ id: "alpha.skill", version: "1.0.0" })).toBeUndefined();
  });

  test("rejects an invalid replacement without changing the prior registry", () => {
    const tools = new ToolRegistry([toolDefinition]);
    const catalog = new DynamicSkillCatalog(new SkillRegistry(tools, [manifest("alpha.skill")]));

    expect(() => catalog.replace(undefined as unknown as SkillRegistry)).toThrow(
      "Invalid Skill registry replacement",
    );
    expect(catalog.list()).toEqual([{ id: "alpha.skill", version: "1.0.0" }]);
  });
});
