import type {
  ModelDescriptor,
  SpeechSynthesisRequest,
  StrictJsonRecord,
} from "@onepix/model-ports";

const VOICE = "longanhuan_v3.6";

export function buildDashScopeTokenPlanTtsPayload(
  model: ModelDescriptor,
  request: SpeechSynthesisRequest,
): StrictJsonRecord {
  if (
    !model.capabilities.includes("speech") ||
    request.format !== "mp3" ||
    request.voice !== VOICE ||
    request.speed !== 1 ||
    request.reference_audio !== undefined
  ) {
    throw new TypeError("Token Plan TTS request is invalid");
  }
  return Object.freeze({
    model: model.model_id,
    input: Object.freeze({
      text: request.text,
      voice: VOICE,
      format: "mp3",
      sample_rate: 24_000,
    }),
  });
}
