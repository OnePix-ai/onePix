import { expect, it } from "vitest";
import { parseCreationTurn, type CreationTurnV2 } from "@onepix/agent-contracts";
import type { ProviderConfigSnapshot, ProviderRegistryLease, TextGenerationRequest, VideoGenerationInput } from "@onepix/model-ports";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { createAgentRuntimeFactory } from "../../src/utility/agent/runtime-factory.js";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import { provenEvaluationProfile } from "./evaluation-model-capability-fixture.js";

const adapter = { id: "openai-compatible", version: "1.0.0" };
const selection = { model_id: "declared-creator-model", provider_id: "openai-compatible", profile_id: `provider_profile_${"a".repeat(26)}` };
const directVideo = {max_reference_images: 2, max_reference_audio: 0, frames_and_references: "separate" as const, last_frame_requires_first: true, audio_reference_requires_image: false, native_audio: true, default_generate_audio: true, output_sizes: [{width: 1920, height: 1080}], min_duration_seconds: 4, max_duration_seconds: 30};
const reply = { schema_version: 2 as const, type: "reply" as const, assistant_message: "Ready", rolling_summary: "Prepared" };

function snapshot(contextWindow?: number): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: { planning: selection }, profiles: [provenEvaluationProfile({
    adapter, alias: "Creator", display_name: "Creator", provider_id: selection.provider_id, profile_id: selection.profile_id,
    template_id: "openai-compatible", template_version: 1, enabled: true, config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`,
    endpoint: { kind: "https", origin: "https://example.test", proxy: null }, result_origins: ["https://example.test"],
    limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 },
    models: [{ adapter, model_id: selection.model_id, provider_id: selection.provider_id, version: "1.0.0", verified: true,
      capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"], parameter_schema: {},
      ...(contextWindow === undefined ? {} : { context_window_tokens: contextWindow }) }],
  })] });
}

function fixture(contextWindow?: number) {
  const state = { current: snapshot(contextWindow), calls: [] as TextGenerationRequest[], videoRoles: new Map<string, readonly VideoGenerationInput["kind"][]>() };
  const unused = (): never => { throw Error("unrelated_provider_capability"); };
  const lease = (source: ProviderConfigSnapshot): ProviderRegistryLease => ({
    snapshot: source, snapshot_id: source.snapshot_id, defaults: source.defaults, workflow_catalog: [],
    catalog: source.profiles.flatMap(profile => profile.models.map(model => ({ alias: profile.alias, profile_id: profile.profile_id, model }))),
    retain: unused, release() {}, resolveText: () => ({ async generate(request) {
      state.calls.push(request);
      return { adapter, diagnostics: [], response_format: "json", response: reply };
    } }),
    resolveManagedText: unused, resolveTranscription: unused, resolveVision: unused, resolveImage: unused,
    directVideo: selected => selected.model_id === "saved-video" && state.videoRoles.get(source.snapshot_id)?.includes("reference_image") ? directVideo : undefined,
    videoInputRoles: selected => {
      if (selected.model_id !== "saved-video" || selected.profile_id !== selection.profile_id || selected.provider_id !== selection.provider_id) throw Error("unrelated_video_selection");
      return state.videoRoles.get(source.snapshot_id) ?? [];
    }, resolveVideo: unused, resolveSpeech: unused, resolveWorkflow: unused,
  });
  const factory = createAgentRuntimeFactory({ executionMode: "packaged", providerHost: {
    retainAgentCurrent: () => lease(state.current), restore: async original => lease(original),
    async listImageToVideoCapabilities(scoped) {
      return state.videoRoles.get(scoped.snapshot_id)?.includes("reference_video")
        ? [{selection:{...selection,model_id:"saved-video"},display_name:"Video",source:"direct",local_video_upload:true}]
        : [];
    },
  } });
  return { factory, state };
}

function turn(): CreationTurnV2 {
  return parseCreationTurn({ schema_version: 2, task_session_id: `task_session_${"a".repeat(26)}`, scope: "global",
    current_stage: "research", phase: "working", execution_policy: { schema_version: 1, mode: "interactive" },
    document: { schema_version: 2, work_kind: "video", id: "work-output-budget", revision: 0,
      brief: { title: "Demo", objective: "Create a video", language: "en", output: { schema_version: 1, width: 640, height: 360, fps: { numerator: 30, denominator: 1 }, duration_frames: 90, duration_tolerance_frames: 0 } },
      shots: [], artifacts: [], timeline: { clips: [] }, audio_tracks: [], resource_bindings: [] },
    messages: [{ role: "user", text: "Create a video", previews: [] }], tools: [], observations: [], resource_catalog: catalogFixture(),
    remaining_model_calls: 12, remaining_tool_calls: 24,
  });
}

it.each([
  { contextWindow: undefined, outputTokens: 32768, inputTokens: 483328 },
  { contextWindow: 1000000, outputTokens: 32768, inputTokens: 959040 },
  { contextWindow: 262144, outputTokens: 32768, inputTokens: 221184 },
  { contextWindow: 65536, outputTokens: 16384, inputTokens: 40960 },
])("dispatches creator decisions with the planning output allowance bounded by context $contextWindow", async ({ contextWindow, outputTokens, inputTokens }) => {
  const f = fixture(contextWindow), first = (await f.factory.beginCreation())!;
  expect(first.decisions.measureContext!(turn(), [])).toMatchObject({ input_budget_tokens: inputTokens, fits: true });
  expect(await first.decisions.decide(turn(), { signal: new AbortController().signal })).toEqual(reply);
  expect(f.state.calls[0]).toMatchObject({ selection, max_output_tokens: outputTokens, response_format: "json", reasoning: { mode: "auto", effort: "high" } });
  first.release();

  f.state.current = snapshot(32768);
  const restored = await f.factory.restoreCreation(first.identity);
  expect(restored.decisions.measureContext!(turn(), [])).toMatchObject({ input_budget_tokens: inputTokens, fits: true });
  expect(await restored.decisions.decide(turn(), { signal: new AbortController().signal })).toEqual(reply);
  expect(f.state.calls[1]).toMatchObject({ selection, max_output_tokens: outputTokens, response_format: "json" });
  restored.release();
});

it("exposes only exact retained video input roles across creator restoration without borrowing current choices", async () => {
  const f = fixture(65536);
  const { snapshot_id: _originalId, ...source } = f.state.current;
  f.state.current = createProviderConfigSnapshot({ ...source, profiles: source.profiles.map(profile => ({ ...profile, models: [...profile.models, {
    adapter, model_id: "saved-video", provider_id: selection.provider_id, version: "1.0.0", verified: true,
    capabilities: ["video"], input_modalities: ["text", "image", "video"], output_modalities: ["video"], parameter_schema: {},
  }] })) });
  f.state.videoRoles.set(f.state.current.snapshot_id, ["reference_image", "reference_video"]);
  const original = (await f.factory.beginCreation())!;
  expect(original.executionInputs().capability_catalog.find(row => row.model_id === "saved-video")).toMatchObject({ video_input_roles: ["reference_image", "reference_video"], local_video_upload:true, direct_video: directVideo });
  expect(original.executionInputs().capability_catalog.find(row => row.model_id === selection.model_id)).not.toHaveProperty("video_input_roles");
  original.release();
  const { snapshot_id: _currentId, ...currentBody } = f.state.current;
  f.state.current = createProviderConfigSnapshot({ ...currentBody, revision: 2 });
  f.state.videoRoles.set(f.state.current.snapshot_id, ["first_frame"]);
  const current = (await f.factory.beginCreation())!;
  expect(current.executionInputs().capability_catalog.find(row => row.model_id === "saved-video")).toMatchObject({ video_input_roles: ["first_frame"] });
  expect(current.executionInputs().capability_catalog.find(row => row.model_id === "saved-video")).not.toHaveProperty("direct_video");
  expect(current.executionInputs().capability_catalog.find(row => row.model_id === "saved-video")).not.toHaveProperty("local_video_upload");
  current.release();
  const restored = await f.factory.restoreCreation(original.identity);
  expect(restored.executionInputs().capability_catalog.find(row => row.model_id === "saved-video")).toMatchObject({ video_input_roles: ["reference_image", "reference_video"], local_video_upload:true, direct_video: directVideo });
  expect(f.state.calls).toHaveLength(0);
  restored.release();
});

it("reserves the enlarged output allowance before allowing creator context or dispatch", async () => {
  const f = fixture(65536), creator = (await f.factory.beginCreation())!;
  const current = turn(), base = creator.decisions.measureContext!(current, []);
  // A 45k-token input fits the old 8k reserve but cannot share this 64k window with 16k output and 8k safety.
  let padding = 2 * (45000 - base.input_tokens_estimate);
  expect(padding).toBeGreaterThan(0);
  while (padding > 0) {
    const length = Math.min(32768, padding);
    current.messages.push({ role: "user", text: "x".repeat(length), previews: [] });
    padding -= length;
  }
  const measured = creator.decisions.measureContext!(current, []);
  expect(measured.input_tokens_estimate).toBeGreaterThan(40960);
  expect(measured.input_tokens_estimate).toBeLessThan(49152);
  expect(measured.fits).toBe(false);
  expect(creator.decisions.fitsContext!(current, [])).toBe(false);
  await expect(creator.decisions.decide(current, { signal: new AbortController().signal })).rejects.toMatchObject({ diagnostic: { reason: "prompt_too_large" } });
  expect(f.state.calls).toHaveLength(0);
  creator.release();
});
