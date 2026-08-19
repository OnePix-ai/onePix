import type { SpeechSynthesisRequest } from "@onepix/model-ports";

export function buildAzureSpeechSsml(
  input: Pick<SpeechSynthesisRequest, "speed" | "text" | "voice">,
): Uint8Array {
  const percent = Math.round((input.speed - 1) * 100);
  const rate = `${percent >= 0 ? "+" : ""}${String(percent)}%`;
  const language = /^([A-Za-z]{2,3}-[A-Za-z0-9]{2,8})-/u.exec(input.voice)?.[1] ?? "en-US";
  const ssml = `<speak version="1.0" xml:lang="${escapeXml(language)}"><voice name="${escapeXml(input.voice)}"><prosody rate="${rate}">${escapeXml(input.text)}</prosody></voice></speak>`;
  return new TextEncoder().encode(ssml);
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
