import { gzipSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { parseArkAgentPlanAsrResult } from "../src/ark-agent-plan/asr-codec.js";
import {
  decodeArkAgentPlanAsrFrame,
  encodeArkAgentPlanAsrAudio,
  encodeArkAgentPlanAsrRequest,
} from "../src/node/ark-agent-plan-asr-codec.js";

function response(payload: string, flags = 3, sequence = -2) {
  const body = gzipSync(payload);
  const frame = Buffer.alloc(12 + body.length);
  frame.set([0x11, 0x90 | flags, 0x11, 0]);
  frame.writeInt32BE(sequence, 4);
  frame.writeUInt32BE(body.length, 8);
  frame.set(body, 12);
  return frame;
}

const finalResult = { result: { text: "你好，一素。", utterances: [
  { text: "你好，", start_time: 100, end_time: 650, definite: true },
  { text: "一素。", start_time: 700, end_time: 1200, definite: true },
] }, audio_info: { duration: 1250 } };

describe("Ark Agent Plan ASR binary protocol", () => {
  it("encodes the full request and final audio with gzip and negative sequence", () => {
    const start = Buffer.from(encodeArkAgentPlanAsrRequest());
    expect([...start.subarray(0, 4)]).toEqual([0x11, 0x11, 0x11, 0]);
    expect(start.readInt32BE(4)).toBe(1);
    expect(start.readUInt32BE(8)).toBe(start.byteLength - 12);
    expect(JSON.parse(gunzipSync(start.subarray(12)).toString())).toEqual({
      user: { uid: "onepix" },
      audio: { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 },
      request: { model_name: "bigmodel", enable_itn: true, enable_punc: true, enable_ddc: true, show_utterances: true, enable_nonstream: false },
    });
    const audio = Buffer.from(encodeArkAgentPlanAsrAudio(new Uint8Array([1, 2, 3, 4]), 2, true));
    expect([...audio.subarray(0, 4)]).toEqual([0x11, 0x23, 0x01, 0]);
    expect(audio.readInt32BE(4)).toBe(-2);
    expect([...gunzipSync(audio.subarray(12))]).toEqual([1, 2, 3, 4]);
  });

  it("encodes documented language and context as data in the request", () => {
    const frame = Buffer.from(encodeArkAgentPlanAsrRequest({ language: "zh-CN", context: "onePix，一素" }));
    expect(JSON.parse(gunzipSync(frame.subarray(12)).toString())).toMatchObject({ audio: { language: "zh-CN" }, request: { corpus: { context: JSON.stringify({ context_type: "dialog_ctx", context_data: [{ text: "onePix，一素" }] }) } } });
  });

  it("decodes a terminal response and normalizes only final utterance timestamps", () => {
    const decoded = decodeArkAgentPlanAsrFrame(response(JSON.stringify(finalResult)));
    expect(decoded).toMatchObject({ terminal: true, sequence: -2, payload: finalResult });
    expect(parseArkAgentPlanAsrResult(decoded.payload)).toEqual({
      transcript: "你好，一素。",
      utterances: [{ text: "你好，", start_ms: 100, end_ms: 650 }, { text: "一素。", start_ms: 700, end_ms: 1200 }],
    });
  });

  it("accepts the official positive terminal server sequence only with its terminal flag", () => {
    expect(decodeArkAgentPlanAsrFrame(response(JSON.stringify(finalResult), 3, 3))).toMatchObject({ terminal: true, sequence: 3, payload: finalResult });
    expect(decodeArkAgentPlanAsrFrame(response(JSON.stringify(finalResult), 1, 3))).toMatchObject({ terminal: false, sequence: 3 });
    expect(() => decodeArkAgentPlanAsrFrame(response(JSON.stringify(finalResult), 3, 0))).toThrow();
  });

  it("rejects truncated, mismatched, duplicate-key, and decompression-bomb responses", () => {
    const frame = response(JSON.stringify(finalResult));
    expect(() => decodeArkAgentPlanAsrFrame(frame.subarray(0, frame.length - 1))).toThrow();
    const badSign = response(JSON.stringify(finalResult), 1, -2);
    expect(() => decodeArkAgentPlanAsrFrame(badSign)).toThrow();
    expect(() => decodeArkAgentPlanAsrFrame(response('{"result":{},"result":{}}'))).toThrow();
    expect(() => decodeArkAgentPlanAsrFrame(response(JSON.stringify({ text: "a".repeat(1024 * 1024 + 1) })))).toThrow();
  });

  it("accepts documented whitespace between final utterances while preserving transcript text", () => {
    expect(parseArkAgentPlanAsrResult({ result: { text: "这是字节跳动， 今日头条母公司。", utterances: [
      { text: "这是字节跳动，", start_time: 0, end_time: 1705, definite: true, words: [] },
      { text: "今日头条母公司。", start_time: 2110, end_time: 3696, definite: true, words: [] },
    ] } }).transcript).toBe("这是字节跳动， 今日头条母公司。");
  });

  it("rejects ambiguous, empty, interim, or non-monotonic final transcript data", () => {
    for (const result of [
      { result: { text: "" } },
      { result: { text: "你好", utterances: [{ text: "你好", start_time: 0, end_time: 1, definite: false }] } },
      { result: { text: "wrong", utterances: finalResult.result.utterances } },
      { result: { text: "你好", utterances: [{ text: "你好", start_time: 4, end_time: 2, definite: true }] } },
      { result: [{ text: "one" }, { text: "two" }] },
    ]) expect(() => parseArkAgentPlanAsrResult(result)).toThrow();
  });
});
