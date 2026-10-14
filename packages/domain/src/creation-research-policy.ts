import { z } from "zod";
import { creationCostPolicySchema } from "./creation-policy.js";

/** A user choice, not connector availability or a media-generation capability. */
export const creationResearchActionSchema = z.enum([
  "web.search", "browser.open", "browser.read", "browser.find", "browser.follow",
  "browser.click", "browser.fill", "browser.select", "browser.scroll", "browser.back",
  "browser.screenshot", "browser.wait", "browser.download", "browser.close",
]);
export const creationResearchAuthorizationSchema = z.object({
  schema_version: z.literal(1),
  allowed_actions: z.array(creationResearchActionSchema).min(1).max(14),
  connectors: z.array(z.enum(["exa", "tavily"])).max(2),
  network_policy: z.literal("public_only"),
  budget: z.object({
    max_operations: z.number().int().min(1).max(1000),
    max_network_requests: z.number().int().min(1).max(10000),
    max_bytes: z.number().int().min(1).max(1073741824),
    max_time_ms: z.number().int().min(1).max(3600000),
    cost_policy: creationCostPolicySchema,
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
