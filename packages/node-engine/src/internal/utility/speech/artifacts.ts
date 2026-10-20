import { createHash,randomBytes } from "node:crypto";
import {speechArtifactPath} from "./artifact-record.js";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRef,
  type ArtifactRecord,
} from "@onepix/domain";
import {
  type DialogueDrivingAudioProcessor,
  MAX_SPEECH_AUDIO_BYTES,
  MAX_SPEECH_AUDIO_DURATION_SECONDS,
  type VerifiedSpeechAudioProcessor,
} from "@onepix/media/node";
import {
  generationArtifactRefSchema,
  speechBudgetSchema,
  speechFormatSchema,
  type SpeechArtifactWriterPort,
  type VerifiedEdgeSpeechProbePort,
} from "@onepix/model-ports";
import type { WorkflowSpeechArtifactFinalizerPort } from "@onepix/provider-adapters";

import type { UtilityStandardIds } from "../standard/services.js";

const FINALIZATION_FAILED = "Workflow Speech artifact finalization failed";
const EDGE_PROBE_CORRELATION_ID = "correlation_00000000000000000000000000";
const EDGE_PROBE_TASK_ID = "task_00000000000000000000000000";

export function createUtilityEdgeSpeechProbe(
  processor: VerifiedSpeechAudioProcessor,
): VerifiedEdgeSpeechProbePort {
  if (
    processor === null ||
    typeof processor !== "object" ||
    typeof processor.process !== "function"
  ) {
    throw new TypeError("Edge Speech probe processor is invalid");
  }
  const process = processor.process;
  return async (bytes, expectedFormat, signal) => {
    let owned: Uint8Array | undefined;
    try {
      throwIfAborted(signal);
      if (
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength === 0 ||
        bytes.byteLength > MAX_SPEECH_AUDIO_BYTES ||
        !speechFormatSchema.safeParse(expectedFormat).success
      ) {
        throw new TypeError("Edge Speech media probe failed");
      }
      owned = new Uint8Array(bytes);
      const verified = await Reflect.apply(process, processor, [{
        budget: {
          max_bytes: MAX_SPEECH_AUDIO_BYTES,
          max_duration_seconds: MAX_SPEECH_AUDIO_DURATION_SECONDS,
        },
        bytes: owned,
        correlation_id: EDGE_PROBE_CORRELATION_ID,
        format: expectedFormat,
        input_format: "auto",
        task_id: EDGE_PROBE_TASK_ID,
      }, signal]);
      throwIfAborted(signal);
      if (
        verified.format !== expectedFormat ||
        verified.channels !== 1 ||
        verified.sample_rate !== 24_000 ||
        !Number.isFinite(verified.duration_seconds) ||
        verified.duration_seconds <= 0 ||
        verified.duration_seconds > MAX_SPEECH_AUDIO_DURATION_SECONDS
      ) {
        throw new TypeError("Edge Speech media probe failed");
      }
      return Object.freeze({
        channels: verified.channels,
        duration_seconds: verified.duration_seconds,
        sample_rate: verified.sample_rate,
      });
    } catch (error) {
      if (signal instanceof AbortSignal && signal.aborted) {
        throw signal.reason ?? new DOMException("Cancelled", "AbortError");
      }
      void error;
      throw new TypeError("Edge Speech media probe failed");
    } finally {
      owned?.fill(0);
    }
  };
}

export function createUtilitySpeechArtifactWriter(
  artifactStore: ArtifactStore,
  ids?: Pick<UtilityStandardIds, "nextArtifactId">,
): SpeechArtifactWriterPort {
  const store = pinArtifactStore(artifactStore);
  const nextArtifactId = ids === undefined ? undefined : pinNextArtifactId(ids);
  return Object.freeze({
    async write(
      input: Parameters<SpeechArtifactWriterPort["write"]>[0],
      signal: Parameters<SpeechArtifactWriterPort["write"]>[1],
    ): Promise<Awaited<ReturnType<SpeechArtifactWriterPort["write"]>>> {
      throwIfAborted(signal);
      if (
        input === null ||
        typeof input !== "object" ||
        !(input.bytes instanceof Uint8Array) ||
        input.bytes.byteLength === 0 ||
        input.bytes.byteLength > MAX_SPEECH_AUDIO_BYTES ||
        input.kind !== "audio" ||
        !speechFormatSchema.safeParse(input.format).success
      ) {
        throw new TypeError("Speech artifact publication is invalid");
      }
      const bytes = new Uint8Array(input.bytes);
      const digest = createHash("sha256").update(bytes).digest("hex");
      const artifact = artifactRefSchema.parse({
        digest,
        id: nextArtifactId === undefined
          ? `art_${randomBytes(13).toString("hex")}`
          : Reflect.apply(nextArtifactId.method,nextArtifactId.owner,[]),
        kind:"audio",schema_version:1,task_id:input.task_id,
      });
      const path = relativeArtifactPathSchema.parse(speechArtifactPath(artifact.id,input.format));
      const record = artifactRecordSchema.parse(await store.put({
        bytes,
        kind: input.kind,
        path,
        task_id: input.task_id,
      }));
      if (
        record.kind !== "audio" ||
        record.path !== path ||
        record.sha256 !== digest ||
        record.size !== bytes.byteLength ||
        record.task_id !== input.task_id
      ) {
        throw new TypeError("Speech artifact publication is invalid");
      }
      if (artifact.kind !== "audio") {
        throw new TypeError("Speech artifact publication is invalid");
      }
      return Object.freeze({
        digest: artifact.digest,
        id: artifact.id,
        kind: "audio" as const,
        schema_version: artifact.schema_version,
        task_id: artifact.task_id,
      });
    },
  });
}

export function createUtilityWorkflowSpeechFinalizer(options: {
  readonly artifactStore: ArtifactStore;
  readonly ids: Pick<UtilityStandardIds, "nextArtifactId">;
  readonly processor: VerifiedSpeechAudioProcessor;
  /** Trusted host binding; any supplied record must match its complete current native manifest entry. */
  readonly resolveSourceArtifact?: (artifact:ArtifactRef)=>ArtifactRecord|undefined;
}): WorkflowSpeechArtifactFinalizerPort {
  if (
    options === null ||
    typeof options !== "object" ||
    options.processor === null ||
    typeof options.processor !== "object" ||
    typeof options.processor.process !== "function"
  ) {
    throw new TypeError("Workflow Speech finalizer options are invalid");
  }
  const store = pinArtifactStore(options.artifactStore);
  const processor = options.processor;
  const process = processor.process;
  const resolveSourceArtifact=options.resolveSourceArtifact;
  if(resolveSourceArtifact!==undefined&&typeof resolveSourceArtifact!=="function")throw new TypeError(FINALIZATION_FAILED);
  const writer = createUtilitySpeechArtifactWriter(options.artifactStore, options.ids);

  return Object.freeze({
    async finalize(
      input: Parameters<WorkflowSpeechArtifactFinalizerPort["finalize"]>[0],
      signal: Parameters<WorkflowSpeechArtifactFinalizerPort["finalize"]>[1],
    ): Promise<Awaited<ReturnType<WorkflowSpeechArtifactFinalizerPort["finalize"]>>> {
      let source: Uint8Array | undefined;
      try {
        throwIfAborted(signal);
        const artifact = generationArtifactRefSchema.parse(input?.artifact);
        const budget = speechBudgetSchema.parse(input?.budget);
        const format = speechFormatSchema.parse(input?.format);
        if (
          artifact.kind !== "audio" ||
          artifact.task_id !== input.task_id ||
          typeof input.correlation_id !== "string"
        ) {
          throw new TypeError(FINALIZATION_FAILED);
        }
        const records = (await store.list(input.task_id)).map((record) =>
          artifactRecordSchema.parse(record)
        );
        throwIfAborted(signal);
        const boundValue=resolveSourceArtifact?.(artifactRefSchema.parse(artifact)),bound=boundValue===undefined?undefined:artifactRecordSchema.parse(boundValue);
        const matches = bound===undefined?records.filter((record) =>
          record.task_id === input.task_id && record.kind === "audio" && record.sha256 === artifact.digest
        ):records.filter(record=>JSON.stringify(record)===JSON.stringify(bound));
        const record = matches[0];
        if (
          matches.length !== 1 ||
          record === undefined ||
          record.task_id !== input.task_id || record.kind !== "audio" || record.sha256 !== artifact.digest ||
          record.size <= 0 ||
          record.size > MAX_SPEECH_AUDIO_BYTES
        ) {
          throw new TypeError(FINALIZATION_FAILED);
        }
        const stored = store.getVerified?await store.getVerified(record):await store.get(input.task_id, record.path);
        throwIfAborted(signal);
        if (
          !(stored instanceof Uint8Array) ||
          stored.byteLength !== record.size ||
          createHash("sha256").update(stored).digest("hex") !== artifact.digest
        ) {
          throw new TypeError(FINALIZATION_FAILED);
        }
        source = new Uint8Array(stored);
        const verified = await Reflect.apply(process, processor, [{
          budget: {
            max_bytes: MAX_SPEECH_AUDIO_BYTES,
            max_duration_seconds: budget.max_duration_seconds,
          },
          bytes: source,
          correlation_id: input.correlation_id,
          format,
          input_format: "auto",
          task_id: input.task_id,
        }, signal]);
        throwIfAborted(signal);
        if (
          verified === null ||
          typeof verified !== "object" ||
          !(verified.bytes instanceof Uint8Array) ||
          verified.bytes.byteLength === 0 ||
          verified.bytes.byteLength > MAX_SPEECH_AUDIO_BYTES ||
          verified.format !== format ||
          verified.channels !== 1 ||
          verified.sample_rate !== 24_000 ||
          !Number.isFinite(verified.duration_seconds) ||
          verified.duration_seconds <= 0 ||
          verified.duration_seconds > budget.max_duration_seconds
        ) {
          throw new TypeError(FINALIZATION_FAILED);
        }
        const published = await writer.write({
          bytes: verified.bytes,
          format,
          kind: "audio",
          task_id: input.task_id,
        }, signal);
        return Object.freeze({
          artifact: published,
          channels: verified.channels,
          duration_seconds: verified.duration_seconds,
          format,
          sample_rate: verified.sample_rate,
        });
      } catch (error) {
        if (signal instanceof AbortSignal && signal.aborted) {
          throw signal.reason ?? new DOMException("Cancelled", "AbortError");
        }
        throw new TypeError(FINALIZATION_FAILED);
      } finally {
        source?.fill(0);
      }
    },
  });
}

function pinArtifactStore(store: ArtifactStore): {
  readonly get: ArtifactStore["get"];
  readonly getVerified: ArtifactStore["getVerified"];
  readonly list: ArtifactStore["list"];
  readonly put: ArtifactStore["put"];
} {
  if (
    store === null ||
    typeof store !== "object" ||
    typeof store.get !== "function" ||
    typeof store.list !== "function" ||
    typeof store.put !== "function"
  ) {
    throw new TypeError("Speech artifact store is invalid");
  }
  const get = store.get;
  const list = store.list;
  const put = store.put;
  const getVerified=store.getVerified;
  if(getVerified!==undefined&&typeof getVerified!=="function")throw new TypeError("Speech artifact store is invalid");
  return Object.freeze({
    getVerified:getVerified===undefined?undefined:(record:ArtifactRecord)=>Reflect.apply(getVerified,store,[record]),
    get: (...args: Parameters<ArtifactStore["get"]>) =>
      Reflect.apply(get, store, args),
    list: (...args: Parameters<ArtifactStore["list"]>) =>
      Reflect.apply(list, store, args),
    put: (...args: Parameters<ArtifactStore["put"]>) =>
      Reflect.apply(put, store, args),
  });
}

function pinNextArtifactId(ids: Pick<UtilityStandardIds, "nextArtifactId">): {
  readonly method: UtilityStandardIds["nextArtifactId"];
  readonly owner: Pick<UtilityStandardIds, "nextArtifactId">;
} {
  if (
    ids === null ||
    typeof ids !== "object" ||
    typeof ids.nextArtifactId !== "function"
  ) {
    throw new TypeError("Speech artifact IDs are invalid");
  }
  return Object.freeze({ method: ids.nextArtifactId, owner: ids });
}

function throwIfAborted(signal: AbortSignal): void {
  if (!(signal instanceof AbortSignal)) {
    throw new TypeError("Speech artifact signal is invalid");
  }
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  }
}

/** Local dialogue derivation retains original ownership and publishes through the existing speech writer. */
export function createUtilityDialogueAudioPreparation(options:{
 artifactStore:ArtifactStore;processor:Pick<DialogueDrivingAudioProcessor,"canonicalize"|"prepare">;
 resolveSourceArtifact(artifact:ArtifactRef):ArtifactRecord|undefined;
 authorize(artifact:ArtifactRef,signal:AbortSignal):Promise<void>;
 ids?:Pick<UtilityStandardIds,"nextArtifactId">;
}){
 const store=pinArtifactStore(options.artifactStore),writer=createUtilitySpeechArtifactWriter(options.artifactStore,options.ids);
 const read=async(raw:ArtifactRef,signal:AbortSignal)=>{
  const artifact=artifactRefSchema.parse(raw);if(artifact.kind!=="audio")throw Error("dialogue_original_audio");signal.throwIfAborted();await options.authorize(artifact,signal);
  const rawRecord=options.resolveSourceArtifact(artifact);if(!rawRecord)throw Error("dialogue_original_audio");const record=artifactRecordSchema.parse(rawRecord),matches=(await store.list(artifact.task_id)).filter(value=>JSON.stringify(artifactRecordSchema.parse(value))===JSON.stringify(record));
  if(matches.length!==1||record.task_id!==artifact.task_id||record.kind!=="audio"||record.sha256!==artifact.digest||record.size<1||record.size>MAX_SPEECH_AUDIO_BYTES)throw Error("dialogue_original_audio");
  const bytes=store.getVerified?await store.getVerified(record):await store.get(artifact.task_id,record.path);if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==artifact.digest)throw Error("dialogue_original_audio");signal.throwIfAborted();return new Uint8Array(bytes);
 };
 return{
  async canonicalize(artifact:ArtifactRef,correlation_id:string,signal:AbortSignal){const bytes=await read(artifact,signal),result=await options.processor.canonicalize({task_id:artifact.task_id,bytes,source_digest:artifact.digest,correlation_id},signal);await options.authorize(artifact,signal);const output=await writer.write({task_id:artifact.task_id,kind:"audio",format:"wav",bytes:result.bytes},signal);if(output.digest!==result.receipt.output_digest||result.receipt.source_digest!==artifact.digest)throw Error("dialogue_audio_derivation_mismatch");return{artifact:artifactRefSchema.parse(output),measurement:result.measurement,receipt:result.receipt};},
  async driving(input:Omit<import("@onepix/application").DialogueDrivingAudioInputV1,"bytes">,signal:AbortSignal){const artifact=artifactRefSchema.parse(input.binding.canonical_audio),bytes=await read(artifact,signal),result=await options.processor.prepare({...input,bytes},signal);await options.authorize(artifact,signal);const output=await writer.write({task_id:artifact.task_id,kind:"audio",format:"wav",bytes:result.bytes},signal);if(output.digest!==result.receipt.output_digest)throw Error("dialogue_audio_derivation_mismatch");return{artifact:artifactRefSchema.parse(output),receipt:result.receipt};},
 };
}
