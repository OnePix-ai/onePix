import { z } from "zod";

export const providerSnapshotIdSchema = z.string()
  .regex(/^provider_snapshot_[a-f0-9]{64}$/u);
export type ProviderSnapshotId = z.infer<typeof providerSnapshotIdSchema>;
