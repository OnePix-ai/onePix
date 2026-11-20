import { compositionClockFits, pipelineAuthoredInputsFit, type PipelineAuthoring } from "@onepix/application";
import { outputSpecSchema } from "@onepix/domain";
import { compositionLimits } from "@onepix/media";

export class AuthoredCompositionPlanError extends Error {}

/** Resolve the authored clock before any provider effect; templates do not select media strategies. */
export function resolvePipelineAuthoringPlan(input: { authoring?: PipelineAuthoring | undefined; count: number; fps: number; title: string | null; duration_frames?: number | undefined }) {
  const authoring = input.authoring;
  const count = input.count;
  if (count < 1 || count > compositionLimits.maxClips || authoring?.shots && authoring.shots.length !== count) throw new AuthoredCompositionPlanError("Authored shot count must match planned content");
  const fps = authoring?.output?.fps ?? { numerator: input.fps, denominator: 1 };
  const total = authoring?.output?.duration_frames ?? input.duration_frames ?? authoring?.shots?.reduce((sum, shot) => sum + (shot.duration_frames ?? Math.round(5 * fps.numerator / fps.denominator)), 0) ?? Math.round(count * 5 * fps.numerator / fps.denominator);
  const fixed = authoring?.shots?.reduce((sum, shot) => sum + (shot.duration_frames ?? 0), 0) ?? 0;
  const unspecified = count - (authoring?.shots?.filter(shot => shot.duration_frames !== undefined).length ?? 0);
  const remainder = total - fixed;
  if (remainder < unspecified || unspecified === 0 && remainder !== 0) throw new AuthoredCompositionPlanError("Authored duration cannot cover all shots");
  let remaining = remainder, pending = unspecified;
  const shots = Array.from({ length: count }, (_, index) => {
    const chosen = authoring?.shots?.[index];
    const duration = chosen?.duration_frames ?? Math.floor(remaining / pending);
    if (chosen?.duration_frames === undefined) { remaining -= duration; pending -= 1; }
    return { ...chosen, id: chosen?.id ?? `shot_${index}`, visual_kind: chosen?.visual_kind ?? authoring?.visual_kind ?? "image", duration_frames: duration };
  });
  const narration = authoring?.narration ?? true;
  const effects = authoring?.effect_tracks;
  if (effects?.some(track => track.clips.some(clip => clip.start_frame + clip.duration_frames > total))) throw new AuthoredCompositionPlanError("Effect timing exceeds authored composition capacity");
  if (!compositionClockFits(total, fps)) throw new AuthoredCompositionPlanError("Authored duration exceeds composition frame or duration capacity");
  if (!pipelineAuthoredInputsFit(shots, narration, effects, input.title ? 1 : 0)) throw new AuthoredCompositionPlanError("Authored work exceeds composition input capacity; reduce distinct media or audio tracks");
  const output = outputSpecSchema.parse(authoring?.output ?? { schema_version: 1, width: 1080, height: 1920, fps, duration_frames: total, duration_tolerance_frames: 0 });
  return { shots, narration, output };
}
