import { expect, it } from "vitest";
import { z } from "zod";
import { AgentCommandRegistry } from "../src/command-registry.js";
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
