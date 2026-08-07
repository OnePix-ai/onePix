import { z } from "zod";

export const contractVersionSchema = z
  .string()
  .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u);

export const taskIdSchema = z
  .string()
  .regex(/^(?:[a-z][a-z0-9_-]*|[0-9]{8}_[0-9]{6}_[a-z0-9]+)$/u);

export const isoDateTimeSchema = z.iso.datetime({ local: true, offset: true });

export type ContractVersion = z.infer<typeof contractVersionSchema>;
export type TaskId = z.infer<typeof taskIdSchema>;
