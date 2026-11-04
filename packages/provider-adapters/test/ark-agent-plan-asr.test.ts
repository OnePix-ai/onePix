import { describe, expect, it, vi } from "vitest";
import { audioTranscriptionRequestSchema, modelDescriptorSchema, safeProviderProfileV4Schema, type ProviderSnapshotId } from "@onepix/model-ports";
import { createProfileFromTemplate } from "../src/catalog/index.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../src/core/semaphore.js";
import { ArkAgentPlanAsrAdapter } from "../src/ark-agent-plan/asr-adapter.js";
import { ArkAgentPlanAsrError, type ArkAgentPlanAsrAudioInput, type ArkAgentPlanAsrTransportInput } from "../src/ark-agent-plan/asr-contracts.js";

const profileId = "provider_profile_01j80000000000000000000000";
const model = modelDescriptorSchema.parse({ adapter: { id: "volcengine-agent-plan", version: "1.0.0" }, provider_id: "volcengine-agent-plan", model_id: "doubao-seed-asr-2.0", version: "2026-11-04", verified: true, capabilities: ["transcription"], input_modalities: ["audio"], output_modalities: ["text"], parameter_schema: { type: "object", properties: {}, additionalProperties: false } });
const created = createProfileFromTemplate({ alias: "Ark ASR", profile_id: profileId, template_id: "volcengine-agent-plan" });
const profile = safeProviderProfileV4Schema.parse({ ...created, enabled: true, credential_ref: "credential_01j80000000000000000000000", models: [model] });
const request = audioTranscriptionRequestSchema.parse({ audio: { id: "res_01j80000000000000000000000", digest: "a".repeat(64), schema_version: 1, task_id: "task_01j80000000000000000000000" }, task_id: "task_01j80000000000000000000000", correlation_id: "correlation_01j80000000000000000000000", language_hints: [], selection: { profile_id: profileId, provider_id: profile.provider_id, model_id: model.model_id } });
const clock: ProviderSemaphoreClock = { now: () => Date.now(), setTimeout: (fn, delay) => setTimeout(fn, delay), clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
const terminal = { result: { text: "你好，一素。", utterances: [{ text: "你好，一素。", start_time: 0, end_time: 1000, definite: true }] } };
function setup(recognize: (input: ArkAgentPlanAsrTransportInput, signal: AbortSignal) => Promise<unknown> = async () => terminal, prepareError?: ArkAgentPlanAsrError) {
  const audio = new Uint8Array([1, 2, 3, 4]);
  const source = { prepare: vi.fn(async (_input: ArkAgentPlanAsrAudioInput, _signal: AbortSignal) => { if (prepareError !== undefined) throw prepareError; return audio; }) };
  const transport = { recognize: vi.fn(recognize) };
  const adapter = new ArkAgentPlanAsrAdapter(profile, model, { audio_source: source, transport, clock, concurrency: new ProviderConcurrencyRegistry(clock), snapshot_id: `provider_snapshot_${"8".repeat(64)}` as ProviderSnapshotId });
  return { adapter, source, transport, audio };
}

describe("Ark Agent Plan ASR adapter", () => {
  it("transcribes task-owned canonical PCM with api-key purpose and clears owned bytes", async () => {
    let submitted: unknown;
    const values = setup(async input => { submitted = { audio: [...input.audio], credential: input.credential }; return terminal; });
    await expect(values.adapter.transcribe(request, new AbortController().signal)).resolves.toEqual({ adapter: profile.adapter, diagnostics: [], transcript: "你好，一素。" });
    expect(submitted).toMatchObject({ audio: [1, 2, 3, 4], credential: { credential_ref: profile.credential_ref, purpose: { authorization: "api-key", provider_id: "volcengine-agent-plan", profile_id: profileId }, placements: [{ kind: "header-api-key", name: "x-api-key" }] } });
    expect(values.audio).toEqual(new Uint8Array(4));
    expect(values.source.prepare.mock.calls[0]?.[0]).toMatchObject({ audio: request.audio, task_id: request.task_id });
  });

  it("rejects selection drift and unsupported prompt controls before audio access", async () => {
    const { adapter, source, transport } = setup();
    for (const invalid of [{ ...request, selection: { ...request.selection, model_id: "wrong" } }, { ...request, language_hints: ["zh", "en"] }, { ...request, language_hints: ["unsupported"] }]) {
      await expect(adapter.transcribe(invalid, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CAPABILITY_UNAVAILABLE" } });
    }
    expect(source.prepare).not.toHaveBeenCalled();
    expect(transport.recognize).not.toHaveBeenCalled();
  });

  it("maps documented single language hints and prompt into recognition context", async () => {
    let submitted: unknown;
    const { adapter } = setup(async input => { submitted = input; return terminal; });
    await adapter.transcribe({ ...request, language_hints: ["zh"], prompt: "onePix，一素" }, new AbortController().signal);
    expect(submitted).toMatchObject({ language: "zh-CN", context: "onePix，一素" });
  });

  it("never replays a failed recognition submission and redacts provider details", async () => {
    const { adapter, transport, audio } = setup(async () => { throw new ArkAgentPlanAsrError("UPSTREAM_UNAVAILABLE"); });
    await expect(adapter.transcribe(request, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_UNAVAILABLE", retryable: false, detail: "Provider operation failed" } });
    expect(transport.recognize).toHaveBeenCalledTimes(1);
    expect(audio).toEqual(new Uint8Array(4));
  });

  it("preserves bounded audio-normalization timeouts without submitting upstream", async () => {
    const { adapter, transport } = setup(undefined, new ArkAgentPlanAsrError("TIMEOUT"));
    await expect(adapter.transcribe(request, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });
    expect(transport.recognize).not.toHaveBeenCalled();
  });

  it("settles cancellation even when a downstream transport does not cooperate", async () => {
    const controller = new AbortController();
    const { adapter, transport } = setup(async () => new Promise(() => undefined));
    const pending = adapter.transcribe(request, controller.signal);
    await vi.waitFor(() => expect(transport.recognize).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
  });
});
