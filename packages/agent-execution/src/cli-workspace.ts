import { workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { taskWorkspaceSelectionSchema, workspaceFileScopeSchema } from "@onepix/contracts";
import { artifactRefSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { capabilitySelectionSchema } from "@onepix/application";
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

const agentAttachment = {
  schema_version: version,
  scope: workspaceFileScopeSchema,
  kind: z.literal("agent"),
  task_session_id: taskSessionIdSchema.optional().describe("Supply the owning session for an existing conversation. Omit for a new draft."),
};

// Accept local drive and POSIX names, never URLs, device paths or shares. The
// native host checks the selected file's actual identity and workspace scope.
const selectedLocalPath = z.string().min(2).max(4096).refine(path => {
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false;
  const prefix = /^(?:\/|[a-zA-Z]:[\\/])/u.exec(path);
  return prefix !== null && path.slice(prefix[0].length).split(/[\\/]/u)
    .every(part => part !== "" && part !== "." && part !== ".." && !part.includes(":"));
}).describe("Absolute path of a local file explicitly selected by the user, or a directory inside the workspace.");

const fileReference = z.union([
    z.object({
      ...scopedFile,
      kind: z.literal("pipeline"),
      task_id: taskIdSchema,
      workspace: taskWorkspaceSelectionSchema,
      expected_sha256: sha256Schema.optional(),
      analysis_selection: capabilitySelectionSchema.optional().describe("Selected asset-analysis model for a local video. With beacon.host enabled, supported Qwen models accept MP4/MOV up to 128 MiB."),
      purpose: z.enum(["happywan","wan-video","seedance-video","compose"]).optional().describe("Import a local composition source, HappyWan media, a Wan 2.7/3.0 source clip, or a Seedance source video within its file limit."),
    }).strict(),
    z.object({ ...agentAttachment, relative_path: workspaceRelativePathSchema }).strict(),
    z.object({ ...agentAttachment, absolute_path: selectedLocalPath }).strict(),
  ]);

export const creationCliWorkspaceSchemas = {
  files: z.object({
    ...scopedFile,
    relative_path: workspaceRelativePathSchema.optional(),
    cursor: z.string().regex(/^[a-f0-9]{64}:[1-9][0-9]{0,3}$/u).nullable().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }).strict(),
  "file-preview": z.object({
    ...scopedFile,
    relative_path: workspaceRelativePathSchema.regex(/\.(?:html?|md|markdown)$/iu)
      .describe("Relative .html, .htm, .md or .markdown file for a scoped workspace preview."),
    view: z.enum(["preview","source","browser"]).optional().describe("Defaults to preview. Source returns Markdown text. Browser opens interactive HTML on Desktop and returns after the window closes."),
  }).strict()
    .refine(input=>input.view!=="source" || /\.(?:md|markdown)$/iu.test(input.relative_path), "Source view requires a Markdown file")
    .refine(input=>input.view!=="browser" || /\.html?$/iu.test(input.relative_path), "Browser view requires an HTML file"),
  "file-reference": fileReference,
  "file-references": z.object({
    schema_version: version,
    items: z.array(z.object({
      key:z.string().min(1).max(128), request:fileReference,
    }).strict()).min(1).max(100).refine(items=>new Set(items.map(item=>item.key)).size===items.length),
  }).strict(),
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
