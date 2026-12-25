import {assetFileSummarySchema} from "./asset-ui.js";
import { z } from "zod";
import {
  projectIdSchema,
  planningWorkspaceSelectionSchema,
  resourceRefSchema,
  taskDisplayTitleSchema,
} from "@onepix/domain";

const displayNameSchema = z.string().trim().min(1).max(128)
  .refine((value) => !/[\u0000-\u001f\u007f/\\]/u.test(value));
const relativeProjectPathSchema = z.string().min(1).max(1_024)
  .refine((value) =>
    !value.startsWith("/") &&
    !/^[A-Za-z]:\//u.test(value) &&
    !value.includes("\\")
  )
  .refine((value) => value.split("/").every(
    (segment) => segment !== "" && segment !== "." && segment !== "..",
  ));
const projectNodeIdSchema = z.string().regex(/^project_node_[a-z0-9]{26}$/u);
const projectFileLabelSchema = z.string().min(1).max(255)
  .refine((value) => !/[\u0000-\u001f\u007f/\\]/u.test(value));

export const rendererProjectSummarySchema = z.object({
  availability: z.enum(["available", "missing", "unreadable"]),
  display_name: displayNameSchema,
  project_id: projectIdSchema,
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
}).strict();

export const projectFolderSelectionSchema = z.object({
  derived_display_name: displayNameSchema,
  expires_at: z.iso.datetime({ offset: true }),
  selection_id: z.string().regex(/^project_selection_[a-z0-9]{26}$/u),
}).strict();

export const taskWorkspaceSelectionSchema = planningWorkspaceSelectionSchema;

export const workspaceFileScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

export const projectFileNodeSchema = z.object({
  expandable: z.boolean(),
  kind: z.enum(["directory", "file"]),
  label: projectFileLabelSchema,
  media_type: z.string().min(1).max(127).optional(),
  node_id: projectNodeIdSchema,
  relative_path: relativeProjectPathSchema,
  schema_version: z.literal(1),
  size: z.number().int().safe().nonnegative().optional(),
  task_title: taskDisplayTitleSchema.optional(),
}).strict();

export const projectFilePageSchema = z.object({
  cursor: z.string().min(1).max(256).nullable(),
  items: z.array(projectFileNodeSchema).max(200),
  scope: workspaceFileScopeSchema,
  scope_revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
}).strict();

export const MAX_HTML_PREVIEW_BYTES = 1_000_000;

export const projectFilePreviewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("html"),
    label: projectFileLabelSchema.refine(label => /^.+\.html?$/iu.test(label)),
    node_id: projectNodeIdSchema,
    schema_version: z.literal(1),
    html: z.string().min(1).max(MAX_HTML_PREVIEW_BYTES)
      .refine(value => new TextEncoder().encode(value).byteLength <= MAX_HTML_PREVIEW_BYTES),
  }).strict(),
  z.object({
    kind: z.literal("text"),
    asset_summary:assetFileSummarySchema.optional(),
    truncated:z.boolean().optional(),
    label: projectFileLabelSchema,
    node_id: projectNodeIdSchema,
    schema_version: z.literal(1),
    text: z.string().max(65_536),
  }).strict(),
  z.object({
    digest: z.string().regex(/^[a-f0-9]{64}$/u),
    expires_at: z.iso.datetime({ offset: true }),
    kind: z.literal("media"),
    label: projectFileLabelSchema,
    media_type: z.enum(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "audio/wav", "audio/mpeg", "audio/mp4"]),
    node_id: projectNodeIdSchema,
    preview_id: z.string().regex(/^project_preview_[a-z0-9]{26}$/u),
    schema_version: z.literal(1),
    size: z.number().int().safe().nonnegative(),
    url: z.string().regex(
      /^onepix-project:\/\/project_preview_[a-z0-9]{26}\/[a-f0-9]{64}\.(?:jpg|png|webp|mp4|mov|wav|mp3|m4a)$/u,
    ),
  }).strict().superRefine((preview, context) => {
    const extensionByMediaType = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "video/mp4": "mp4",
      "video/quicktime": "mov",
      "audio/wav":"wav", "audio/mpeg":"mp3", "audio/mp4":"m4a",
    } as const;
    const expected =
      `onepix-project://${preview.preview_id}/${preview.digest}.${extensionByMediaType[preview.media_type]}`;
    if (preview.url !== expected) {
      context.addIssue({
        code: "custom",
        message: "Project preview URL must match its opaque identity",
        path: ["url"],
      });
    }
  }),
  z.object({
    kind: z.literal("unsupported"),
    label: projectFileLabelSchema,
    node_id: projectNodeIdSchema,
    schema_version: z.literal(1),
  }).strict(),
]);

export const projectResourceValueSchema = z.object({
  display_name: projectFileLabelSchema,
  resource: resourceRefSchema,
}).strict();

export const historyProjectGroupSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("other") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

export type RendererProjectSummaryV1 = z.infer<
  typeof rendererProjectSummarySchema
>;
export type ProjectFolderSelectionV1 = z.infer<
  typeof projectFolderSelectionSchema
>;
export type TaskWorkspaceSelectionV1 = z.infer<
  typeof taskWorkspaceSelectionSchema
>;
export type WorkspaceFileScopeV1 = z.infer<typeof workspaceFileScopeSchema>;
export type ProjectFileNodeV1 = z.infer<typeof projectFileNodeSchema>;
export type ProjectFilePageV1 = z.infer<typeof projectFilePageSchema>;
export type ProjectFilePreviewV1 = z.infer<typeof projectFilePreviewSchema>;
export type HistoryProjectGroupV1 = z.infer<typeof historyProjectGroupSchema>;
