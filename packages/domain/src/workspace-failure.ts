import { z } from "zod";

/** Public, path-free failure codes shared by workspace callers and the task trace. */
export const workspaceFailureCodeSchema = z.enum([
  "workspace_time_binding_mismatch",
  "workspace_not_authorized",
  "workspace_file_not_found",
  "workspace_operation_timeout",
  "workspace_operation_outcome_unknown",
]);
export type WorkspaceFailureCode = z.infer<typeof workspaceFailureCodeSchema>;
