import type { SpeechSynthesisRequest } from "@onepix/model-ports";

export function buildOpenAiSpeechPayload(
  modelId: string,
  request: SpeechSynthesisRequest,
): Readonly<{
  input: string;
  model: string;
  response_format: "mp3" | "wav";
  speed: number;
  voice: string;
}> {
  return Object.freeze({
    input: request.text,
    model: modelId,
    response_format: request.format,
    speed: request.speed,
    voice: request.voice,
  });
}
