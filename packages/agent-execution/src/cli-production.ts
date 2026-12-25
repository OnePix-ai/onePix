import { ipcChannels, ipcContract } from "@onepix/contracts";
import { productionIdSchema, projectIdSchema } from "@onepix/domain";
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
  "episode-status": z.object({
    schema_version: z.literal(1),
    project_id: projectIdSchema,
    series_id: productionIdSchema,
    episode_id: productionIdSchema,
    shot_id: productionIdSchema.optional(),
    take_id: productionIdSchema.optional(),
  }).strict(),
} as const;
