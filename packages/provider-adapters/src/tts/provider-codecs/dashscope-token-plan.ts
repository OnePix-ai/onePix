import type {
  ModelDescriptor,
  SpeechSynthesisRequest,
  StrictJsonRecord,
} from "@onepix/model-ports";

const MODEL_ID = "qwen-audio-3.0-tts-plus";
const VOICE = "longanhuan_v3.6";

export function buildDashScopeTokenPlanTtsPayload(
  model: ModelDescriptor,
  request: SpeechSynthesisRequest,
): StrictJsonRecord {
  if (
    model.model_id !== MODEL_ID ||
    request.format !== "mp3" ||
    request.voice !== VOICE ||
    request.speed !== 1 ||
    request.reference_audio !== undefined
  ) {
    throw new TypeError("Token Plan TTS request is invalid");
  }
  return Object.freeze({
    model: MODEL_ID,
    input: Object.freeze({
      text: request.text,
      voice: VOICE,
      format: "mp3",
      sample_rate: 24_000,
    }),
  });
}
