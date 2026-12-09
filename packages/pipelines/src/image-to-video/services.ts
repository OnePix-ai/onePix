import type { Clock, PipelineStepRuntime } from "@onepix/application";
import type { ArtifactRef, ResourceRef, TaskId } from "@onepix/domain";

import type {
  StandardPersistencePort,
  StandardWorkspacePort,
} from "../standard/services.js";
import type {
  ImageToVideoInput,
  ImageToVideoIntendedVideo,
  ImageToVideoMeasuredPublishedVideo,
  ImageToVideoResolvedCapability,
} from "./contracts.js";

export interface ImageToVideoCapabilityResolveRequest {
  readonly selection: ImageToVideoInput["selection"];
  readonly task_id: TaskId;
}

export interface ImageToVideoImageCheckRequest {
  readonly resource: ResourceRef;
  readonly task_id: TaskId;
}

export interface ImageToVideoGenerationRequest {
  readonly first_frame?: ResourceRef;
  readonly media?: ImageToVideoInput["media"];
  readonly height: ImageToVideoInput["height"];
  readonly parameters: ImageToVideoInput["parameters"];
  readonly prompt: string;
  readonly selection: ImageToVideoResolvedCapability["selection"];
  readonly source: ImageToVideoResolvedCapability["source"];
  readonly task_id: TaskId;
  readonly width: ImageToVideoInput["width"];
}

export interface ImageToVideoPublicationRequest {
  readonly candidate: ArtifactRef;
  readonly output: ImageToVideoIntendedVideo;
  readonly task_id: TaskId;
}

export interface ImageToVideoServices {
  readonly capabilities: {
    resolve(
      request: ImageToVideoCapabilityResolveRequest,
      signal: AbortSignal,
    ): Promise<ImageToVideoResolvedCapability>;
  };
  readonly clock: Clock;
  readonly generation: {
    generate(
      request: ImageToVideoGenerationRequest,
      signal: AbortSignal,
      runtime: PipelineStepRuntime,
    ): Promise<ArtifactRef | { artifact: ArtifactRef; last_frame: ArtifactRef }>;
  };
  readonly media: {
    assertImage(
      request: ImageToVideoImageCheckRequest,
      signal: AbortSignal,
    ): Promise<void>;
    publishFinal(
      request: ImageToVideoPublicationRequest,
      signal: AbortSignal,
    ): Promise<ImageToVideoMeasuredPublishedVideo>;
  };
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly workspace: StandardWorkspacePort;
}

export interface ImageToVideoSetupServices {
  readonly media: Pick<ImageToVideoServices["media"], "assertImage">;
  readonly workspace: StandardWorkspacePort;
}

export interface ImageToVideoCapabilityServices {
  readonly capabilities: ImageToVideoServices["capabilities"];
}

export interface ImageToVideoGenerationServices {
  readonly generation: ImageToVideoServices["generation"];
}

export interface ImageToVideoPublicationServices {
  readonly media: Pick<ImageToVideoServices["media"], "publishFinal">;
}

export interface ImageToVideoFinalizationServices {
  readonly clock: Clock;
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
}
