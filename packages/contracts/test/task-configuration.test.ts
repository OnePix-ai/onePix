import { expect, it } from "vitest";
import { DEFAULT_TASK_CONFIGURATION, taskConfigurationSchema } from "../src/settings.js";

it("defaults task calls and money to unrestricted independent dimensions", () => {
  expect(taskConfigurationSchema.parse(DEFAULT_TASK_CONFIGURATION)).toEqual({
    schema_version: 1, max_calls: null, cost_policy: {kind: "unknown_allowed"},
  });
  expect(taskConfigurationSchema.parse({...DEFAULT_TASK_CONFIGURATION, max_calls: 3}).max_calls).toBe(3);
  expect(taskConfigurationSchema.parse({...DEFAULT_TASK_CONFIGURATION, cost_policy: {kind: "bounded", max_cost_microunits: 0}}).max_calls).toBeNull();
  for (const max_calls of [0, -1, 1.5, Infinity, NaN]) {
    expect(taskConfigurationSchema.safeParse({...DEFAULT_TASK_CONFIGURATION, max_calls}).success).toBe(false);
  }
});
