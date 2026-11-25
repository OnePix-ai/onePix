import { expect, it } from "vitest";
import { DEFAULT_TASK_CONFIGURATION, taskConfigurationSchema } from "../src/settings.js";

it("defaults model and tool calls to unlimited with bounded recovery", () => {
  expect(taskConfigurationSchema.parse(DEFAULT_TASK_CONFIGURATION)).toEqual({
    schema_version: 2, max_calls: null, max_tool_calls: null,
    max_no_progress_retries: 2,
  });
  expect(taskConfigurationSchema.parse({...DEFAULT_TASK_CONFIGURATION, max_calls: 3}))
    .toEqual({...DEFAULT_TASK_CONFIGURATION, max_calls: 3});
  expect(taskConfigurationSchema.parse({...DEFAULT_TASK_CONFIGURATION, max_tool_calls: 7}))
    .toEqual({...DEFAULT_TASK_CONFIGURATION, max_tool_calls: 7});
  for (const field of ["max_calls", "max_tool_calls"] as const) {
    for (const limit of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(taskConfigurationSchema.safeParse({...DEFAULT_TASK_CONFIGURATION, [field]: limit}).success).toBe(false);
    }
  }
});

it.each([{kind: "bounded", max_cost_microunits: 0}, {kind: "unknown_allowed"}, "invalid legacy amount"])(
  "discards a legacy cost setting while preserving current limits (%j)",
  cost_policy => {
    const current = {schema_version: 2, max_calls: 3, max_tool_calls: 7, max_no_progress_retries: 1};
    expect(taskConfigurationSchema.parse({...current,cost_policy})).toEqual(current);
  },
);

it("bounds automatic no-progress recovery independently of task limits", () => {
  for (const max_no_progress_retries of [0, 10]) {
    expect(taskConfigurationSchema.parse({...DEFAULT_TASK_CONFIGURATION, max_no_progress_retries}))
      .toEqual({...DEFAULT_TASK_CONFIGURATION, max_no_progress_retries});
  }
  for (const max_no_progress_retries of [-1, 1.5, 11, Infinity, NaN, null]) {
    expect(taskConfigurationSchema.safeParse({...DEFAULT_TASK_CONFIGURATION, max_no_progress_retries}).success).toBe(false);
  }
});

it("requires the complete current task configuration without unknown fields", () => {
  for (const schema_version of [1, 3, undefined]) {
    expect(taskConfigurationSchema.safeParse({...DEFAULT_TASK_CONFIGURATION, schema_version}).success).toBe(false);
  }
  for (const field of ["max_tool_calls", "max_no_progress_retries"] as const) {
    expect(taskConfigurationSchema.safeParse({...DEFAULT_TASK_CONFIGURATION, [field]: undefined}).success).toBe(false);
  }
  expect(taskConfigurationSchema.safeParse({...DEFAULT_TASK_CONFIGURATION, extra: true}).success).toBe(false);
});
