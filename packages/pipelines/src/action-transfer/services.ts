import type { Clock, PipelineStepRuntime } from "@onepix/application";
import type { ArtifactRef, ResourceRef, TaskId } from "@onepix/domain";

import type {
  StandardPersistencePort,
  StandardWorkspacePort,
} from "../standard/services.js";
import type {
  ActionTransferInput,
  ActionTransferIntendedVideo,
  ActionTransferMeasuredPublishedVideo,
  ActionTransferMediaInspection,
  ActionTransferResolvedCapability,
} from "./contracts.js";

export interface ActionTransferCapabilityResolveRequest {
  readonly reference_window_seconds: number;
  readonly selection: ActionTransferInput["selection"];
  readonly task_id: TaskId;
}

export interface ActionTransferMediaInspectionRequest {
  readonly character_image: ResourceRef;
  readonly reference_video: ResourceRef;
  readonly task_id: TaskId;
}

export interface ActionTransferGenerationRequest {
  readonly character_image: ResourceRef;
  readonly height: ActionTransferInput["height"];
  readonly parameters: ActionTransferInput["parameters"];
  readonly prompt: string;
  readonly provider_duration_seconds: number;
  readonly reference_video: ResourceRef;
  readonly selection: ActionTransferResolvedCapability["selection"];
  readonly source: ActionTransferResolvedCapability["source"];
  readonly task_id: TaskId;
  readonly width: ActionTransferInput["width"];
}

export interface ActionTransferPublicationRequest {
  readonly candidate: ArtifactRef;
  readonly output: ActionTransferIntendedVideo;
  readonly task_id: TaskId;
}

export interface ActionTransferServices {
  readonly capabilities: {
    resolve(
      request: ActionTransferCapabilityResolveRequest,
      signal: AbortSignal,
    ): Promise<ActionTransferResolvedCapability>;
  };
  readonly clock: Clock;
  readonly generation: {
    generate(
      request: ActionTransferGenerationRequest,
      signal: AbortSignal,
      runtime: PipelineStepRuntime,
    ): Promise<ArtifactRef>;
  };
  readonly media: {
    inspectInputs(
      request: ActionTransferMediaInspectionRequest,
      signal: AbortSignal,
    ): Promise<ActionTransferMediaInspection>;
    publishFinal(
      request: ActionTransferPublicationRequest,
      signal: AbortSignal,
    ): Promise<ActionTransferMeasuredPublishedVideo>;
  };
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly workspace: StandardWorkspacePort;
}

export interface ActionTransferSetupServices {
  readonly media: Pick<ActionTransferServices["media"], "inspectInputs">;
  readonly workspace: StandardWorkspacePort;
}

export interface ActionTransferCapabilityServices {
  readonly capabilities: ActionTransferServices["capabilities"];
}

export interface ActionTransferGenerationServices {
  readonly generation: ActionTransferServices["generation"];
}

export interface ActionTransferPublicationServices {
  readonly media: Pick<ActionTransferServices["media"], "publishFinal">;
}

export interface ActionTransferFinalizationServices {
  readonly clock: Clock;
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
}
