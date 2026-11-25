import { z } from "zod";
import {
  assertOriginalCreationSourceTarget,
  canonicalCreationValue,
  creationArtifactSourceSelectionSchema,
  type CreationArtifactSourceSelection,
} from "@onepix/application";
import { artifactRecordSchema, artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import { compositionLimits } from "@onepix/media";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import type { DesktopCreationCompositionAuthority } from "../media/creation-composition-authority.js";
import type { NativeDramaScreenplayOptions } from "./screenplay-owner.js";
import { NativeProductionFiles, productionDigest } from "./files.js";
import { NativeProductionStageStore } from "./records.js";

type Original = CreationArtifactSourceSelection["original"];
type AudioTarget = Extract<CreationArtifactSourceSelection["target"], { role: "audio" }>;
type Options = NativeDramaScreenplayOptions & {
  sourceAuthority: Pick<DesktopCreationCompositionAuthority, "originalSourceSelection" | "readOriginalSource">;
};

const receiptSchema = z.object({
  schema_version: z.literal(1),
  kind: z.literal("drama-authored-audio"),
  selection: creationArtifactSourceSelectionSchema,
  artifact: artifactRefSchema,
  record: artifactRecordSchema,
}).strict();
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const keyFor = (ref: Original) => `authored_audio_${productionDigest(ref)}`;
const maximumBytes = compositionLimits.maxSourceBytes;

function bindings(admission: CreationAdmissionV2) {
  if ("kind" in admission.request || admission.request.pipeline_id !== "short-drama" || admission.document.work_kind !== "video") {
    throw Error("drama_authored_audio_original_owner");
  }
  const document = admission.document;
  const sources = new Map<string, { ref: Original; target: AudioTarget }>();
  for (const track of document.audio_tracks) {
    const role = track.role;
    if (role !== "music" && role !== "effect") continue;
    for (const clip of track.clips) {
      if (clip.dialogue_binding || clip.narration_binding) throw Error("drama_authored_audio_original_selection");
      const key = keyFor(clip.artifact);
      if (!sources.has(key)) sources.set(key, {
        ref: clip.artifact,
        target: { role: "audio", track_id: track.id, clip_id: clip.id, audio_role: role },
      });
    }
  }
  return { document, sources };
}

/** Pins approved music and effect bytes before media generation. Reads only use the immutable producer copy. */
export class NativeDramaAuthoredAudio {
  constructor(private readonly options: Options) {}

  private validateSelection(admission: CreationAdmissionV2, ref: Original, target: AudioTarget, selection: CreationArtifactSourceSelection) {
    const { document } = bindings(admission);
    const artifact = document.artifacts.find(item => item.id === ref.id && item.revision === ref.revision);
    if (artifact?.kind !== "audio" || selection.parent_operation_id !== admission.operation_id ||
      selection.admission_digest !== productionDigest(admission) || !same(selection.original, ref) ||
      !same(selection.target, target) || !same(selection.work, { id: document.id, revision: document.revision, digest: productionDigest(document) }) ||
      !same(selection.artifact, artifact.content) || selection.artifact.digest !== artifact.digest) {
      throw Error("drama_authored_audio_original_selection");
    }
    assertOriginalCreationSourceTarget(selection, document);
  }

  private files(admission: CreationAdmissionV2, signal: AbortSignal, writing: boolean) {
    return new NativeProductionFiles({ ...this.options, task_id: admission.task_id, admit: async () => {
      if (!writing || !same((await this.options.authority.resolveProducerOwner(admission.operation_id, signal)).parent, admission)) {
        throw Error("drama_authored_audio_original_owner");
      }
    }});
  }

  async retain(admission: CreationAdmissionV2, signal: AbortSignal) {
    const { sources } = bindings(admission);
    const stages = new NativeProductionStageStore({ ...this.options, admission });
    const files = this.files(admission, signal, true);
    for (const { ref, target } of sources.values()) {
      if (await this.read(admission, ref, signal, false)) continue;
      const selection = creationArtifactSourceSelectionSchema.parse(await this.options.sourceAuthority.originalSourceSelection(admission.operation_id, ref, target, signal));
      this.validateSelection(admission, ref, target, selection);
      const { record, bytes } = await this.options.sourceAuthority.readOriginalSource(selection, signal);
      const extension = record.path.split(".").at(-1)?.toLowerCase();
      if ((extension !== "wav" && extension !== "mp3") || bytes.byteLength > maximumBytes) throw Error("drama_authored_audio_unsupported");
      const { artifact } = await files.putArtifact(bytes, "audio", extension, signal);
      if (artifact.digest !== selection.artifact.digest) throw Error("drama_authored_audio_original_selection");
      const copied = await files.resolveRecord(artifact, signal, maximumBytes);
      const receipt = await files.putJson(receiptSchema.parse({ schema_version: 1, kind: "drama-authored-audio", selection, artifact, record: copied }), signal);
      await stages.retain(keyFor(ref), receipt, signal);
    }
  }

  async read(admission: CreationAdmissionV2, ref: Original, signal: AbortSignal, requireRetained = true) {
    const source = bindings(admission).sources.get(keyFor(ref));
    if (!source) return undefined;
    const stages = new NativeProductionStageStore({ ...this.options, admission });
    const raw = await stages.read(keyFor(ref), signal);
    if (raw === undefined) {
      if (requireRetained) throw Error("drama_authored_audio_source_not_retained");
      return undefined;
    }
    const receipt = resourceRefSchema.parse(raw);
    const files = this.files(admission, signal, false);
    const { selection, artifact, record } = receiptSchema.parse(await files.readJson(receipt, signal));
    this.validateSelection(admission, ref, source.target, selection);
    if (artifact.kind !== "audio" || artifact.digest !== selection.artifact.digest) throw Error("drama_authored_audio_original_selection");
    const copied = await files.readArtifact(artifact, signal, maximumBytes);
    if (!same(copied.record, record)) throw Error("drama_authored_audio_custody_mismatch");
    return { artifact, record, bytes: copied.bytes, receipt, originalArtifact: selection.artifact };
  }
}
