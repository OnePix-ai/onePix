import { usesNativeAudio } from "@onepix/application";
import { framesToSamplesCeil, productionIdSchema, resourceRefSchema, sha256Schema, taskIdSchema } from "@onepix/domain";
import { z } from "zod";

const decisionSchema = z.object({
  utterance_id: productionIdSchema,
  kind: z.enum(["reuse", "subtitle_only", "synthesize"]),
}).strict();
const paddingSchema = z.object({
  shot_id: productionIdSchema,
  lead_frames: z.number().int().nonnegative().max(3600),
  tail_frames: z.number().int().nonnegative().max(3600),
}).strict();
export const seriesRecoveryApprovalSchema = z.object({
  schema_version: z.literal(1),
  original_task_id: taskIdSchema,
  original_identity: sha256Schema,
  successor_task_id: taskIdSchema,
  work_digest: sha256Schema,
  checkpoint_digest: sha256Schema,
  scripts: resourceRefSchema,
  shared_result: resourceRefSchema,
  episodes: z.array(z.discriminatedUnion("kind", [
    z.object({ episode_id: productionIdSchema, original_task_id: taskIdSchema, kind: z.literal("retained_export") }).strict(),
    z.object({
      episode_id: productionIdSchema,
      original_task_id: taskIdSchema,
      kind: z.literal("dialogue"),
      decisions: z.array(decisionSchema).max(1024),
      padding: z.array(paddingSchema).max(128),
    }).strict(),
  ])).min(1).max(12),
}).strict();
export type SeriesRecoveryApproval = z.infer<typeof seriesRecoveryApprovalSchema>;
export type SeriesRecoveryEpisode = SeriesRecoveryApproval["episodes"][number];
export type RecoverySpeechInspection =
  | { utterance_id: string; kind: "reuse"; measurement: { samples: number } }
  | { utterance_id: string; kind: "subtitle_only" | "synthesize" };
interface DialogueRecipe {
  video?:{audio_mode?:"native"|"hybrid"|"voice_driven"|undefined};
  output: { fps: { numerator: number; denominator: number } };
  lead_frames: number;
  tail_frames: number;
  shots: readonly {
    shot_id: string;
    audio_mode?:"native"|"voice_driven"|undefined;
    duration_policy: "auto" | "explicit" | "locked";
    duration_frames?: number | undefined;
    dialogue_cues: readonly { utterance_id: string }[];
  }[];
}

export function planRecoveredDialogue(recipe: DialogueRecipe, rows: readonly RecoverySpeechInspection[]) {
  const ids = recipe.shots.filter(shot=>!usesNativeAudio(recipe,shot)).flatMap(shot => shot.dialogue_cues.map(cue => cue.utterance_id));
  const byId = new Map(rows.map(row => [row.utterance_id, row]));
  if (new Set(ids).size !== ids.length || byId.size !== rows.length ||
      ids.length !== rows.length || ids.some(id => !byId.has(id))) {
    throw Error("series_recovery_dialogue_identity");
  }
  const padding: z.infer<typeof paddingSchema>[] = [];
  let start = 0;
  const sample = (frame: number) => framesToSamplesCeil(frame, 48_000, recipe.output.fps);
  for (const shot of recipe.shots) {
    const duration = shot.duration_frames;
    if(usesNativeAudio(recipe,shot)&&duration){start+=duration;continue;}
    if (shot.duration_policy === "auto" || !duration) throw Error("series_recovery_dialogue_fixed_clock");
    const selected = shot.dialogue_cues.map(cue => byId.get(cue.utterance_id)!);
    const subtitle = selected.some(row => row.kind === "subtitle_only");
    if (subtitle && selected.length !== 1) {
      throw Error("series_recovery_subtitle_scope");
    }
    const knownSamples = selected.reduce((sum, row) => sum + (row.kind === "reuse" ? row.measurement.samples : 0), 0);
    let lead = recipe.lead_frames;
    let tail = recipe.tail_frames;
    while (knownSamples > sample(start + duration - tail) - sample(start + lead)) {
      if (knownSamples > sample(start + duration) - sample(start) ||
          selected.some(row => row.kind !== "reuse") || (lead === 0 && tail === 0)) {
        throw Error("series_recovery_dialogue_duration");
      }
      if (lead > 0 && (tail === 0 || recipe.lead_frames - lead <= recipe.tail_frames - tail)) lead--;
      else tail--;
    }
    if (lead !== recipe.lead_frames || tail !== recipe.tail_frames) {
      padding.push({ shot_id: shot.shot_id, lead_frames: lead, tail_frames: tail });
    }
    start += duration;
  }
  return { decisions: rows.map(({ utterance_id, kind }) => ({ utterance_id, kind })), padding };
}
