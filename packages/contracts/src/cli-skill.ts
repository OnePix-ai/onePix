import { z } from "zod";

export const cliSkillAgentIdSchema = z.enum([
  "codex", "claude", "cursor", "gemini", "windsurf", "doubao", "qwen", "qwen-code", "workbuddy", "deepseek-harness", "opencode",
]);
export type CliSkillAgentId = z.infer<typeof cliSkillAgentIdSchema>;

export const cliSkillStatusSchema = z.object({
  mode: z.enum(["development", "packaged"]),
  agents: z.array(z.object({
    id: cliSkillAgentIdSchema,
    label: z.string().min(1).max(32),
    installed: z.boolean(),
    can_install: z.literal(false).optional(),
  }).strict()).max(cliSkillAgentIdSchema.options.length),
}).strict();
export type CliSkillStatus = z.infer<typeof cliSkillStatusSchema>;

export const cliSkillInstallSchema = z.object({
  agent_ids: z.array(cliSkillAgentIdSchema).min(1).max(cliSkillAgentIdSchema.options.length)
    .refine(ids => new Set(ids).size === ids.length),
}).strict();

export const cliSkillInstallResultSchema = z.object({ installed: z.array(cliSkillAgentIdSchema).max(cliSkillAgentIdSchema.options.length) }).strict();
export const cliSkillDownloadResultSchema = z.object({ saved: z.boolean() }).strict();
