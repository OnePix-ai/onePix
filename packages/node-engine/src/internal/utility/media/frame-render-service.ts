import type {
  ArtifactPutRequest,
  RenderUseCaseRequest,
} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRecord,
  type ArtifactRef,
} from "@onepix/domain";
import {
  intendedArtifactSchema,
  type IntendedArtifact,
} from "@onepix/media";

import type {
  TemplateRenderService,
} from "./template-render-service.js";
import { prepareFrameRenderOperation } from "./template-render-service.js";

export interface FrameRenderServiceDependencies {
  readonly artifactStore: {
    put(
      input: ArtifactPutRequest,
      signal: AbortSignal,
    ): Promise<ArtifactRecord>;
  };
  readonly templateRenderer: Pick<TemplateRenderService, "execute">;
}

export class FrameRenderService {
  readonly #dependencies: FrameRenderServiceDependencies;

  constructor(dependencies: FrameRenderServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async render(
    input: RenderUseCaseRequest,
    intendedValue: IntendedArtifact,
    frameIndex: number,
    signal: AbortSignal,
  ): Promise<ArtifactRef> {
    if (input.purpose !== "frame") {
      throw new TypeError("FrameRenderService accepts frame renders only");
    }
    const intended = intendedArtifactSchema.parse(intendedValue);
    if (
      intended.kind !== "image" ||
      intended.task_id !== input.task_id
    ) {
      throw new TypeError("Frame artifact identity is invalid");
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0) {
      throw new TypeError("Frame index is invalid");
    }
    const operation = prepareFrameRenderOperation(input, signal);
    const snapshot = operation.input;
    const verified = await this.#dependencies.templateRenderer.execute(
      snapshot,
      operation.signal,
      true,
    );
    const path = relativeArtifactPathSchema.parse(
      `frames/${frameIndex}/composed-${verified.digest}.png`,
    );
    const record = artifactRecordSchema.parse(
      await this.#dependencies.artifactStore.put(
        {
          bytes: new Uint8Array(verified.bytes),
          kind: "image",
          path,
          task_id: snapshot.task_id,
        },
        operation.signal,
      ),
    );
    if (
      record.kind !== "image" ||
      record.path !== path ||
      record.sha256 !== verified.digest ||
      record.size !== verified.bytes.byteLength ||
      record.task_id !== snapshot.task_id
    ) {
      throw new TypeError("Frame artifact publication is invalid");
    }
    return artifactRefSchema.parse({
      digest: record.sha256,
      id: intended.id,
      kind: "image",
      schema_version: 1,
      task_id: snapshot.task_id,
    });
  }
}
