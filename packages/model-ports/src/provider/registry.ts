import type { CapabilitySelection } from "@onepix/application";

import type {
  ImageGenerationPort,
  AudioTranscriptionPort,
  ManagedTextGenerationPort,
  TextGenerationPort,
  TextEmbeddingPort,
  VideoGenerationInput,
  VideoGenerationPort,
  VisionAnalysisPort,
  WorkflowExecutionPort,
} from "../generation/index.js";
import type {
  RealtimeSpeechPort,
  SpeechSynthesisPort,
} from "../speech/index.js";
import type {
  ConfiguredModelCatalogEntry,
  ConfiguredWorkflowCatalogEntry,
} from "./catalog-entry.js";
import type {
  ExactProviderCapabilityDefaults,
  ProviderConfigSnapshot,
  ProviderSnapshotId,
} from "./snapshot.js";

export interface ProviderRegistrySnapshot {
  readonly catalog: readonly ConfiguredModelCatalogEntry[];
  readonly defaults: ExactProviderCapabilityDefaults;
  readonly snapshot: ProviderConfigSnapshot;
  readonly snapshot_id: ProviderSnapshotId;
  readonly workflow_catalog: readonly ConfiguredWorkflowCatalogEntry[];
  resolveText(selection: CapabilitySelection): TextGenerationPort;
  resolveEmbedding?(selection: CapabilitySelection): TextEmbeddingPort;
  resolveManagedText?(
    selection: CapabilitySelection,
  ): ManagedTextGenerationPort;
  resolveRealtimeSpeech?(
    selection: CapabilitySelection,
  ): RealtimeSpeechPort;
  resolveTranscription(selection: CapabilitySelection): AudioTranscriptionPort;
  resolveVision(selection: CapabilitySelection): VisionAnalysisPort;
  resolveImage(selection: CapabilitySelection): ImageGenerationPort;
  productionCapabilities?(selection:CapabilitySelection,capability:"image"|"video"|"speech"):import("../generation/production-capability.js").ProductionCapabilityV1|undefined;
  imageConfiguration?(selection:CapabilitySelection):import("../generation/image-configuration.js").ImageGenerationConstraints|undefined;
  imageInputRoles?(selection:CapabilitySelection):readonly "reference_image"[];
  videoInputRoles(
    selection: CapabilitySelection,
  ): readonly VideoGenerationInput["kind"][];
  resolveVideo(selection: CapabilitySelection): VideoGenerationPort;
  speechConfiguration?(selection:CapabilitySelection):import("../speech/configuration.js").SpeechConfiguration|undefined;
  resolveSpeech(selection: CapabilitySelection): SpeechSynthesisPort;
  workflowReferenceInputs?(selection:CapabilitySelection):import("./workflow-descriptor.js").WorkflowReferenceInputs|undefined;
  resolveWorkflow(
    selection: CapabilitySelection,
    workflowId: string,
  ): WorkflowExecutionPort;
  retain(): ProviderRegistryLease;
}

export interface ProviderRegistryLease extends ProviderRegistrySnapshot {
  resolveWorkflow(
    selection: CapabilitySelection,
    workflowId: string,
  ): WorkflowExecutionPort;
  release(): void;
}
