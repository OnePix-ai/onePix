import type {
  Clock,
  DigitalHumanInputV1,
  JsonObject,
  NormalizedSpeechInput,
  PipelineStepRuntime,
} from "@onepix/application";
import type { ArtifactRef, ResourceRef, TaskId } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";

import type { StandardPersistencePort, StandardWorkspacePort } from "../standard/services.js";
import type {
  DigitalHumanIntendedArtifact,
  DigitalHumanMeasuredPublishedAudio,
  DigitalHumanMeasuredPublishedVideo,
  DigitalHumanPublishedImage,
} from "./contracts.js";

export interface ProductScriptRequest {
  readonly max_output_tokens: 8_192;
  readonly prompt: string;
  readonly response_format: "text";
  readonly temperature: 0;
}

export interface DigitalHumanContentServices {
  readonly content: DigitalHumanServices["content"];
}

export interface DigitalHumanSetupServices {
  readonly workspace: StandardWorkspacePort;
}

export interface MaterializeCharacterRequest {
  readonly character: ResourceRef;
  readonly output: DigitalHumanIntendedArtifact;
  readonly task_id: TaskId;
}

export interface ComposePresenterRequest {
  readonly character: ResourceRef;
  readonly output: DigitalHumanIntendedArtifact;
  readonly parameters: JsonObject;
  readonly product: ResourceRef;
  readonly script: string;
  readonly selection: Extract<
    DigitalHumanInputV1,
    { readonly mode: "product" }
  >["presenter"]["selection"];
  readonly task_id: TaskId;
  readonly user_direction: string;
}

export interface DigitalHumanSpeechRequest {
  readonly output: DigitalHumanIntendedArtifact;
  readonly script: string;
  readonly speech: NormalizedSpeechInput;
  readonly task_id: TaskId;
}

export interface GenerateTalkingVideoRequest {
  readonly narration: ArtifactRef;
  readonly output: DigitalHumanIntendedArtifact;
  readonly parameters: JsonObject;
  readonly presenter: ArtifactRef;
  readonly selection: DigitalHumanInputV1["video"]["selection"];
  readonly task_id: TaskId;
  readonly user_direction: string;
}

export interface DigitalHumanServices {
  readonly assets: {
    composePresenter(
      request: ComposePresenterRequest,
      signal: AbortSignal,
      runtime: PipelineStepRuntime,
    ): Promise<DigitalHumanPublishedImage>;
    generateTalkingVideo(
      request: GenerateTalkingVideoRequest,
      signal: AbortSignal,
      runtime: PipelineStepRuntime,
    ): Promise<DigitalHumanMeasuredPublishedVideo>;
    materializeCharacter(
      request: MaterializeCharacterRequest,
      signal: AbortSignal,
    ): Promise<DigitalHumanPublishedImage>;
    synthesizeSpeech(
      request: DigitalHumanSpeechRequest,
      signal: AbortSignal,
      runtime: PipelineStepRuntime,
    ): Promise<DigitalHumanMeasuredPublishedAudio>;
  };
  readonly clock: Clock;
  readonly content: {
    productScript(
      request: ProductScriptRequest,
      signal: AbortSignal,
    ): Promise<unknown>;
  };
  readonly media: {
    probe(
      reference: ArtifactRef | ResourceRef,
      signal: AbortSignal,
    ): Promise<NormalizedProbe>;
  };
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly workspace: StandardWorkspacePort;
}
