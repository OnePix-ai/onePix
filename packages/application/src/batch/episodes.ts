import { artifactRefSchema, productionIdSchema, projectIdSchema, resourceRefSchema, sha256Schema, taskIdSchema } from "@onepix/domain";
import { z } from "zod";
import { imageToVideoInputSchema } from "../image-to-video/contracts.js";

const dependency = z.object({ episode_id: productionIdSchema, shot_id: productionIdSchema }).strict();
const shot = z.object({
  shot_id: productionIdSchema,
  take_id: productionIdSchema,
  depends_on: z.array(dependency).max(16).default([]),
}).strict();

export const episodePipelineSchema = z.enum(["short-drama", "series-production"]);
const videoRef = z.union([resourceRefSchema,artifactRefSchema.refine(ref => ref.kind === "video")]);
const manifest = <T extends z.ZodType>(video:T) => z.object({
  schema_version: z.literal(1),
  series_id: productionIdSchema,
  requested_episode_ids: z.array(productionIdSchema).min(1).max(12),
  episodes: z.array(z.object({
    episode_id: productionIdSchema,
    shots: z.array(shot.extend({
      source: z.discriminatedUnion("kind", [
        z.object({kind: z.literal("locked"), resource: videoRef}).strict(),
        z.object({
          kind: z.literal("generate"),
          video: video.optional().describe("Omit for a planning pass to discover the stable child task ID before file admission."),
        }).strict(),
      ]),
    })).min(1).max(128),
  }).strict()).min(1).max(64),
  max_new_video_calls: z.number().int().min(0).max(512),
  concurrency: z.number().int().min(1).max(4).default(1),
  allow_partial: z.boolean().default(false),
  follow_dependencies_ms: z.number().int().positive().max(3_600_000).optional()
    .describe("Extra time to follow prerequisites with a live owner before dispatching their authorized dependents."),
  recover_publications: z.boolean().optional()
    .describe("Verify and register a retained video produced by this batch. Never starts a replacement generation."),
  replay_batch_id: taskIdSchema.optional()
    .describe("Resume an existing batch only. Requires its original manifest, workspace and preflight digest."),
  preflight_digest: sha256Schema.optional(),
}).strict();

export const episodeManifestSchema = manifest(imageToVideoInputSchema);
// Scope before validating each selected take. Invalid settings on one shot can be
// reported without blocking independent shots when partial submission is requested.
export const episodeDraftSchema = manifest(z.record(z.string(),z.json()));

/** Persist only safe bindings. Video prompts, provider locators and credentials never enter the batch index. */
export const episodeAdmissionSchema = z.object({
  schema_version: z.literal(1),
  kind: z.literal("direct-episodes"),
  batch_id: taskIdSchema,
  project_id: projectIdSchema,
  pipeline_id: episodePipelineSchema,
  series_id: productionIdSchema,
  request_digest: sha256Schema,
  preflight_digest: sha256Schema,
  snapshot_id: z.string().min(1).max(256),
  shots: z.array(shot.extend({
    episode_id: productionIdSchema,
    task_id: taskIdSchema,
    input_digest: sha256Schema.optional(),
    resource: videoRef.optional(),
    action: z.enum(["locked","reuse","generate","blocked"]),
  })).min(1).max(512),
}).strict();
export type EpisodeAdmission = z.output<typeof episodeAdmissionSchema>;
export type EpisodeManifest = z.output<typeof episodeDraftSchema>;
