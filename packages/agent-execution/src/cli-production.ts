import { ipcChannels, ipcContract } from "@onepix/contracts";
import { z } from "zod";

const catalogRequest = z.object({
  schema_version: z.literal(1),
  section: z.enum(["pipelines", "models", "workflows", "voices", "templates"]).default("pipelines"),
  cursor: z.string().regex(/^[a-f0-9]{64}:[1-9][0-9]*$/u).max(96).optional(),
  limit: z.number().int().min(1).max(100).default(30),
}).strict();

export const creationCliProductionSchemas = {
  "production-catalog": catalogRequest,
  preflight: ipcContract[ipcChannels.taskStart].request,
} as const;
