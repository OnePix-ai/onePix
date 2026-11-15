import { z } from "zod";
import {
  fitInheritedOverlayCopy, overlayCharacterFields, overlayEpisodeNumberSchema, overlayTimingFields, overlayTitleSchema, shotOverlayCopyLimits,
  productionIdSchema, type ScreenplayV1, type ShotOverlay, type VideoCreationDocumentV2,
} from "@onepix/domain";
import type { DialogueClockV2 } from "./dialogue-clock.js";

const episodeTimingSchema = z.object({ duration_frames: overlayTimingFields.duration_frames }).strict();
export const shortDramaPresentationInputSchema = z.object({
  series_title: overlayTitleSchema.optional().describe("Standalone display title, defaulting to the work title. The series manifest supplies this for series episodes."),
  episode_number: overlayEpisodeNumberSchema.optional().describe("Standalone display episode number, when requested. The series manifest supplies this for series episodes."),
  opening: episodeTimingSchema.optional().describe("Opt in to an overlay at the start of the first shot. Duration is limited to that shot."),
  ending: episodeTimingSchema.optional().describe("Opt in to an overlay at the end of the last shot. Duration is limited to that shot."),
  characters: z.array(z.object({
    ...overlayCharacterFields,
    ...overlayTimingFields,
    name: overlayCharacterFields.name.optional().describe("Display name, defaulting to the canonical screenplay role name."),
    shot_id: productionIdSchema,
  }).strict()).max(64).optional().describe("Optional introductions for visible characters. Use actual shot and screenplay role IDs, and timings relative to the shot in output frames."),
}).strict().describe("Optional short-drama text overlays. Include only the overlays requested for the finished video. All copy is composed locally.");

type PresentationInput = z.infer<typeof shortDramaPresentationInputSchema>;

/** Project the opted-in copy onto the same measured clock as picture and dialogue. */
export function resolveDramaOverlays(
  presentation: PresentationInput | undefined,
  work: VideoCreationDocumentV2,
  screenplay: ScreenplayV1,
  shots: DialogueClockV2["shots"],
): ReadonlyMap<string, ShotOverlay[]> {
  const cues = new Map<string, ShotOverlay[]>();
  if (!presentation) return cues;
  const add = (shotId: string, cue: ShotOverlay) => {
    const existing = cues.get(shotId);
    if (existing) existing.push(cue);
    else cues.set(shotId, [cue]);
  };
  const first = shots[0]!;
  const last = shots[shots.length - 1]!;
  if (presentation.opening || presentation.ending) {
    const series_title = overlayTitleSchema.parse(presentation.series_title ?? fitInheritedOverlayCopy(work.brief.title, shotOverlayCopyLimits.seriesTitle));
    const episode = { series_title, ...(presentation.episode_number === undefined ? {} : { episode_number: presentation.episode_number }) };
    let opening = Math.min(first.duration_frames, presentation.opening?.duration_frames ?? 0);
    let ending = Math.min(last.duration_frames, presentation.ending?.duration_frames ?? 0);
    if (first === last && opening && ending && opening + ending > first.duration_frames) {
      if (first.duration_frames === 1) throw Error("drama_episode_overlays_no_room");
      opening = Math.min(opening, Math.ceil(first.duration_frames / 2));
      ending = Math.min(ending, first.duration_frames - opening);
    }
    if (opening) add(first.shot_id, { id: "opening", kind: "opening", ...episode, start_frame: 0, duration_frames: opening });
    if (ending) add(last.shot_id, { id: "ending", kind: "ending", ...episode, start_frame: last.duration_frames - ending, duration_frames: ending });
  }
  for (const { shot_id, name, ...cue } of presentation.characters ?? []) {
    const timing = shots.find(shot => shot.shot_id === shot_id);
    if (!timing || cue.start_frame + cue.duration_frames > timing.duration_frames) throw Error("drama_character_overlay_timing");
    const role = screenplay.roles.find(role => role.role_id === cue.role_id);
    const displayName = name ?? fitInheritedOverlayCopy(role?.name ?? "", shotOverlayCopyLimits.characterName);
    add(shot_id, { ...cue, id: `character_${cue.role_id}`, kind: "character", name: overlayCharacterFields.name.parse(displayName) });
  }
  return cues;
}
