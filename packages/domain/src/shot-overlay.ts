import { z } from "zod";
import { productionIdSchema } from "./production-assets.js";

export const shotOverlayCopyLimits = {
  seriesTitle: 64,
  characterName: 18,
  characterIdentity: 18,
  characterBackground: 48,
} as const;
const overlayCopy = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\u2028\u2029]+$/u);
/** Fit inherited metadata to a single overlay line without splitting a Unicode character. */
export function fitInheritedOverlayCopy(raw: string, limit: number): string {
  const text = raw.replace(/\s+/gu, " ").trim();
  if (text.length <= limit) return text;
  let prefix = "";
  for (const character of text) {
    if (prefix.length + character.length >= limit) break;
    prefix += character;
  }
  return `${prefix.trimEnd()}…`;
}
export const overlayTitleSchema = overlayCopy(shotOverlayCopyLimits.seriesTitle);
export const overlayEpisodeNumberSchema = z.number().int().safe().positive();
export const overlayCharacterFields = {
  role_id: productionIdSchema,
  name: overlayCopy(shotOverlayCopyLimits.characterName),
  identity: overlayCopy(shotOverlayCopyLimits.characterIdentity).optional(),
  background: overlayCopy(shotOverlayCopyLimits.characterBackground).optional(),
  placement: z.enum(["left", "right"]),
};
export const overlayTimingFields = {
  start_frame: z.number().int().safe().nonnegative(),
  duration_frames: z.number().int().min(1).max(3600),
};
const base = { id: z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/u), ...overlayTimingFields };
const episode = { ...base, series_title: overlayTitleSchema, episode_number: overlayEpisodeNumberSchema.optional() };

export const shotOverlaySchema = z.discriminatedUnion("kind", [
  z.object({ ...episode, kind: z.literal("opening") }).strict(),
  z.object({ ...episode, kind: z.literal("ending") }).strict(),
  z.object({ ...base, ...overlayCharacterFields, kind: z.literal("character") }).strict(),
]);
export type ShotOverlay = z.infer<typeof shotOverlaySchema>;

type CharacterTiming = Pick<Extract<ShotOverlay, { kind: "character" }>, "placement" | "start_frame" | "duration_frames">;
type OverlayTiming = Pick<ShotOverlay, "start_frame" | "duration_frames">;

function overlappingOverlayFrames(first: OverlayTiming, second: OverlayTiming): boolean {
  return first.start_frame < second.start_frame + second.duration_frames && second.start_frame < first.start_frame + first.duration_frames;
}

export function overlappingCharacterOverlays(first: CharacterTiming, second: CharacterTiming): boolean {
  return first.placement === second.placement && overlappingOverlayFrames(first, second);
}

export const maxShotOverlays = 12;
export const shotOverlaysSchema = z.array(shotOverlaySchema).max(maxShotOverlays).superRefine((overlays, ctx) => {
  const identities = new Set<string>();
  for (const [index, cue] of overlays.entries()) {
    const identity = cue.kind === "character" ? `character:${cue.role_id}` : cue.kind;
    const duplicateId = overlays.findIndex(other => other.id === cue.id) !== index;
    const overlaps = overlays.slice(0, index).some(other => {
      if (cue.kind === "character") return other.kind === "character" && overlappingCharacterOverlays(cue, other);
      return other.kind !== "character" && overlappingOverlayFrames(cue, other);
    });
    if (identities.has(identity) || duplicateId || overlaps) {
      ctx.addIssue({ code: "custom", path: [index], message: "shot_overlay_identity_or_placement_conflict" });
    }
    identities.add(identity);
  }
});
