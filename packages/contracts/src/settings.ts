import { z } from "zod";
import { creationResearchActionSchema, creationResearchAuthorizationSchema, sessionPermissionSchema,
  type CreationResearchAuthorizationV1 } from "@onepix/domain";

export const conversationPreferencesSchema = z.object({
  permission: sessionPermissionSchema.default("workspace-write"),
  fontSize: z.number().int().min(12).max(24).default(14),
  sendKey: z.enum(["enter", "mod-enter"]).default("enter"),
  autoReview: z.boolean().default(true),
  sessionSearch: z.boolean().default(true),
  voiceInput: z.boolean().default(true),
}).strict();
export type ConversationPreferences = z.infer<typeof conversationPreferencesSchema>;

export function conversationPreferences(settings: Readonly<Record<string, unknown>>): ConversationPreferences {
  const parsed = conversationPreferencesSchema.safeParse(settings.conversation);
  const prefs = parsed.success ? parsed.data : conversationPreferencesSchema.parse({});
  if (!prefs.autoReview && prefs.permission === "auto") prefs.permission = "workspace-write";
  return prefs;
}

const noResearchLimits = { max_operations:null, max_network_requests:null, max_bytes:null, max_time_ms:null };
export const researchPreferencesSchema = z.object({
  scope: z.enum(["off", "search", "browser"]),
  budget: creationResearchAuthorizationSchema.shape.budget.omit({ cost_policy:true }).default(noResearchLimits),
}).strict();
export type ResearchPreferences = z.infer<typeof researchPreferencesSchema>;

export function researchPreferences(settings: Readonly<Record<string, unknown>>): ResearchPreferences {
  // Only a missing preference inherits the historical scope. Invalid values must never enable access.
  if (settings.research === undefined) return researchPreferencesSchema.parse({scope:"browser"});
  const parsed = researchPreferencesSchema.safeParse(settings.research);
  return parsed.success ? parsed.data : researchPreferencesSchema.parse({scope:"off"});
}

function tighterLimit(global: number | null, requested: number | null | undefined) {
  if (requested == null) return global;
  return global === null ? requested : Math.min(global, requested);
}

/** Intersect at admission only. Replays and recovery retain the original authorization and its consumed budget. */
export function freezeResearchAuthorization(
  settings: Readonly<Record<string, unknown>>,
  enabled: readonly CreationResearchAuthorizationV1["connectors"][number][],
  requested?: CreationResearchAuthorizationV1,
): CreationResearchAuthorizationV1 | undefined {
  const {scope, budget} = researchPreferences(settings);
  if (scope === "off") return undefined;
  const request = requested === undefined ? undefined : creationResearchAuthorizationSchema.parse(requested);
  const connectors = [...new Set((request?.connectors ?? enabled).filter(id => enabled.includes(id)))];
  const allowed_actions = (request?.allowed_actions ?? creationResearchActionSchema.options)
    .filter(action => action === "web.search" ? connectors.length > 0 : scope === "browser");
  if (allowed_actions.length === 0) return undefined;
  return creationResearchAuthorizationSchema.parse({
    schema_version: 1, network_policy: "public_only", connectors, allowed_actions,
    budget: {
      ...request?.budget,
      max_operations: tighterLimit(budget.max_operations, request?.budget.max_operations),
      max_network_requests: tighterLimit(budget.max_network_requests, request?.budget.max_network_requests),
      max_bytes: tighterLimit(budget.max_bytes, request?.budget.max_bytes),
      max_time_ms: tighterLimit(budget.max_time_ms, request?.budget.max_time_ms),
    },
  });
}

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

// At most 60 seconds of mono PCM16 at 16 kHz plus the WAV header.
export const voiceRequestSchema = z.discriminatedUnion("action",[
  z.object({action:z.enum(["status","prepare","cancel"])}).strict(),
  z.object({action:z.literal("transcribe"),audio:z.string().min(64).max(2_560_060).refine(value=>
    value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(value))}).strict(),
]);
export const voiceResponseSchema = z.object({
  status:z.enum(["ready","unprepared","preparing","failed","disabled"]),
  text:z.string().max(16000).optional(),
}).strict();
export type VoiceRequest = z.infer<typeof voiceRequestSchema>;
export type VoiceResponse = z.infer<typeof voiceResponseSchema>;
