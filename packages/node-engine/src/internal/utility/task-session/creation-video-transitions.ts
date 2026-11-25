import type { VideoCreationDocumentV2 } from "@onepix/domain";

type Clip = Pick<VideoCreationDocumentV2["timeline"]["clips"][number], "shot_id" | "start_frame" | "duration_frames">;
type FrameRate = VideoCreationDocumentV2["brief"]["output"]["fps"];
interface TransitionPair {
  readonly cut_frame: number;
  readonly left_shot_id: string;
  readonly right_shot_id: string;
  readonly left_sample: number;
  readonly right_sample: number;
}
interface TransitionObservation {
  readonly cut_frame: number;
  readonly status: "consistent" | "concern" | "unavailable";
  readonly explanation: string;
}

export function frameTimestampMs(frame: number, fps: FrameRate): number {
  return ceilRatio(BigInt(frame) * 1000n * BigInt(fps.denominator), BigInt(fps.numerator));
}

function ceilRatio(numerator: bigint, denominator: bigint): number {
  return Number((numerator + denominator - 1n) / denominator);
}

export function firstDeliveryFrame(authoredFrame: number, authored: FrameRate, delivery: FrameRate): number {
  return ceilRatio(BigInt(authoredFrame) * BigInt(authored.denominator) * BigInt(delivery.numerator),
    BigInt(authored.numerator) * BigInt(delivery.denominator));
}

export function planVideoFrameRange(range: { start_frame: number; end_frame: number }, fps: FrameRate, durationFrames: number, maxFrames: number) {
  const length = range.end_frame - range.start_frame;
  if (range.end_frame > durationFrames || length * fps.denominator > 30 * fps.numerator) {
    throw Error("analysis_video_frame_range_unavailable");
  }
  const count = Math.min(maxFrames, length);
  const frames = Array.from({ length: count }, (_, index) => range.start_frame +
    (count === 1 ? Math.floor((length - 1) / 2) : Math.floor(index * (length - 1) / (count - 1))));
  return { frames, timestamps_ms: frames.map(frame => frameTimestampMs(frame, fps)), pairs: [] as TransitionPair[] };
}

export function planTransitionSamples(clips: readonly Clip[], fps: FrameRate, cuts: readonly number[], maxFrames: number, delivery: FrameRate = fps) {
  const sortedClips = [...clips].sort((left, right) => left.start_frame - right.start_frame);
  const boundaries = cuts.map(cut => {
    const index = sortedClips.findIndex(clip => clip.start_frame === cut);
    const left = sortedClips[index - 1];
    const right = sortedClips[index];
    if (!left || !right || left.shot_id === right.shot_id || left.start_frame + left.duration_frames !== cut) {
      throw Error("analysis_transition_boundary_unavailable");
    }
    const rightFrame = firstDeliveryFrame(cut, fps, delivery);
    const leftFrame = rightFrame - 1;
    if (leftFrame < firstDeliveryFrame(left.start_frame, fps, delivery) ||
        rightFrame >= firstDeliveryFrame(right.start_frame + right.duration_frames, fps, delivery)) {
      throw Error("analysis_transition_delivery_pair_unavailable");
    }
    return { cut_frame: cut, left_shot_id: left.shot_id, right_shot_id: right.shot_id, leftFrame, rightFrame };
  });
  const frames = [...new Set(boundaries.flatMap(({ leftFrame, rightFrame }) => [leftFrame, rightFrame]))].sort((left, right) => left - right);
  if (frames.length > maxFrames) throw Error("analysis_transition_budget_exceeded");
  const pairs: TransitionPair[] = boundaries.map(({ leftFrame, rightFrame, ...boundary }) => ({
    ...boundary,
    left_sample: frames.indexOf(leftFrame),
    right_sample: frames.indexOf(rightFrame),
  }));
  return {
    frames,
    timestamps_ms: frames.map(frame => frameTimestampMs(frame, delivery)),
    pairs,
  };
}

export function verifyTransitionObservations(pairs: readonly TransitionPair[], observations: readonly TransitionObservation[]) {
  const byCut = new Map(observations.map(observation => [observation.cut_frame, observation]));
  if (pairs.length !== observations.length || byCut.size !== pairs.length) throw Error("analysis_transition_observation_mismatch");
  return pairs.map(pair => {
    const observation = byCut.get(pair.cut_frame);
    if (!observation) throw Error("analysis_transition_observation_mismatch");
    return { ...pair, status: observation.status, explanation: observation.explanation };
  });
}
