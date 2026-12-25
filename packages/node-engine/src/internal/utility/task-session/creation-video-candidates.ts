import { z } from "zod";
import {
  canonicalCreationValue, sampledVideoJointObservationSchema,
  type CreationAssetAnalysisInput, type CreationMaterializationProof,
} from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import { sampledFramesSchema, type SampledFrames } from "@onepix/media";

export const videoCandidateSamples = z.array(z.object({
  comparison_index: z.number().int().min(0).max(2),
  samples: sampledFramesSchema,
  resources: z.array(resourceRefSchema).min(1).max(12),
}).strict()).max(3);

type Candidates = z.infer<typeof videoCandidateSamples>;
type Observation = z.infer<typeof sampledVideoJointObservationSchema>;

/** Still references keep their existing slots. All temporal samples, across
 * every take, share the single original frame allowance and vision call. */
export function comparisonPlan(input: CreationAssetAnalysisInput) {
  const videos = input.comparisons.flatMap(({ role, source }, comparison_index) => {
    if (source.kind === "workspace-document" || source.artifact.kind === "image") return [];
    if (source.artifact.kind !== "video" || role !== "candidate") throw Error("analysis_comparison_media_unavailable");
    return [{ comparison_index, artifact: source.artifact }];
  });
  const perCandidate = Math.floor(input.limits.max_frames / (videos.length + 1));
  if (!perCandidate) throw Error("analysis_comparison_frame_budget");
  return { videos, perCandidate, primary: input.limits.max_frames - perCandidate * videos.length };
}

export function imageComparisons(source: CreationMaterializationProof) {
  return { ...source, comparisons: source.comparisons.filter(row => !row.proof.media_type.startsWith("video/")) };
}

export function takeOffsets(clock: Pick<SampledFrames, "decoded_frames" | "start_pts" | "end_pts" | "time_base">, limit: number) {
  const ticks = BigInt(clock.end_pts) - BigInt(clock.start_pts);
  const ms = Number(ticks) * clock.time_base.numerator * 1000 / clock.time_base.denominator;
  if (ms <= 0 || !Number.isSafeInteger(Math.ceil(ms))) throw Error("analysis_candidate_clock_invalid");
  const last = Math.ceil(ms) - 1, count = Math.min(limit, clock.decoded_frames, last + 1);
  return Array.from({ length: count }, (_, i) => Math.floor(count === 1 ? last / 2 : i * last / (count - 1)));
}

export function assertCandidateSamples(input: CreationAssetAnalysisInput, candidates: Candidates) {
  const { videos, perCandidate } = comparisonPlan(input);
  if (videos.length !== candidates.length) throw Error("analysis_comparison_proof_missing");
  for (const [i, { comparison_index, samples, resources }] of candidates.entries()) {
    const video = videos[i]!;
    const offsets = takeOffsets(samples, perCandidate);
    if (video.comparison_index !== comparison_index || video.artifact.digest !== samples.source_digest ||
        samples.frames.length !== resources.length || samples.frames.length !== offsets.length ||
        samples.frames.some((frame, j) => frame.requested_ms !== offsets[j] || frame.frame_index >= samples.decoded_frames)) {
      throw Error("analysis_candidate_sample_mismatch");
    }
  }
}

export function comparisonPrompt(input: CreationAssetAnalysisInput, candidates: Candidates, previousSlots: number) {
  if (!candidates.length) return "";
  let slot = previousSlots;
  const groups = candidates.map(({ comparison_index, samples }) => ({
    comparison_index, purpose: input.comparisons[comparison_index]!.purpose,
    input_slots: samples.frames.map(() => ++slot),
    sample_times_ms: samples.frames.map(frame => frame.requested_ms),
  }));
  return `\nCandidate takes: ${canonicalCreationValue(groups)}. Compare each against the primary for the requested goal. Each take has its own clock. Describe only primary samples in frames. Add comparisons with one object per candidate: {"comparison_index":number,"status":"prefer-primary"|"prefer-candidate"|"tie"|"unavailable","primary_indices":[number],"candidate_indices":[number],"explanation":string}. Cite zero-based sample indices within each take, never input slots. If evidence is insufficient use unavailable. Still samples cannot verify continuous motion, sound or lip sync.`;
}

export function compareTakes(input: CreationAssetAnalysisInput, candidates: Candidates, observed: Observation, primary: ReadonlyMap<number, string>) {
  const { videos } = comparisonPlan(input);
  return candidates.map(({ comparison_index, samples }, i) => {
    const matching = observed.comparisons?.filter(row => row.comparison_index === comparison_index);
    const observation = matching?.length === 1 ? matching[0] : undefined;
    const supported = observation && observation.primary_indices.length && observation.candidate_indices.length &&
      observation.primary_indices.every(index => primary.has(index)) &&
      observation.candidate_indices.every(index => index < samples.frames.length);
    return {
      ...(supported ? observation : {
        comparison_index, status: "unavailable" as const, primary_indices: [], candidate_indices: [],
        explanation: "Missing or ambiguous citations for the supplied takes.",
      }),
      artifact: videos[i]!.artifact,
      time_base: samples.time_base,
      frames: samples.frames.map(({ frame_index, requested_ms, pts, duration_ticks }) =>
        ({ frame_index, requested_ms, pts, duration_ticks })),
    };
  });
}
