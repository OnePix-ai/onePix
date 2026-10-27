import { z } from "zod";
import { creationCostPolicySchema } from "@onepix/domain";

export const taskConfigurationSchema = z.object({
  schema_version: z.literal(2),
  max_calls: z.number().int().safe().min(1).nullable(),
  max_tool_calls: z.number().int().safe().min(1).nullable(),
  max_no_progress_retries: z.number().int().min(0).max(10),
  cost_policy: creationCostPolicySchema,
}).strict();
export type TaskConfigurationV2 = z.infer<typeof taskConfigurationSchema>;
export const DEFAULT_TASK_CONFIGURATION: TaskConfigurationV2 = Object.freeze({
  schema_version: 2,
  max_calls: null,
  max_tool_calls: null,
  max_no_progress_retries: 2,
  cost_policy: Object.freeze({kind: "unknown_allowed" as const}),
});

export const themePreferenceSchema = z.enum(["system", "light", "dark"]);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;

export const workspacePanelPreferencesSchema = z.object({
  workspace_sidebar_width: z.number().int().min(184).max(360),
  workspace_context_width: z.number().int().min(220).max(480),
}).strict();

export type WorkspacePanelPreferences = z.infer<
  typeof workspacePanelPreferencesSchema
>;
