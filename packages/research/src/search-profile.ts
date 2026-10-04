import { z } from "zod";
/** Opaque Main-owned identity. Never a credential or a digest derived from one. */
export const researchSearchConnectorPinSchema = z.object({
  connector_id: z.enum(["exa", "tavily"]),
  credential_version: z.uuid(),
  adapter_version: z.literal("1.0.0"),
}).strict();
export type ResearchSearchConnectorPin = z.infer<typeof researchSearchConnectorPinSchema>;
