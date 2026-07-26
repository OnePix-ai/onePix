import { describe, expect, it } from "vitest";

import { createStandardInput } from "@onepix/application";
import {
  pipelineStages,
  templateBundleRefSchema,
} from "@onepix/domain";

import {
  createStandardDefinition,
  PipelineRegistry,
} from "../src/index.js";

const TASK_ID = "task_standard";
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});

describe("Standard definition", () => {
  it("defines exact standard@1.0.0 identity, versions, and eight-stage order", () => {
    const definition = createStandardDefinition();

    expect({
      id: definition.id,
      version: definition.version,
    }).toEqual({ id: "standard", version: "1.0.0" });
    expect(definition.steps.map(({ id }) => id)).toEqual(pipelineStages);
    expect(definition.steps.map(({ version }) => version))
      .toEqual(pipelineStages.map(() => "1.0.0"));
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.steps)).toBe(true);
    expect(definition.steps.every((step) => Object.isFrozen(step))).toBe(true);
    expect(
      definition.steps.every(({ retryPolicy }) =>
        Object.isFrozen(retryPolicy)
      ),
    ).toBe(true);
  });

  it("creates a strict Standard-safe initial context from normalized input", async () => {
    const definition = createStandardDefinition();
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 1,
      text: "Definition fixture.",
    }, { defaultTemplate: template });
    const context = await definition.createContext(input, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });

    expect(context).toMatchObject({
      final_probe: null,
      final_video: null,
      input,
      inventory: [],
      schema_version: 1,
      task_id: TASK_ID,
      template: null,
      template_category: null,
      warnings: [],
      workspace_path: `workspaces/${TASK_ID}`,
    });
    await expect(definition.createContext(
      { ...input, absolute_output: "/private/final.mp4" } as never,
      { emitProgress: async () => undefined, taskId: TASK_ID },
    )).rejects.toThrow();
  });

  it("strictly validates buildResult and rejects duplicate registry entries", async () => {
    const definition = createStandardDefinition();
    const registry = new PipelineRegistry([definition]);

    expect(registry.get("standard", "1.0.0")).toBeDefined();
    expect(() => new PipelineRegistry([definition, definition]))
      .toThrow("Duplicate pipeline: standard@1.0.0");
    await expect(definition.buildResult({
      schema_version: 1,
      unsafe: () => "function",
    } as never)).rejects.toThrow();
  });
});
