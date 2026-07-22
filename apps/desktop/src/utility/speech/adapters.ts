import { createHash } from "node:crypto";

import type { ArtifactStore } from "@onepix/application";
import { artifactRefSchema, relativeArtifactPathSchema } from "@onepix/domain";
import {
  ComfyUiSpeechAdapter,
  createSpeechAdapterSelection,
  DeterministicSpeechAdapter,
  EdgeSpeechAdapter,
  type SpeechArtifactWriterPort,
  type SpeechSynthesisPort,
} from "@onepix/model-ports";
import { isLocalServiceCapability } from "@onepix/resources/node";

export type UtilitySpeechAdapterId = "comfyui" | "deterministic" | "edge";

export function readUtilitySpeechAdapterSetting(value: unknown): UtilitySpeechAdapterId {
  if (value === undefined || value === "") return "deterministic";
  if (value === "comfyui" || value === "deterministic" || value === "edge") return value;
  throw new TypeError("Utility speech adapter setting is invalid");
}

export function createUtilitySpeechAdapters(options: {
  readonly artifactStore: ArtifactStore;
  readonly selected: UtilitySpeechAdapterId;
  readonly comfyui?: SpeechSynthesisPort;
  readonly edge?: SpeechSynthesisPort;
}): SpeechSynthesisPort {
  const artifactWriter = createUtilitySpeechArtifactWriter(options.artifactStore);
  const edge = options.edge ?? (options.selected === "edge"
    ? new EdgeSpeechAdapter({
        artifactWriter,
        network: { probe: async () => false },
        probe: async () => {
          throw new TypeError("Offline Edge speech probe must not run");
        },
        transport: {
          async synthesize() {
            throw new TypeError("Offline Edge speech transport must not run");
          },
        },
      })
    : undefined);
  const comfyui = options.comfyui ?? (options.selected === "comfyui"
    ? new ComfyUiSpeechAdapter({
        artifactWriter,
        localService: undefined,
        localServiceCapability: { isExact: isLocalServiceCapability },
        transport: {
          async synthesize() {
            throw new TypeError("Offline ComfyUI speech transport must not run");
          },
        },
      })
    : undefined);
  return createSpeechAdapterSelection({
    deterministic: new DeterministicSpeechAdapter({ artifactWriter }),
    selected: options.selected,
    ...(comfyui === undefined ? {} : { comfyui }),
    ...(edge === undefined ? {} : { edge }),
  });
}

function createUtilitySpeechArtifactWriter(artifactStore: ArtifactStore): SpeechArtifactWriterPort {
  return Object.freeze({
    async write(
      input: Parameters<SpeechArtifactWriterPort["write"]>[0],
      signal: Parameters<SpeechArtifactWriterPort["write"]>[1],
    ): Promise<Awaited<ReturnType<SpeechArtifactWriterPort["write"]>>> {
      if (signal.aborted) throw signal.reason;
      const digest = createHash("sha256").update(input.bytes).digest("hex");
      const record = await artifactStore.put({
        bytes: input.bytes,
        kind: input.kind,
        path: relativeArtifactPathSchema.parse(`speech/${digest}.${input.format}`),
        task_id: input.task_id,
      });
      const artifact = artifactRefSchema.parse({
        digest: record.sha256,
        id: `art_${record.sha256.slice(0, 26)}`,
        kind: "audio" as const,
        schema_version: 1,
        task_id: input.task_id,
      });
      if (artifact.kind !== "audio") throw new TypeError("Speech artifact publication is invalid");
      return {
        digest: artifact.digest,
        id: artifact.id,
        kind: "audio",
        schema_version: artifact.schema_version,
        task_id: artifact.task_id,
      };
    },
  });
}
