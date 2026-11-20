import { workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { taskWorkspaceSelectionSchema, workspaceFileScopeSchema } from "@onepix/contracts";
import { artifactRefSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { z } from "zod";

const version = z.literal(1);
const revision = z.number().int().safe().nonnegative();
const scopedFile = {
  schema_version: version,
  scope: workspaceFileScopeSchema,
  relative_path: workspaceRelativePathSchema,
};
const artifact = {
  schema_version: version,
  task_session_id: taskSessionIdSchema,
  document_revision: revision,
  artifact: artifactRefSchema,
};

export const creationCliWorkspaceSchemas = {
  files: z.object({
    ...scopedFile,
    relative_path: workspaceRelativePathSchema.optional(),
    cursor: z.string().regex(/^[a-f0-9]{64}:[1-9][0-9]{0,3}$/u).nullable().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }).strict(),
  "file-reference": z.discriminatedUnion("kind", [
    z.object({
      ...scopedFile,
      kind: z.literal("pipeline"),
      task_id: taskIdSchema,
      workspace: taskWorkspaceSelectionSchema,
      expected_sha256: sha256Schema.optional(),
    }).strict(),
    z.object({
      ...scopedFile,
      kind: z.literal("agent"),
      task_session_id: taskSessionIdSchema,
    }).strict(),
  ]),
  artifacts: z.object({
    schema_version: version,
    task_session_id: taskSessionIdSchema,
    document_revision: revision.optional(),
  }).strict(),
  "artifact-preview": z.object({
    ...artifact,
    offset: revision.optional(),
    limit: z.number().int().min(1).max(1_048_576).optional(),
  }).strict(),
  export: z.object(artifact).strict(),
} as const;
