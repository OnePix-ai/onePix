import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { type CreationStateV2 } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import { encodeDialogueWav } from "@onepix/media/node";
import { parseSpeechRequest } from "@onepix/model-ports";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { NativeProductionFiles, productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { NativeProductionStageStore } from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import { NativeProductionRequestOwner } from "../../../../packages/node-engine/src/internal/utility/short-drama/request-owner.js";
import { NativeDramaScreenplayOwner } from "../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js";
import { NativeSeriesRecoverySpeech } from "../../../../packages/node-engine/src/internal/utility/short-drama/recovery-speech.js";
import { dramaProductionHostFixture } from "./drama-production-host-fixture.js";

const signal = new AbortController().signal;
const at = "2026-11-11T00:00:00.000Z";
const seal = (value: CreationAdmissionV2) => {
  value.input_digest = productionDigest(value.request);
  value.identity_digest = productionDigest(creationAdmissionIdentity(value));
  return value;
};

async function fixture(unknown: boolean, retained = false) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "onepix-series-recovery-speech-")));
  try {
    const seed = await dramaProductionHostFixture();
    if ("kind" in seed.f.f.admission.request || seed.input.screenplay.kind !== "inline") throw Error("expected short-drama fixture");
    const script = seed.input.screenplay.value, lines = script.scenes.flatMap(scene => scene.utterances);
    const secondShot = seed.input.shots.find(shot => shot.dialogue_cues.some(cue => cue.utterance_id === lines[1]!.utterance_id))!;
    secondShot.duration_policy = "explicit";
    secondShot.duration_frames = 216;
    const tasks = new FsTaskStore(path), artifacts = new FsArtifactStore(path, { now: () => new Date(at) });
    const resources = new TaskResourceStore(path), workspaces = new FsTaskWorkspaceStore(path);
    const init = async (task_id: string) => {
      await tasks.saveMetadata(task_id, { task_id, status: "pending", input: {}, created_at: at });
      await workspaces.create({ schema_version: 1, task_id, display_title: "Recovery fixture", output_policy: "global",
        created_at: at, updated_at: at });
    };
    const parent = seal({ ...structuredClone(seed.f.f.admission), task_id: "task_parent_series", operation_id: "series_root",
      request: { schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0", input: {} } });
    const successor = seal({ ...structuredClone(parent), task_id: "task_successor_series", operation_id: "series_recovery" });
    const oldScreenplay = retained ? await (async () => {
      await init(parent.task_id);
      return resources.putJson(parent.task_id, script, signal);
    })() : undefined;
    const newScreenplay = retained ? await (async () => {
      await init(successor.task_id);
      return resources.putJson(successor.task_id, script, signal);
    })() : undefined;
    seed.f.f.admission.request.input = JSON.parse(JSON.stringify({ ...seed.input,
      ...(oldScreenplay ? { screenplay: { kind: "retained", reference: oldScreenplay } } : {}),
    }));
    const source = seal({ ...structuredClone(seed.f.f.admission), series_parent: {
      task_id: parent.task_id, operation_id: parent.operation_id, identity_digest: parent.identity_digest,
      node_id: "episode_original", plan: resourceRefSchema.parse({ schema_version: 1, task_id: parent.task_id, id: `res_${"p".repeat(26)}`, digest: "a".repeat(64) }),
    }, parent_allowance: creationAdmissionAuthorization(parent).parent_allowance,
    source: { kind: "series_child", execution_policy: seed.f.f.state.session.execution_policy } });
    if ("kind" in source.request) throw Error("expected short-drama fixture");
    const target = seal({ ...structuredClone(source), task_id: "task_episode_recovery", operation_id: "episode_recovery",
      ...(retained ? { series_parent: { ...source.series_parent!, task_id: successor.task_id, operation_id: successor.operation_id,
        identity_digest: successor.identity_digest, plan: resourceRefSchema.parse({ ...source.series_parent!.plan, task_id: successor.task_id }) } } : {}),
      request: {
      ...source.request, input: { ...source.request.input, ...(newScreenplay ? { screenplay: { kind: "retained", reference: newScreenplay } } : {}), dialogue_recovery: {
        schema_version: 1, original_task_id: source.task_id, padding: [],
        decisions: [{ utterance_id: lines[0]!.utterance_id, kind: "reuse" }, { utterance_id: lines[1]!.utterance_id, kind: unknown ? "subtitle_only" : "synthesize" }],
      } },
    } });
    for (const row of [source, target]) await init(row.task_id);
    const originalAdmission = async (id: string) => [parent, source, target].find(row => row.task_id === id);
    const options = { artifacts, resources, manifest: seed.options.manifest, originalAdmission };
    const requests = new NativeProductionRequestOwner(options);
    await new NativeDramaScreenplayOwner({ ...seed.options, ...options, authority: {
      resolveProducerOwner: async () => ({ parent: source }) as never,
    }, retained: { adopt: async (_owner, reference) => {
      const copy = await resources.putJson(source.task_id, script, signal);
      return { original: { reference, value: script, copy }, adopted: { reference: copy, value: script } };
    } } }).resolve(source, signal);
    const files = new NativeProductionFiles({ ...options, task_id: source.task_id, admit: async () => {} });
    const stage = new NativeProductionStageStore({ ...options, admission: source });
    const pcm = encodeDialogueWav(new Int16Array(398686).fill(17), 48000);
    const canonical = (await files.putArtifact(pcm, "audio", "wav", signal)).artifact;
    const original = (await files.putArtifact(new Uint8Array([1, 2, 3, 4]), "audio", "mp3", signal)).artifact;
    const measurement = { sample_rate: 48000, channels: 1, samples: 398686 };
    const calls: NonNullable<CreationStateV2["operations"][number]["provider_calls"]> = [];
    for (const [index, utterance] of lines.entries()) {
      if (index === 1 && !unknown) continue;
      const character = seed.input.characters.find(row => row.role_id === utterance.role_id)!;
      const voice = character.voice!;
      const raw = { schema_version: 1 as const, task_id: source.task_id, operation_id: source.operation_id, work: seed.input.work, utterance, character };
      const key = `dialogue_${productionDigest(raw)}`;
      const request = { ...parseSpeechRequest({
        task_id: source.task_id, correlation_id: `correlation_${productionDigest([key, "speech"]).slice(0, 26)}`,
        text: utterance.text, voice: voice.voice_id, speed: voice.speed, format: "mp3",
        budget: { max_duration_seconds: 120, max_text_characters: utterance.text.length },
      }), selection: voice.selection };
      await requests.retain(source, { kind: "dialogue", node_id: `speech_${utterance.utterance_id}`, input_digest: productionDigest(raw) },
        { capability: "speech", snapshot: seed.f.f.snapshot, request }, signal);
      const call_id = `provider_${productionDigest({ task_id: source.task_id, capability: "speech", correlation_id: request.correlation_id }).slice(0, 48)}`;
      const request_digest = productionDigest(request), provider_snapshot_digest = source.provider_snapshot!.digest;
      const record = { id: call_id, request_digest, provider_snapshot_digest, provider_task_id: source.task_id,
        capability: "speech", estimated_cost: { kind: "unknown" as const }, created_at: at, updated_at: at };
      if (index > 0) {
        calls.push({ ...record, status: "unknown" });
        continue;
      }
      const result_ref = await files.putJson({
        schema_version: 1, kind: "creation-provider-result", call_id, request_digest, provider_snapshot_digest,
        provider_task_id: source.task_id, output: { adapter: { id: "fixture-speech", version: "1.0.0" }, artifact: original,
          channels: 1, diagnostics: [], duration_seconds: 398686 / 48000, format: "mp3", sample_rate: 48000 },
      }, signal);
      calls.push({ ...record, status: "succeeded", result_ref });
      const generation_receipt = await files.putJson({
        schema_version: 1, kind: "drama-speech-generation", execution: { kind: "generated" },
        operation_id: source.operation_id, utterance_id: utterance.utterance_id, request, request_digest,
        source: original, canonical, measurement, canonicalization: {
          schema_version: 1, algorithm: "dialogue-canonical-audio-1", source_digest: original.digest,
          output_digest: canonical.digest, ...measurement, runtime: { ffmpeg_version: "8.0.1" },
        }, emotion_guidance: { requested: utterance.emotion, mechanism: "not-applicable", reason: "Fixture" },
        perceptual_assessment: "not-assessed",
      }, signal);
      await stage.retain(`speech_${productionDigest(key)}`, {
        schema_version: 1, utterance_id: utterance.utterance_id, utterance_digest: productionDigest(utterance),
        character_binding_digest: productionDigest(character), voice, canonical_audio: canonical, measurement, generation_receipt,
      }, signal);
    }
    const state = structuredClone(seed.f.f.state);
    state.document = parent.document;
    state.operations = [{
      ...state.operations[0]!, id: parent.operation_id, capability: "series-production", status: "failed",
      input_digest: parent.input_digest, input_revision: parent.input_revision, document_revision: parent.document.revision,
      authorization: creationAdmissionAuthorization(parent), resource_versions: parent.document.resource_bindings, provider_calls: calls,
    }];
    const speech = new NativeSeriesRecoverySpeech({
      ...options, requests,
      resolveSource: async () => ({ root: parent, state }),
      resolveTarget: async () => source,
    });
    const input = (index: number) => {
      const utterance = lines[index]!;
      return { schema_version: 1 as const, task_id: target.task_id, operation_id: target.operation_id, work: seed.input.work,
        utterance, character: seed.input.characters.find(row => row.role_id === utterance.role_id)! };
    };
    return { speech, files, source, target, input, state, pcm, canonical, artifacts, resources, close: () => rm(path, { recursive: true, force: true }) };
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}

it.each([true, false])("classifies unresolved and never-dispatched original cues without provider effects (%s)", async unknown => {
  const f = await fixture(unknown);
  try {
    expect(await f.speech.inspect(f.source, signal)).toEqual([
      { utterance_id: f.input(0).utterance.utterance_id, kind: "reuse", measurement: { sample_rate: 48000, channels: 1, samples: 398686 } },
      { utterance_id: f.input(1).utterance.utterance_id, kind: unknown ? "subtitle_only" : "synthesize" },
    ]);
    await f.speech.assertCurrent(f.target, signal);
    expect(await f.artifacts.list(f.target.task_id)).toEqual([]);
    await expect(f.speech.reuse(f.target, f.input(1), signal)).rejects.toThrow();
    if (unknown) {
      f.state.operations[0]!.provider_calls!.pop();
      await expect(f.speech.inspect(f.source, signal)).rejects.toThrow("recovery_speech_original_call");
    }
  } finally {
    await f.close();
  }
});

it("copies and re-verifies exact PCM and provider provenance after the sealed screenplay changes task custody", async () => {
  const f = await fixture(true, true);
  try {
    const originalCalls = structuredClone(f.state.operations[0]!.provider_calls);
    const binding = await f.speech.reuse(f.target, f.input(0), signal);
    const rows = await f.artifacts.list(f.target.task_id);
    const wav = rows.find(row => row.kind === "audio")!;
    expect(binding.canonical_audio).toMatchObject({ task_id: f.target.task_id, digest: f.canonical.digest });
    expect(binding.measurement.samples).toBe(398686);
    const bytes = await f.artifacts.getVerified(wav);
    expect(bytes && Buffer.compare(bytes, f.pcm)).toBe(0);
    const resource = await f.resources.resolve(binding.generation_receipt, signal);
    expect(JSON.parse(new TextDecoder().decode(resource.bytes))).toMatchObject({
      kind: "drama-speech-reuse", source: { call_id: originalCalls![0]!.id, result_ref: originalCalls![0]!.result_ref },
    });
    expect(await f.speech.reuse(f.target, f.input(0), signal)).toEqual(binding);
    await f.speech.verify(f.target, binding, signal);
    expect(f.state.operations[0]!.provider_calls).toEqual(originalCalls);
    await expect(f.speech.verify(f.target, { ...binding, measurement: { ...binding.measurement, samples: 398685 } }, signal)).rejects.toThrow();
    f.state.operations[0]!.provider_calls![0]!.status = "unknown";
    await expect(f.speech.verify(f.target, binding, signal)).rejects.toThrow();
  } finally {
    await f.close();
  }
});
