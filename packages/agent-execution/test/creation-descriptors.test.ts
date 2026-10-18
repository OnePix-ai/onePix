import { expect, it } from "vitest";
import { z } from "zod";
import { AgentCommandRegistry } from "../src/command-registry.js";
import { createPipelineCommandDefinition } from "../src/pipeline-command.js";
const tool = { id: "test.read", version: "1.0.0" };
const definition = { ...tool, approval: "never" as const, description: "Read scoped evidence", idempotency: "safe" as const, sideEffect: "local-read" as const, inputSchema: z.object({ query: z.string().min(3) }).strict(), outputSchema: z.string(), execute: async () => "evidence" };
it("projects only allowed schemas and detaches them from future descriptors and registration", () => {
  const registry = new AgentCommandRegistry([definition]);
  expect(registry.creationDescriptors([])).toEqual([]);
  const projected = registry.creationDescriptors([tool]);
  expect(projected[0]).toMatchObject({ tool, input_schema: { required: ["query"], properties: { query: { type: "string", minLength: 3 } } } });
  try { (projected[0]!.input_schema as { required: string[] }).required.length = 0; } catch { /* frozen */ }
  expect(registry.creationDescriptors([tool])[0]!.input_schema).toMatchObject({ required: ["query"] });
  expect(() => registry.validateInput(tool, { query: "x" })).toThrow();
  expect(registry.snapshot()[0]).not.toHaveProperty("input_schema");
});

it("publishes every typed pipeline kind and its required input while keeping unsafe inputs guarded", () => {
  const command = createPipelineCommandDefinition({ start: async () => { throw Error("Descriptor inspection cannot execute"); } });
  const registry = new AgentCommandRegistry([command]);
  const schema = registry.creationDescriptors([{ id: "pipeline.execute", version: "1.0.0" }])[0]!.input_schema;
  expect(schema).toMatchObject({ oneOf: expect.any(Array) });
  const branches = schema.oneOf as { properties: { kind: { const: string }; input: Record<string, unknown> }; required: string[]; additionalProperties: boolean }[];
  expect(branches.map(branch => branch.properties.kind.const)).toEqual([
    "standard", "asset-based", "digital-human", "image-to-video", "action-transfer", "audio-transcription", "batch",
  ]);
  for (const branch of branches) {
    expect(branch.required).toEqual(expect.arrayContaining(["kind", "input"]));
    expect(branch.additionalProperties).toBe(false);
    expect(Object.keys(branch.properties.input).length).toBeGreaterThan(0);
  }
  expect(branches[0]!.properties.input).toMatchObject({ oneOf: expect.arrayContaining([
    expect.objectContaining({ required: expect.arrayContaining(["text", "template", "visual", "speech", "mode"]) }),
  ]) });
  let reads = 0;
  const unsafe = Object.defineProperty({}, "kind", { enumerable: true, get() { reads++; return "standard"; } });
  expect(() => registry.validateInput({ id: "pipeline.execute", version: "1.0.0" }, unsafe)).toThrow();
  expect(reads).toBe(0);
  expect(() => registry.validateInput({ id: "pipeline.execute", version: "1.0.0" }, { kind: "video" })).toThrow();
});
