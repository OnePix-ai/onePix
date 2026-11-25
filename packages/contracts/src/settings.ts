import { z } from "zod";

export const taskConfigurationSchema = z.object({
  schema_version: z.literal(2),
  max_calls: z.number().int().safe().min(1).nullable(),
  max_tool_calls: z.number().int().safe().min(1).nullable(),
  max_no_progress_retries: z.number().int().min(0).max(10),
  // Older settings may still include a local amount limit.
  cost_policy: z.unknown().optional(),
}).strict().transform(({ cost_policy: _legacyAmount, ...configuration }) => configuration);
export type TaskConfigurationV2 = z.infer<typeof taskConfigurationSchema>;
export const DEFAULT_TASK_CONFIGURATION: TaskConfigurationV2 = Object.freeze({
  schema_version: 2,
  max_calls: null,
  max_tool_calls: null,
  max_no_progress_retries: 2,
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
