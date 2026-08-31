import { createHash } from "node:crypto";

import { describe, expect, expectTypeOf, test } from "vitest";
import { z } from "zod";

import { portableJsonSchemaSchema } from "@onepix/agent-contracts";
import {
  compileSkillBundleV2,
  projectSkillManifestV1,
  SkillRegistry,
  skillManifestSchema,
  type SkillExecutionPolicyV1,
  type SkillManifestV1,
} from "@onepix/skills";
import {
  ToolRegistry,
  type RegisteredToolDefinition,
  type ToolDefinition,
} from "@onepix/tools";

const toolDefinition: ToolDefinition<{ prompt: string }, { text: string }> = {
  approval: "never",
  async execute(input) {
    return { text: input.prompt };
  },
  id: "text.generate",
  idempotency: "safe",
  inputSchema: z.object({ prompt: z.string() }).strict(),
  outputSchema: z.object({ text: z.string() }).strict(),
  sideEffect: "none",
  version: "1.0.0",
};

function toolRegistry(): ToolRegistry {
  return new ToolRegistry([toolDefinition]);
}

const digests = {
  digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex"),
};

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    allowed_tools: [{ id: "text.generate", version: "1.0.0" }],
    execution: {
      allowed_commands: [{ id: "text.generate", version: "1.0.0" }],
      completion_artifact_kinds: ["storyboard"],
      max_retries: 1,
      max_turns: 4,
      worker_role: "storyboard-worker",
    },
    id: "storyboard.compose",
    input_schema: {
      additionalProperties: false,
      properties: { prompt: { type: "string" } },
      required: ["prompt"],
      type: "object",
    },
    instructions: "Turn a prompt into a concise storyboard.",
    output_schema: {
      additionalProperties: false,
      properties: { scenes: { items: { type: "string" }, type: "array" } },
      required: ["scenes"],
      type: "object",
    },
    plan_template: "draft -> review -> publish",
    retrieval_scopes: ["project", "run:current"],
    schema_version: 1,
    version: "1.0.0",
    ...overrides,
  };
}

function nativeBundleSource(overrides: Record<string, unknown> = {}) {
  const nativeManifest = {
    capabilities: ["research.web"],
    dependencies: { commands: [{ id: "text.generate", version: "1.0.0" }], skills: [] },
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
      workspace_prefixes: [],
    },
    schema_version: 2,
    version: "1.0.0",
    ...overrides,
  } as const;
  return {
    files: [{
      content: `---\nname: ${nativeManifest.id}\ndescription: ${nativeManifest.description}\n---\nResearch public sources.\n`,
      encoding: "utf8",
      media_type: "text/markdown",
      path: "SKILL.md",
    }],
    manifest: nativeManifest,
    schema_version: 2,
  } as const;
}

function serializedStringBytes(value: string): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

describe("SkillManifestV1", () => {
  test("requires execution in its public TypeScript contract", () => {
    expectTypeOf<SkillManifestV1["execution"]>().toEqualTypeOf<SkillExecutionPolicyV1>();
  });

  test("parses a strict data-only manifest", () => {
    const parsed: SkillManifestV1 = skillManifestSchema.parse(manifest());

    expect(parsed).toMatchObject({
      id: "storyboard.compose",
      schema_version: 1,
      version: "1.0.0",
    });
    expect(Reflect.ownKeys(parsed).sort()).toEqual([
      "allowed_tools",
      "execution",
      "id",
      "input_schema",
      "instructions",
      "output_schema",
      "plan_template",
      "retrieval_scopes",
      "schema_version",
      "version",
    ]);
    expect("code" in parsed).toBe(false);
    expect("execute" in parsed).toBe(false);
  });

  test("requires a bounded executable worker policy", () => {
    const withoutExecution = manifest();
    delete withoutExecution.execution;
    expect(() => skillManifestSchema.parse(withoutExecution)).toThrow();
    expect(() => skillManifestSchema.parse(manifest({
      execution: {
        allowed_commands: [
          { id: "text.generate", version: "1.0.0" },
          { id: "text.generate", version: "1.0.0" },
        ],
        completion_artifact_kinds: ["storyboard"],
        max_retries: 1,
        max_turns: 4,
        worker_role: "storyboard-worker",
      },
    }))).toThrow();
    expect(() => skillManifestSchema.parse(manifest({
      execution: {
        allowed_commands: [{ id: "text.generate", version: "1.0.0" }],
        completion_artifact_kinds: ["storyboard"],
        max_retries: 1,
        max_turns: 0,
        worker_role: "storyboard-worker",
      },
    }))).toThrow();
  });

  test.each(["code", "script", "entrypoint"])("rejects executable field %s", (field) => {
    expect(() => skillManifestSchema.parse(manifest({ [field]: "require('node:fs')" }))).toThrow();
  });

  test("rejects malformed identity, version, schema version, and duplicate retrieval scopes", () => {
    expect(() => skillManifestSchema.parse(manifest({ id: "Storyboard" }))).toThrow();
    expect(() => skillManifestSchema.parse(manifest({ version: "1" }))).toThrow();
    expect(() => skillManifestSchema.parse(manifest({ schema_version: 2 }))).toThrow();
    expect(() => skillManifestSchema.parse(manifest({ retrieval_scopes: ["project", "project"] }))).toThrow();
  });

  test("enforces UTF-8 JSON-serialized byte limits for bounded text", () => {
    const asciiAtLimit = "a".repeat(65_534);
    const escapedAtLimit = "\n".repeat(32_767);
    const multibyteAtLimit = "界".repeat(21_844);
    expect(serializedStringBytes(asciiAtLimit)).toBe(65_536);
    expect(serializedStringBytes(escapedAtLimit)).toBe(65_536);
    expect(serializedStringBytes(multibyteAtLimit)).toBeLessThanOrEqual(65_536);

    expect(() => skillManifestSchema.parse(manifest({ instructions: asciiAtLimit }))).not.toThrow();
    expect(() => skillManifestSchema.parse(manifest({ instructions: escapedAtLimit }))).not.toThrow();
    expect(() => skillManifestSchema.parse(manifest({ instructions: multibyteAtLimit }))).not.toThrow();
    expect(() => skillManifestSchema.parse(manifest({ instructions: `${asciiAtLimit}a` }))).toThrow();
    expect(() => skillManifestSchema.parse(manifest({ instructions: `${escapedAtLimit}\n` }))).toThrow();
    expect(() => skillManifestSchema.parse(manifest({ instructions: `${multibyteAtLimit}界` }))).toThrow();
  });

  test("applies one 256 KiB byte budget to the complete manifest", () => {
    const inputSchema = { description: "i".repeat(131_000), type: "string" };
    const outputSchema = { description: "o".repeat(131_000), type: "string" };
    expect(() => portableJsonSchemaSchema.parse(inputSchema)).not.toThrow();
    expect(() => portableJsonSchemaSchema.parse(outputSchema)).not.toThrow();
    const combinedOverflow = manifest({
      input_schema: inputSchema,
      output_schema: outputSchema,
    });
    expect(() => skillManifestSchema.parse(combinedOverflow)).toThrow();
  });

  test("reuses the portable JSON Schema subset for both boundaries", () => {
    expect(() => skillManifestSchema.parse(manifest({
      input_schema: { $ref: "#/$defs/input", type: "string" },
    }))).toThrow();
    const outputSchema = { oneOf: [{ type: "string" }, { type: "number" }] };
    expect(skillManifestSchema.parse(manifest({ output_schema: outputSchema })))
      .toMatchObject({ output_schema: outputSchema });
    expect(() => skillManifestSchema.parse(manifest({
      output_schema: { items: { $ref: "#/$defs/output" }, type: "array" },
    }))).toThrow();
  });

  test("rejects duplicate Tool references", () => {
    const reference = { id: "text.generate", version: "1.0.0" };
    expect(() => skillManifestSchema.parse(manifest({ allowed_tools: [reference, { ...reference }] }))).toThrow();
  });

  test.each([
    ["Skill ID", () => manifest({ id: "sk-proj-abcdefghijklmnop" })],
    ["Tool ID", () => manifest({ allowed_tools: [{ id: "sk-proj-abcdefghijklmnop", version: "1.0.0" }] })],
    ["instructions", () => manifest({ instructions: "Authorization: Bearer skill-secret" })],
    ["plan template", () => manifest({ plan_template: "https://provider.test/file?signature=skill-secret" })],
    ["retrieval scope", () => manifest({ retrieval_scopes: ["raw provider response: private body"] })],
    ["schema description", () => manifest({ input_schema: { description: "sk-proj-abcdefghijklmnop", type: "string" } })],
    ["schema property key", () => manifest({
      input_schema: {
        additionalProperties: false,
        properties: { api_key: { type: "string" } },
        type: "object",
      },
    })],
  ] as const)("rejects credential-bearing %s through the Agent safety contract", (_label, build) => {
    expect(() => skillManifestSchema.parse(build())).toThrow();
  });

  test("does not expose token-shaped unknown keys through schema errors", () => {
    const tokenShapedKey = "sk-proj-abcdefghijklmnop";
    const raw = manifest();
    raw[tokenShapedKey] = true;

    const publicFailure = skillManifestSchema.safeParse(raw);
    expect(publicFailure.success).toBe(false);
    expect(JSON.stringify(publicFailure)).not.toContain(tokenShapedKey);
  });

  test.each([
    ["URI userinfo", `https://${"u".repeat(3_000)}:${"p".repeat(3_000)}@provider.test/resource`],
    ["compact JWT", `${"a".repeat(3_000)}.${"b".repeat(3_000)}.${"c".repeat(3_000)}`],
  ] as const)("rejects long %s syntax that spans the former probe window", (_label, secret) => {
    expect(serializedStringBytes(secret)).toBeLessThan(65_536);
    expect(() => skillManifestSchema.parse(manifest({ instructions: secret }))).toThrow();
  });
});

describe("descriptor-safe Skill ingress", () => {
  test("rejects accessors without invoking them", () => {
    let getterCalls = 0;
    const raw = manifest();
    Object.defineProperty(raw, "instructions", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "unsafe";
      },
    });

    expect(() => skillManifestSchema.parse(raw)).toThrow();
    expect(getterCalls).toBe(0);
  });

  test.each([
    ["symbol key", () => {
      const raw = manifest();
      Object.defineProperty(raw, Symbol("hidden"), { enumerable: true, value: "hidden" });
      return raw;
    }],
    ["non-enumerable property", () => {
      const raw = manifest();
      Object.defineProperty(raw, "hidden", { enumerable: false, value: "hidden" });
      return raw;
    }],
    ["custom prototype", () => Object.assign(Object.create({ inherited: true }), manifest())],
    ["cycle", () => {
      const raw = manifest();
      raw.cycle = raw;
      return raw;
    }],
    ["undefined", () => manifest({ plan_template: undefined })],
    ["bigint", () => manifest({ plan_template: BigInt(1) })],
    ["function", () => manifest({ instructions: () => "unsafe" })],
    ["toJSON", () => manifest({ toJSON: () => ({}) })],
    ["sparse array", () => {
      const tools = new Array(2);
      tools[1] = { id: "text.generate", version: "1.0.0" };
      return manifest({ allowed_tools: tools });
    }],
    ["extended array", () => {
      const tools = [{ id: "text.generate", version: "1.0.0" }];
      Object.defineProperty(tools, "extra", { enumerable: true, value: true });
      return manifest({ allowed_tools: tools });
    }],
    ["non-finite number", () => manifest({ input_schema: { minimum: Number.NaN, type: "number" } })],
  ] as const)("rejects %s before schema parsing", (_label, build) => {
    expect(() => skillManifestSchema.parse(build())).toThrow();
  });
});

describe("SkillRegistry", () => {
  test("projects V1 manifests into deterministic immutable V2 sources", () => {
    const parsed = skillManifestSchema.parse(manifest({ id: "script-to-video" }));

    expect(projectSkillManifestV1(parsed)).toEqual({
      files: [
        {
          content: "---\nname: script-to-video\ndescription: \"Turn a prompt into a concise storyboard.\"\n---\nTurn a prompt into a concise storyboard.\n",
          encoding: "utf8",
          media_type: "text/markdown",
          path: "SKILL.md",
        },
        {
          content: `${JSON.stringify(parsed)}\n`,
          encoding: "utf8",
          media_type: "application/json",
          path: "references/manifest-v1.json",
        },
      ],
      manifest: {
        capabilities: ["script-to-video"],
        dependencies: {
          commands: [{ id: "text.generate", version: "1.0.0" }],
          skills: [],
        },
        description: "Turn a prompt into a concise storyboard.",
        execution: {
          completion_artifact_kinds: ["storyboard"],
          max_retries: 1,
          max_turns: 4,
          worker_role: "storyboard-worker",
        },
        id: "script-to-video",
        permissions: {
          browser: false,
          credential_slots: [],
          network_hosts: [],
          scripts: false,
          workspace_prefixes: [],
        },
        schema_version: 2,
        version: "1.0.0",
      },
      schema_version: 2,
    });
  });

  test("resolves compiled V1 projections and native V2 entries as immutable runtime Skills", async () => {
    const v1Manifest = skillManifestSchema.parse(manifest({ id: "script-to-video" }));
    const compiledV1 = await compileSkillBundleV2(projectSkillManifestV1(v1Manifest), digests);
    const compiledV2 = await compileSkillBundleV2(nativeBundleSource(), digests);
    const registry = new SkillRegistry(
      toolRegistry(),
      [v1Manifest],
      [{ id: "text.generate", version: "1.0.0" }],
      [compiledV1, compiledV2],
    );

    const resolvedV1 = registry.resolveRuntime({ id: "script-to-video", version: "1.0.0" });
    const resolvedV2 = registry.resolveRuntime({ id: "web-research", version: "1.0.0" });
    expect(resolvedV1?.source).toBe("v1-projected");
    expect(resolvedV2?.source).toBe("v2-bundle");
    expect(Object.isFrozen(resolvedV1)).toBe(true);
    expect(Object.isFrozen(resolvedV2)).toBe(true);
    expect(registry.resolve({ id: "script-to-video", version: "1.0.0" })).toEqual(v1Manifest);
    expect(registry.resolve({ id: "web-research", version: "1.0.0" })).toBeUndefined();
    expect(registry.keys()).toEqual(["script-to-video@1.0.0", "web-research@1.0.0"]);
  });

  test("rejects a different compiled definition that reuses a V1 identity", async () => {
    const v1Manifest = skillManifestSchema.parse(manifest({ id: "script-to-video" }));
    const conflicting = await compileSkillBundleV2(nativeBundleSource({
      description: "A native replacement.",
      id: "script-to-video",
    }), digests);

    expect(() => new SkillRegistry(
      toolRegistry(),
      [v1Manifest],
      [{ id: "text.generate", version: "1.0.0" }],
      [conflicting],
    )).toThrow("Duplicate Skill registration");
  });

  test("rejects a native V2 Skill whose declared Skill dependency is absent", async () => {
    const compiled = await compileSkillBundleV2(nativeBundleSource({
      dependencies: {
        commands: [{ id: "text.generate", version: "1.0.0" }],
        skills: [{ id: "missing-research", version: "1.0.0" }],
      },
    }), digests);

    expect(() => new SkillRegistry(
      toolRegistry(),
      [],
      [{ id: "text.generate", version: "1.0.0" }],
      [compiled],
    )).toThrow("Unknown Skill dependency");
  });

  test("rejects an unverified clone of an exact compiled V1 projection", async () => {
    const v1Manifest = skillManifestSchema.parse(manifest({ id: "script-to-video" }));
    const compiledV1 = await compileSkillBundleV2(projectSkillManifestV1(v1Manifest), digests);

    expect(() => new SkillRegistry(
      toolRegistry(),
      [v1Manifest],
      [{ id: "text.generate", version: "1.0.0" }],
      [structuredClone(compiledV1)],
    )).toThrow();
  });

  test("keys and resolves exact immutable manifests deterministically", () => {
    const registry = new SkillRegistry(toolRegistry(), [
      manifest({ id: "zeta.skill" }),
      manifest({ id: "alpha.skill" }),
    ]);

    expect(registry.keys()).toEqual(["alpha.skill@1.0.0", "zeta.skill@1.0.0"]);
    expect(registry.list()).toEqual([
      { id: "alpha.skill", version: "1.0.0" },
      { id: "zeta.skill", version: "1.0.0" },
    ]);
    const resolved = registry.resolve({ id: "alpha.skill", version: "1.0.0" });
    expect(resolved).toBeDefined();
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved?.allowed_tools)).toBe(true);
    expect(Object.isFrozen(resolved?.allowed_tools[0])).toBe(true);
    expect(Object.isFrozen(resolved?.execution)).toBe(true);
    expect(Object.isFrozen(resolved?.execution?.allowed_commands)).toBe(true);
    expect(Object.isFrozen(resolved?.input_schema)).toBe(true);
    expect(Object.isFrozen(resolved?.output_schema)).toBe(true);
    expect(Object.isFrozen(resolved?.retrieval_scopes)).toBe(true);
  });

  test("registers persistently and rejects duplicate Skill identities", () => {
    const empty = new SkillRegistry(toolRegistry());
    const registered = empty.register(manifest());

    expect(empty.keys()).toEqual([]);
    expect(registered.keys()).toEqual(["storyboard.compose@1.0.0"]);
    expect(() => registered.register(manifest())).toThrow("Duplicate Skill registration");
    expect(() => new SkillRegistry(toolRegistry(), [manifest(), manifest()])).toThrow("Duplicate Skill registration");
  });

  test("requires exact Tool id and version without leaking the missing reference", () => {
    const registry = new SkillRegistry(toolRegistry());
    expect(() => registry.register(manifest({
      allowed_tools: [{ id: "text.generate", version: "2.0.0" }],
    }))).toThrow("Unknown Tool");
    expect(() => registry.register(manifest({
      allowed_tools: [{ id: "sk-proj-abcdefghijklmnop", version: "1.0.0" }],
    }))).not.toThrow(/sk-proj-abcdefghijklmnop/u);
  });

  test("captures one owned deep snapshot before registration", () => {
    const raw = manifest() as {
      allowed_tools: Array<{ id: string; version: string }>;
      input_schema: { properties: { prompt: { type: string } } };
      instructions: string;
      output_schema: { properties: { scenes: { type: string } } };
      retrieval_scopes: string[];
    };
    const registry = new SkillRegistry(toolRegistry()).register(raw);

    raw.allowed_tools[0]!.id = "mutated.tool";
    raw.input_schema.properties.prompt.type = "number";
    raw.instructions = "mutated";
    raw.output_schema.properties.scenes.type = "number";
    raw.retrieval_scopes.push("mutated");

    expect(registry.resolve({ id: "storyboard.compose", version: "1.0.0" })).toMatchObject({
      allowed_tools: [{ id: "text.generate", version: "1.0.0" }],
      input_schema: { properties: { prompt: { type: "string" } } },
      instructions: "Turn a prompt into a concise storyboard.",
      output_schema: { properties: { scenes: { type: "array" } } },
      retrieval_scopes: ["project", "run:current"],
    });
  });

  test("checks Tool existence without retaining or touching executable definitions", () => {
    let resolveCalls = 0;
    const hostileDefinition = new Proxy(Object.create(null) as RegisteredToolDefinition<unknown, unknown>, {
      get() {
        throw new Error("Skill registration touched executable Tool internals");
      },
    });
    class ProbeRegistry extends ToolRegistry {
      override resolve(): RegisteredToolDefinition<unknown, unknown> | undefined {
        resolveCalls += 1;
        return hostileDefinition;
      }
    }

    const registry = new SkillRegistry(new ProbeRegistry()).register(manifest());
    expect(registry.keys()).toEqual(["storyboard.compose@1.0.0"]);
    expect(resolveCalls).toBe(1);
  });

  test("rejects invalid references without consulting the Tool registry", () => {
    let resolveCalls = 0;
    class ProbeRegistry extends ToolRegistry {
      override resolve(): undefined {
        resolveCalls += 1;
        return undefined;
      }
    }
    const registry = new SkillRegistry(new ProbeRegistry());

    expect(() => registry.register(manifest({
      allowed_tools: [{ id: "Invalid Tool", version: "1.0.0" }],
    }))).toThrow();
    expect(resolveCalls).toBe(0);
  });
});
