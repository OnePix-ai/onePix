import { z } from "zod";

export const searchConnectorIdSchema = z.enum(["exa", "tavily"]);

export const searchConnectorFailureCodeSchema = z.enum([
  "invalid_credential",
  "forbidden",
  "quota",
  "billing",
  "rate_limited",
  "timeout",
  "network",
  "upstream",
  "invalid_response",
  "unsafe_url",
  "unavailable",
]);

export const searchConnectorSettingsEntrySchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  id: searchConnectorIdSchema,
  primary: z.boolean(),
}).strict();

export const searchConnectorSettingsViewSchema = z.object({
  connectors: z.tuple([
    searchConnectorSettingsEntrySchema.extend({ id: z.literal("exa") }),
    searchConnectorSettingsEntrySchema.extend({ id: z.literal("tavily") }),
  ]),
  schema_version: z.literal(1),
}).strict().superRefine((view, context) => {
  const primary = view.connectors.filter(({ primary }) => primary);
  if (primary.length > 1 || primary.some(({ configured, enabled }) => !configured || !enabled)) {
    context.addIssue({ code: "custom", message: "Search connector primary is invalid" });
  }
  for (const [index, connector] of view.connectors.entries()) {
    if (connector.enabled && !connector.configured) {
      context.addIssue({
        code: "custom",
        message: "Enabled search connector must be configured",
        path: ["connectors", index],
      });
    }
  }
});

export const searchConnectorCredentialRequestSchema = z.object({
  connector_id: searchConnectorIdSchema,
  secret: z.string().trim().min(1).max(4_096),
}).strict();

export const searchConnectorIdRequestSchema = z.object({
  connector_id: searchConnectorIdSchema,
}).strict();

export const searchConnectorEnabledRequestSchema = searchConnectorIdRequestSchema.extend({
  enabled: z.boolean(),
}).strict();

export const searchConnectorTestResultSchema = z.discriminatedUnion("status", [
  z.object({
    connector_id: searchConnectorIdSchema,
    schema_version: z.literal(1),
    status: z.literal("connected"),
  }).strict(),
  z.object({
    connector_id: searchConnectorIdSchema,
    error_code: searchConnectorFailureCodeSchema,
    schema_version: z.literal(1),
    status: z.literal("failed"),
  }).strict(),
]);

export type SearchConnectorFailureCode = z.infer<typeof searchConnectorFailureCodeSchema>;
export type SearchConnectorId = z.infer<typeof searchConnectorIdSchema>;
export type SearchConnectorSettingsViewV1 = z.infer<typeof searchConnectorSettingsViewSchema>;
export type SearchConnectorTestResultV1 = z.infer<typeof searchConnectorTestResultSchema>;
