import { gzipSync, gunzipSync } from "node:zlib";

import { parseBoundedProviderJson } from "../llm/response.js";
import { arkAgentPlanAsrLanguage } from "../ark-agent-plan/asr-codec.js";
import { ArkAgentPlanAsrError } from "../ark-agent-plan/asr-contracts.js";

const MAX_FRAME_BYTES = 1024 * 1024;

export interface ArkAgentPlanAsrFrame {
  readonly terminal: boolean;
  readonly sequence?: number;
  readonly error_code?: number;
  readonly payload: unknown;
}

export function encodeArkAgentPlanAsrRequest(options: { readonly language?: string; readonly context?: string } = {}): Uint8Array {
  if (options.context !== undefined && (typeof options.context !== "string" || options.context.length === 0 || options.context.length > 10_000)) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
  let language: string | undefined;
  try { language = arkAgentPlanAsrLanguage(options.language === undefined ? [] : [options.language]); } catch { throw new ArkAgentPlanAsrError("CONFIG_INVALID"); }
  return encode(1, 1, 1, new TextEncoder().encode(JSON.stringify({
    user: { uid: "onepix" },
    audio: { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1, ...(language === undefined ? {} : { language }) },
    request: { model_name: "bigmodel", enable_itn: true, enable_punc: true, enable_ddc: true, show_utterances: true, enable_nonstream: false, ...(options.context === undefined ? {} : { corpus: { context: JSON.stringify({ context_type: "dialog_ctx", context_data: [{ text: options.context }] }) } }) },
  })));
}

export function encodeArkAgentPlanAsrAudio(audio: Uint8Array, sequence: number, last: boolean): Uint8Array {
  if (!(audio instanceof Uint8Array) || audio.byteLength === 0 || audio.byteLength > 6400 || !Number.isSafeInteger(sequence) || sequence < 2 || sequence > 0x7fff_ffff) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
  return encode(2, last ? 3 : 1, last ? -sequence : sequence, audio);
}

function encode(type: number, flags: number, sequence: number, bytes: Uint8Array): Uint8Array {
  const payload = gzipSync(bytes);
  const frame = Buffer.alloc(12 + payload.byteLength);
  frame.set([0x11, type << 4 | flags, type === 1 ? 0x11 : 0x01, 0]);
  frame.writeInt32BE(sequence, 4);
  frame.writeUInt32BE(payload.byteLength, 8);
  frame.set(payload, 12);
  return frame;
}

export function decodeArkAgentPlanAsrFrame(bytes: Uint8Array): ArkAgentPlanAsrFrame {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > MAX_FRAME_BYTES) throw new TypeError();
    const frame = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerSize = (frame[0]! & 15) * 4;
    const type = frame[1]! >> 4;
    const flags = frame[1]! & 15;
    const compression = frame[2]! & 15;
    if (frame[0]! >> 4 !== 1 || headerSize < 4 || headerSize > frame.length || (type !== 9 && type !== 15) || flags > 3 || frame[2]! >> 4 !== 1 || compression > 1 || frame[3] !== 0) throw new TypeError();
    let offset = headerSize;
    let sequence: number | undefined;
    const terminal = (flags & 2) !== 0;
    if (flags & 1) {
      sequence = frame.readInt32BE(offset);
      offset += 4;
      // The official server example uses a positive final serial. Only the
      // explicit terminal flag establishes completion; a negative serial alone cannot.
      if (sequence === 0 || (!terminal && sequence < 0)) throw new TypeError();
    }
    let error_code: number | undefined;
    if (type === 15) {
      error_code = frame.readUInt32BE(offset);
      offset += 4;
      if (error_code === 0) throw new TypeError();
    }
    const size = frame.readUInt32BE(offset);
    offset += 4;
    if (size !== frame.byteLength - offset || size === 0) throw new TypeError();
    const payloadBytes = compression === 1 ? gunzipSync(frame.subarray(offset), { maxOutputLength: MAX_FRAME_BYTES }) : frame.subarray(offset);
    const payload = parseBoundedProviderJson(payloadBytes);
    return { terminal, ...(sequence === undefined ? {} : { sequence }), ...(error_code === undefined ? {} : { error_code }), payload };
  } catch {
    throw new ArkAgentPlanAsrError("OUTPUT_INVALID");
  }
}
