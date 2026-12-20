import { z } from "zod";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { originalUtterances, canonicalCreationValue, dialogueProductionInputSchema, shortDramaPipelineInputSchema, validateShortDramaScreenplay,
  type CreationStateV2, type DialogueProductionInputV1 } from "@onepix/application";
import { artifactRefSchema, capabilitySelectionSchema, dialogueAudioBindingSchema, resourceRefSchema,
  screenplaySchema, sha256Schema, type DialogueAudioBindingV1 } from "@onepix/domain";
import { inspectDialogueWav } from "@onepix/media/node";
import { parseSpeechRequest } from "@onepix/model-ports";
import { readCreationProducedProviderResult } from "../task-session/creation-provider-accounting.js";
import { NativeProductionFiles, productionDigest } from "./files.js";
import { NativeProductionStageStore } from "./records.js";
import type { NativeDramaScreenplayOptions } from "./screenplay-owner.js";
import type { NativeProductionRequestOwner } from "./request-owner.js";

interface Options extends Pick<NativeDramaScreenplayOptions, "artifacts" | "resources" | "manifest" | "originalAdmission"> {
  requests: Pick<NativeProductionRequestOwner, "lookupNode">;
  resolveSource(original: CreationAdmissionV2, signal: AbortSignal): Promise<{ root: CreationAdmissionV2; state: CreationStateV2 }>;
  resolveTarget(target: CreationAdmissionV2, signal: AbortSignal, mode: "read" | "dispatch"): Promise<CreationAdmissionV2>;
}

const maxCanonicalBytes = 16 * 1024 * 1024;
const same = (a: unknown, b: unknown) => canonicalCreationValue(a ?? null) === canonicalCreationValue(b ?? null);
const jsonObject = z.record(z.string(), z.json());
const screenplayStage = z.object({ reference: resourceRefSchema, value: screenplaySchema,
  original: resourceRefSchema.optional(), source_copy: resourceRefSchema.optional() }).strict();
const generationReceipt = z.object({
  schema_version: z.literal(1), kind: z.literal("drama-speech-generation"), execution: z.object({ kind: z.literal("generated") }).strict(),
  operation_id: z.string(), utterance_id: z.string(), request: jsonObject, request_digest: sha256Schema,
  source: artifactRefSchema, canonical: artifactRefSchema, measurement: dialogueAudioBindingSchema.shape.measurement,
  canonicalization: z.object({ schema_version: z.literal(1), algorithm: z.literal("dialogue-canonical-audio-1"),
    source_digest: sha256Schema, output_digest: sha256Schema, sample_rate: z.literal(48000), channels: z.literal(1),
    samples: z.number().int().positive().safe(), runtime: z.object({ ffmpeg_version: z.string().min(1) }).strict() }).strict(),
}).passthrough();
const reuseReceipt = z.object({
  schema_version: z.literal(1), kind: z.literal("drama-speech-reuse"), admission_digest: sha256Schema,
  operation_id: z.string(), utterance_id: z.string(), utterance_digest: sha256Schema, character_binding_digest: sha256Schema,
  canonical_audio: artifactRefSchema, measurement: dialogueAudioBindingSchema.shape.measurement,
  source: z.object({
    admission_digest: sha256Schema, canonical_audio: artifactRefSchema, generation_receipt: resourceRefSchema,
    call_id: z.string(), request_digest: sha256Schema, result_ref: resourceRefSchema,
  }).strict(),
}).strict();

type Measurement = DialogueAudioBindingV1["measurement"];
export type RecoverySpeechDecision =
  | { utterance_id: string; kind: "reuse"; measurement: Measurement }
  | { utterance_id: string; kind: "subtitle_only" | "synthesize" };
type SpeechCall = NonNullable<CreationStateV2["operations"][number]["provider_calls"]>[number];
type DialogueInput = z.output<typeof dialogueProductionInputSchema>;
type HistoricalCue = { input: DialogueInput; call_id: string; stage: string; correlation_id: string };
type SpeechSource = {
  original: CreationAdmissionV2; root: CreationAdmissionV2; state: CreationStateV2;
  calls: Map<string, SpeechCall>; cues: HistoricalCue[]; stages: NativeProductionStageStore; files: NativeProductionFiles;
};
type ReusableCue = {
  kind: "reuse"; binding: DialogueAudioBindingV1; bytes: Uint8Array;
  provider: Awaited<ReturnType<typeof readCreationProducedProviderResult>>;
};

function originalInput(admission: CreationAdmissionV2) {
  if ("kind" in admission.request || admission.request.pipeline_id !== "short-drama" ||
    admission.identity_digest !== productionDigest(creationAdmissionIdentity(admission)) ||
    admission.input_digest !== productionDigest(admission.request)) throw Error("recovery_speech_original_admission");
  const input = shortDramaPipelineInputSchema.parse(admission.request.input);
  if (!same(input.work, { id: admission.document.id, revision: admission.document.revision, digest: productionDigest(admission.document) })) {
    throw Error("recovery_speech_original_work");
  }
  return input;
}

function measure(bytes: Uint8Array): Measurement {
  const { sample_rate, channels, samples } = inspectDialogueWav(bytes);
  if (sample_rate !== 48000) throw Error("recovery_speech_canonical_rate");
  return { sample_rate, channels, samples };
}

/** Reads the original child and its parent's immutable speech accounting before copying exact PCM. */
export class NativeSeriesRecoverySpeech {
  constructor(readonly options: Options) {}

  private files(task_id: string, admit: () => Promise<void> = async () => { throw Error("recovery_speech_readonly"); }) {
    return new NativeProductionFiles({ ...this.options, task_id, admit });
  }

  private async source(original: CreationAdmissionV2, signal: AbortSignal): Promise<SpeechSource> {
    signal.throwIfAborted();
    const input = originalInput(original), parent = original.series_parent;
    if (!parent || original.source.kind !== "series_child" || input.dialogue_recovery ||
      !same(await this.options.originalAdmission(original.task_id), original)) throw Error("recovery_speech_original_admission");
    const { root, state } = await this.options.resolveSource(original, signal);
    const authorization = creationAdmissionAuthorization(root);
    const operations = state.operations.filter(row => row.id === root.operation_id), operation = operations[0];
    if (root.task_id !== parent.task_id || root.operation_id !== parent.operation_id || root.identity_digest !== parent.identity_digest ||
      root.identity_digest !== productionDigest(creationAdmissionIdentity(root)) || root.input_digest !== productionDigest(root.request) ||
      "kind" in root.request || root.request.pipeline_id !== "series-production" || root.scope !== original.scope ||
      root.project_id !== original.project_id || !root.provider_snapshot || !same(root.provider_snapshot, original.provider_snapshot) ||
      !same(authorization.parent_allowance, original.parent_allowance) ||
      state.session.task_session_id !== root.task_session_id || state.document.id !== root.document.id ||
      operations.length !== 1 || !operation?.dispatched_at || operation.cancel_requested_at || operation.status === "cancelled" ||
      operation.provider_id !== "desktop_pipeline" || operation.capability !== "series-production" ||
      operation.input_digest !== root.input_digest || !same(operation.authorization, authorization)) throw Error("recovery_speech_original_accounting");
    const stages = new NativeProductionStageStore({ ...this.options, admission: original });
    const files = this.files(original.task_id);
    const retained = screenplayStage.parse(await stages.read("screenplay", signal));
    if (!same(retained.value, await files.readJson(retained.reference, signal))) throw Error("recovery_speech_original_screenplay");
    if (input.screenplay.kind === "inline") {
      if (retained.original || retained.source_copy || !same(retained.value, input.screenplay.value)) throw Error("recovery_speech_original_screenplay");
    } else {
      if (!same(retained.original, input.screenplay.reference) || !retained.source_copy ||
        retained.source_copy.digest !== input.screenplay.reference.digest) throw Error("recovery_speech_original_screenplay");
      const { source_map: _original, ...script } = screenplaySchema.parse(await files.readJson(retained.source_copy, signal));
      const { source_map: _retained, ...value } = retained.value;
      if (!same(script, value)) throw Error("recovery_speech_original_screenplay");
    }
    validateShortDramaScreenplay(input, retained.value);
    const originals=originalUtterances(input);
    const cues = retained.value.scenes.flatMap(scene => scene.utterances).filter(cue=>!originals.has(cue.utterance_id)).map(utterance => {
      const character = input.characters.find(row => row.role_id === utterance.role_id);
      const value = dialogueProductionInputSchema.parse({ schema_version: 1, task_id: original.task_id,
        operation_id: original.operation_id, work: input.work, utterance, character });
      const key = `dialogue_${productionDigest(value)}`;
      const correlation_id = `correlation_${productionDigest([key, "speech"]).slice(0, 26)}`;
      const call_id = `provider_${productionDigest({ task_id: original.task_id, capability: "speech", correlation_id }).slice(0, 48)}`;
      return { input: value, call_id, stage: `speech_${productionDigest(key)}`, correlation_id };
    });
    const ids = new Set(cues.map(cue => cue.call_id)), calls = new Map<string, SpeechCall>();
    for (const row of state.operations) {
      for (const call of row.provider_calls ?? []) {
        if (call.provider_task_id !== original.task_id && !ids.has(call.id)) continue;
        if (row !== operation || !ids.has(call.id) || calls.has(call.id) || call.provider_task_id !== original.task_id ||
          call.capability !== "speech" || call.provider_snapshot_digest !== original.provider_snapshot?.digest ||
          call.production_revision) throw Error("recovery_speech_original_call");
        calls.set(call.id, call);
      }
    }
    signal.throwIfAborted();
    return { original, root, state, calls, cues, stages, files };
  }

  private async cue(source: SpeechSource, cue: HistoricalCue, signal: AbortSignal): Promise<ReusableCue | { kind: "subtitle_only" | "synthesize" }> {
    const { original, root, state, calls, stages, files } = source, { input, call_id, stage, correlation_id } = cue;
    const { utterance, character } = input, voice = character.voice;
    const call = calls.get(call_id), saved = await stages.read(stage, signal);
    const retained = await this.options.requests.lookupNode(original, `speech_${utterance.utterance_id}`, "speech", signal);
    if (!call) {
      if (saved !== undefined || retained) throw Error("recovery_speech_original_call");
      return { kind: "synthesize" };
    }
    if (!retained) throw Error("recovery_speech_original_request");
    const { selection: rawSelection, ...rawRequest } = retained.request;
    const request = parseSpeechRequest(rawRequest), selection = capabilitySelectionSchema.parse(rawSelection);
    const full = { ...request, selection };
    if (!voice || retained.node.kind !== "dialogue" || retained.node.input_digest !== productionDigest(input) ||
      !same(full, retained.request) || call.request_digest !== productionDigest(full) || request.task_id !== original.task_id ||
      request.correlation_id !== correlation_id || request.text !== utterance.text || request.voice !== voice.voice_id ||
      request.speed !== voice.speed || request.format !== "mp3" || !same(selection, voice.selection) ||
      request.budget.max_duration_seconds !== 120 || request.budget.max_text_characters !== utterance.text.length ||
      request.reference_audio?.digest !== voice.reference_audio?.digest) throw Error("recovery_speech_original_request");
    if (request.reference_audio) await this.options.resources.resolve(resourceRefSchema.parse(request.reference_audio), signal);
    if (call.status === "unknown" && !call.result_ref && saved === undefined) return { kind: "subtitle_only" };
    if (call.status !== "succeeded" || !call.result_ref) throw Error("recovery_speech_original_outcome");
    const binding = dialogueAudioBindingSchema.parse(saved);
    if (binding.utterance_id !== utterance.utterance_id || binding.utterance_digest !== productionDigest(utterance) ||
      binding.character_binding_digest !== productionDigest(character) || !same(binding.voice, voice) ||
      binding.canonical_audio.task_id !== original.task_id || binding.generation_receipt.task_id !== original.task_id) {
      throw Error("recovery_speech_original_binding");
    }
    const receipt = generationReceipt.parse(await files.readJson(binding.generation_receipt, signal));
    const { canonicalization } = receipt;
    if (receipt.operation_id !== original.operation_id || receipt.utterance_id !== utterance.utterance_id ||
      receipt.request_digest !== call.request_digest || !same(receipt.request, full) || !same(receipt.canonical, binding.canonical_audio) ||
      receipt.source.kind !== "audio" || receipt.source.task_id !== original.task_id ||
      !same(receipt.measurement, binding.measurement) || canonicalization.source_digest !== receipt.source.digest ||
      canonicalization.output_digest !== binding.canonical_audio.digest ||
      !same({ sample_rate: canonicalization.sample_rate, channels: canonicalization.channels, samples: canonicalization.samples }, binding.measurement)) {
      throw Error("recovery_speech_original_generation");
    }
    const provider = await readCreationProducedProviderResult({ parent: original, accounting_owner: root, state,
      request: full, capability: "speech", artifact: receipt.source, resources: this.options.resources }, signal);
    await files.readArtifact(receipt.source, signal, 64 * 1024 * 1024);
    const { bytes } = await files.readArtifact(binding.canonical_audio, signal, maxCanonicalBytes);
    if (!same(measure(bytes), binding.measurement)) throw Error("recovery_speech_original_measurement");
    return { kind: "reuse", binding, bytes, provider };
  }

  async inspect(original: CreationAdmissionV2, signal: AbortSignal): Promise<RecoverySpeechDecision[]> {
    const source = await this.source(original, signal), decisions: RecoverySpeechDecision[] = [];
    for (const cue of source.cues) {
      const outcome = await this.cue(source, cue, signal);
      const utterance_id = cue.input.utterance.utterance_id;
      if (outcome.kind === "reuse") decisions.push({ utterance_id, kind: outcome.kind, measurement: outcome.binding.measurement });
      else decisions.push({ utterance_id, kind: outcome.kind });
    }
    return decisions;
  }

  private async target(admission: CreationAdmissionV2, signal: AbortSignal, mode: "read" | "dispatch") {
    const input = originalInput(admission), recovery = input.dialogue_recovery;
    if (!recovery || !same(await this.options.originalAdmission(admission.task_id), admission)) throw Error("recovery_speech_target_admission");
    const original = await this.options.resolveTarget(admission, signal, mode);
    if (original.task_id !== recovery.original_task_id || original.task_id === admission.task_id ||
      original.scope !== admission.scope || original.project_id !== admission.project_id ||
      !same(original.provider_snapshot, admission.provider_snapshot) || !same(original.parent_allowance, admission.parent_allowance)) {
      throw Error("recovery_speech_target_scope");
    }
    signal.throwIfAborted();
    return { original, input, recovery };
  }

  private async verifyScreenplay(original: CreationAdmissionV2, admission: CreationAdmissionV2,
    input: ReturnType<typeof originalInput>, signal: AbortSignal) {
    const before = originalInput(original).screenplay, after = input.screenplay;
    if (before.kind === "inline" && after.kind === "inline" && same(before.value, after.value)) return;
    if (before.kind !== "retained" || after.kind !== "retained" || before.reference.digest !== after.reference.digest ||
      before.reference.task_id !== original.series_parent?.task_id || after.reference.task_id !== admission.series_parent?.task_id) {
      throw Error("recovery_speech_target_screenplay");
    }
    const [source, target] = await Promise.all([
      this.files(before.reference.task_id).readJson(before.reference, signal),
      this.files(after.reference.task_id).readJson(after.reference, signal),
    ]);
    if (!same(screenplaySchema.parse(source), screenplaySchema.parse(target))) throw Error("recovery_speech_target_screenplay");
  }

  async assertCurrent(admission: CreationAdmissionV2, signal: AbortSignal): Promise<void> {
    const { original, input, recovery } = await this.target(admission, signal, "dispatch");
    await this.verifyScreenplay(original, admission, input, signal);
    const decisions = (await this.inspect(original, signal)).map(({ utterance_id, kind }) => ({ utterance_id, kind }));
    if (!same(recovery.decisions, decisions)) throw Error("recovery_speech_decision_changed");
    await this.target(admission, signal, "dispatch");
  }

  private async selected(admission: CreationAdmissionV2, utterance_id: string, signal: AbortSignal, mode: "read" | "dispatch") {
    const { original, input, recovery } = await this.target(admission, signal, mode);
    if (recovery.decisions.find(row => row.utterance_id === utterance_id)?.kind !== "reuse") throw Error("recovery_speech_reuse_not_admitted");
    await this.verifyScreenplay(original, admission, input, signal);
    const source = await this.source(original, signal), cue = source.cues.find(row => row.input.utterance.utterance_id === utterance_id);
    if (!cue) throw Error("recovery_speech_original_utterance");
    const selected = await this.cue(source, cue, signal);
    if (selected.kind !== "reuse") throw Error("recovery_speech_original_outcome");
    const { utterance } = cue.input, character = input.characters.find(row => row.role_id === utterance.role_id);
    const voice = character?.voice, oldVoice = selected.binding.voice;
    const voiceContent = (value: typeof oldVoice) => ({ ...value, reference_audio: value.reference_audio?.digest ?? null });
    if (!voice || !same(voiceContent(voice), voiceContent(oldVoice)) ||
      voice.reference_audio && voice.reference_audio.task_id !== admission.task_id) throw Error("recovery_speech_target_voice");
    const value = dialogueProductionInputSchema.parse({ schema_version: 1, task_id: admission.task_id,
      operation_id: admission.operation_id, work: input.work, utterance, character });
    return { original, selected, input: value, voice };
  }

  private evidence(admission: CreationAdmissionV2, cue: Awaited<ReturnType<NativeSeriesRecoverySpeech["selected"]>>,
    canonical_audio: DialogueAudioBindingV1["canonical_audio"]) {
    const { original, selected, input } = cue, { binding, provider } = selected;
    return reuseReceipt.parse({ schema_version: 1, kind: "drama-speech-reuse", admission_digest: admission.identity_digest,
      operation_id: admission.operation_id, utterance_id: input.utterance.utterance_id,
      utterance_digest: productionDigest(input.utterance), character_binding_digest: productionDigest(input.character),
      canonical_audio, measurement: binding.measurement, source: { admission_digest: original.identity_digest,
        canonical_audio: binding.canonical_audio, generation_receipt: binding.generation_receipt,
        call_id: provider.call_id, request_digest: provider.request_digest, result_ref: provider.result_ref },
    });
  }

  async reuse(admission: CreationAdmissionV2, raw: DialogueProductionInputV1, signal: AbortSignal): Promise<DialogueAudioBindingV1> {
    const input = dialogueProductionInputSchema.parse(raw);
    const cue = await this.selected(admission, input.utterance.utterance_id, signal, "dispatch");
    if (!same(cue.input, input)) throw Error("recovery_speech_target_binding");
    const admit = async () => {
      const current = await this.target(admission, signal, "dispatch");
      if (!same(current.original, cue.original)) throw Error("recovery_speech_target_changed");
    };
    const files = this.files(admission.task_id, admit);
    const { artifact } = await files.putArtifact(cue.selected.bytes, "audio", "wav", signal);
    const evidence = this.evidence(admission, cue, artifact);
    const generation_receipt = await files.putJson(evidence, signal);
    await admit();
    return dialogueAudioBindingSchema.parse({ schema_version: 1, utterance_id: evidence.utterance_id,
      utterance_digest: evidence.utterance_digest, character_binding_digest: evidence.character_binding_digest,
      voice: cue.voice, canonical_audio: artifact, measurement: evidence.measurement, generation_receipt });
  }

  async verify(admission: CreationAdmissionV2, raw: DialogueAudioBindingV1, signal: AbortSignal): Promise<void> {
    const binding = dialogueAudioBindingSchema.parse(raw);
    const cue = await this.selected(admission, binding.utterance_id, signal, "read");
    const expected = this.evidence(admission, cue, binding.canonical_audio);
    if (binding.canonical_audio.task_id !== admission.task_id || binding.canonical_audio.digest !== cue.selected.binding.canonical_audio.digest ||
      binding.utterance_digest !== expected.utterance_digest || binding.character_binding_digest !== expected.character_binding_digest ||
      !same(binding.voice, cue.voice) || !same(binding.measurement, expected.measurement)) throw Error("recovery_speech_target_binding");
    const files = this.files(admission.task_id);
    if (!same(reuseReceipt.parse(await files.readJson(binding.generation_receipt, signal)), expected)) throw Error("recovery_speech_reuse_receipt");
    const { bytes } = await files.readArtifact(binding.canonical_audio, signal, maxCanonicalBytes);
    if (bytes.byteLength !== cue.selected.bytes.byteLength || !same(measure(bytes), binding.measurement)) throw Error("recovery_speech_reuse_bytes");
    await this.target(admission, signal, "read");
  }
}
