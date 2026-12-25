import { z } from "zod";
import { creationCostPolicySchema } from "./creation-policy.js";

/** Dispatch deadlines are per action; cumulative research authority is accounted separately. */
export function creatorResearchActionTimeoutMs(action:string):number {
  if (action === "web.fetch") return 20_000;
  return ["browser.open","browser.follow","browser.back","browser.click","browser.download"].includes(action)?300000:60000;
}

/** A user choice, not connector availability or a media-generation capability. */
export const creationResearchActionSchema = z.enum([
  "web.search", "web.fetch", "browser.open", "browser.read", "browser.find", "browser.follow",
  "browser.click", "browser.fill", "browser.select", "browser.scroll", "browser.back",
  "browser.screenshot", "browser.wait", "browser.download", "browser.close",
]);
export const creationResearchAuthorizationSchema = z.object({
  schema_version: z.literal(1),
  allowed_actions: z.array(creationResearchActionSchema).min(1).max(creationResearchActionSchema.options.length),
  connectors: z.array(z.enum(["exa", "tavily"])).max(2),
  network_policy: z.literal("public_only"),
  budget: z.object({
    max_operations: z.number().int().min(1).max(1000).nullable(),
    max_network_requests: z.number().int().min(1).max(10000).nullable(),
    max_bytes: z.number().int().min(1).max(1073741824).nullable(),
    max_time_ms: z.number().int().min(1).max(3600000).nullable(),
    cost_policy: creationCostPolicySchema.optional(),
  }).strict(),
}).strict().superRefine((value, context) => {
  if (new Set(value.allowed_actions).size !== value.allowed_actions.length || new Set(value.connectors).size !== value.connectors.length) {
    context.addIssue({ code: "custom", message: "Duplicate research authority" });
  }
  if (value.allowed_actions.includes("web.search") !== (value.connectors.length > 0)) {
    context.addIssue({ code: "custom", message: "Search authority requires explicit connectors" });
  }
});
export type CreationResearchAuthorizationV1 = z.infer<typeof creationResearchAuthorizationSchema>;
