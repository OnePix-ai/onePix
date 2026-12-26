import { cloudFixture } from "./cloud-task-fixture.js";
import { productEntryNativeFixture } from "../../../tests/support/product-entry-native-fixture.js";
import { unavailablePlanningInputFixture } from "../../../tests/support/configuration-cleanup-planning-fixtures.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";

import {
  createActionTransferInput,
  createImageToVideoInput,
} from "@onepix/application";
import {
  batchActivitySchema,
  agentCurrentSessionValueSchema,
  agentIpcChannels,
  agentSessionViewSchema,
  desktopBatchCreateInputSchema,
  historyDetailSchema,
  historyDeleteResultSchema,
  historyExportResultSchema,
  historyMediaRefSchema,
  historyPageSchema,
  historyUtilityDetailSchema,
  historyVideoSaveResultSchema,
  ipcChannels,
  ipcContract,
  utilityCommandSchema,
  type UtilityCommand,
  type UtilityEvent,
  type HistoryMediaDescriptorV1,
  type TaskResourceUsageV1,
  type SearchConnectorSettingsViewV1,
} from "@onepix/contracts";
import {
  playbackRefSchema,
  resourceRefSchema,
  type ResourceRef,
} from "@onepix/domain";
import type {
  CredentialLease,
  CredentialResolverPort,
  ProviderConfigSnapshot,

  ProviderSnapshotId,
  ProviderTemplate,
  SafeProviderProfileV4,
  WorkflowDescriptor,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  providerTemplateById,
  WorkflowTaskBindingStore,
  type ComfyUiTransportPort,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  FsProjectRepository,
  FsTaskWorkspaceStore,
} from "@onepix/persistence";
import { describe, expect, it, vi } from "vitest";
import { ingestAgentDocument } from "@onepix/retrieval";
import type { ImportedPlanningDocument } from "../src/main/agent-document-import-service.js";

import {
  registerIpcHandlers,
  type IpcHandler,
  type IpcHandlerDependencies,
  type IpcMainAdapter,
  type IpcSender,
  type SenderLifecycleAdapter,
} from "../src/main/ipc-handlers.js";

function dependenciesSearchConnectorView(): SearchConnectorSettingsViewV1 {
  return {
    connectors: [
      { configured: false, enabled: false, id: "exa" as const, primary: false },
      { configured: false, enabled: false, id: "tavily" as const, primary: false },
    ],
    schema_version: 1 as const,
  };
}
import { ProjectService } from "../src/main/project-service.js";
import { resolveHistoryVideoSaveSelection } from
  "../src/main/history-video-save-selection.js";
import { ProviderConfigurationCoordinator } from
  "../src/main/provider-configuration-coordinator.js";
import { createAtomicFileAdapter } from
  "../src/main/atomic-file-adapter.js";
import { PersistentProviderSettingsService } from
  "../src/main/provider-settings-service.js";
import {
  ProviderUtilityClient,
  type ProviderUtilityClientSupervisor,
} from "../src/main/provider-utility-client.js";
import {
  createOnePixApi,
  type IpcRendererPort,
} from "../src/preload/api.js";
import {
  UtilityProviderHost,
  loadUtilityWorkflowCatalog,
} from "../src/utility/provider/index.js";
import {
  createUtilityRuntime,
  type UtilityPort,
} from "../src/utility/runtime.js";
import type { CurrentFrameResolver, ResolvedFrame } from "../src/main/sender-policy.js";

class FakeFrame implements ResolvedFrame {
  detached = false;
  destroyed = false;
  frameToken = "frame-token-1";
  origin = "onepix://app";
  parent: ResolvedFrame | null = null;
  processId = 42;
  routingId = 7;
  top: ResolvedFrame | null = this;
  url = "onepix://app/index.html";

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

class FakeSender implements IpcSender {
  readonly sent: Array<{ channel: string; value: unknown }> = [];

  send(channel: string, value: unknown): void {
    this.sent.push({ channel, value });
  }
}

class FakeSenderLifecycle implements SenderLifecycleAdapter {
  readonly destroyProbes: Array<boolean | Error> = [];
  readonly destroyed = new Set<IpcSender>();
  readonly destroyListeners = new Map<IpcSender, Set<() => void>>();
  readonly navigationListeners = new Map<IpcSender, Set<() => void>>();
  onDispose: (() => void) | undefined;
  invalidateDuringDestroyedRegistration = false;
  disposeAttempts = 0;

  emitDestroyed(sender: IpcSender): void {
    this.destroyed.add(sender);
    for (const listener of [...(this.destroyListeners.get(sender) ?? [])]) {
      listener();
    }
  }

  emitNavigation(sender: IpcSender): void {
    for (const listener of [...(this.navigationListeners.get(sender) ?? [])]) {
      listener();
    }
  }

  isDestroyed(sender: IpcSender): boolean {
    const probe = this.destroyProbes.shift();
    if (probe instanceof Error) {
      throw probe;
    }
    if (probe !== undefined) {
      return probe;
    }
    return this.destroyed.has(sender);
  }

  onDestroyed(sender: IpcSender, listener: () => void): () => void {
    const dispose = this.add(this.destroyListeners, sender, listener);
    if (this.invalidateDuringDestroyedRegistration) {
      listener();
    }
    return dispose;
  }

  onNavigated(sender: IpcSender, listener: () => void): () => void {
    return this.add(this.navigationListeners, sender, listener);
  }

  listenerCount(sender: IpcSender): number {
    return (
      (this.destroyListeners.get(sender)?.size ?? 0) +
      (this.navigationListeners.get(sender)?.size ?? 0)
    );
  }

  private add(
    map: Map<IpcSender, Set<() => void>>,
    sender: IpcSender,
    listener: () => void,
  ): () => void {
    const listeners = map.get(sender) ?? new Set<() => void>();
    listeners.add(listener);
    map.set(sender, listeners);
    return () => {
      this.disposeAttempts += 1;
      listeners.delete(listener);
      this.onDispose?.();
    };
  }
}

class FakeIpcMain implements IpcMainAdapter {
  readonly handlers = new Map<string, IpcHandler>();
  failExchangeAt: string | undefined;
  forwardThrowAt: string | undefined;
  releaseFailures = new Map<string, number>();
  rollbackFailure:
    | { channel: string; remaining: number; target: IpcHandler | undefined }
    | undefined;

  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean {
    if (
      this.rollbackFailure !== undefined &&
      channel === this.rollbackFailure.channel &&
      replacement === this.rollbackFailure.target &&
      this.rollbackFailure.remaining > 0
    ) {
      this.rollbackFailure.remaining -= 1;
      throw new Error("rollback failed");
    }
    const releaseFailures = this.releaseFailures.get(channel) ?? 0;
    if (replacement === undefined && releaseFailures > 0) {
      this.releaseFailures.set(channel, releaseFailures - 1);
      throw new Error("release failed");
    }
    if (replacement !== undefined && channel === this.forwardThrowAt) {
      throw new Error("forward exchange failed");
    }
    if (replacement !== undefined && channel === this.failExchangeAt) {
      return false;
    }
    if (this.handlers.get(channel) !== expected) {
      return false;
    }
    if (replacement === undefined) {
      this.handlers.delete(channel);
    } else {
      this.handlers.set(channel, replacement);
    }
    return true;
  }
}

class FakeUtility {
  readonly commands: UtilityCommand[] = [];
  readonly trace: string[] = [];
  readonly listeners = new Set<(event: unknown) => void>();
  emitOnUnsubscribe: unknown;
  failUnsubscribe = false;
  requestFailure: Error | undefined;
  subscribeCalls = 0;
  unsubscribeAttempts = 0;

  emit(value: unknown): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  request(command: UtilityCommand): void {
    this.trace.push(`utility:${command.type}`);
    if (this.requestFailure !== undefined) {
      throw this.requestFailure;
    }
    this.commands.push(command);
  }

  subscribe(listener: (event: unknown) => void): () => void {
    this.subscribeCalls += 1;
    this.listeners.add(listener);
    return () => {
      this.unsubscribeAttempts += 1;
      if (this.failUnsubscribe) {
        throw new Error("unsubscribe failed");
      }
      if (this.emitOnUnsubscribe !== undefined) {
        listener(this.emitOnUnsubscribe);
      }
      this.listeners.delete(listener);
    };
  }
}

const PIPELINE_REQUEST = {
  input: { files: ["/media/clip.mov"] },
  pipeline_id: "asset-based",
  pipeline_version: "1.0.0",
  schema_version: 1 as const,
};
const BATCH_INPUT = desktopBatchCreateInputSchema.parse({
  configuration: {
    n_scenes: 3,
    speech: {
      mode: "direct",
      selection: {
        model_id: "speech-a",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "provider-a",
      },
    },
    text_selection: {
      model_id: "text-a",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "provider-a",
    },
    visual: {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: "visual-a",
      profile_id: "provider_profile_01j00000000000000000000003",
      provider_id: "provider-a",
    },
  },
  schema_version: 2,
  topics: ["first", "second"],
});
const AGENT_BATCH_SESSION = agentSessionViewSchema.parse({
  agent_session_id: `agt_${"a".repeat(32)}`,
  created_at: "2026-07-12T00:00:00.000Z",
  owner_token: `agt_owner_${"b".repeat(64)}`,
  pipeline_task_id: "task_agent_batch",
  plan: {
    approval_points: [],
    budget: {
      max_approval_points: 0,
      max_cost_microunits: 0,
      max_time_ms: 60_000,
      max_tool_calls: 1,
    },
    bundle_digest: "c".repeat(64),
    capability_requirements: [],
    capability_selections: [],
    citations: [],
    context_digest: "d".repeat(64),
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 1,
      tool_calls: 1,
    },
    execution: { kind: "batch", topics: BATCH_INPUT.topics },
    output_kinds: ["video"],
    pipeline: { id: "batch", version: "1.0.0" },
    plan_id: `pln_${"e".repeat(32)}`,
    skill: { id: "batch", version: "1.0.0" },
    steps: [{
      description: "Create the requested batch.",
      id: "create-batch",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
    }],
    warnings: [],
  },
  revision: 3,
  schema_version: 1,
  status: "started",
  updated_at: "2026-07-12T00:00:00.000Z",
});
const DEFAULT_WORKSPACE = {
  display_title: "新任务",
  output_policy: "global" as const,
};
const PROJECT_ID = `project_${"a".repeat(26)}` as const;
const PROJECT_NODE_ID = `project_node_${"b".repeat(26)}` as const;
const PROJECT_SUMMARY = {
  availability: "available" as const,
  display_name: "项目",
  project_id: PROJECT_ID,
  revision: 0,
  schema_version: 1 as const,
};
const PREPARED_RESOURCE = resourceRefSchema.parse({
  digest: "d".repeat(64),
  id: "res_01j00000000000000000000000",
  schema_version: 1 as const,
  task_id: "task_1",
});
const PREPARED_ASSET_RESOURCE = resourceRefSchema.parse({
  digest: "e".repeat(64),
  id: "res_01j00000000000000000000001",
  schema_version: 1 as const,
  task_id: "task_1",
});
const PREPARED_IGNORED_IMAGE_RESOURCE = resourceRefSchema.parse({
  digest: "f".repeat(64),
  id: "res_01j00000000000000000000002",
  schema_version: 1 as const,
  task_id: "task_1",
});
const PREPARED_VIDEO_RESOURCE = resourceRefSchema.parse({
  digest: "2".repeat(64),
  id: "res_01j00000000000000000000004",
  schema_version: 1 as const,
  task_id: "task_1",
});
const UNSELECTED_IMAGE_RESOURCE = resourceRefSchema.parse({
  digest: "1".repeat(64),
  id: "res_01j00000000000000000000003",
  schema_version: 1 as const,
  task_id: "task_1",
});
const UNSELECTED_VIDEO_RESOURCE = resourceRefSchema.parse({
  digest: "3".repeat(64),
  id: "res_01j00000000000000000000005",
  schema_version: 1 as const,
  task_id: "task_1",
});
const STANDARD_PIPELINE_REQUEST = {
  input: {
    bgm: { mode: "none", music: null, volume: 0 },
    execution: { runninghub_concurrency: 1 },
    mode: "generate",
    n_scenes: 5,
    narration_max_words: 20,
    narration_min_words: 5,
    schema_version: 2,
    speech: {
      mode: "direct",
      reference_audio: null,
      selection: {
        model_id: "speech-a",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "provider-a",
      },
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    },
    template: {
      digest: "a".repeat(64),
      id: "onepix.1080x1920.image-editorial",
      version: "1.0.0",
    },
    template_params: null,
    text: "A safe Quick Create request.",
    text_selection: {
      model_id: "text-a",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "provider-a",
    },
    video_fps: 30,
    visual: {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: "visual-a",
      profile_id: "provider_profile_01j00000000000000000000003",
      provider_id: "provider-a",
    },
  },
  pipeline_id: "standard",
  pipeline_version: "1.0.0",
  schema_version: 1 as const,
};
function assetBasedPipelineRequest(resource = PREPARED_ASSET_RESOURCE) {
  return {
    input: {
      analysis_selection: {
        model_id: "qwen-vl-max",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
      },
      animation: { mode: "none" as const },
      assets: [{ display_name: "cover.png", kind: "image" as const, resource }],
      bgm: { mode: "none" as const, music: null, volume: 0 },
      execution: { runninghub_concurrency: 1 },
      intent: "Introduce the collection",
      schema_version: 2 as const,
      speech: {
        mode: "direct" as const,
        reference_audio: null,
        selection: {
          model_id: "speech-model",
          profile_id: "provider_profile_01j00000000000000000000002",
          provider_id: "fixture",
        },
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      target_duration_seconds: 30,
      template: {
        digest: "a".repeat(64),
        id: "onepix.1080x1920.asset-default",
        version: "1.0.0",
      },
      template_params: null,
      text_selection: {
        model_id: "text-model",
        profile_id: "provider_profile_01j00000000000000000000003",
        provider_id: "fixture",
      },
      title: "Collection",
      video_fps: 30,
    },
    pipeline_id: "asset-based",
    pipeline_version: "1.0.0",
    schema_version: 1 as const,
  };
}

function imageToVideoPipelineRequest(
  images: readonly ResourceRef[] = [
    PREPARED_ASSET_RESOURCE,
    PREPARED_IGNORED_IMAGE_RESOURCE,
  ],
) {
  return {
    input: createImageToVideoInput({
      images,
      parameters: {},
      prompt: "Slow camera push-in",
      schema_version: 2,
      selection: {
        model_id: "wan2.7-i2v-2026-04-25",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
      },
    }),
    pipeline_id: "image-to-video",
    pipeline_version: "1.0.0",
    schema_version: 1 as const,
  };
}

function actionTransferPipelineRequest(options: {
  characterImage?: ResourceRef;
  referenceVideo?: ResourceRef;
} = {}) {
  return {
    input: createActionTransferInput({
      character_image: options.characterImage ?? PREPARED_ASSET_RESOURCE,
      prompt: "Follow the reference movement",
      reference_video: options.referenceVideo ?? PREPARED_VIDEO_RESOURCE,
      schema_version: 2,
      selection: {
        model_id: "wan2.7-videoedit",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
      },
    }),
    pipeline_id: "action-transfer",
    pipeline_version: "1.0.0",
    schema_version: 1 as const,
  };
}

function digitalHumanPipelineRequest(options: {
  character?: ResourceRef;
  product?: ResourceRef;
  referenceAudio?: ResourceRef | null;
} = {}) {
  const character = options.character ?? PREPARED_ASSET_RESOURCE;
  const common = {
    character,
    schema_version: 2 as const,
    speech: {
      mode: "direct" as const,
      reference_audio: options.referenceAudio ?? null,
      selection: {
        model_id: "speech-model",
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: "fixture",
      },
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    },
    user_direction: "",
    text_selection: {
      model_id: "text-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "fixture",
    },
    video: {
      parameters: {},
      selection: {
        model_id: "wan2.7-r2v-2026-06-12",
        profile_id: "provider_profile_01j00000000000000000000003",
        provider_id: "dashscope",
      },
    },
  };
  return {
    input: options.product === undefined
      ? { ...common, mode: "custom" as const, script: "Introduce OnePix." }
      : {
        ...common,
        mode: "product" as const,
        presenter: {
          parameters: {},
          selection: {
            model_id: "wan2.7-image",
            profile_id: "provider_profile_01j00000000000000000000004",
            provider_id: "dashscope",
          },
        },
        product: options.product,
        product_name: "OnePix Camera",
        script: "",
      },
    pipeline_id: "digital-human",
    pipeline_version: "1.0.0",
    schema_version: 1 as const,
  };
}

function workflowTuple(descriptor: WorkflowDescriptor): {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly workflow_id: string;
} {
  return {
    model_id: descriptor.model_id,
    profile_id: COMFYUI_PROFILE.profile_id,
    provider_id: descriptor.provider_id,
    workflow_id: descriptor.workflow_id,
  };
}
const TEMPLATE_SUMMARY = {
  agentMetadata: {
    compatibleInputs: ["image" as const],
    summary: "A quiet editorial image layout",
    tags: ["editorial", "graphic-story"],
    visualTraits: [
      "composition:graphic-story-panels",
      "accent:#e85d4a",
      "panel-grid",
    ],
  },
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.image-editorial",
  parameters: {
    accent: { default: "#087d77", type: "string" as const },
  },
  version: "1.0.0",
};
const TEMPLATE_PREVIEW_REQUEST = {
  bundle: {
    digest: TEMPLATE_SUMMARY.digest,
    id: TEMPLATE_SUMMARY.id,
    version: TEMPLATE_SUMMARY.version,
  },
  parameters: { accent: "#087d77" },
  resources: {},
};
const PREVIEW_REF = {
  digest: "b".repeat(64),
  expires_at: "2026-07-18T00:05:00.000Z",
  id: "preview_01j00000000000000000000000",
  schema_version: 1 as const,
  task_id: "task_1",
};
const PROVIDER_PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const PROVIDER_CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROVIDER_PROFILE = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  alias: "OpenAI-compatible Text",
  config: {},
  credential_kind: "bearer" as const,
  credential_ref: PROVIDER_CREDENTIAL_REF,
  display_name: "OpenAI-compatible Text",
  enabled: true,
  limits: {
    concurrency: 2,
    connect_timeout_ms: 5_000,
    first_byte_timeout_ms: 30_000,
    idle_timeout_ms: 30_000,
    max_attempts: 3,
    retry_base_delay_ms: 250,
    retry_max_delay_ms: 5_000,
    total_timeout_ms: 60_000,
  },
  models: [{
    adapter: { id: "openai-compatible", version: "1.0.0" },
    capabilities: ["text" as const],
    input_modalities: ["text" as const],
    model_id: "gpt-4.1-mini",
    output_modalities: ["text" as const, "json" as const],
    parameter_schema: {},
    provider_id: "openai-compatible",
    verified: true,
    version: "2025-04-14",
  }],
  endpoint: { kind: "https" as const, origin: "https://api.openai.com", proxy: null },
  profile_id: PROVIDER_PROFILE_ID,
  provider_id: "openai-compatible",
  result_origins: ["https://api.openai.com"],
  template_id: "openai-compatible",
  template_version: 1,
} satisfies SafeProviderProfileV4;
const {
  config: _providerConfig,
  credential_ref: _providerCredentialRef,
  ...SAFE_PROVIDER_RENDERER_FIELDS
} = PROVIDER_PROFILE;
const PROVIDER_RENDERER_PROFILE = {
  ...SAFE_PROVIDER_RENDERER_FIELDS,
  models: SAFE_PROVIDER_RENDERER_FIELDS.models.map((model) => ({
    ...model, planning_capability: "unknown" as const, image_probe_state: "unknown" as const,
    planning_verification_key:expect.stringMatching(/^[a-f0-9]{64}$/u),
    planning_configurations:{
      auto: {
        state: "unknown", execution_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
        reasoning_effective: { schema_version: 1, mode: "auto", effective: "provider-default", effort: "high" },
      },
      fast: {
        state: "unknown", execution_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
        reasoning_effective: { schema_version: 1, mode: "fast", effective: "low", effort: "low" },
      },
      deep: {
        state: "unknown", execution_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
        reasoning_effective: { schema_version: 1, mode: "deep", effective: "high", effort: "high" },
      },
    },
  })),
  connection_mode: "local-validation" as const,
  credential_configured: true,
  editable_config: {},
  editable_limits: {},
};
const PROVIDER_TEMPLATE = {
  capabilities: ["text" as const],
  display_name: "OpenAI-compatible Text",
  editable_fields: [{ kind: "origin" as const, name: "origin" }],
  invocation_scopes: ["agent-interactive", "direct"] as const,
  profile_defaults: {
    adapter: { id: "openai-compatible", version: "1.0.0" },
    credential_kind: "bearer" as const,
    enabled: false,
    endpoint: { kind: "https" as const, origin: "https://api.openai.com", proxy: null },
    limits: PROVIDER_PROFILE.limits,
    models: PROVIDER_PROFILE.models,
    result_origins: ["https://api.openai.com"],
  },
  provider_id: "openai-compatible",
  template_id: "openai-compatible",
  template_version: 1,
};
const LOCAL_HTTP_PROVIDER_TEMPLATE = {
  capabilities: ["text" as const],
  display_name: "Local Text Runtime",
  editable_fields: [
    { kind: "origin" as const, name: "origin" },
    { kind: "model-id" as const, name: "model_id" },
    { kind: "single-line" as const, minimum: 1, name: "region" },
    { default: 7, kind: "integer" as const, maximum: 10, minimum: 0, name: "seed" },
    { kind: "integer" as const, maximum: 8, minimum: 1, name: "concurrency" },
  ],
  invocation_scopes: ["agent-interactive", "direct"] as const,
  profile_defaults: {
    adapter: { id: "local-text", version: "1.0.0" },
    credential_kind: "none" as const,
    enabled: false,
    endpoint: {
      kind: "local-http" as const,
      origin: "http://127.0.0.1:11434",
      proxy: null,
    },
    limits: { ...PROVIDER_PROFILE.limits, concurrency: 1 },
    models: [{
      ...PROVIDER_PROFILE.models[0]!,
      adapter: { id: "local-text", version: "1.0.0" },
      model_id: "local-text-model",
      provider_id: "local-text",
    }],
    result_origins: [],
  },
  provider_id: "local-text",
  template_id: "local-text",
  template_version: 1,
} satisfies ProviderTemplate;
const PROVIDER_DESCRIPTOR = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  capabilities: ["text" as const],
  config_schema_version: 1 as const,
  display_name: "OpenAI-compatible Text",
  provider_id: "openai-compatible",
  transport_kinds: ["https" as const],
};
const RUNNINGHUB_PROFILE_ID =
  "provider_profile_01j00000000000000000000002" as const;
const RUNNINGHUB_PROFILE: SafeProviderProfileV4 = {
  ...PROVIDER_PROFILE,
  adapter: { id: "runninghub", version: "1.0.0" },
  alias: "RunningHub Workflows",
  display_name: "RunningHub Workflows",
  models: [{
    ...PROVIDER_PROFILE.models[0],
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "video", "audio"],
    model_id: "runninghub-workflows",
    output_modalities: ["image", "video", "audio"],
    parameter_schema: {},
    provider_id: "runninghub",
    verified: true,
    version: "1.0.0",
  }],
  profile_id: RUNNINGHUB_PROFILE_ID,
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
  template_id: "runninghub",
};
const { credential_ref: _runningHubCredential, ...CREDENTIAL_FREE_WORKFLOW } =
  RUNNINGHUB_PROFILE;
const COMFYUI_PROFILE: SafeProviderProfileV4 = {
  ...CREDENTIAL_FREE_WORKFLOW,
  adapter: { id: "comfyui", version: "1.0.0" },
  alias: "Local ComfyUI",
  credential_kind: "none",
  display_name: "Local ComfyUI",
  endpoint: {
    kind: "comfyui-local",
    origin: "http://127.0.0.1:8188",
    progress: "http",
    proxy: null,
  },
  limits: { ...CREDENTIAL_FREE_WORKFLOW.limits, concurrency: 1 },
  models: [{
    ...RUNNINGHUB_PROFILE.models[0]!,
    adapter: { id: "comfyui", version: "1.0.0" },
    model_id: "workflow-runtime",
    provider_id: "comfyui.local",
  }],
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "comfyui.local",
  result_origins: [],
  template_id: "comfyui-local",
};

const FINAL_VIDEO = {
  digest: "c".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "video" as const,
  schema_version: 1 as const,
  task_id: "task_1",
};
const STANDARD_OUTPUT = {
  duration_seconds: 1.25,
  final_video: FINAL_VIDEO,
  frame_count: 1,
  inventory: [{
    artifact: FINAL_VIDEO,
    frame_index: null,
    operation: "final",
    path: "final/video.mp4",
    size_bytes: 24,
  }],
  media_summary: {
    format: { duration: 1.25, format_name: "mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video",
      height: 1920,
      width: 1080,
    }],
  },
  pipeline: { id: "standard", version: "1.0.0" },
  schema_version: 1 as const,
  size_bytes: 24,
  storyboard: {
    config: {
      api_video_params: {},
      frame_template: "1080x1920/default.html",
      max_image_prompt_words: 60,
      max_narration_words: 20,
      media_height: 1920,
      media_width: 1080,
      media_workflow: "workflow.image-default",
      min_image_prompt_words: 30,
      min_narration_words: 5,
      n_storyboard: 1,
      ref_audio: null,
      task_id: "task_1",
      template_params: {},
      tts_inference_mode: "local",
      tts_speed: 1,
      tts_workflow: null,
      video_fps: 30,
      voice_id: "zh-CN-YunjianNeural",
    },
    content_metadata: null,
    final_video_path: "final/video.mp4",
    frames: [{
      audio_path: "frames/000/audio.wav",
      composed_image_path: "frames/000/composed.png",
      duration: 1.25,
      image_path: "frames/000/image.png",
      image_prompt: "A safe prompt",
      index: 0,
      media_type: "image" as const,
      narration: "Safe narration",
      video_path: null,
      video_segment_path: "frames/000/segment.mp4",
    }],
    title: "Safe storyboard",
    total_duration: 1.25,
  },
  task_id: "task_1",
  warnings: [{
    code: "PERSISTENCE_WARNING" as const,
    message: "Task metadata could not be saved" as const,
    retryable: true,
    target: "metadata" as const,
  }],
};
const ASSET_BASED_OUTPUT = {
  ...STANDARD_OUTPUT,
  pipeline: { id: "asset-based", version: "1.0.0" },
};
const DIGITAL_HUMAN_FINAL_VIDEO = {
  ...FINAL_VIDEO,
  id: `art_${"0".repeat(24)}vi`,
};
const DIGITAL_HUMAN_OUTPUT = {
  final_video: {
    artifact: DIGITAL_HUMAN_FINAL_VIDEO,
    path: "video/final.mp4",
    probe: {
      format: { duration: 1.25, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
      streams: [{
        codec_name: "h264",
        codec_type: "video" as const,
        height: 1_920,
        width: 1_080,
      }],
    },
    size: 24,
  },
  mode: "custom" as const,
  narration: {
    artifact: {
      ...FINAL_VIDEO,
      id: `art_${"0".repeat(24)}na`,
      kind: "audio" as const,
    },
    path: "audio/narration.wav",
    probe: {
      format: { duration: 1.25, format_name: "wav" },
      streams: [{
        channels: 1,
        codec_name: "pcm_s16le",
        codec_type: "audio" as const,
        sample_rate: 48_000,
      }],
    },
    size: 12,
  },
  pipeline: { id: "digital-human" as const, version: "1.0.0" as const },
  presenter: {
    artifact: {
      ...FINAL_VIDEO,
      id: `art_${"0".repeat(24)}pr`,
      kind: "image" as const,
    },
    path: "images/presenter.png",
    size: 8,
  },
  resolved_script: "Introduce OnePix.",
  schema_version: 1 as const,
  task_id: "task_1",
  warnings: [],
};
const IMAGE_TO_VIDEO_FINAL_VIDEO = {
  ...DIGITAL_HUMAN_OUTPUT.final_video,
  artifact: {
    ...FINAL_VIDEO,
    id: `art_${"0".repeat(24)}vi`,
  },
};
const IMAGE_TO_VIDEO_OUTPUT = {
  final_video: IMAGE_TO_VIDEO_FINAL_VIDEO,
  first_image: PREPARED_ASSET_RESOURCE,
  ignored_image_count: 1,
  pipeline: { id: "image-to-video" as const, version: "1.0.0" as const },
  prompt: "A slow camera orbit.",
  schema_version: 1 as const,
  selected_image_count: 2,
  selection: {
    model_id: "fixture-i2v",
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "fixture",
  },
  task_id: "task_1",
  warnings: [],
};
const ACTION_TRANSFER_OUTPUT = {
  character_image: PREPARED_ASSET_RESOURCE,
  final_video: IMAGE_TO_VIDEO_FINAL_VIDEO,
  pipeline: { id: "action-transfer" as const, version: "1.0.0" as const },
  prompt: "Match the reference dance",
  provider_duration_seconds: 10,
  reference_video: PREPARED_VIDEO_RESOURCE,
  reference_window_seconds: 30,
  schema_version: 1 as const,
  selection: {
    model_id: "fixture-action-transfer",
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "fixture",
  },
  source: "direct" as const,
  task_id: "task_1",
  warnings: [],
};
const PLAYBACK_REF = playbackRefSchema.parse({
  digest: FINAL_VIDEO.digest,
  expires_at: "2026-07-12T00:30:00.000Z",
  id: "playback_01j00000000000000000000000",
  media_type: "video/mp4" as const,
  schema_version: 1 as const,
  task_id: "task_1",
  url: `onepix-media://playback_01j00000000000000000000000/${FINAL_VIDEO.digest}.mp4`,
});
const HISTORY_TASK_ID = "task_history_ipc";
const TASK_RESOURCE_USAGE: TaskResourceUsageV1 = {
  active_execution_ms: 125,
  cache_eligible_lookups: 4,
  cache_hits: 3,
  first_response_ms: 42,
  generation_requests: 2,
  input_tokens: 120,
  output_tokens: 48,
  schema_version: 1,
  token_reporting: "complete",
};
const HISTORY_SUMMARY = {
  completed_at: "2026-07-12T00:00:00.000Z",
  created_at: "2026-07-12T00:00:00.000Z",
  diagnostic_code: null,
  duration_seconds: 4,
  export_available: true,
  frame_count: 1,
  has_final_video: true,
  persistence_warning: false,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1 as const,
  status: "completed" as const,
  task_id: HISTORY_TASK_ID,
  title: "History IPC fixture",
  updated_at: "2026-07-12T00:00:00.000Z",
};
const HISTORY_FINAL_DESCRIPTOR = {
  digest: "7".repeat(64),
  media_type: "video/mp4" as const,
  path: "final/video.mp4",
  purpose: "final_playback" as const,
  schema_version: 1 as const,
  size: 24,
  task_id: HISTORY_TASK_ID,
};
const HISTORY_FRAME_DESCRIPTOR = {
  digest: "8".repeat(64),
  media_type: "image/png" as const,
  path: "frames/000/frame.png",
  purpose: "frame_preview" as const,
  schema_version: 1 as const,
  size: 16,
  task_id: HISTORY_TASK_ID,
};
const HISTORY_UTILITY_DETAIL = historyUtilityDetailSchema.parse({
  delete_eligible: true,
  export_eligible: true,
  facts: [{ key: "mode", label: "Mode", value: "fixed" }],
  final_media: HISTORY_FINAL_DESCRIPTOR,
  frames: [{
    duration_seconds: 4,
    index: 0,
    media: HISTORY_FRAME_DESCRIPTOR,
    media_kind: "image",
    narration: "Frame one",
    schema_version: 1,
  }],
  schema_version: 1,
  summary: HISTORY_SUMMARY,
  terminal_diagnostic: null,
  warnings: [],
});
const HISTORY_PAGE = historyPageSchema.parse({
  items: [HISTORY_SUMMARY],
  page: 1,
  page_size: 20,
  schema_version: 1,
  stats: {
    cancelled: 0,
    completed: 1,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1,
    total: 1,
  },
  total: 1,
  total_pages: 1,
});
const HISTORY_EXPORT_RESULT = historyExportResultSchema.parse({
  display_name: "history.zip",
  schema_version: 1,
  status: "exported",
});
const HISTORY_DELETE_RESULT = historyDeleteResultSchema.parse({
  schema_version: 1,
  status: "deleted",
  task_id: HISTORY_TASK_ID,
});
const HISTORY_VIDEO_SAVE_RESULT = historyVideoSaveResultSchema.parse({
  display_name: "history-video.mp4",
  schema_version: 1,
  status: "saved",
});
function historyReference(
  descriptor: HistoryMediaDescriptorV1,
) {
  const video = descriptor.media_type.startsWith("video/");
  const id = video
    ? "history_media_01j00000000000000000000000"
    : "history_media_01j00000000000000000000001";
  const extension = descriptor.path.split(".").at(-1);
  return historyMediaRefSchema.parse({
    digest: descriptor.digest,
    expires_at: "2026-07-12T00:05:00.000Z",
    id,
    media_type: descriptor.media_type,
    purpose: descriptor.purpose,
    schema_version: 1,
    size: descriptor.size,
    task_id: descriptor.task_id,
    url: `onepix-media://${id}/${descriptor.digest}.${extension}`,
  });
}

const HISTORY_DETAIL = historyDetailSchema.parse({
  ...HISTORY_UTILITY_DETAIL,
  final_media: historyReference(HISTORY_FINAL_DESCRIPTOR),
  frames: [{
    ...HISTORY_UTILITY_DETAIL.frames[0],
    media: historyReference(HISTORY_FRAME_DESCRIPTOR),
  }],
});

const projectedTaskEvent = {
  action: "Pipeline completed",
  event_type: "completed",
  output: { artifact: "done" },
  progress: 1,
};

const validTaskEvent = {
  event: {
    event: {
      output: { artifact: "done" },
      schema_version: 1 as const,
      sequence: 8,
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "pipeline.completed" as const,
    },
    journal_sequence: 10,
    kind: "pipeline" as const,
    schema_version: 1 as const,
    task_id: "task_1",
  },
  request_id: "request_1",
  schema_version: 1 as const,
  task_id: "task_1",
  timestamp: "2026-07-12T00:00:00.000Z",
  type: "task.event" as const,
};
const WORKFLOW_CATALOG = [{
  availability: "ready" as const,
  descriptor: {
    adapter: { id: "comfyui", version: "1.0.0" },
    capabilities: ["image" as const],
    digest: "f".repeat(64),
    display_name: "Flux image",
    model_id: "workflow-runtime",
    parameter_schema: {},
    provider_id: "comfyui.local",
    supports_cancel: true,
    version: "1.0.0",
    workflow_id: "image-flux",
  },
}];
const I2V_CATALOG = [{
  display_name: "wan2.7-i2v (DashScope)",
  selection: {
    model_id: "wan2.7-i2v",
    profile_id: PROVIDER_PROFILE_ID,
    provider_id: "dashscope",
  },
  source: "direct" as const,
}];
const ACTION_TRANSFER_CATALOG = [{
  display_name: "wan2.7-videoedit (DashScope)",
  selection: {
    model_id: "wan2.7-videoedit",
    profile_id: PROVIDER_PROFILE_ID,
    provider_id: "dashscope",
  },
  source: "direct" as const,
}];

function createHarness(options: {
  profile?: SafeProviderProfileV4;
  ready?: boolean;
} = {}) {
  const frame = new FakeFrame();
  const sender = new FakeSender();
  const senderLifecycle = new FakeSenderLifecycle();
  const utility = new FakeUtility();
  const ipcMain = new FakeIpcMain();
  const effects = {
    historyAuthorizations: [] as unknown[],
    historyGets: [] as Array<{ signal: AbortSignal; taskId: string }>,
    historyExports: [] as Array<{ grant: unknown; signal: AbortSignal }>,
    historyDeletes: [] as Array<{ signal: AbortSignal; taskId: string }>,
    historyDeleteConfirmations: [] as unknown[],
    historyExportSelections: 0,
    historyLists: [] as Array<{ query: unknown; signal: AbortSignal }>,
    resourceUsageReads: [] as Array<{ signal: AbortSignal; taskId: string }>,
    historyVideoSaves: [] as Array<{ grant: unknown; signal: AbortSignal }>,
    historyVideoSaveSelections: 0,
    historyRevocations: [] as unknown[],
    historyTaskRevocations: [] as string[],
    playbackAccess: [] as unknown[],
    playbackRevocations: [] as unknown[],
    previewAccess: [] as unknown[],
    providerAttachCredential: [] as unknown[],
    projectCalls: [] as Array<{ method: string; values: readonly unknown[] }>,
    providerApply: [] as unknown[],
    providerCapabilities: 0,
    providerActionTransferCatalog: 0,
    providerCredentialSet: [] as unknown[],
    providerMutations: [] as unknown[],
    providerI2vCatalog: 0,
    providerModelRefresh: [] as string[],
    providerVoiceList: [] as Array<{ modelId: string; profileId: string }>,
    providerVoiceRefresh: [] as Array<{ modelId: string; profileId: string }>,
    providerRefresh: [] as string[],
    providerTest: [] as Array<{ profileId: string; signal: AbortSignal }>,
    providerWorkflowCatalog: 0,
    repositoryOpens: 0,
    resourceCleanup: [] as string[],
    resourceSelect: [] as Array<{
      kind: "audio" | "image" | "video";
      signal: AbortSignal;
      taskId: string;
    }>,
    resourceSelectAssets: [] as Array<{ signal: AbortSignal; taskId: string }>,
    resourceSelectImages: [] as Array<{ signal: AbortSignal; taskId: string }>,
    settingsGet: 0,
    settingsUpdate: 0,
    templateList: 0,
  };
  let now = new Date("2026-07-12T00:00:00.000Z").getTime();
  let timerSequence = 0;
  const timers = new Map<number, () => void>();
  const resolver: CurrentFrameResolver = {
    resolveCurrent: (eventFrame) => (eventFrame === frame ? frame : undefined),
  };
  let currentProviderProfile: SafeProviderProfileV4 =
    options.profile ?? PROVIDER_PROFILE;
  const dependencies: IpcHandlerDependencies = {
    agent: {
      client: {
        async activityForTask() { return null; },
        async approveAndStart() { throw new Error("Agent unavailable"); },
        async cancel() { throw new Error("Agent unavailable"); },
        async current() {
          return {
            availability: { available: false, reason: "provider_unavailable" },
            session: null,
          } as const;
        },
        onGenerationDisposed() { return () => undefined; },
        async plan() { throw new Error("Agent unavailable"); },
        async reject() { throw new Error("Agent unavailable"); },
        async removeDocument() {},
        subscribe() { return () => undefined; },
      },
      documentImport: unavailablePlanningInputFixture,
    },
    appOrigin: "onepix://app",
    clock: { now: () => new Date(now) },
    frameResolver: resolver,
    ipcMain,
    projectInformation: {
      async openRepository() {
        effects.repositoryOpens += 1;
      },
    },
    historyMediaAccess: {
      authorize: async (descriptor: HistoryMediaDescriptorV1) => {
        effects.historyAuthorizations.push(descriptor);
        return {
          access: Object.freeze({ descriptor }),
          reference: historyReference(descriptor),
        };
      },
      revoke: (access: unknown) => {
        effects.historyRevocations.push(access);
      },
      revokeTask: (taskId: string) => {
        effects.historyTaskRevocations.push(taskId);
      },
    },
    historyUtility: {
      async deleteTask(taskId: string, signal?: AbortSignal) {
        effects.historyDeletes.push({ signal: signal!, taskId });
        return HISTORY_DELETE_RESULT;
      },
      async exportTask(grant: unknown, signal?: AbortSignal) {
        effects.historyExports.push({ grant, signal: signal! });
        return HISTORY_EXPORT_RESULT;
      },
      async get(taskId: string, signal?: AbortSignal) {
        effects.historyGets.push({ signal: signal!, taskId });
        return HISTORY_UTILITY_DETAIL;
      },
      async list(query: unknown, signal?: AbortSignal) {
        effects.historyLists.push({ query, signal: signal! });
        return HISTORY_PAGE;
      },
      async saveVideo(grant: unknown, signal?: AbortSignal) {
        effects.historyVideoSaves.push({ grant, signal: signal! });
        return HISTORY_VIDEO_SAVE_RESULT;
      },
    },
    resourceUsage: {
      async load(taskId: string, signal?: AbortSignal) {
        effects.resourceUsageReads.push({ signal: signal!, taskId });
        return TASK_RESOURCE_USAGE;
      },
    },
    historyExport: {
      async select() {
        effects.historyExportSelections += 1;
        return {
          destinationPath: "/Users/example/history.zip",
          replace: false,
        };
      },
    },
    historyDelete: {
      async confirm(summary) {
        effects.historyDeleteConfirmations.push(summary);
        return true;
      },
    },
    historyVideoSave: {
      async select() {
        effects.historyVideoSaveSelections += 1;
        return {
          destinationPath: "/Users/example/history-video.mp4",
          replace: false,
        };
      },
    },
    nextHistoryExportGrantId: () => `history_grant_${"b".repeat(32)}`,
    nextHistoryVideoSaveGrantId: () => `history_grant_${"c".repeat(32)}`,
    nextRequestId: () => "request_1",
    nextTaskId: () => "task_1",
    playbackAccess: {
      authorize: async (...values: unknown[]) => {
        effects.playbackAccess.push(values);
        return { access: Object.freeze({}), playback: PLAYBACK_REF };
      },
      revoke: (access: unknown) => {
        effects.playbackRevocations.push(access);
      },
    },
    previewAccess: {
      authorize: async (preview: unknown) => {
        effects.previewAccess.push(preview);
      },
      revoke: () => undefined,
    },
    project: {
      async planningFileSource() { throw Error("Planning source not configured in this unrelated fixture"); },
      async deleteAgentReferenceIfOwned(ownership) {
        effects.projectCalls.push({ method: "deleteAgentReferenceIfOwned", values: [ownership] });
      },
      async create(...values) {
        effects.projectCalls.push({ method: "create", values });
        return PROJECT_SUMMARY;
      },
      async createTaskWorkspaces(taskIds, workspace) {
        effects.projectCalls.push({ method: "createTaskWorkspaces", values: [taskIds, workspace] });
        return Object.freeze(Object.create(null)) as never;
      },
      async deleteTaskWorkspaces(receipt) {
        effects.projectCalls.push({ method: "deleteTaskWorkspaces", values: [receipt] });
      },
      async list() {
        effects.projectCalls.push({ method: "list", values: [] });
        return [PROJECT_SUMMARY];
      },
      async listFiles(scope, parentNodeId, cursor) {
        effects.projectCalls.push({ method: "listFiles", values: [scope, parentNodeId, cursor] });
        return {
          cursor: null,
          items: [],
          schema_version: 1,
          scope,
          scope_revision: 0,
        };
      },
      async openFolder(scope) {
        effects.projectCalls.push({ method: "openFolder", values: [scope] });
      },
      async pickFolder() {
        effects.projectCalls.push({ method: "pickFolder", values: [] });
        return undefined;
      },
      async previewFile(scope, nodeId) {
        effects.projectCalls.push({ method: "previewFile", values: [scope, nodeId] });
        return {
          kind: "unsupported" as const,
          label: "brief.txt",
          node_id: nodeId,
          schema_version: 1 as const,
        };
      },
      async referenceFile(scope, nodeId, taskId, purpose) {
        effects.projectCalls.push({ method: "referenceFile", values: [scope, nodeId, taskId, ...(purpose ? [purpose] : [])] });
        return { display_name: "clip.mp4", resource: PREPARED_VIDEO_RESOURCE };
      },
      async referenceFileForAgentOwned(scope, nodeId) {
        effects.projectCalls.push({ method: "referenceFileForAgentOwned", values: [scope, nodeId] });
        return { ownership: Object.freeze({ receipt: "agent-owned" }), view: {
          display_label: "brief.txt",
          document_id: "doc_1",
          scope: { id: "global", kind: "user" as const },
          source_sha256: "a".repeat(64),
        } };
      },
      async relocate(...values) {
        effects.projectCalls.push({ method: "relocate", values });
        return { ...PROJECT_SUMMARY, revision: 1 };
      },
      async remove(...values) {
        effects.projectCalls.push({ method: "remove", values });
        return { removed: true };
      },
      async rename(...values) {
        effects.projectCalls.push({ method: "rename", values });
        return { ...PROJECT_SUMMARY, display_name: String(values[1]), revision: 1 };
      },
      async renameTask(taskId, displayName) {
        effects.projectCalls.push({ method: "renameTask", values: [taskId, displayName] });
        return {
          created_at: "2026-07-12T00:00:00.000Z",
          display_title: displayName,
          output_policy: "global" as const,
          schema_version: 1 as const,
          task_id: taskId,
          updated_at: "2026-07-12T00:00:00.000Z",
        };
      },
    },
    providerCatalog: {
      list: () => [PROVIDER_DESCRIPTOR],
    },
    providerTemplateCatalog: {
      list: () => [PROVIDER_TEMPLATE],
    },
    providerConfiguration: {
      attachCredential: async (...values: unknown[]) => {
        effects.providerAttachCredential.push(values);
      },
      create: async (command: unknown) => {
        effects.providerMutations.push({ command, type: "create" });
        return {
          alias: currentProviderProfile.alias,
          enabled: currentProviderProfile.enabled,
          profile_id: currentProviderProfile.profile_id,
        };
      },
      remove: async (command: unknown) => {
        effects.providerMutations.push({ command, type: "remove" });
        return command as { profile_id: typeof PROVIDER_PROFILE_ID };
      },
      setAgentDefault: async (command) => {
        effects.providerMutations.push({ command, type: "agent-defaults" });
        return { ...command, provider_id: currentProviderProfile.provider_id };
      },
      setDefault: async (command) => {
        effects.providerMutations.push({ command, type: "set-default" });
        return { ...command, provider_id: currentProviderProfile.provider_id };
      },
      setGlobalModelSettings: async (command) => {
        effects.providerMutations.push({ command, type: "global-model-settings" });
        return command;
      },
      update: async (command) => {
        effects.providerMutations.push({ command, type: "update" });
        return {
          alias: currentProviderProfile.alias,
          enabled: command.enabled ?? currentProviderProfile.enabled,
          profile_id: currentProviderProfile.profile_id,
        };
      },
      refreshModels: async (profileId) => {
        effects.providerModelRefresh.push(profileId);
        return {
          models: currentProviderProfile.models,
          profile_id: profileId,
          stale: false as const,
        };
      },
      listVoices: async (profileId, modelId) => {
        effects.providerVoiceList.push({ modelId, profileId });
        return { catalog: null, custom_voice_id_allowed: false };
      },
      refreshVoices: async (profileId, modelId) => {
        effects.providerVoiceRefresh.push({ modelId, profileId });
        return { catalog: null, custom_voice_id_allowed: true };
      },
      refreshWorkflows: async (profileId) => {
        effects.providerRefresh.push(profileId);
        return {
          profile_id: profileId,
          workflow_availability: {
            mapping_required: 0,
            ready: 21,
            total: 21,
            unsupported_output: 0,
          },
        };
      },
    },
    providerCredentials: {
      set: async (...values: unknown[]) => {
        effects.providerCredentialSet.push(values);
        return "credential_01j00000000000000000000001";
      },
    },
    providerSettings: {
      current: () => ({
        agent_defaults: {},
        defaults: {
          text: {
            model_id: "gpt-4.1-mini",
            profile_id: currentProviderProfile.profile_id,
            provider_id: "openai-compatible",
          },
        },
        profiles: [currentProviderProfile],
        revision: 1,
        schema_version: 6 as const,
        snapshot_id: `provider_snapshot_${"a".repeat(64)}` as const,
      }),
      list: () => [currentProviderProfile],
    },
    providerUtility: {
      listConnectionCapabilities: async () => {
        effects.providerCapabilities += 1;
        return [{
          mode: "local-validation" as const,
          profile_id: currentProviderProfile.profile_id,
        }];
      },
      listActionTransferCapabilities: async () => {
        effects.providerActionTransferCatalog += 1;
        return ACTION_TRANSFER_CATALOG;
      },
      listImageToVideoCapabilities: async () => {
        effects.providerI2vCatalog += 1;
        return I2V_CATALOG;
      },
      listWorkflowCatalog: async () => {
        effects.providerWorkflowCatalog += 1;
        return WORKFLOW_CATALOG;
      },
      testConnection: async (profileId: string, signal: AbortSignal) => {
        effects.providerTest.push({ profileId, signal });
        return {
          mode: "local-validation" as const,
          model_id: "gpt-4.1-mini",
          provider_id: "openai-compatible",
        };
      },
    },
    resourceImport: {
      remove: async (taskId: string) => {
        effects.resourceCleanup.push(taskId);
      },
      select: async (
        taskId: string,
        kind: "audio" | "image" | "video",
        signal: AbortSignal,
      ) => {
        effects.resourceSelect.push({ kind, signal, taskId });
        if (kind === "image") {
          return { displayName: "cover.png", resource: PREPARED_ASSET_RESOURCE };
        }
        return kind === "video"
          ? { displayName: "movement.mp4", resource: PREPARED_VIDEO_RESOURCE }
          : { displayName: "voice.wav", resource: PREPARED_RESOURCE };
      },
      selectAssets: async (taskId: string, signal: AbortSignal) => {
        effects.resourceSelectAssets.push({ signal, taskId });
        return [{
          displayName: "cover.png",
          kind: "image" as const,
          resource: PREPARED_ASSET_RESOURCE,
        }];
      },
      selectImages: async (taskId: string, signal: AbortSignal) => {
        effects.resourceSelectImages.push({ signal, taskId });
        return [
          { displayName: "first.png", resource: PREPARED_ASSET_RESOURCE },
          {
            displayName: "ignored.webp",
            resource: PREPARED_IGNORED_IMAGE_RESOURCE,
          },
        ];
      },
    },
    searchConnectors: {
      get: async () => dependenciesSearchConnectorView(),
      removeCredential: async () => dependenciesSearchConnectorView(),
      setCredential: async () => dependenciesSearchConnectorView(),
      setEnabled: async () => dependenciesSearchConnectorView(),
      setPrimary: async () => dependenciesSearchConnectorView(),
      test: async (id) => ({
        connector_id: id,
        error_code: "unavailable",
        schema_version: 1,
        status: "failed",
      }),
    },
    senderLifecycle,
    settingsService: {
      get: async () => {
        effects.settingsGet += 1;
        return { theme: "dark" };
      },
      update: async (settings: unknown) => {
        effects.settingsUpdate += 1;
        return settings;
      },
    },
    templateCatalog: {
      list: async () => {
        effects.templateList += 1;
        return [TEMPLATE_SUMMARY];
      },
    },
    updates: {
      check: async () => ({
        current_version: "0.1.0",
        schema_version: 1,
        state: "idle",
      }),
      dismissReminder: () => ({
        current_version: "0.1.0",
        schema_version: 1,
        state: "idle",
      }),
      download: async () => ({
        current_version: "0.1.0",
        schema_version: 1,
        state: "idle",
      }),
      get: () => ({
        current_version: "0.1.0",
        schema_version: 1,
        state: "idle",
      }),
      restartAndInstall: async () => ({
        current_version: "0.1.0",
        schema_version: 1,
        state: "idle",
      }),
      subscribe: () => () => undefined,
    },
    utility,
    utilityHealth: { isReady: () => options.ready ?? false },
    timer: {
      clearTimeout: (handle: unknown) => {
        timers.delete(Number(handle));
      },
      setTimeout: (callback: () => void, _delayMs: number) => {
        timerSequence += 1;
        timers.set(timerSequence, callback);
        return timerSequence;
      },
    },
  };

  return {
    dependencies,
    advance(ms: number) {
      now += ms;
      for (const [id, callback] of [...timers]) {
        timers.delete(id);
        callback();
      }
    },
    effects,
    event: { sender, senderFrame: frame },
    frame,
    ipcMain,
    sender,
    senderLifecycle,
    utility,
  };
}

async function settleIpc(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function deferred<Value>(): {
  promise: Promise<Value>;
  resolve(value: Value): void;
} {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function previewCompleted(
  requestId = "request_1",
  taskId = "task_1",
  preview = { ...PREVIEW_REF, task_id: taskId },
): unknown {
  return {
    preview,
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-12T00:00:00.000Z",
    type: "preview.completed",
  };
}

function standardCompleted(output: unknown = STANDARD_OUTPUT): unknown {
  return {
    ...validTaskEvent,
    event: {
      ...validTaskEvent.event,
      event: {
        ...validTaskEvent.event.event,
        output,
      },
    },
  };
}

function batchActivity(
  phase: "completed" | "running" = "running",
  batchId = "task_batch",
) {
  return batchActivitySchema.parse(phase === "running"
    ? {
        active_index: 0,
        batch_id: batchId,
        completed: 0,
        items: [
          { index: 0, status: "running", task_id: "task_child_0" },
          { index: 1, status: "pending" },
        ],
        phase,
        schema_version: 1,
        total: 2,
      }
    : {
        active_index: null,
        batch_id: batchId,
        completed: 2,
        items: [
          { index: 0, status: "succeeded", task_id: "task_child_0" },
          {
            error: {
              code: "WORKFLOW_FAILED",
              message: "Batch item failed",
              retryable: false,
            },
            index: 1,
            status: "failed",
            task_id: "task_child_1",
          },
        ],
        phase,
        schema_version: 1,
        total: 2,
      });
}

function utilityBatchEvent(
  activity = batchActivity(),
  type: "batch.event" | "batch.failed" = "batch.event",
): unknown {
  return {
    activity,
    batch_id: activity.batch_id,
    request_id: "request_batch_event",
    schema_version: 1,
    timestamp: "2026-07-12T00:00:00.000Z",
    type,
  };
}

function stageEvent(
  stage: "setup_environment" | "finalize",
  type: "stage.started" | "stage.completed" = "stage.started",
): unknown {
  return {
    ...validTaskEvent,
    event: {
      ...validTaskEvent.event,
      event: {
        schema_version: 1,
        sequence: type === "stage.started" ? 1 : 7,
        stage,
        timestamp: "2026-07-12T00:00:00.000Z",
        type,
      },
    },
  };
}

function utilityTaskEvent(
  outerTaskId: string,
  recordTaskId: string,
  event: Record<string, unknown>,
  kind: "pipeline" | "trace" = "pipeline",
): unknown {
  return {
    event: {
      event,
      journal_sequence: 11,
      kind,
      schema_version: 1,
      task_id: recordTaskId,
    },
    request_id: "request_1",
    schema_version: 1,
    task_id: outerTaskId,
    timestamp: "2026-07-12T00:00:00.000Z",
    type: "task.event",
  };
}

function handlerFor(harness: ReturnType<typeof createHarness>, channel: string): IpcHandler {
  const handler = harness.ipcMain.handlers.get(channel);
  if (handler === undefined) {
    throw new Error(`handler missing: ${channel}`);
  }
  return handler;
}

describe("resolveHistoryVideoSaveSelection", () => {
  it("normalizes the selected name to the authoritative MOV container", async () => {
    const path = join(tmpdir(), "onepix-video.mov.mp4");
    const inspector = { async lstat() { throw Object.assign(new Error("missing"), { code: "ENOENT" }); } };
    expect(await resolveHistoryVideoSaveSelection(path, inspector, "mov")).toEqual({
      destinationPath: join(tmpdir(), "onepix-video.mov"), replace: false,
    });
  });
  it("normalizes exactly one MP4 suffix and preserves no-replace selection", async () => {
    const inspected: string[] = [];
    const inspector = {
      async lstat(path: string) {
        inspected.push(path);
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    };
    const base = join(tmpdir(), "onepix-history-video");

    await expect(resolveHistoryVideoSaveSelection(base, inspector)).resolves.toEqual({
      destinationPath: normalize(`${base}.mp4`),
      replace: false,
    });
    await expect(resolveHistoryVideoSaveSelection(
      `${base}.mp4.mp4`,
      inspector,
    )).resolves.toEqual({
      destinationPath: normalize(`${base}.mp4`),
      replace: false,
    });
    expect(inspected).toEqual([
      normalize(`${base}.mp4`),
      normalize(`${base}.mp4`),
    ]);
  });

  it("marks an existing regular destination for explicit replacement", async () => {
    const path = join(tmpdir(), "onepix-history-video.mp4");

    await expect(resolveHistoryVideoSaveSelection(path, {
      async lstat() {
        return {
          isFile: () => true,
          isSymbolicLink: () => false,
        };
      },
    })).resolves.toEqual({ destinationPath: normalize(path), replace: true });
  });

  it("rejects existing directories and symbolic links", async () => {
    const path = join(tmpdir(), "onepix-history-video.mp4");

    await expect(resolveHistoryVideoSaveSelection(path, {
      async lstat() {
        return {
          isFile: () => false,
          isSymbolicLink: () => false,
        };
      },
    })).rejects.toThrow("Invalid history video destination");
    await expect(resolveHistoryVideoSaveSelection(path, {
      async lstat() {
        return {
          isFile: () => false,
          isSymbolicLink: () => true,
        };
      },
    })).rejects.toThrow("Invalid history video destination");
  });
});

describe("registerIpcHandlers", () => {
  it("captures transferred files in the current task and only returns safe attachment errors",async()=>{
    const harness=createHarness({ready:true});
    const captureLocal=vi.fn().mockRejectedValueOnce(Error("/private/secret")).mockRejectedValueOnce(Error("attachment_external_directory"));
    harness.dependencies.creationFiles={capture:vi.fn(),captureLocal};
    registerIpcHandlers(harness.dependencies);
    const run=handlerFor(harness,ipcChannels.projectAttachmentCapture);
    const request={scope:{kind:"global"},source:{kind:"local",absolute_path:"/tmp/notes.md"}};
    expect(await run(harness.event,request)).toEqual({ok:true,value:{status:"rejected",reason:"attachment_unreadable"}});
    expect(captureLocal).toHaveBeenCalledWith({scope:request.scope,absolute_path:request.source.absolute_path},expect.any(AbortSignal));
    expect(await run(harness.event,request)).toEqual({ok:true,value:{status:"rejected",reason:"attachment_external_directory"}});
    expect(await run(harness.event,{...request,source:{kind:"clipboard",name:"../bad.txt",bytes:new Uint8Array([1])}})).toMatchObject({ok:false});
    expect(captureLocal).toHaveBeenCalledTimes(2);
  });
  it("routes explicit creation file capture through native custody without a prepared media task",async()=>{
    const harness=createHarness({ready:true});
    const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"剧本.md",kind:"text" as const,scope:{kind:"global" as const}};
    const capture=vi.fn(async()=>reference);harness.dependencies.creationFiles={capture};
    registerIpcHandlers(harness.dependencies);
    const request={scope:{kind:"global"},node_id:PROJECT_NODE_ID};
    expect(await handlerFor(harness,ipcChannels.projectFileCreationReference)(harness.event,request)).toEqual({ok:true,value:reference});
    expect(capture).toHaveBeenCalledWith(request,expect.any(AbortSignal));
    expect(await handlerFor(harness,ipcChannels.projectFileCreationReference)(harness.event,{...request,path:"/private/secret"})).toMatchObject({ok:false});
    expect(capture).toHaveBeenCalledOnce();
    expect(harness.effects.projectCalls).toEqual([]);
  });
  it("copies only a validated PNG from the trusted current app frame", async () => {
    const {createCanvas}=await import("@napi-rs/canvas");
    const png=createCanvas(4,4).toBuffer("image/png");
    const harness=createHarness({ready:true});
    const copy=vi.fn();
    harness.dependencies.copyVideoScreenshot=copy;
    registerIpcHandlers(harness.dependencies);
    const capture=handlerFor(harness,ipcChannels.appCopyVideoScreenshot);
    expect(await capture(harness.event,{png_base64:png.toString("base64")})).toEqual({ok:true,value:{}});
    expect(copy).toHaveBeenCalledExactlyOnceWith(png);
    expect(await capture(harness.event,{png_base64:"cG5n"})).toMatchObject({ok:false});
    expect(await capture(harness.event,{png_base64:png.toString("base64"),path:"arbitrary.png"})).toMatchObject({ok:false});
    harness.frame.url="https://untrusted.invalid/";
    harness.frame.origin="https://untrusted.invalid";
    expect(await capture(harness.event,{png_base64:png.toString("base64")})).toMatchObject({ok:false});
    expect(copy).toHaveBeenCalledOnce();
  });

  it("routes only the fixed repository-open command from a trusted sender", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    await expect(handlerFor(harness, ipcChannels.appOpenRepository)(
      harness.event,
      {},
    )).resolves.toEqual({ ok: true, value: {} });
    expect(harness.effects.repositoryOpens).toBe(1);

    await expect(handlerFor(harness, ipcChannels.appOpenRepository)(
      harness.event,
      { url: "https://example.com/untrusted" },
    )).resolves.toEqual({
      error: {
        code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST",
        message: "Invalid request",
      },
      ok: false,
    });
    expect(harness.effects.repositoryOpens).toBe(1);
  });

  it("routes typed task selection/import only for a trusted current sender and rejects authority fields",async()=>{
    const harness=createHarness({ready:true});
    const invoke=vi.fn(async()=>({kind:"import" as const,descriptor:null}));
    registerIpcHandlers({...harness.dependencies,taskResources:{invoke}});
    const request={target:{kind:"workspace" as const}};
    expect(await handlerFor(harness,ipcChannels.taskResourcesImport)(harness.event,request)).toEqual({ok:true,value:{kind:"import",descriptor:null}});
    expect(invoke).toHaveBeenCalledWith({kind:"import",target:{kind:"workspace"}},expect.any(AbortSignal));
    for(const extra of [{actor:"user"},{operation_id:"resource_operation_fake"},{path:"/private/source"},{grant_id:"fake"}]){
      expect(await handlerFor(harness,ipcChannels.taskResourcesImport)(harness.event,{...request,...extra})).toMatchObject({ok:false});
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("routes typed skill archive commands through the native host for the trusted sender",async()=>{
    const harness=createHarness({ready:true});
    const importSkill=vi.fn(async()=>({kind:"cancelled" as const}));
    const exportSkill=vi.fn(async()=>({kind:"export" as const}));
    registerIpcHandlers({...harness.dependencies,skillArchiveTransfer:{import:importSkill,export:exportSkill}});
    const target={kind:"workspace" as const};
    const ref={kind:"skill" as const,id:"portable-skill",scope:{kind:"global" as const},revision:2,digest:"a".repeat(64)};
    const importRoute=handlerFor(harness,ipcChannels.taskResourcesImportSkill);
    const exportRoute=handlerFor(harness,ipcChannels.taskResourcesExportSkill);
    expect(await importRoute(harness.event,{target})).toEqual({ok:true,value:{kind:"cancelled"}});
    expect(await exportRoute(harness.event,{ref})).toEqual({ok:true,value:{kind:"export"}});
    expect(importSkill).toHaveBeenCalledExactlyOnceWith({target},expect.any(AbortSignal));
    expect(exportSkill).toHaveBeenCalledExactlyOnceWith({ref},expect.any(AbortSignal));
    expect(await importRoute(harness.event,{target,path:"/private/source.zip"})).toMatchObject({ok:false});
    expect(await exportRoute(harness.event,{ref,destination:"/private/dest.zip"})).toMatchObject({ok:false});
    harness.frame.url="https://untrusted.invalid/";
    harness.frame.origin="https://untrusted.invalid";
    expect(await importRoute(harness.event,{target})).toMatchObject({ok:false});
    expect(importSkill).toHaveBeenCalledTimes(1);
    expect(exportSkill).toHaveBeenCalledTimes(1);
  });

  it("routes human settings through authenticated current-sender IPC and suppresses late navigation results",async()=>{
    const harness=createHarness({ready:true});
    const result=deferred<import("@onepix/contracts").TaskResourceResult>();
    const invoke=vi.fn((_input:unknown,signal:AbortSignal)=>{expect(signal).toBeInstanceOf(AbortSignal);return result.promise;});
    registerIpcHandlers({...harness.dependencies,taskResources:{invoke}});
    const request={target:{kind:"workspace" as const},action:{kind:"pending" as const}};
    for(const extra of [{actor:"user"},{operation_id:"resource_operation_fake"},{path:"/private/source"},{grant_id:"fake"}])expect(await handlerFor(harness,ipcChannels.taskResourcesSettings)(harness.event,{...request,...extra})).toMatchObject({ok:false});
    expect(invoke).not.toHaveBeenCalled();
    const pending=handlerFor(harness,ipcChannels.taskResourcesSettings)(harness.event,request);
    await vi.waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledWith({...request,kind:"settings"},expect.any(AbortSignal));
    harness.senderLifecycle.emitNavigation(harness.sender);
    result.resolve({kind:"settings",value:{kind:"pending",action:null,running:false}});
    expect(await pending).toMatchObject({ok:false});
  });

  it("grants exact Style preview media through the existing scoped media access and revokes on navigation", async()=>{
    const harness=createHarness({ready:true});
    const invoke=vi.fn(async()=>({kind:"settings" as const,value:{kind:"style_preview_media_descriptor" as const,video:HISTORY_FINAL_DESCRIPTOR,thumbnail:HISTORY_FRAME_DESCRIPTOR}}));
    registerIpcHandlers({...harness.dependencies,taskResources:{invoke}});
    const request={target:{kind:"workspace" as const},action:{kind:"style_preview_media" as const,ref:{kind:"style" as const,id:"style.documentary",scope:{kind:"global" as const},revision:2,digest:"a".repeat(64)}}};
    const response=await handlerFor(harness,ipcChannels.taskResourcesSettings)(harness.event,request);
    expect(response).toMatchObject({ok:true,value:{kind:"settings",value:{kind:"style_preview_media",video:{url:expect.stringMatching(/^onepix-media:/)},thumbnail:{url:expect.stringMatching(/^onepix-media:/)}}}});
    expect(harness.effects.historyAuthorizations).toEqual([HISTORY_FINAL_DESCRIPTOR,HISTORY_FRAME_DESCRIPTOR]);
    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(harness.effects.historyRevocations).toHaveLength(2);
  });

  it("keeps a newer Style preview grant when an older request completes last",async()=>{
    const harness=createHarness({ready:true});
    const first=deferred<import("@onepix/contracts").TaskResourceResult>();
    const second=deferred<import("@onepix/contracts").TaskResourceResult>();
    const invoke=vi.fn().mockImplementationOnce(()=>first.promise).mockImplementationOnce(()=>second.promise);
    registerIpcHandlers({...harness.dependencies,taskResources:{invoke}});
    const request={target:{kind:"workspace" as const},action:{kind:"style_preview_media" as const,ref:{kind:"style" as const,id:"style.documentary",scope:{kind:"global" as const},revision:2,digest:"a".repeat(64)}}};
    const older=handlerFor(harness,ipcChannels.taskResourcesSettings)(harness.event,request);
    await vi.waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
    const newer=handlerFor(harness,ipcChannels.taskResourcesSettings)(harness.event,request);
    await vi.waitFor(()=>expect(invoke).toHaveBeenCalledTimes(2));
    second.resolve({kind:"settings",value:{kind:"style_preview_media_descriptor",video:HISTORY_FINAL_DESCRIPTOR,thumbnail:HISTORY_FRAME_DESCRIPTOR}});
    expect(await newer).toMatchObject({ok:true,value:{kind:"settings",value:{kind:"style_preview_media"}}});
    first.resolve({kind:"settings",value:{kind:"style_preview_media_descriptor",video:HISTORY_FINAL_DESCRIPTOR,thumbnail:HISTORY_FRAME_DESCRIPTOR}});
    expect(await older).toMatchObject({ok:false});
    expect(harness.effects.historyAuthorizations).toHaveLength(2);
    expect(harness.effects.historyRevocations).toHaveLength(0);
  });


  it.each(["navigation", "destroy"] as const)("aborts the current shared resource original request after sender %s", async lifecycle => {
    const harness = createHarness({ ready: true });
    const result = deferred<import("@onepix/contracts").TaskResourceResult>();
    let originalSignal: AbortSignal | undefined;
    let invokes = 0;
    registerIpcHandlers({ ...harness.dependencies, taskResources: {
      invoke: async (_input, signal) => { invokes += 1; originalSignal = signal; return result.promise; },
    } });
    const pending = handlerFor(harness, ipcChannels.taskResourcesSettings)(harness.event, {
      target: { kind: "workspace" }, action: { kind: "pending" },
    });
    await vi.waitFor(() => expect(invokes).toBe(1));
    if (lifecycle === "navigation") harness.senderLifecycle.emitNavigation(harness.sender);
    else harness.senderLifecycle.emitDestroyed(harness.sender);
    expect(originalSignal?.aborted).toBe(true);
    result.resolve({ kind: "error", code: "recovery_required" });
    expect(await pending).toMatchObject({ ok: false, error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" } });
    expect(invokes).toBe(1);
  });

  it("projects current shared resource unknown honestly and refuses unsafe replies and private failures", async () => {
    const harness = createHarness({ ready: true });
    let invokes = 0;
    let mode: "unknown" | "unsafe" | "failure" = "unknown";
    registerIpcHandlers({ ...harness.dependencies, taskResources: {
      invoke: async () => {
        invokes += 1;
        if (mode === "failure") throw Error("private /Users/source/token secret");
        return mode === "unsafe"
          ? { kind: "error", code: "recovery_required", path: "/Users/private" } as never
          : { kind: "error", code: "recovery_required" };
      },
    } });
    const request = { target: { kind: "workspace" }, action: { kind: "pending" } };
    const handler = handlerFor(harness, ipcChannels.taskResourcesSettings);
    expect(await handler(harness.event, request)).toEqual({ ok: true, value: { kind: "error", code: "recovery_required" } });
    mode = "unsafe";
    const unsafe = await handler(harness.event, request);
    expect(unsafe).toMatchObject({ ok: false, error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE" } });
    expect(JSON.stringify(unsafe)).not.toContain("/Users");
    mode = "failure";
    const failure = await handler(harness.event, request);
    expect(failure).toEqual({ ok: false, error: { code: "STORAGE_FAILED", message: "Resource operation failed" } });
    expect(JSON.stringify(failure)).not.toMatch(/secret|\/Users/);
    expect(invokes).toBe(3);
  });

  it("reads one strict task resource aggregate through the closed task channel", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    await expect(handlerFor(harness, ipcChannels.taskResourceUsage)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    )).resolves.toEqual({ ok: true, value: TASK_RESOURCE_USAGE });
    expect(harness.effects.resourceUsageReads).toEqual([{
      signal: expect.any(AbortSignal),
      taskId: HISTORY_TASK_ID,
    }]);
  });

  it.each(["navigation", "destroy"] as const)(
    "suppresses a deferred resource aggregate after sender %s",
    async (lifecycle) => {
      const harness = createHarness({ ready: true });
      const read = deferred<TaskResourceUsageV1 | undefined>();
      let signal: AbortSignal | undefined;
      harness.dependencies.resourceUsage.load = (_taskId, requestSignal) => {
        signal = requestSignal;
        return read.promise;
      };
      registerIpcHandlers(harness.dependencies);

      const pending = handlerFor(harness, ipcChannels.taskResourceUsage)(
        harness.event,
        { task_id: HISTORY_TASK_ID },
      );
      await Promise.resolve();
      if (lifecycle === "navigation") {
        harness.senderLifecycle.emitNavigation(harness.sender);
      } else {
        harness.senderLifecycle.emitDestroyed(harness.sender);
      }
      expect(signal?.aborted).toBe(true);
      read.resolve(TASK_RESOURCE_USAGE);

      const result = await pending;
      expect(result).toEqual({
        error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
        ok: false,
      });
      expect(JSON.stringify(result)).not.toContain("active_execution_ms");
    },
  );

  it("grants a cloud task preview only for the matching recovered artifact", async () => {
    const harness = createHarness({ ready: true });
    const { downloaded, result } = cloudFixture(HISTORY_TASK_ID);
    const media = {
      ...HISTORY_FINAL_DESCRIPTOR, digest: result.artifact.digest,
      path: `media/${result.artifact.id}.mp4`, purpose: "frame_preview" as const,
    };
    const projected = {
      ...HISTORY_UTILITY_DETAIL, summary: { ...HISTORY_SUMMARY, status: "failed" as const },
      cloud_tasks: [{ ...downloaded, media }],
    };
    harness.dependencies.historyUtility.get = async () => projected;
    registerIpcHandlers(harness.dependencies);
    const get = () => handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID });
    const response = await get();
    expect(response).toMatchObject({ ok: true, value: {
      cloud_tasks: [{ ...downloaded, media: historyReference(media) }],
    } });
    expect(JSON.stringify(response)).not.toContain(media.path);
    expect(harness.effects.historyAuthorizations).toContainEqual(media);
    media.path = "video/final.mp4";
    expect(await get()).toMatchObject({ ok: false });
  });

  it("authorizes the optional HappyWan last frame as a JPEG reference", async () => {
    const harness = createHarness({ ready: true });
    const frame = { ...HISTORY_FRAME_DESCRIPTOR, media_type: "image/jpeg" as const, path: `media/art_${"f".repeat(26)}.jpg` };
    harness.dependencies.historyUtility.get = async () => ({ ...HISTORY_UTILITY_DETAIL, last_frame: frame });
    registerIpcHandlers(harness.dependencies);
    const result = await handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID });
    expect(result).toMatchObject({ ok: true, value: { last_frame: historyReference(frame) } });
    expect(harness.effects.historyAuthorizations).toContainEqual(frame);
    expect(JSON.stringify(result)).not.toContain(frame.path);
  });

  it("lists history and atomically authorizes every detail media descriptor", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const listed = await handlerFor(harness, ipcChannels.historyList)(
      harness.event,
      { query: {
        page: 1,
        page_size: 20,
        schema_version: 1,
        sort: "created_desc",
      } },
    );
    const detail = await handlerFor(harness, ipcChannels.historyGet)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );

    expect(listed).toEqual({ ok: true, value: HISTORY_PAGE });
    expect(detail).toEqual({ ok: true, value: HISTORY_DETAIL });
    expect(harness.effects.historyAuthorizations).toEqual([
      HISTORY_FINAL_DESCRIPTOR,
      HISTORY_FRAME_DESCRIPTOR,
    ]);
    expect(harness.effects.historyGets).toHaveLength(1);
    expect(harness.effects.historyLists).toHaveLength(1);
    expect(JSON.stringify(detail)).not.toMatch(
      /final\/video|frames\/000|\/Users\/|credential|signed_url/iu,
    );
  });

  function runningHistoryDetail(updatedAt = "2026-07-12T00:00:01.000Z") {
    return historyUtilityDetailSchema.parse({
      delete_eligible: false,
      export_eligible: false,
      facts: [],
      frames: [],
      schema_version: 1,
      summary: {
        ...HISTORY_SUMMARY,
        completed_at: null,
        diagnostic_code: null,
        duration_seconds: null,
        export_available: false,
        frame_count: 0,
        has_final_video: false,
        status: "running",
        updated_at: updatedAt,
      },
      terminal_diagnostic: null,
      warnings: [],
    });
  }

  const originalWorkerInterruption = {
    request_id: "request_original_worker",
    schema_version: 1,
    task_id: HISTORY_TASK_ID,
    timestamp: "2026-07-12T00:00:10.000Z",
    type: "task.interrupted",
  } as const;

  it("projects the actual interrupted worker in a running version without dispatching recovery", async () => {
    const harness = createHarness({ ready: true });
    const stored = runningHistoryDetail();
    harness.dependencies.historyUtility.get = async () => stored;
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: HISTORY_TASK_ID });
    harness.utility.emit(originalWorkerInterruption);

    expect(await handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID }))
      .toMatchObject({ ok: true, value: {
        summary: { status: "interrupted", resumable: true, diagnostic_code: "TASK_INTERRUPTED" },
        terminal_diagnostic: { code: "TASK_INTERRUPTED", retryable: true },
      } });
    expect(stored.summary.status).toBe("running");
    expect(harness.utility.commands).toEqual([]);
  });

  it.each(["unowned", "newer", "terminal"] as const)(
    "does not apply a worker interruption to %s history state", async (kind) => {
      const harness = createHarness({ ready: true });
      const stored = kind === "terminal" ? HISTORY_UTILITY_DETAIL
        : runningHistoryDetail(kind === "newer" ? "2026-07-12T00:00:20.000Z" : undefined);
      harness.dependencies.historyUtility.get = async () => stored;
      registerIpcHandlers(harness.dependencies);
      if (kind !== "unowned") {
        await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: HISTORY_TASK_ID });
      }
      harness.utility.emit(originalWorkerInterruption);

      expect(await handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID }))
        .toMatchObject({ ok: true, value: { summary: stored.summary } });
      expect(harness.utility.commands).toEqual([]);
    },
  );

  it.each([false, true])("retains interruption until the original worker actually resumes (send refused: %s)", async (refused) => {
    const harness = createHarness({ ready: true });
    harness.dependencies.historyUtility.get = async () => runningHistoryDetail();
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: HISTORY_TASK_ID });
    harness.utility.emit(originalWorkerInterruption);
    if (refused) harness.utility.requestFailure = Error("original request rejected");

    await handlerFor(harness, ipcChannels.taskResume)(harness.event, { task_id: HISTORY_TASK_ID });

    expect(await handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID }))
      .toMatchObject({ ok: true, value: { summary: { status: "interrupted" } } });
    expect(harness.utility.commands).toHaveLength(refused ? 0 : 1);
    if (!refused) expect(harness.utility.commands[0]).toMatchObject({ type: "task.resume", task_id: HISTORY_TASK_ID });
  });

  it("retains the original interruption after asynchronous resume admission refusal", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.historyUtility.get = async () => runningHistoryDetail();
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: HISTORY_TASK_ID });
    harness.utility.emit(originalWorkerInterruption);
    await handlerFor(harness, ipcChannels.taskResume)(harness.event, { task_id: HISTORY_TASK_ID });
    harness.utility.emit({ ...originalWorkerInterruption,
      request_id: harness.utility.commands[0]!.request_id,
      timestamp: "2026-07-12T00:00:11.000Z",
      type: "task.failed", error: { code: "TASK_INPUT_INVALID", retryable: false },
    });

    expect(await handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID }))
      .toMatchObject({ ok: true, value: { summary: { status: "interrupted" } } });
    expect(harness.utility.commands).toHaveLength(1);
  });

  it("clears the original interruption only after the authenticated kernel resumes", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.historyUtility.get = async () => runningHistoryDetail();
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: HISTORY_TASK_ID });
    harness.utility.emit(originalWorkerInterruption);
    await handlerFor(harness, ipcChannels.taskResume)(harness.event, { task_id: HISTORY_TASK_ID });
    harness.utility.emit(utilityTaskEvent(HISTORY_TASK_ID, HISTORY_TASK_ID, {
      pipeline_id: "standard", pipeline_version: "1.0.0", schema_version: 1,
      sequence: 4, timestamp: "2026-07-12T00:00:11.000Z", type: "pipeline.resumed",
    }));

    expect(await handlerFor(harness, ipcChannels.historyGet)(harness.event, { task_id: HISTORY_TASK_ID }))
      .toMatchObject({ ok: true, value: { summary: { status: "running" } } });
    expect(harness.utility.commands).toHaveLength(1);
  });

  it("cancels pending history reads and revokes grants with sender lifecycle", async () => {
    const harness = createHarness({ ready: true });
    let pendingSignal: AbortSignal | undefined;
    harness.dependencies.historyUtility.list = (_query, signal) => {
      pendingSignal = signal;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("cancelled")), {
          once: true,
        });
      });
    };
    registerIpcHandlers(harness.dependencies);

    const pending = handlerFor(harness, ipcChannels.historyList)(
      harness.event,
      { query: {
        page: 1,
        page_size: 20,
        schema_version: 1,
        sort: "created_desc",
      } },
    );
    await Promise.resolve();
    harness.senderLifecycle.emitNavigation(harness.sender);
    await pending;
    expect(pendingSignal?.aborted).toBe(true);

    const live = createHarness({ ready: true });
    const registration = registerIpcHandlers(live.dependencies);
    await handlerFor(live, ipcChannels.historyGet)(
      live.event,
      { task_id: HISTORY_TASK_ID },
    );
    live.senderLifecycle.emitDestroyed(live.sender);
    expect(live.effects.historyRevocations).toHaveLength(2);
    expect(live.senderLifecycle.listenerCount(live.sender)).toBe(0);

    const taskScoped = createHarness({ ready: true });
    const taskRegistration = registerIpcHandlers(taskScoped.dependencies);
    await handlerFor(taskScoped, ipcChannels.historyGet)(
      taskScoped.event,
      { task_id: HISTORY_TASK_ID },
    );
    taskRegistration.revokeHistoryTask(HISTORY_TASK_ID);
    expect(taskScoped.effects.historyRevocations).toHaveLength(2);
    expect(taskScoped.effects.historyTaskRevocations).toEqual([HISTORY_TASK_ID]);
    registration.dispose();
  });

  it("exports through a private save grant and short-circuits picker cancellation", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const exported = await handlerFor(harness, ipcChannels.historyExportTask)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(exported).toEqual({ ok: true, value: HISTORY_EXPORT_RESULT });
    expect(harness.effects.historyExports).toHaveLength(1);
    expect(harness.effects.historyExports[0]).toMatchObject({
      grant: {
        destination_path: "/Users/example/history.zip",
        expires_at: "2026-07-12T00:05:00.000Z",
        grant_id: `history_grant_${"b".repeat(32)}`,
        replace: false,
        schema_version: 1,
        task_id: HISTORY_TASK_ID,
      },
    });
    expect(JSON.stringify(exported)).not.toContain("/Users/example");

    const cancelled = createHarness({ ready: true });
    cancelled.dependencies.historyExport.select = async () => {
      cancelled.effects.historyExportSelections += 1;
      return undefined;
    };
    registerIpcHandlers(cancelled.dependencies);
    const response = await handlerFor(cancelled, ipcChannels.historyExportTask)(
      cancelled.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(response).toEqual({
      ok: true,
      value: { schema_version: 1, status: "cancelled" },
    });
    expect(cancelled.effects.historyExports).toEqual([]);
  });

  it("accepts one cloud task key or ID for server-side validation before download", async () => {
    const harness = createHarness({ ready: true });
    const { input, result } = cloudFixture(HISTORY_TASK_ID);
    const calls: unknown[] = [];
    harness.dependencies.historyUtility.recoverDownload = async request => {
      calls.push(request);
      return result;
    };
    registerIpcHandlers(harness.dependencies);
    const recover = handlerFor(harness, ipcChannels.historyRecoverDownload);
    expect(await recover(harness.event, { ...input, cloud_task_id: "other" })).toMatchObject({ ok: false });
    expect(await recover(harness.event, input)).toEqual({ ok: true, value: result });
    const manual = { task_id: HISTORY_TASK_ID, cloud_task_id: "cloud-task-123" };
    expect(await recover(harness.event, manual)).toEqual({ ok: true, value: result });
    expect(await recover(harness.event, { ...manual, cloud_task_id: "https://example.invalid" })).toMatchObject({ ok: false });
    expect(calls).toEqual([input, manual]);
  });

  it("saves the final video through a private grant and returns no path", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const saved = await handlerFor(harness, ipcChannels.historySaveVideo)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(saved).toEqual({ ok: true, value: HISTORY_VIDEO_SAVE_RESULT });
    expect(harness.effects.historyVideoSaves).toHaveLength(1);
    expect(harness.effects.historyVideoSaves[0]).toMatchObject({
      grant: {
        destination_path: "/Users/example/history-video.mp4",
        expires_at: "2026-07-12T00:05:00.000Z",
        grant_id: `history_grant_${"c".repeat(32)}`,
        replace: false,
        schema_version: 1,
        task_id: HISTORY_TASK_ID,
      },
    });
    expect(JSON.stringify(saved)).not.toContain("/Users/example");

    const cancelled = createHarness({ ready: true });
    cancelled.dependencies.historyVideoSave.select = async () => {
      cancelled.effects.historyVideoSaveSelections += 1;
      return undefined;
    };
    registerIpcHandlers(cancelled.dependencies);
    const response = await handlerFor(cancelled, ipcChannels.historySaveVideo)(
      cancelled.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(response).toEqual({
      ok: true,
      value: { schema_version: 1, status: "cancelled" },
    });
    expect(cancelled.effects.historyVideoSaves).toEqual([]);

    const leaked = createHarness({ ready: true });
    leaked.dependencies.historyUtility.saveVideo = async () => ({
      ...HISTORY_VIDEO_SAVE_RESULT,
      destination_path: "/Users/example/leaked.mp4",
    }) as never;
    registerIpcHandlers(leaked.dependencies);
    const rejected = await handlerFor(leaked, ipcChannels.historySaveVideo)(
      leaked.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(rejected).toMatchObject({ ok: false });
    expect(JSON.stringify(rejected)).not.toContain("/Users/example");
  });

  it("selects a MOV destination from the stored final artifact before authorizing the save", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.historyUtility.get = async () => ({
      ...HISTORY_UTILITY_DETAIL, final_media: { ...HISTORY_FINAL_DESCRIPTOR, media_type: "video/quicktime", path: "video/final.mov" },
    });
    const select = vi.fn(async () => ({ destinationPath: "/Users/example/film.mov", replace: false }));
    harness.dependencies.historyVideoSave.select = select;
    harness.dependencies.historyUtility.saveVideo = async () => ({ schema_version: 1, display_name: "film.mov", status: "saved" });
    registerIpcHandlers(harness.dependencies);
    const result = await handlerFor(harness, ipcChannels.historySaveVideo)(harness.event, { task_id: HISTORY_TASK_ID });
    expect(result).toMatchObject({ ok: true, value: { display_name: "film.mov" } });
    expect(select).toHaveBeenCalledWith(HISTORY_TASK_ID, expect.any(AbortSignal), "mov");
  });

  it("aborts an in-flight final video save when its sender is lost", async () => {
    const harness = createHarness({ ready: true });
    let saveSignal: AbortSignal | undefined;
    harness.dependencies.historyUtility.saveVideo = (_grant, signal) => {
      saveSignal = signal;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("sender lost")), {
          once: true,
        });
      });
    };
    registerIpcHandlers(harness.dependencies);

    const saving = handlerFor(harness, ipcChannels.historySaveVideo)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );
    await Promise.resolve();
    await Promise.resolve();
    harness.senderLifecycle.emitDestroyed(harness.sender);

    await expect(saving).resolves.toMatchObject({ ok: false });
    expect(saveSignal?.aborted).toBe(true);
  });

  it("requires native deletion approval and revokes every task media grant on success", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const deleted = await handlerFor(harness, ipcChannels.historyDeleteTask)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(deleted).toEqual({ ok: true, value: HISTORY_DELETE_RESULT });
    expect(harness.effects.historyDeleteConfirmations).toEqual([HISTORY_SUMMARY]);
    expect(harness.effects.historyDeletes).toHaveLength(1);
    expect(harness.effects.historyTaskRevocations).toEqual([HISTORY_TASK_ID]);
    expect(JSON.stringify(harness.effects.historyDeleteConfirmations)).not.toMatch(
      /path|credential|signed_url|\/Users/iu,
    );

    const cancelled = createHarness({ ready: true });
    cancelled.dependencies.historyDelete.confirm = async (summary) => {
      cancelled.effects.historyDeleteConfirmations.push(summary);
      return false;
    };
    registerIpcHandlers(cancelled.dependencies);
    const response = await handlerFor(cancelled, ipcChannels.historyDeleteTask)(
      cancelled.event,
      { task_id: HISTORY_TASK_ID },
    );
    expect(response).toEqual({
      ok: true,
      value: { schema_version: 1, status: "cancelled", task_id: HISTORY_TASK_ID },
    });
    expect(cancelled.effects.historyDeletes).toEqual([]);
    expect(cancelled.effects.historyTaskRevocations).toEqual([]);
  });

  it("aborts concurrent task exports only after deletion commits", async () => {
    const harness = createHarness({ ready: true });
    let exportSignal: AbortSignal | undefined;
    harness.dependencies.historyUtility.exportTask = (_grant, signal) => {
      exportSignal = signal;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("revoked")), {
          once: true,
        });
      });
    };
    registerIpcHandlers(harness.dependencies);

    const exporting = handlerFor(harness, ipcChannels.historyExportTask)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );
    await Promise.resolve();
    const deleted = await handlerFor(harness, ipcChannels.historyDeleteTask)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );

    expect(deleted).toEqual({ ok: true, value: HISTORY_DELETE_RESULT });
    expect(exportSignal?.aborted).toBe(true);
    await expect(exporting).resolves.toMatchObject({ ok: false });
    expect(harness.effects.historyTaskRevocations).toEqual([HISTORY_TASK_ID]);
  });

  it("does not revoke task grants when the approved Utility deletion fails", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.historyUtility.deleteTask = async () => {
      throw new Error("status changed to running");
    };
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(harness, ipcChannels.historyDeleteTask)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );

    expect(response).toMatchObject({ ok: false });
    expect(harness.effects.historyTaskRevocations).toEqual([]);
    expect(JSON.stringify(response)).not.toContain("status changed");
  });

  it("revokes partial history authorization and returns no URL on failure", async () => {
    const harness = createHarness({ ready: true });
    let calls = 0;
    harness.dependencies.historyMediaAccess.authorize = async (descriptor) => {
      calls += 1;
      if (calls === 2) throw new Error("authorization failed");
      return {
        access: Object.freeze({ descriptor }),
        reference: historyReference(descriptor),
      };
    };
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(harness, ipcChannels.historyGet)(
      harness.event,
      { task_id: HISTORY_TASK_ID },
    );

    expect(response).toMatchObject({ ok: false });
    expect(harness.effects.historyRevocations).toHaveLength(1);
    expect(JSON.stringify(response)).not.toContain("onepix-media://");
  });

  it("lists only safe provider profiles and template defaults", async () => {
    const harness = createHarness({ ready: true });
    const current = harness.dependencies.providerSettings.current();
    harness.dependencies.providerSettings.current = () => ({
      ...current,
      agent_defaults: {
        managed_tools: { max_calls: 2, tools: ["web_search"] },
        planning: {
          model_id: "gpt-4.1-mini",
          profile_id: current.profiles[0]!.profile_id,
          provider_id: current.profiles[0]!.provider_id,
        },
      },
    });
    registerIpcHandlers(harness.dependencies);

    const listed = await handlerFor(harness, ipcChannels.providerList)(
      harness.event,
      {},
    );
    const catalog = await handlerFor(harness, ipcChannels.providerCatalog)(
      harness.event,
      {},
    );
    const capabilityCatalog = await handlerFor(
      harness,
      ipcChannels.providerCapabilityCatalog,
    )(harness.event, {});
    const templates = await handlerFor(harness, ipcChannels.providerTemplateList)(
      harness.event,
      {},
    );

    expect(listed).toEqual({
      ok: true,
      value: {
        global_model_settings: {
          agent_defaults: {
            managed_tools: { max_calls: 2, tools: ["web_search"] },
            planning: {
              model_id: "gpt-4.1-mini",
              profile_id: current.profiles[0]!.profile_id,
              provider_id: current.profiles[0]!.provider_id,
            },
          },
          defaults: current.defaults,
        },
        profiles: [PROVIDER_RENDERER_PROFILE],
      },
    });
    expect(catalog).toEqual({
      ok: true,
      value: { providers: [PROVIDER_DESCRIPTOR] },
    });
    expect(capabilityCatalog).toEqual({
      ok: true,
      value: {
        defaults: {
          text: {
            model_id: "gpt-4.1-mini",
            profile_id: PROVIDER_PROFILE_ID,
            provider_id: "openai-compatible",
          },
        },
        entries: [{
          alias: "OpenAI-compatible Text",
          capability: "text",
          enabled: true,
          model_display_name: "gpt-4.1-mini",
          model_id: "gpt-4.1-mini",
          planning_capability: "unknown",
          profile_id: PROVIDER_PROFILE_ID,
          provider_display_name: "OpenAI-compatible Text",
          provider_id: "openai-compatible",
          supports_structured_json: false,
          verified: true,
        }],
      },
    });
    expect(templates).toEqual({
      ok: true,
      value: { templates: [PROVIDER_TEMPLATE] },
    });
    expect(JSON.stringify({ capabilityCatalog, catalog, listed, templates })).not.toMatch(
      /credential_ref|provider-secret|snapshot_id|MessagePort|\/private/,
    );
    expect(harness.effects.providerCapabilities).toBe(1);
  });

  it("lists the active Utility workflow catalog on its fixed safe channel", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const catalog = await handlerFor(
      harness,
      ipcChannels.providerWorkflowCatalog,
    )(harness.event, {});

    expect(catalog).toEqual({
      ok: true,
      value: { workflows: WORKFLOW_CATALOG },
    });
    expect(harness.effects.providerWorkflowCatalog).toBe(1);
    expect(JSON.stringify(catalog)).not.toMatch(
      /graph|mapping|remote_workflow|endpoint|filename|output_url|credential|task_state|proxy/,
    );
  });

  it("lists the active Utility I2V catalog on its fixed safe channel", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const catalog = await handlerFor(
      harness,
      ipcChannels.providerI2vCatalog,
    )(harness.event, {});

    expect(catalog).toEqual({
      ok: true,
      value: { capabilities: I2V_CATALOG },
    });
    expect(harness.effects.providerI2vCatalog).toBe(1);
    expect(JSON.stringify(catalog)).not.toMatch(
      /"(?:binding|digest|endpoint|graph|mapping|profile|remote|credential|proxy)"\s*:/,
    );
  });

  it("lists the active Utility Action Transfer catalog on its fixed safe channel", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    const catalog = await handlerFor(
      harness,
      ipcChannels.providerActionTransferCatalog,
    )(harness.event, {});

    expect(catalog).toEqual({
      ok: true,
      value: { capabilities: ACTION_TRANSFER_CATALOG },
    });
    expect(harness.effects.providerActionTransferCatalog).toBe(1);
    expect(JSON.stringify(catalog)).not.toMatch(
      /"(?:binding|digest|duration_policy|endpoint|graph|mapping|profile|remote|credential|proxy)"\s*:/,
    );
  });

  it("composes a real Registry catalog through Utility, Main, preload, and exact task start", async () => {
    const userDataRoot = await mkdtemp(join(tmpdir(), "onepix-workflow-boundary-"));
    const catalog = await loadUtilityWorkflowCatalog({
      onePixRoot: userDataRoot,
      resourcesRoot: join(process.cwd(), "resources"),
    });
    const unused = async (): Promise<never> => {
      throw new Error("Workflow execution is outside this boundary test");
    };
    const transport: ComfyUiTransportPort = {
      deletePending: unused,
      history: unused,
      interrupt: unused,
      queue: unused,
      submit: unused,
      upload: unused,
      viewUrl() {
        throw new Error("Workflow execution is outside this boundary test");
      },
      waitForCompletion: unused,
    };
    const clock: ProviderSemaphoreClock = {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      now: () => 0,
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    };
    const credentialResolver: CredentialResolverPort = {
      async resolve(): Promise<CredentialLease> {
        throw new Error("Registry activation must remain offline");
      },
    };
    const host = new UtilityProviderHost({
      clock,
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog,
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime: () => ({
          materializer: { materialize: unused },
          transport,
        }),
        resources: { resolve: unused },
        runningHubMaterializer: { materialize: unused },
      },
    });
    const activeSnapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [COMFYUI_PROFILE],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    await host.applyStartupSnapshot(activeSnapshot);
    const oldLease = host.retainCurrent();

    let receiveUtilityCommand:
      | Parameters<UtilityPort["onMessage"]>[0]
      | undefined;
    const utilityEventListeners = new Set<(event: UtilityEvent) => void>();
    const utilityPort: UtilityPort = {
      onMessage(listener) {
        receiveUtilityCommand = listener;
        return () => {
          receiveUtilityCommand = undefined;
        };
      },
      postMessage(event) {
        for (const listener of [...utilityEventListeners]) listener(event);
      },
    };
    const runtime = createUtilityRuntime(utilityPort, {
      now: () => new Date("2026-08-02T00:00:00.000Z"),
    }, { providerHost: host });
    const supervisor: ProviderUtilityClientSupervisor = {
      onGenerationDisposed: () => () => undefined,
      onGenerationReady: () => () => undefined,
      request(command) {
        receiveUtilityCommand?.(command, []);
      },
      restart() {
        throw new Error("Restart is outside this boundary test");
      },
      subscribe(listener) {
        utilityEventListeners.add(listener);
        return () => utilityEventListeners.delete(listener);
      },
    };
    let requestSequence = 0;
    const providerClient = new ProviderUtilityClient({
      clock: { now: () => new Date("2026-08-02T00:00:00.000Z") },
      currentSnapshot: () => activeSnapshot,
      nextRequestId: () =>
        `provider_request_${(requestSequence++).toString(36).padStart(26, "0")}`,
      requestTimeoutMs: 5_000,
      supervisor,
      timer: {
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
      },
    });
    const harness = createHarness({ ready: true });
    harness.dependencies.providerUtility = providerClient;
    registerIpcHandlers(harness.dependencies);
    const rendererPort: IpcRendererPort = {
      invoke: (channel, request) =>
        handlerFor(harness, channel)(harness.event, request),
      subscribe: () => () => undefined,
    };
    const api = createOnePixApi(rendererPort);

    try {
      const activeCatalog = await api.providers.workflowCatalog();
      const selected = Object.fromEntries(["image", "video", "speech"].map((capability) => {
        const entry = activeCatalog.find(({ descriptor }) =>
          descriptor.capabilities.includes(capability as "image" | "video" | "speech")
        );
        if (entry === undefined) throw new Error(`Missing ${capability} workflow`);
        return [capability, entry.descriptor];
      })) as Record<"image" | "video" | "speech", (typeof activeCatalog)[number]["descriptor"]>;
      for (const capability of ["image", "video", "speech"] as const) {
        const descriptor = selected[capability];
        expect(() => oldLease.resolveWorkflow({
          model_id: descriptor.model_id,
          profile_id: COMFYUI_PROFILE.profile_id,
          provider_id: descriptor.provider_id,
          workflow_id: descriptor.workflow_id,
        }, descriptor.workflow_id)).not.toThrow();
      }

      const prepared = await api.task.prepare();
      const request = {
        ...STANDARD_PIPELINE_REQUEST,
        input: {
          ...STANDARD_PIPELINE_REQUEST.input,
          speech: {
            ...STANDARD_PIPELINE_REQUEST.input.speech,
            mode: "workflow" as const,
            selection: workflowTuple(selected.speech),
          },
          visual: {
            ...STANDARD_PIPELINE_REQUEST.input.visual,
            ...workflowTuple(selected.image),
          },
        },
      };
      await api.task.start(prepared.task_id, request, DEFAULT_WORKSPACE);
      const started = harness.utility.commands.find(({ type }) => type === "task.start");
      expect(started).toMatchObject({ input: request, type: "task.start" });

      await host.applyStartupSnapshot(createProviderConfigSnapshot({
        defaults: {},
        profiles: [],
        revision: 2,
        agent_defaults: {},
        schema_version: 6,
      }));
      await expect(api.providers.workflowCatalog()).resolves.toEqual([]);
      expect(harness.utility.commands.filter(({ type }) => type === "task.start"))
        .toHaveLength(1);
      expect(started).toMatchObject({
        input: {
          input: {
            speech: { selection: workflowTuple(selected.speech) },
            visual: workflowTuple(selected.image),
          },
        },
      });
      for (const capability of ["image", "video", "speech"] as const) {
        const descriptor = selected[capability];
        expect(() => oldLease.resolveWorkflow({
          model_id: descriptor.model_id,
          profile_id: COMFYUI_PROFILE.profile_id,
          provider_id: descriptor.provider_id,
          workflow_id: descriptor.workflow_id,
        }, descriptor.workflow_id)).not.toThrow();
      }
    } finally {
      oldLease.release();
      providerClient.dispose();
      runtime.dispose();
      await rm(userDataRoot, { force: true, recursive: true });
    }
  });

  it("routes only strict narrow provider mutations and rejects Renderer authority", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(harness, ipcChannels.providerUpdate)(
      harness.event,
      { enabled: false, profile_id: PROVIDER_PROFILE_ID },
    );

    expect(harness.effects.providerMutations).toEqual([{
      command: { enabled: false, profile_id: PROVIDER_PROFILE_ID },
      type: "update",
    }]);
    expect(response).toEqual({
      ok: true,
      value: {
        alias: "OpenAI-compatible Text",
        enabled: false,
        profile_id: PROVIDER_PROFILE_ID,
      },
    });
    await expect(handlerFor(harness, ipcChannels.providerUpdate)(
      harness.event,
      {
        adapter: { id: "attacker", version: "9.9.9" },
        enabled: true,
        profile_id: PROVIDER_PROFILE_ID,
      },
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.effects.providerMutations).toHaveLength(1);
  });

  it("routes profile, model, and bounded Harness authority for the Agent planning default", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);

    const request = {
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      model_id: "gpt-4.1-mini",
      profile_id: PROVIDER_PROFILE_ID,
    } as const;
    await expect(handlerFor(harness, ipcChannels.providerAgentDefaultSet)(
      harness.event,
      request,
    )).resolves.toEqual({
      ok: true,
      value: { ...request, provider_id: "openai-compatible" },
    });
    expect(harness.effects.providerMutations).toEqual([{
      command: request,
      type: "agent-defaults",
    }]);
    await expect(handlerFor(harness, ipcChannels.providerAgentDefaultSet)(
      harness.event,
      { ...request, capability: "text", provider_id: "attacker" },
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.effects.providerMutations).toHaveLength(1);
  });

  it("routes one strict global model settings mutation", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const request = {
      agent_defaults: {},
      defaults: {},
    } as const;

    await expect(handlerFor(harness, ipcChannels.providerGlobalModelSettingsSet)(
      harness.event,
      request,
    )).resolves.toEqual({ ok: true, value: request });
    expect(harness.effects.providerMutations).toEqual([{
      command: request,
      type: "global-model-settings",
    }]);
  });

  it("preserves only normalized provider mutation codes across IPC", async () => {
    const harness = createHarness();
    harness.dependencies.providerConfiguration.create = async () => {
      throw Object.assign(
        new Error("/private/provider.json Authorization: Bearer secret"),
        { code: "PROVIDER_ALIAS_CONFLICT" },
      );
    };
    harness.dependencies.providerConfiguration.remove = async () => {
      throw Object.assign(new Error("retained task task_private"), {
        code: "PROVIDER_PROFILE_REFERENCED",
      });
    };
    registerIpcHandlers(harness.dependencies);

    const createResponse = await handlerFor(harness, ipcChannels.providerCreate)(
      harness.event,
      { alias: "Production", template_id: "openai-compatible" },
    );
    const removeResponse = await handlerFor(harness, ipcChannels.providerRemove)(
      harness.event,
      { profile_id: PROVIDER_PROFILE_ID },
    );

    expect(createResponse).toEqual({
      error: { code: "PROVIDER_ALIAS_CONFLICT", message: "Provider mutation rejected" },
      ok: false,
    });
    expect(removeResponse).toEqual({
      error: { code: "PROVIDER_PROFILE_REFERENCED", message: "Provider mutation rejected" },
      ok: false,
    });
    expect(JSON.stringify([createResponse, removeResponse])).not.toMatch(
      /private|Authorization|secret|task_private/u,
    );
  });

  it("drains an in-flight provider write after closing IPC admission and before owner teardown", async () => {
    const harness = createHarness();
    const writeStarted = Promise.withResolvers<void>();
    const writeGate = Promise.withResolvers<void>();
    harness.dependencies.providerConfiguration.remove = async (command) => {
      writeStarted.resolve();
      await writeGate.promise;
      return command;
    };
    const registration = registerIpcHandlers(harness.dependencies);
    const removing = handlerFor(harness, ipcChannels.providerRemove)(
      harness.event,
      { profile_id: PROVIDER_PROFILE_ID },
    );
    await writeStarted.promise;

    registration.dispose();
    let drained = false;
    const draining = registration.drainProviderWrites().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    writeGate.resolve();
    await expect(removing).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    await draining;
    expect(drained).toBe(true);
  });

  it("still drains the provider lane when synchronous IPC disposal cleanup throws", async () => {
    const harness = createHarness();
    const writeStarted = Promise.withResolvers<void>();
    const writeGate = Promise.withResolvers<void>();
    harness.dependencies.providerConfiguration.remove = async (command) => {
      writeStarted.resolve();
      await writeGate.promise;
      return command;
    };
    const registration = registerIpcHandlers(harness.dependencies);
    const removing = handlerFor(harness, ipcChannels.providerRemove)(
      harness.event,
      { profile_id: PROVIDER_PROFILE_ID },
    );
    await writeStarted.promise;
    const dispose = registration.dispose.bind(registration);
    Object.defineProperty(registration, "dispose", {
      value: () => {
        dispose();
        throw new Error("IPC cleanup failed after admission closed");
      },
    });

    let closeSettled = false;
    const closing = registration.closeAndDrainProviderWrites().finally(() => {
      closeSettled = true;
    });
    await Promise.resolve();
    expect(closeSettled).toBe(false);

    writeGate.resolve();
    await expect(removing).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    await expect(closing).rejects.toThrow(
      "IPC cleanup failed after admission closed",
    );
    expect(closeSettled).toBe(true);
  });

  it("saves a built-in through Renderer, preload, IPC, and the real settings service", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-renderer-provider-save-"));
    try {
      let preparedSequence = 0;
      const settings = await PersistentProviderSettingsService.create({
        createSnapshot: createProviderConfigSnapshot,
        credentials: { async configured() { return false; } },
        file: createAtomicFileAdapter(root, "providers.json"),
        nextPreparedSettingsId: () =>
          `prepared_provider_settings_renderer_save_${++preparedSequence}`,
        nextProfileId: () => PROVIDER_PROFILE_ID,
      });
      const created = await settings.prepareCreate({
        template_id: "openai-compatible",
      });
      await settings.commitPrepared(created.prepared_settings_id);
      const originalDefaults = settings.current().defaults;
      const originalLimits = settings.current().profiles[0]!.limits;
      let activeSnapshotId = settings.current().snapshot_id;
      let utilityCandidate: ProviderConfigSnapshot | undefined;
      const utility = {
        activeSnapshotId: () => activeSnapshotId,
        async activatePrepared() {
          activeSnapshotId = utilityCandidate!.snapshot_id;
          return { snapshot_id: activeSnapshotId };
        },
        async discardPrepared() {},
        async prepareSnapshot(snapshot: ProviderConfigSnapshot) {
          utilityCandidate = snapshot;
          return {
            prepared_id: "provider_prepared_01j00000000000000000000000",
            snapshot_id: snapshot.snapshot_id,
          };
        },
        async prepareWorkflowRefresh() {
          throw new Error("Workflow refresh is outside this regression");
        },
        async restartAndApply(snapshot: ProviderConfigSnapshot) {
          activeSnapshotId = snapshot.snapshot_id;
          return { snapshot_id: activeSnapshotId };
        },
      };
      const coordinator = new ProviderConfigurationCoordinator({
        initialSnapshotId: activeSnapshotId,
        settings,
        utility,
      });
      const harness = createHarness({ profile: created.profile, ready: true });
      harness.dependencies.providerConfiguration = coordinator;
      harness.dependencies.providerSettings = settings;
      registerIpcHandlers(harness.dependencies);
      const api = createOnePixApi({
        invoke: (channel, request) =>
          handlerFor(harness, channel)(harness.event, request),
        subscribe: () => () => undefined,
      });
      const profile = (await api.providers.list())[0]!;

      await expect(api.providers.update({
        alias: profile.alias,
        endpoint: { origin: profile.endpoint.origin },
        model_ids: profile.models.map(({ model_id }) => model_id),
        profile_id: profile.profile_id,
      })).resolves.toMatchObject({ profile_id: PROVIDER_PROFILE_ID });
      expect(settings.current().profiles[0]!.limits).toEqual(originalLimits);
      expect(settings.current().defaults).toEqual(originalDefaults);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("creates, lists, and reloads an exact-loopback profile through real IPC", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-renderer-local-provider-"));
    try {
      const file = createAtomicFileAdapter(root, "providers.json");
      let preparedSequence = 0;
      const options = {
        createSnapshot: createProviderConfigSnapshot,
        credentials: { async configured() { return false; } },
        file,
        nextPreparedSettingsId: () =>
          `prepared_provider_settings_local_${++preparedSequence}`,
        nextProfileId: () => PROVIDER_PROFILE_ID,
        templateById: (templateId: string) => templateId === "local-text"
          ? LOCAL_HTTP_PROVIDER_TEMPLATE
          : providerTemplateById(templateId),
      };
      const openApi = (settings: PersistentProviderSettingsService) => {
        let activeSnapshotId = settings.current().snapshot_id;
        let utilityCandidate: ProviderConfigSnapshot | undefined;
        const utility = {
          activeSnapshotId: () => activeSnapshotId,
          async activatePrepared() {
            activeSnapshotId = utilityCandidate!.snapshot_id;
            return { snapshot_id: activeSnapshotId };
          },
          async discardPrepared() {},
          async prepareSnapshot(snapshot: ProviderConfigSnapshot) {
            utilityCandidate = snapshot;
            return {
              prepared_id: "provider_prepared_01j00000000000000000000000",
              snapshot_id: snapshot.snapshot_id,
            };
          },
          async prepareWorkflowRefresh() {
            throw new Error("Workflow refresh is outside this regression");
          },
          async restartAndApply(snapshot: ProviderConfigSnapshot) {
            activeSnapshotId = snapshot.snapshot_id;
            return { snapshot_id: activeSnapshotId };
          },
        };
        const harness = createHarness({ ready: true });
        harness.dependencies.providerConfiguration =
          new ProviderConfigurationCoordinator({
            initialSnapshotId: activeSnapshotId,
            settings,
            utility,
          });
        harness.dependencies.providerSettings = settings;
        harness.dependencies.providerTemplateCatalog = {
          list: () => [LOCAL_HTTP_PROVIDER_TEMPLATE],
        };
        const registration = registerIpcHandlers(harness.dependencies);
        return {
          api: createOnePixApi({
            invoke: (channel, request) =>
              handlerFor(harness, channel)(harness.event, request),
            subscribe: () => () => undefined,
          }),
          registration,
        };
      };

      const settings = await PersistentProviderSettingsService.create(options);
      const first = openApi(settings);
      await expect(first.api.providers.create({
        alias: "Local Text",
        config: { region: "east" },
        endpoint: { origin: "http://127.0.0.1:11434" },
        limits: { concurrency: 1 },
        model_ids: ["local-text-model"],
        template_id: "local-text",
      })).resolves.toEqual({
        alias: "Local Text",
        enabled: false,
        profile_id: PROVIDER_PROFILE_ID,
      });
      const listed = await first.api.providers.list();
      expect(listed).toMatchObject([{
        alias: "Local Text",
        credential_configured: false,
        editable_config: { region: "east", seed: 7 },
        editable_limits: { concurrency: 1 },
        endpoint: {
          kind: "local-http",
          origin: "http://127.0.0.1:11434",
          proxy: null,
        },
        profile_id: PROVIDER_PROFILE_ID,
      }]);
      expect(listed[0]).not.toHaveProperty("config");
      expect(listed[0]).not.toHaveProperty("credential_ref");
      await expect(first.api.providers.update({
        config: { region: "west", seed: 9 },
        limits: { concurrency: 2 },
        profile_id: PROVIDER_PROFILE_ID,
      })).resolves.toMatchObject({ profile_id: PROVIDER_PROFILE_ID });
      await expect(first.api.providers.list()).resolves.toMatchObject([{
        editable_config: { region: "west", seed: 9 },
        editable_limits: { concurrency: 2 },
        profile_id: PROVIDER_PROFILE_ID,
      }]);
      first.registration.dispose();
      await first.registration.drainProviderWrites();

      const reopened = await PersistentProviderSettingsService.create({
        ...options,
        nextProfileId: () => {
          throw new Error("Reload must preserve the stored profile ID");
        },
      });
      const second = openApi(reopened);
      await expect(second.api.providers.list()).resolves.toMatchObject([{
        alias: "Local Text",
        editable_config: { region: "west", seed: 9 },
        editable_limits: { concurrency: 2 },
        profile_id: PROVIDER_PROFILE_ID,
      }]);
      second.registration.dispose();
      await second.registration.drainProviderWrites();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("stores a credential once, applies its immutable reference, and never echoes it", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(
      harness,
      ipcChannels.providerCredentialSet,
    )(harness.event, {
      credential: { kind: "bearer", secret: "provider-secret" },
      profile_id: PROVIDER_PROFILE_ID,
    });

    expect(harness.effects.providerCredentialSet).toEqual([[
      PROVIDER_PROFILE_ID,
      "openai-compatible",
      "provider-secret",
    ]]);
    expect(harness.effects.providerAttachCredential).toEqual([[
      PROVIDER_PROFILE_ID,
      "credential_01j00000000000000000000001",
    ]]);
    expect(response).toEqual({
      ok: true,
      value: { credential_configured: true },
    });
    expect(JSON.stringify(response)).not.toMatch(
      /provider-secret|credential_[a-z0-9]{26}/,
    );
  });

  it("saves Ark signing keys only to the model catalog slot and never echoes either key", async () => {
    const profile = createProfileFromTemplate({ alias: "Plan", profile_id: PROVIDER_PROFILE_ID, template_id: "volcengine-agent-plan" });
    const harness = createHarness({ profile });registerIpcHandlers(harness.dependencies);
    const credential = { kind: "volcengine-access-secret", access_key: "catalog-ak", secret_key: "catalog-sk" };
    const response = await handlerFor(harness, ipcChannels.providerCredentialSet)(harness.event, { profile_id: PROVIDER_PROFILE_ID, purpose: "model-catalog", credential });
    expect(response).toEqual({ ok: true, value: { credential_configured: true } });
    expect(harness.effects.providerCredentialSet).toEqual([[PROVIDER_PROFILE_ID, "volcengine-agent-plan", credential]]);
    expect(harness.effects.providerAttachCredential).toEqual([[PROVIDER_PROFILE_ID, "credential_01j00000000000000000000001", "model-catalog"]]);
    expect(JSON.stringify(response)).not.toMatch(/catalog-ak|catalog-sk|credential_01/u);
    for (const request of [{ profile_id: PROVIDER_PROFILE_ID, credential }, { profile_id: PROVIDER_PROFILE_ID, purpose: "model-catalog", credential: { kind: "bearer", secret: "invocation" } }]) expect(ipcContract[ipcChannels.providerCredentialSet].request.safeParse(request).success).toBe(false);
    const other = createHarness();registerIpcHandlers(other.dependencies);
    const invalid = ipcContract[ipcChannels.providerCredentialSet].response.parse(await handlerFor(other, ipcChannels.providerCredentialSet)(other.event, { profile_id: PROVIDER_PROFILE_ID, purpose: "model-catalog", credential }));
    expect(invalid.ok).toBe(false);expect(other.effects.providerCredentialSet).toEqual([]);
  });

  it("accepts an API-key credential only for an exact API-key profile", async () => {
    const harness = createHarness({
      profile: { ...PROVIDER_PROFILE, credential_kind: "api-key" },
    });
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(
      harness,
      ipcChannels.providerCredentialSet,
    )(harness.event, {
      credential: { kind: "api-key", secret: "provider-api-key" },
      profile_id: PROVIDER_PROFILE_ID,
    });

    expect(response).toEqual({
      ok: true,
      value: { credential_configured: true },
    });
    expect(harness.effects.providerCredentialSet).toEqual([[
      PROVIDER_PROFILE_ID,
      "openai-compatible",
      { kind: "api-key", secret: "provider-api-key" },
    ]]);
    expect(JSON.stringify(response)).not.toContain("provider-api-key");
  });

  it("requires explicit authorization and a protected sender for exact model capability probes", async () => {
    const harness = createHarness({ ready: true });
    const calls: unknown[] = [];
    const result = {
      model_id: "selected-model", profile_id: PROVIDER_PROFILE_ID, schema_version: 1 as const,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
      observation: {
        execution_fingerprint: "a".repeat(64), feature: "json_object" as const, observed_at: "2026-10-22T00:00:00.000Z",
        reason: "verified-json-object" as const, schema_version: 1 as const, source: "probe" as const, state: "supported" as const,
      },
    };
    harness.dependencies.providerConfiguration.probeModelCapabilities = async (profileId, modelId, signal, reuseVerified, _config, includeVision) => {
      calls.push({ profileId, modelId, signal, reuseVerified, includeVision }); return result;
    };
    registerIpcHandlers(harness.dependencies);
    const probe = handlerFor(harness, ipcChannels.providerModelCapabilityProbe);
    const request = { probe_authorization: { allow_unknown_cost: true, max_calls: 1 }, model_id: "selected-model", profile_id: PROVIDER_PROFILE_ID, schema_version: 1 };
    for (const invalid of [
      { ...request, probe_authorization: undefined },
      { ...request, probe_authorization: { allow_unknown_cost: false, max_calls: 1 } },
      { ...request, probe_authorization: { allow_unknown_cost: true, max_calls: 3 } },
      { ...request, observation: result.observation },
      { ...request, endpoint: { origin: "https://untrusted.example" } },
    ]) await expect(probe(harness.event, invalid)).resolves.toMatchObject({ ok: false });
    await expect(probe({ sender: harness.sender }, request)).resolves.toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    await expect(probe(harness.event, request)).resolves.toEqual({ ok: true, value: result });
    expect(calls).toStrictEqual([{ profileId: PROVIDER_PROFILE_ID, modelId: "selected-model", signal: expect.any(AbortSignal), reuseVerified: false, includeVision: undefined }]);
    await expect(probe(harness.event, { ...request, probe_authorization: { allow_unknown_cost: true, max_calls: 2 } })).resolves.toEqual({ ok: true, value: result });
    expect(calls.at(-1)).toMatchObject({ includeVision: true });
    await expect(probe(harness.event, { ...request, reuse_verified: true })).resolves.toEqual({ ok: true, value: result });
    expect(calls.at(-1)).toMatchObject({ reuseVerified: true });
  });

  it("aborts an authorized capability probe when its sender navigates and suppresses late proof", async () => {
    const harness = createHarness({ ready: true });
    const started = Promise.withResolvers<AbortSignal>();
    let calls = 0;
    harness.dependencies.providerConfiguration.probeModelCapabilities = async (_profileId, _modelId, signal) => {
      calls += 1;
      started.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("raw provider secret")), { once: true }));
    };
    registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.providerModelCapabilityProbe)(harness.event, {
      probe_authorization: { allow_unknown_cost: true, max_calls: 1 }, model_id: "selected-model", profile_id: PROVIDER_PROFILE_ID, schema_version: 1,
    });
    const signal = await started.promise;
    const queued = handlerFor(harness, ipcChannels.providerModelCapabilityProbe)(harness.event, {
      probe_authorization: { allow_unknown_cost: true, max_calls: 1 }, model_id: "selected-model", profile_id: PROVIDER_PROFILE_ID, schema_version: 1,
    });
    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(signal.aborted).toBe(true);
    const response = await pending;
    expect(await queued).toMatchObject({ ok: false });
    expect(calls).toBe(1);
    expect(response).toMatchObject({ ok: false });
    expect(JSON.stringify(response)).not.toMatch(/raw|provider secret/);
  });

  it("requires exact readiness and cancels a correlated provider test on navigation", async () => {
    const unavailable = createHarness();
    registerIpcHandlers(unavailable.dependencies);
    await expect(handlerFor(unavailable, ipcChannels.providerTest)(
      unavailable.event,
      { profile_id: PROVIDER_PROFILE_ID },
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_UTILITY_NOT_READY" },
      ok: false,
    });

    const harness = createHarness({ ready: true });
    harness.dependencies.providerUtility.testConnection = async (
      profileId,
      signal,
    ) => {
      harness.effects.providerTest.push({ profileId, signal });
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          reject(new Error("raw Utility /private/provider-secret"));
        }, { once: true });
      });
    };
    registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.providerTest)(
      harness.event,
      { profile_id: PROVIDER_PROFILE_ID },
    );
    await Promise.resolve();
    harness.senderLifecycle.emitNavigation(harness.sender);

    await expect(pending).resolves.toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INTERNAL", message: "Request failed" },
      ok: false,
    });
    expect(harness.effects.providerTest[0]?.signal.aborted).toBe(true);
    expect(JSON.stringify(await pending)).not.toMatch(/private|provider-secret|Utility/);
  });

  it("forwards enabled credential-free ComfyUI tests but rejects credential-free HTTPS", async () => {
    const comfyUi = createHarness({ profile: COMFYUI_PROFILE, ready: true });
    registerIpcHandlers(comfyUi.dependencies);

    await expect(handlerFor(comfyUi, ipcChannels.providerTest)(
      comfyUi.event,
      { profile_id: COMFYUI_PROFILE.profile_id },
    )).resolves.toEqual({
      ok: true,
      value: {
        mode: "local-validation",
        model_id: "gpt-4.1-mini",
        provider_id: "openai-compatible",
      },
    });
    expect(comfyUi.effects.providerTest).toHaveLength(1);
    expect(comfyUi.effects.providerTest[0]?.profileId).toBe(COMFYUI_PROFILE.profile_id);

    const { credential_ref: _httpsCredential, ...credentialFreeHttps } =
      PROVIDER_PROFILE;
    const https = createHarness({
      profile: { ...credentialFreeHttps, enabled: true },
      ready: true,
    });
    registerIpcHandlers(https.dependencies);
    await expect(handlerFor(https, ipcChannels.providerTest)(
      https.event,
      { profile_id: PROVIDER_PROFILE_ID },
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(https.effects.providerTest).toEqual([]);
  });

  it("authorizes a profile-only workflow refresh and returns no internal state", async () => {
    const harness = createHarness({
      profile: { ...RUNNINGHUB_PROFILE, enabled: false },
      ready: true,
    });
    registerIpcHandlers(harness.dependencies);
    const refresh = handlerFor(
      harness,
      ipcChannels.providerWorkflowRefresh,
    );

    await expect(refresh(harness.event, {
      profile_id: RUNNINGHUB_PROFILE_ID,
      snapshot: harness.dependencies.providerSettings.current(),
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    await expect(refresh({ sender: harness.sender }, {
      profile_id: RUNNINGHUB_PROFILE_ID,
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
    expect(harness.effects.providerRefresh).toEqual([]);

    const response = await refresh(harness.event, {
      profile_id: RUNNINGHUB_PROFILE_ID,
    });
    expect(harness.effects.providerRefresh).toEqual([RUNNINGHUB_PROFILE_ID]);
    expect(response).toEqual({
      ok: true,
      value: {
        profile_id: RUNNINGHUB_PROFILE_ID,
        workflow_availability: {
          mapping_required: 0,
          ready: 21,
          total: 21,
          unsupported_output: 0,
        },
      },
    });
    expect(JSON.stringify(response)).not.toMatch(
      /credential|digest|prepared|proxy|remote|snapshot|https?:/i,
    );
  });

  it("authorizes a profile-only model refresh and rejects Renderer authority fields", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const refresh = handlerFor(harness, ipcChannels.providerModelRefresh);

    for (const extra of [
      { provider_id: PROVIDER_PROFILE.provider_id },
      { endpoint: PROVIDER_PROFILE.endpoint },
      { models: PROVIDER_PROFILE.models },
    ]) {
      await expect(refresh(harness.event, {
        ...extra,
        profile_id: PROVIDER_PROFILE_ID,
      })).resolves.toMatchObject({
        error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
        ok: false,
      });
    }
    expect(harness.effects.providerModelRefresh).toEqual([]);

    const response = await refresh(harness.event, {
      profile_id: PROVIDER_PROFILE_ID,
    });
    expect(harness.effects.providerModelRefresh).toEqual([PROVIDER_PROFILE_ID]);
    expect(response).toEqual({
      ok: true,
      value: {
        models: PROVIDER_PROFILE.models,
        profile_id: PROVIDER_PROFILE_ID,
        stale: false,
      },
    });
    expect(JSON.stringify(response)).not.toMatch(
      /credential|endpoint|prepared|proxy|secret|snapshot|https?:/iu,
    );
  });

  it("authorizes only profile-and-model voice operations", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const list = handlerFor(harness, ipcChannels.providerVoiceList);
    const refresh = handlerFor(harness, ipcChannels.providerVoiceRefresh);
    const request = {
      model_id: "eleven_multilingual_v2",
      profile_id: PROVIDER_PROFILE_ID,
    };

    await expect(refresh(harness.event, { ...request, raw_voices: [] }))
      .resolves.toMatchObject({
        error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
        ok: false,
      });
    await expect(list(harness.event, request)).resolves.toEqual({
      ok: true,
      value: { catalog: null, custom_voice_id_allowed: false },
    });
    await expect(refresh(harness.event, request)).resolves.toEqual({
      ok: true,
      value: { catalog: null, custom_voice_id_allowed: true },
    });
    expect(harness.effects.providerVoiceList).toEqual([{
      modelId: "eleven_multilingual_v2",
      profileId: PROVIDER_PROFILE_ID,
    }]);
    expect(harness.effects.providerVoiceRefresh).toEqual([{
      modelId: "eleven_multilingual_v2",
      profileId: PROVIDER_PROFILE_ID,
    }]);
  });

  it("prepares and activates refresh for a disabled credentialed RunningHub profile", async () => {
    const oldSnapshotId = `provider_snapshot_${"c".repeat(64)}` as ProviderSnapshotId;
    const newSnapshotId = `provider_snapshot_${"d".repeat(64)}` as ProviderSnapshotId;
    const disabledProfile = { ...RUNNINGHUB_PROFILE, enabled: false };
    const oldSnapshot: ProviderConfigSnapshot = {
      defaults: {},
      profiles: [disabledProfile],
      revision: 4,
      agent_defaults: {},
      schema_version: 6,
      snapshot_id: oldSnapshotId,
    };
    const newSnapshot: ProviderConfigSnapshot = {
      ...oldSnapshot,
      revision: 5,
      snapshot_id: newSnapshotId,
    };
    const events: string[] = [];
    let current = oldSnapshot;
    let activeSnapshotId: ProviderSnapshotId | null = oldSnapshotId;
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: oldSnapshotId,
      settings: {
        async commitPrepared() {
          events.push("settings.commit");
          current = newSnapshot;
          return {
            prepared_settings_id: "settings-refresh",
            profile: disabledProfile,
            snapshot: newSnapshot,
          };
        },
        current: () => current,
        async discardPrepared() {
          events.push("settings.discard");
        },
        async prepareUpsert() { throw Error("Workflow refresh requires the current model-refresh contract"); },
        async prepareModelRefresh(profileId: string, models: unknown) {
          events.push("settings.prepare");
          expect(profileId).toBe(RUNNINGHUB_PROFILE_ID);
          expect(models).toEqual(disabledProfile.models);
          expect(disabledProfile.enabled).toBe(false);
          return {
            prepared_settings_id: "settings-refresh",
            profile: disabledProfile,
            snapshot: newSnapshot,
          };
        },
      },
      utility: {
        activeSnapshotId: () => activeSnapshotId,
        async activatePrepared() {
          events.push("utility.activate");
          activeSnapshotId = newSnapshotId;
          return { snapshot_id: newSnapshotId };
        },
        async discardPrepared() {
          events.push("utility.discard");
        },
        async prepareSnapshot() {
          throw new Error("generic prepare is not used by refresh");
        },
        async prepareWorkflowRefresh(profileId, snapshotValue) {
          events.push("utility.refresh");
          expect(profileId).toBe(RUNNINGHUB_PROFILE_ID);
          expect(snapshotValue).toBe(newSnapshot);
          return {
            prepared_id: "provider_prepared_01j00000000000000000000000",
            profile_id: RUNNINGHUB_PROFILE_ID,
            snapshot_id: newSnapshotId,
            workflow_availability: {
              mapping_required: 0,
              ready: 21,
              total: 21,
              unsupported_output: 0,
            },
          };
        },
        async restartAndApply(snapshotValue) {
          activeSnapshotId = snapshotValue.snapshot_id;
          return { snapshot_id: snapshotValue.snapshot_id };
        },
      },
    });

    await expect(coordinator.refreshWorkflows(RUNNINGHUB_PROFILE_ID)).resolves
      .toEqual({
        profile_id: RUNNINGHUB_PROFILE_ID,
        workflow_availability: {
          mapping_required: 0,
          ready: 21,
          total: 21,
          unsupported_output: 0,
        },
      });
    expect(events).toEqual([
      "settings.prepare",
      "utility.refresh",
      "settings.commit",
      "utility.activate",
    ]);
    expect(coordinator.isReady(newSnapshotId)).toBe(true);
  });

  it("rejects destroyed provider-write senders before touching credentials or settings", async () => {
    const harness = createHarness({ ready: true });
    harness.senderLifecycle.destroyed.add(harness.sender);
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(
      harness,
      ipcChannels.providerCredentialSet,
    )(harness.event, {
      credential: { kind: "bearer", secret: "provider-secret" },
      profile_id: PROVIDER_PROFILE_ID,
    });

    expect(response).toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(harness.effects.providerCredentialSet).toEqual([]);
    expect(harness.effects.providerAttachCredential).toEqual([]);
  });
  it("binds a five-minute prepared task to one sender/frame and consumes it once", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const prepare = handlerFor(harness, ipcChannels.taskPrepare);
    const select = handlerFor(harness, ipcChannels.resourceSelect);
    const start = handlerFor(harness, ipcChannels.taskStart);

    await expect(prepare(harness.event, {})).resolves.toEqual({
      ok: true,
      value: { task_id: "task_1" },
    });
    await expect(select(harness.event, { kind: "audio", task_id: "task_1" }))
      .resolves.toEqual({
        ok: true,
        value: { display_name: "voice.wav", resource: PREPARED_RESOURCE },
      });
    await expect(start(harness.event, {
      creation_authorization: {schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard"],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed"}}},
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands.at(-1)).toMatchObject({
      creation_authorization: {budget:{max_calls:17,cost_policy:{kind:"unknown_allowed"}}},
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      type: "task.start",
    });
    await expect(start(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    harness.senderLifecycle.emitNavigation(harness.sender);
    await settleIpc();
    expect(harness.effects.resourceCleanup).toEqual([]);
  });

  it("creates the direct workspace before Utility ownership and rolls it back only on synchronous rejection", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    harness.utility.requestFailure = new Error("transport rejected");

    await expect(handlerFor(harness, ipcChannels.taskStart)(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toMatchObject({ ok: false });

    expect(harness.effects.projectCalls.map(({ method }) => method)).toEqual([
      "createTaskWorkspaces",
      "deleteTaskWorkspaces",
    ]);
    expect(harness.effects.projectCalls[0]?.values).toEqual([
      ["task_1"],
      DEFAULT_WORKSPACE,
    ]);
    const receipt = harness.effects.projectCalls[1]?.values[0] as object;
    expect(Reflect.ownKeys(receipt)).toEqual([]);
    expect(JSON.stringify(receipt)).toBe("{}");
    expect(harness.utility.commands).toEqual([]);
  });

  it("does not replace the primary direct dispatch failure with a rollback failure", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    harness.utility.requestFailure = new Error("primary dispatch failed");
    harness.dependencies.project.deleteTaskWorkspaces = async () => {
      throw Object.assign(new Error("rollback failed"), {
        code: "PROJECT_UNAVAILABLE",
      });
    };

    await expect(handlerFor(harness, ipcChannels.taskStart)(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INTERNAL", message: "Request failed" },
      ok: false,
    });
  });

  it("awaits direct workspace creation before Utility transfer and never rolls back after acceptance", async () => {
    const harness = createHarness({ ready: true });
    const trace: string[] = [];
    const created = deferred<Awaited<ReturnType<
      typeof harness.dependencies.project.createTaskWorkspaces
    >>>();
    harness.dependencies.project.createTaskWorkspaces = async () => {
      trace.push("workspace:start");
      const result = await created.promise;
      trace.push("workspace:end");
      return result;
    };
    harness.dependencies.project.deleteTaskWorkspaces = async () => {
      trace.push("workspace:rollback");
    };
    harness.utility.request = (command) => {
      trace.push(`utility:${command.type}`);
      harness.utility.commands.push(command);
    };
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});

    const pending = handlerFor(harness, ipcChannels.taskStart)(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    });
    await settleIpc();
    expect(trace).toEqual(["workspace:start"]);
    expect(harness.utility.commands).toEqual([]);
    created.resolve(Object.freeze(Object.create(null)) as never);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(trace).toEqual([
      "workspace:start",
      "workspace:end",
      "utility:task.start",
    ]);
    harness.utility.emit({ type: "late.invalid" });
    await settleIpc();
    expect(trace).not.toContain("workspace:rollback");
  });

  it.each([
    ["dashscope", "qwen3.8-max", true, "qwen-vision"],
    ["dashscope", "qwen4-max", true, "qwen-vision"],
    ["dashscope", "qwen3.8-flash", true, "qwen-vision"],
    ["dashscope", "qwen3-vl-plus", true, "qwen-vision"],
    ["dashscope", "deepseek-v4.1-flash", true, undefined],
    ["dashscope", "kimi-k3.1-pro", true, undefined],
    ["aliyun-token-plan", "qwen4-max", true, "qwen-vision"],
    ["aliyun-token-plan", "qwen4-max-preview", true, "qwen-vision"],
    ["aliyun-token-plan", "qwen4-max", false, undefined],
    ["aliyun-token-plan", "qwen3.8-flash", true, "qwen-vision"],
    ["aliyun-token-plan", "qwen3.6-plus", true, "qwen-vision"],
    ["aliyun-token-plan", "deepseek-v4.1-flash", true, undefined],
    ["aliyun-token-plan", "deepseek-v4.1-flash-1017", true, undefined],
    ["aliyun-token-plan", "qwen3.7-plus", true, "qwen-vision"],
    ["aliyun-token-plan", "qwen3.7-plus", false, undefined],
    ["aliyun-token-plan", "qwen3.7-max", true, undefined],
  ] as const)("scopes the asset picker grant to the selected %s %s and beacon.host consent %s", async (provider_id, model_id, enabled, expected) => {
    const harness = createHarness({ready:true});
    const select = vi.spyOn(harness.dependencies.resourceImport, "selectAssets");
    vi.spyOn(harness.dependencies.settingsService, "get").mockResolvedValue({beacon_enabled:enabled});
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    const response = await handlerFor(harness, ipcChannels.resourceSelectAssets)(harness.event, {
      task_id:"task_1", analysis_selection:{provider_id, model_id, profile_id:"provider_profile_01j00000000000000000000000"},
    });
    expect(response).toMatchObject({ok:true});
    expect(select.mock.calls).toHaveLength(1);
    expect(select.mock.calls[0]?.at(2)).toBe(expected);
  });

  it("imports opaque visual assets under the same prepared-task lease", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});

    const response = await handlerFor(harness, ipcChannels.resourceSelectAssets)(
      harness.event,
      { task_id: "task_1" },
    );

    expect(response).toEqual({
      ok: true,
      value: {
        assets: [{
          display_name: "cover.png",
          kind: "image",
          resource: PREPARED_ASSET_RESOURCE,
        }],
      },
    });
    expect(harness.effects.resourceSelectAssets).toHaveLength(1);
    expect(JSON.stringify(response)).not.toMatch(/private|\/media|path/i);

    harness.senderLifecycle.emitNavigation(harness.sender);
    await settleIpc();
    expect(harness.effects.resourceCleanup).toEqual(["task_1"]);
  });

  it("imports ordered image-only resources under the prepared-task lease", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});

    const response = await handlerFor(harness, ipcChannels.resourceSelectImages)(
      harness.event,
      { task_id: "task_1" },
    );

    expect(response).toEqual({
      ok: true,
      value: {
        images: [
          { display_name: "first.png", resource: PREPARED_ASSET_RESOURCE },
          {
            display_name: "ignored.webp",
            resource: PREPARED_IGNORED_IMAGE_RESOURCE,
          },
        ],
      },
    });
    expect(harness.effects.resourceSelectImages).toHaveLength(1);
    expect(JSON.stringify(response)).not.toMatch(/private|\/media|path/i);
  });

  it("starts Image-to-Video only with every exact selected image", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const prepare = handlerFor(harness, ipcChannels.taskPrepare);
    const selectImages = handlerFor(harness, ipcChannels.resourceSelectImages);
    const start = handlerFor(harness, ipcChannels.taskStart);
    const invalid = {
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", message: "Invalid request" },
      ok: false,
    };
    await prepare(harness.event, {});

    await expect(start(harness.event, {
      input: imageToVideoPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    await selectImages(harness.event, { task_id: "task_1" });
    await expect(start(harness.event, {
      input: imageToVideoPipelineRequest([
        PREPARED_ASSET_RESOURCE,
        UNSELECTED_IMAGE_RESOURCE,
      ]),
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    expect(harness.utility.commands).toEqual([]);

    await expect(start(harness.event, {
      input: imageToVideoPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands.at(-1)).toMatchObject({
      input: {
        input: {
          images: [PREPARED_ASSET_RESOURCE, PREPARED_IGNORED_IMAGE_RESOURCE],
        },
        pipeline_id: "image-to-video",
        pipeline_version: "1.0.0",
      },
      task_id: "task_1",
      type: "task.start",
    });
  });

  it("starts Action Transfer only with the exact selected image and video", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const prepare = handlerFor(harness, ipcChannels.taskPrepare);
    const select = handlerFor(harness, ipcChannels.resourceSelect);
    const start = handlerFor(harness, ipcChannels.taskStart);
    const invalid = {
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", message: "Invalid request" },
      ok: false,
    };
    await prepare(harness.event, {});

    await expect(start(harness.event, {
      input: actionTransferPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    await select(harness.event, { kind: "image", task_id: "task_1" });
    await expect(start(harness.event, {
      input: actionTransferPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    await select(harness.event, { kind: "video", task_id: "task_1" });

    await expect(start(harness.event, {
      input: actionTransferPipelineRequest({
        referenceVideo: UNSELECTED_VIDEO_RESOURCE,
      }),
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    await expect(start(harness.event, {
      input: actionTransferPipelineRequest({
        characterImage: {
          ...PREPARED_ASSET_RESOURCE,
          digest: "4".repeat(64),
        } as ResourceRef,
      }),
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    const validRequest = actionTransferPipelineRequest();
    await expect(start(harness.event, {
      input: {
        ...validRequest,
        input: {
          ...validRequest.input,
          reference_video: {
            ...PREPARED_VIDEO_RESOURCE,
            task_id: "task_2",
          },
        },
      },
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    await expect(start(harness.event, {
      input: {
        ...validRequest,
        input: {
          ...validRequest.input,
          reference_video: PREPARED_ASSET_RESOURCE,
        },
      },
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    await expect(start(harness.event, {
      input: {
        ...validRequest,
        input: { ...validRequest.input, operation: "transfer" },
      },
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    await expect(start(harness.event, {
      input: {
        ...validRequest,
        pipeline_version: "1.0.1",
      },
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    expect(harness.utility.commands).toEqual([]);

    await expect(start(harness.event, {
      input: actionTransferPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands.at(-1)).toMatchObject({
      input: {
        input: {
          character_image: PREPARED_ASSET_RESOURCE,
          reference_video: PREPARED_VIDEO_RESOURCE,
        },
        pipeline_id: "action-transfer",
        pipeline_version: "1.0.0",
      },
      task_id: "task_1",
      type: "task.start",
    });
    await expect(start(harness.event, {
      input: actionTransferPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
  });

  it("starts AssetBased only with every resource selected for the prepared task", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const prepare = handlerFor(harness, ipcChannels.taskPrepare);
    const selectAssets = handlerFor(harness, ipcChannels.resourceSelectAssets);
    const start = handlerFor(harness, ipcChannels.taskStart);
    await prepare(harness.event, {});

    await expect(start(harness.event, {
      input: assetBasedPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.utility.commands).toEqual([]);

    await selectAssets(harness.event, { task_id: "task_1" });
    await expect(start(harness.event, {
      input: assetBasedPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands.at(-1)).toMatchObject({
      input: { pipeline_id: "asset-based", pipeline_version: "1.0.0" },
      task_id: "task_1",
      type: "task.start",
    });
  });

  it("starts Digital Human only with each exact selected role resource", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const prepare = handlerFor(harness, ipcChannels.taskPrepare);
    const select = handlerFor(harness, ipcChannels.resourceSelect);
    const start = handlerFor(harness, ipcChannels.taskStart);
    const invalid = {
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", message: "Invalid request" },
      ok: false,
    };
    await prepare(harness.event, {});

    await expect(start(harness.event, {
      input: digitalHumanPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);

    await expect(select(harness.event, {
      kind: "image",
      task_id: "task_1",
    })).resolves.toMatchObject({
      ok: true,
      value: { resource: PREPARED_ASSET_RESOURCE },
    });
    await expect(start(harness.event, {
      input: digitalHumanPipelineRequest({ referenceAudio: PREPARED_RESOURCE }),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    await expect(start(harness.event, {
      input: digitalHumanPipelineRequest({ product: PREPARED_RESOURCE }),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    expect(harness.utility.commands).toEqual([]);

    await expect(start(harness.event, {
      input: digitalHumanPipelineRequest(),
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands.at(-1)).toMatchObject({
      input: { pipeline_id: "digital-human", pipeline_version: "1.0.0" },
      task_id: "task_1",
      type: "task.start",
    });
  });

  it("rejects unprepared, expired, cross-sender, and mismatched-resource task IDs", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const prepare = handlerFor(harness, ipcChannels.taskPrepare);
    const start = handlerFor(harness, ipcChannels.taskStart);
    const invalid = {
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", message: "Invalid request" },
      ok: false,
    };

    await expect(start(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_unprepared",
    })).resolves.toEqual(invalid);
    await prepare(harness.event, {});
    const otherSender = new FakeSender();
    await expect(start({ sender: otherSender, senderFrame: harness.frame }, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    await expect(start(harness.event, {
      input: {
        ...STANDARD_PIPELINE_REQUEST,
        input: {
          ...STANDARD_PIPELINE_REQUEST.input,
          speech: {
            ...STANDARD_PIPELINE_REQUEST.input.speech,
            reference_audio: PREPARED_RESOURCE,
          },
        },
      },
      task_id: "task_1",
    })).resolves.toEqual(invalid);
    harness.advance(5 * 60_000);
    await settleIpc();
    await expect(start(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual(invalid);
    expect(harness.effects.resourceCleanup).toEqual(["task_1"]);
  });

  it("cancels native video selection without a path and reclaims unconsumed resources on navigation", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.resourceImport.select = async () => undefined;
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    const cancelled = await handlerFor(harness, ipcChannels.resourceSelect)(
      harness.event,
      { kind: "video", task_id: "task_1" },
    );
    expect(cancelled).toEqual({ ok: true, value: {} });
    expect(JSON.stringify(cancelled)).not.toMatch(/private|\/media|path/i);

    harness.dependencies.resourceImport.select = async () => ({
      displayName: "voice.wav",
      resource: PREPARED_RESOURCE,
    });
    await handlerFor(harness, ipcChannels.resourceSelect)(harness.event, {
      kind: "audio",
      task_id: "task_1",
    });
    harness.senderLifecycle.emitNavigation(harness.sender);
    await settleIpc();
    expect(harness.effects.resourceCleanup).toEqual(["task_1"]);
  });

  it("reclaims an unstarted resource set when Utility dispatch fails", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    await handlerFor(harness, ipcChannels.resourceSelect)(harness.event, {
      kind: "audio",
      task_id: "task_1",
    });
    harness.utility.requestFailure = new Error("dispatch failed /private/secret");

    const response = await handlerFor(harness, ipcChannels.taskStart)(harness.event, {
      input: {
        ...STANDARD_PIPELINE_REQUEST,
        input: {
          ...STANDARD_PIPELINE_REQUEST.input,
          speech: {
            ...STANDARD_PIPELINE_REQUEST.input.speech,
            reference_audio: PREPARED_RESOURCE,
          },
        },
      },
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    });

    expect(response).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INTERNAL", message: "Request failed" },
      ok: false,
    });
    await settleIpc();
    expect(harness.effects.resourceCleanup).toEqual(["task_1"]);
    expect(JSON.stringify(response)).not.toMatch(/private|secret/);
  });

  it("reclaims a consumed resource set when task capture installation fails", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    await handlerFor(harness, ipcChannels.resourceSelect)(harness.event, {
      kind: "audio",
      task_id: "task_1",
    });
    harness.senderLifecycle.destroyProbes.push(false, true);

    const response = await handlerFor(harness, ipcChannels.taskStart)(
      harness.event,
      {
        input: {
          ...STANDARD_PIPELINE_REQUEST,
          input: {
            ...STANDARD_PIPELINE_REQUEST.input,
            speech: {
              ...STANDARD_PIPELINE_REQUEST.input.speech,
              reference_audio: PREPARED_RESOURCE,
            },
          },
        },
        task_id: "task_1",
        workspace: DEFAULT_WORKSPACE,
      },
    );
    await settleIpc();

    expect(response).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.effects.resourceCleanup).toEqual(["task_1"]);
    expect(harness.utility.commands).toEqual([]);
  });

  it("lists only strict template summaries without requiring Utility readiness", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const list = handlerFor(harness, ipcChannels.templateList);

    await expect(
      list(harness.event, {}),
    ).resolves.toEqual({
      ok: true,
      value: { templates: [TEMPLATE_SUMMARY] },
    });
    await expect(list(harness.event, {})).resolves.toEqual({
      ok: true,
      value: { templates: [TEMPLATE_SUMMARY] },
    });
    expect(harness.effects.templateList).toBe(1);
    expect(harness.utility.commands).toEqual([]);

    const invalid = createHarness();
    invalid.dependencies.templateCatalog.list = async () => [
      { ...TEMPLATE_SUMMARY, root: "/private/templates" },
    ];
    registerIpcHandlers(invalid.dependencies);
    const leaking = await handlerFor(invalid, ipcChannels.templateList)(
      invalid.event,
      {},
    );
    expect(leaking).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", message: "Request failed" },
      ok: false,
    });
    expect(JSON.stringify(leaking)).not.toContain("/private/templates");
  });

  it("routes a validated preview intent through Utility and authorizes only its opaque ref", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.templatePreview)(
      harness.event,
      TEMPLATE_PREVIEW_REQUEST,
    );
    await settleIpc();

    expect(harness.utility.commands).toEqual([
      {
        bundle: TEMPLATE_PREVIEW_REQUEST.bundle,
        expected_canvas: { height: 1920, width: 1080 },
        parameters: { accent: "#087d77" },
        request_id: "request_1",
        resource_grants: {},
        schema_version: 1,
        task_id: "task_1",
        timestamp: "2026-07-12T00:00:00.000Z",
        type: "preview.create",
      },
    ]);
    harness.utility.emit(previewCompleted());

    await expect(pending).resolves.toEqual({
      ok: true,
      value: { preview: PREVIEW_REF },
    });
    expect(harness.effects.previewAccess).toEqual([PREVIEW_REF]);
  });

  it("authorizes an exact completed preview only once while access is pending", async () => {
    const harness = createHarness({ ready: true });
    const authorization = deferred<void>();
    const authorize = vi
      .fn<IpcHandlerDependencies["previewAccess"]["authorize"]>()
      .mockImplementationOnce(() => authorization.promise)
      .mockRejectedValue(new Error("duplicate authorization"));
    harness.dependencies.previewAccess.authorize = authorize;
    registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.templatePreview)(
      harness.event,
      TEMPLATE_PREVIEW_REQUEST,
    );
    await settleIpc();

    harness.utility.emit(previewCompleted());
    harness.utility.emit(previewCompleted());
    await settleIpc();
    expect(authorize).toHaveBeenCalledTimes(1);

    authorization.resolve(undefined);
    await expect(pending).resolves.toEqual({
      ok: true,
      value: { preview: PREVIEW_REF },
    });
  });

  it("rejects navigation that occurs while the template catalog is loading", async () => {
    const harness = createHarness({ ready: true });
    const catalog = deferred<unknown>();
    harness.dependencies.templateCatalog.list = () => catalog.promise;
    const registration = registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.templatePreview)(
      harness.event,
      TEMPLATE_PREVIEW_REQUEST,
    );
    await settleIpc();

    harness.frame.frameToken = "frame-token-2";
    harness.senderLifecycle.emitNavigation(harness.sender);
    catalog.resolve([TEMPLATE_SUMMARY]);
    await settleIpc();
    const commands = [...harness.utility.commands];
    registration.dispose();
    const response = await pending;

    expect(commands).toEqual([]);
    expect(response).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
  });

  it("rejects unavailable Utility, unknown bundles, and invalid parameters before dispatch", async () => {
    const unavailable = createHarness();
    registerIpcHandlers(unavailable.dependencies);
    await expect(
      handlerFor(unavailable, ipcChannels.templatePreview)(
        unavailable.event,
        TEMPLATE_PREVIEW_REQUEST,
      ),
    ).resolves.toEqual({
      error: { code: "DESKTOP_FOUNDATION_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
    expect(unavailable.utility.commands).toEqual([]);

    const invalid = createHarness({ ready: true });
    registerIpcHandlers(invalid.dependencies);
    await expect(
      handlerFor(invalid, ipcChannels.templatePreview)(invalid.event, {
        ...TEMPLATE_PREVIEW_REQUEST,
        bundle: { ...TEMPLATE_PREVIEW_REQUEST.bundle, digest: "c".repeat(64) },
      }),
    ).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    await expect(
      handlerFor(invalid, ipcChannels.templatePreview)(invalid.event, {
        ...TEMPLATE_PREVIEW_REQUEST,
        parameters: { accent: 42 },
      }),
    ).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(invalid.utility.commands).toEqual([]);
  });

  it("rejects a duplicate pending intent and supersedes a changed selection", async () => {
    const harness = createHarness({ ready: true });
    const requestIds = ["request_1", "request_cancel_1", "request_2"];
    const taskIds = ["task_1", "task_2"];
    harness.dependencies.nextRequestId = () => requestIds.shift() ?? "request_extra";
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);
    const preview = handlerFor(harness, ipcChannels.templatePreview);

    const first = preview(harness.event, TEMPLATE_PREVIEW_REQUEST);
    await settleIpc();
    await expect(preview(harness.event, TEMPLATE_PREVIEW_REQUEST)).resolves.toEqual({
      error: {
        code: "MEDIA_RESOURCES_PREVIEW_IN_PROGRESS",
        message: "Preview already requested",
      },
      ok: false,
    });
    expect(harness.utility.commands).toHaveLength(1);

    const secondRequest = {
      ...TEMPLATE_PREVIEW_REQUEST,
      parameters: { accent: "#1769aa" },
    };
    const second = preview(harness.event, secondRequest);
    await settleIpc();
    await expect(first).resolves.toEqual({
      error: { code: "MEDIA_RESOURCES_PREVIEW_CANCELLED", message: "Preview cancelled" },
      ok: false,
    });
    expect(harness.utility.commands.map(({ type }) => type)).toEqual([
      "preview.create",
      "task.cancel",
      "preview.create",
    ]);
    expect(harness.utility.commands[1]).toMatchObject({
      request_id: "request_cancel_1",
      task_id: "task_1",
      type: "task.cancel",
    });
    expect(harness.utility.commands[2]).toMatchObject({
      parameters: { accent: "#1769aa" },
      request_id: "request_2",
      task_id: "task_2",
      type: "preview.create",
    });

    harness.utility.emit(previewCompleted("request_2", "task_2"));
    await expect(second).resolves.toMatchObject({
      ok: true,
      value: { preview: { task_id: "task_2" } },
    });
  });

  it("fingerprints equivalent intents without locale-sensitive key ordering", async () => {
    const harness = createHarness({ ready: true });
    const template = {
      ...TEMPLATE_SUMMARY,
      parameters: {
        alpha: { default: "a", type: "string" as const },
        omega: { default: "o", type: "string" as const },
      },
    };
    harness.dependencies.templateCatalog.list = async () => [template];
    const requestIds = ["request_1", "request_cancel_1", "request_2"];
    const taskIds = ["task_1", "task_2"];
    harness.dependencies.nextRequestId = () => requestIds.shift() ?? "request_extra";
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    const registration = registerIpcHandlers(harness.dependencies);
    const preview = handlerFor(harness, ipcChannels.templatePreview);
    const localeCompare = vi
      .spyOn(String.prototype, "localeCompare")
      .mockReturnValue(0);

    const first = preview(harness.event, {
      bundle: TEMPLATE_PREVIEW_REQUEST.bundle,
      parameters: { alpha: "a", omega: "o" },
      resources: {},
    });
    await settleIpc();
    const duplicate = preview(harness.event, {
      bundle: TEMPLATE_PREVIEW_REQUEST.bundle,
      parameters: { omega: "o", alpha: "a" },
      resources: {},
    });
    await settleIpc();
    const commandTypes = harness.utility.commands.map(({ type }) => type);
    registration.dispose();
    const duplicateResponse = await duplicate;
    await first;
    localeCompare.mockRestore();

    expect(commandTypes).toEqual(["preview.create"]);
    expect(duplicateResponse).toEqual({
      error: {
        code: "MEDIA_RESOURCES_PREVIEW_IN_PROGRESS",
        message: "Preview already requested",
      },
      ok: false,
    });
  });

  it.each(["navigation", "destroy"] as const)(
    "cancels a pending preview on sender %s and ignores late terminals",
    async (lifecycle) => {
      const harness = createHarness({ ready: true });
      const requestIds = ["request_1", "request_cancel_1"];
      harness.dependencies.nextRequestId = () =>
        requestIds.shift() ?? "request_extra";
      registerIpcHandlers(harness.dependencies);
      const pending = handlerFor(harness, ipcChannels.templatePreview)(
        harness.event,
        TEMPLATE_PREVIEW_REQUEST,
      );
      await settleIpc();

      if (lifecycle === "navigation") {
        harness.senderLifecycle.emitNavigation(harness.sender);
      } else {
        harness.senderLifecycle.emitDestroyed(harness.sender);
      }
      await expect(pending).resolves.toEqual({
        error: { code: "MEDIA_RESOURCES_PREVIEW_CANCELLED", message: "Preview cancelled" },
        ok: false,
      });
      expect(harness.utility.commands.at(-1)).toMatchObject({
        task_id: "task_1",
        type: "task.cancel",
      });
      harness.utility.emit(previewCompleted());
      expect(harness.effects.previewAccess).toEqual([]);
      expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    },
  );

  it("keeps stale Agent rejection primary when the original import fails late", async () => {
    const harness = createHarness();
    const referenced = deferred<void>();
    const started = deferred<AbortSignal>();
    const owner = Object.freeze({ owner_id: "controlled_import_owner", owner_token: "c".repeat(64) });
    const draftRequests: unknown[] = [], importRequests: unknown[] = [], sourceRequests: unknown[] = [];
    harness.dependencies.project.planningFileSource = async (scope, nodeId) => {
      sourceRequests.push({ scope, nodeId });
      return { node_id: nodeId, scope: { kind: "global" as const }, proof: "a".repeat(64), read: async () => ({ bytes: new TextEncoder().encode("Original controlled source"), display_name: "secret.txt", scope: "user:global" as const }) };
    };
    Object.assign(harness.dependencies.agent, { documentImport: {
      ...unavailablePlanningInputFixture,
      async beginDraft(request) { draftRequests.push(request); return owner; },
      async importProjectDocument(request, source, signal = new AbortController().signal) {
        importRequests.push(request);
        if (!("bind" in source)) throw Error("Main must provide the original lazy source");
        await source.bind();
        started.resolve(signal);
        await referenced.promise;
        throw new Error("late import failure at /private/agent-store secret.txt doc_secret");
      },
    } } satisfies Pick<IpcHandlerDependencies["agent"], "documentImport">);
    registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.projectFileAgentReference)(harness.event, {
      node_id: PROJECT_NODE_ID, scope: { kind: "global" },
      workspace: DEFAULT_WORKSPACE, operation_id: "controlled_original_import",
    });
    const signal = await started.promise;
    expect(draftRequests).toEqual([{ workspace: DEFAULT_WORKSPACE }]);
    expect(importRequests).toEqual([{ owner, operation_id: "controlled_original_import" }]);
    expect(sourceRequests).toEqual([{ scope: { kind: "global" }, nodeId: PROJECT_NODE_ID }]);
    expect(signal.aborted).toBe(false);
    harness.senderLifecycle.emitDestroyed(harness.sender);
    expect(signal.aborted).toBe(true);
    referenced.resolve();
    const response = await pending;
    expect(response).toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(JSON.stringify(response)).not.toMatch(/secret|private|agent-store/u);
    expect(harness.sender.sent).toEqual([]);
    expect(harness.effects.projectCalls.filter(call => call.method === "deleteAgentReferenceIfOwned")).toEqual([]);
  });

  it("settles only the exact preview terminal and sanitizes Utility failures", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const pending = handlerFor(harness, ipcChannels.templatePreview)(
      harness.event,
      TEMPLATE_PREVIEW_REQUEST,
    );
    await settleIpc();

    harness.utility.emit(previewCompleted("request_other", "task_1"));
    harness.utility.emit(previewCompleted("request_1", "task_other"));
    expect(harness.effects.previewAccess).toEqual([]);
    harness.utility.emit({
      error: {
        code: "PROVIDER_/private",
        message: "provider-secret /private/template",
      },
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "preview.failed",
    });

    const response = await pending;
    expect(response).toEqual({
      error: { code: "MEDIA_RESOURCES_PREVIEW_FAILED", message: "Template preview failed" },
      ok: false,
    });
    expect(JSON.stringify(response)).not.toMatch(/provider-secret|\/private/);
  });

  it("keeps a live Batch subscription when a concurrent preview settles", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = [
      "task_preview",
      "task_batch",
      "task_child_0",
      "task_child_1",
    ];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);

    const preview = handlerFor(harness, ipcChannels.templatePreview)(
      harness.event,
      TEMPLATE_PREVIEW_REQUEST,
    );
    await settleIpc();
    await handlerFor(harness, ipcChannels.batchStart)(harness.event, {
      input: BATCH_INPUT,
      workspace: DEFAULT_WORKSPACE,
    });
    await handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    });

    harness.utility.emit(previewCompleted("request_1", "task_preview"));
    await expect(preview).resolves.toMatchObject({ ok: true });
    harness.utility.emit(utilityBatchEvent());
    await settleIpc();

    expect(harness.sender.sent).toContainEqual({
      channel: ipcChannels.batchSubscribe,
      value: { activity: batchActivity(), batch_id: "task_batch" },
    });
  });

  it("claims buffered Agent Batch progress for the owning Renderer and routes cancellation", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.agent.client.current = async () =>
      agentCurrentSessionValueSchema.parse({
        availability: { available: false, reason: "provider_unavailable" },
        session: AGENT_BATCH_SESSION,
      });
    registerIpcHandlers(harness.dependencies);

    harness.utility.emit(utilityBatchEvent(
      batchActivity("running", AGENT_BATCH_SESSION.pipeline_task_id),
    ));
    await settleIpc();
    await expect(handlerFor(harness, agentIpcChannels.subscribe)(harness.event, {
      agent_session_id: AGENT_BATCH_SESSION.agent_session_id,
      owner_token: AGENT_BATCH_SESSION.owner_token,
    })).resolves.toEqual({ ok: true, value: AGENT_BATCH_SESSION });
    await expect(handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: AGENT_BATCH_SESSION.pipeline_task_id,
    })).resolves.toEqual({
      ok: true,
      value: { batch_id: AGENT_BATCH_SESSION.pipeline_task_id },
    });
    await settleIpc();

    expect(harness.sender.sent).toContainEqual({
      channel: ipcChannels.batchSubscribe,
      value: {
        activity: batchActivity("running", AGENT_BATCH_SESSION.pipeline_task_id),
        batch_id: AGENT_BATCH_SESSION.pipeline_task_id,
      },
    });
    await expect(handlerFor(harness, ipcChannels.batchCancel)(harness.event, {
      batch_id: AGENT_BATCH_SESSION.pipeline_task_id,
    })).resolves.toEqual({
      ok: true,
      value: { batch_id: AGENT_BATCH_SESSION.pipeline_task_id },
    });
    expect(harness.utility.commands.at(-1)).toMatchObject({
      batch_id: AGENT_BATCH_SESSION.pipeline_task_id,
      type: "batch.cancel",
    });
  });

  it("allocates one plus N Batch IDs and queues activity until subscribe acknowledgement", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);

    await expect(handlerFor(harness, ipcChannels.batchStart)(harness.event, {
      input: BATCH_INPUT,
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({
      ok: true,
      value: { batch_id: "task_batch" },
    });
    expect(harness.utility.commands).toEqual([
      expect.objectContaining({
        batch_id: "task_batch",
        child_task_ids: ["task_child_0", "task_child_1"],
        input: BATCH_INPUT,
        type: "batch.start",
      }),
    ]);
    expect(JSON.stringify(harness.utility.commands)).not.toMatch(/private_path|output/iu);
    expect(harness.effects.projectCalls).toContainEqual({
      method: "createTaskWorkspaces",
      values: [
        ["task_batch", "task_child_0", "task_child_1"],
        DEFAULT_WORKSPACE,
      ],
    });

    harness.utility.emit(utilityBatchEvent());
    await settleIpc();
    expect(harness.sender.sent).toEqual([]);
    await expect(handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    })).resolves.toEqual({
      ok: true,
      value: { batch_id: "task_batch" },
    });
    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.batchSubscribe,
      value: { activity: batchActivity(), batch_id: "task_batch" },
    }]);
    await expect(handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    })).resolves.toMatchObject({ ok: true });
    expect(harness.sender.sent.at(-1)).toEqual({
      channel: ipcChannels.batchSubscribe,
      value: { activity: batchActivity(), batch_id: "task_batch" },
    });
    expect(harness.sender.sent).toHaveLength(2);

    harness.utility.emit(utilityBatchEvent(batchActivity("completed")));
    harness.utility.emit(utilityBatchEvent(batchActivity("completed")));
    harness.utility.emit(utilityBatchEvent(batchActivity("running")));
    await settleIpc();
    expect(harness.sender.sent).toHaveLength(3);
    expect(harness.sender.sent.at(-1)).toEqual({
      channel: ipcChannels.batchSubscribe,
      value: { activity: batchActivity("completed"), batch_id: "task_batch" },
    });
    await expect(handlerFor(harness, ipcChannels.batchCancel)(harness.event, {
      batch_id: "task_batch",
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
  });

  it("allows only the live owning sender to cancel a Batch", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.batchStart)(harness.event, { input: BATCH_INPUT, workspace: DEFAULT_WORKSPACE });

    const other = { sender: new FakeSender(), senderFrame: harness.frame };
    await expect(handlerFor(harness, ipcChannels.batchCancel)(other, {
      batch_id: "task_batch",
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    await expect(handlerFor(harness, ipcChannels.batchCancel)(harness.event, {
      batch_id: "task_batch",
    })).resolves.toEqual({
      ok: true,
      value: { batch_id: "task_batch" },
    });
    expect(harness.utility.commands.map((command) => command.type)).toEqual([
      "batch.start",
      "batch.cancel",
    ]);
  });

  it("revokes Batch projection on navigation without cancelling background execution", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.batchStart)(harness.event, { input: BATCH_INPUT, workspace: DEFAULT_WORKSPACE });
    await handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    });

    harness.frame.frameToken = "frame-token-2";
    harness.senderLifecycle.emitNavigation(harness.sender);
    harness.utility.emit(utilityBatchEvent(batchActivity("completed")));
    await settleIpc();
    expect(harness.sender.sent).toEqual([]);
    expect(harness.utility.commands.map((command) => command.type)).toEqual([
      "batch.start",
    ]);
    await expect(handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    })).resolves.toMatchObject({ ok: false });
  });

  it("fails every owned Batch once when Utility becomes ready again", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.batchStart)(harness.event, { input: BATCH_INPUT, workspace: DEFAULT_WORKSPACE });
    await handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    });
    harness.utility.emit(utilityBatchEvent());
    await settleIpc();

    harness.utility.emit({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "health.ready",
    });
    harness.utility.emit(utilityBatchEvent(batchActivity("completed")));
    await settleIpc();

    expect(harness.sender.sent).toHaveLength(2);
    expect(harness.sender.sent.at(-1)).toMatchObject({
      channel: ipcChannels.batchSubscribe,
      value: {
        activity: {
          error: { code: "TASK_INTERRUPTED", retryable: false },
          phase: "failed",
        },
        batch_id: "task_batch",
      },
    });
    expect(JSON.stringify(harness.sender.sent.at(-1))).not.toMatch(/output|topic|path/iu);
  });

  it("keeps a Utility-recovered Agent Batch active across readiness", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.batchStart)(harness.event, {
      input: BATCH_INPUT,
      workspace: DEFAULT_WORKSPACE,
    });
    await handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    });
    harness.utility.emit(utilityBatchEvent());
    await settleIpc();

    harness.utility.emit({
      recovered_batch_ids: ["task_batch"],
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "health.ready",
    });
    harness.utility.emit(utilityBatchEvent(batchActivity("completed")));
    await settleIpc();

    expect(harness.sender.sent.at(-1)).toMatchObject({
      channel: ipcChannels.batchSubscribe,
      value: { activity: { phase: "completed" }, batch_id: "task_batch" },
    });
    expect(harness.sender.sent.some(({ value }) =>
      JSON.stringify(value).includes("TASK_INTERRUPTED")
    )).toBe(false);
  });

  it("rolls back failed Batch dispatch and rejects untrusted Batch starts", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    harness.utility.requestFailure = new Error("utility transport failed");
    registerIpcHandlers(harness.dependencies);

    await expect(handlerFor(harness, ipcChannels.batchStart)(harness.event, {
      input: BATCH_INPUT,
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toMatchObject({ ok: false });
    await expect(handlerFor(harness, ipcChannels.batchSubscribe)(harness.event, {
      batch_id: "task_batch",
    })).resolves.toMatchObject({ ok: false });
    expect(harness.effects.projectCalls.map(({ method }) => method)).toEqual([
      "createTaskWorkspaces",
      "deleteTaskWorkspaces",
    ]);
    const receipt = harness.effects.projectCalls[1]?.values[0] as object;
    expect(Reflect.ownKeys(receipt)).toEqual([]);
    expect(JSON.stringify(receipt)).toBe("{}");
    await expect(handlerFor(harness, ipcChannels.batchStart)({
      sender: harness.sender,
      senderFrame: undefined,
    }, { input: BATCH_INPUT, workspace: DEFAULT_WORKSPACE })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
  });

  it("awaits batch root and child workspaces before Utility transfer", async () => {
    const harness = createHarness({ ready: true });
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
    const trace: string[] = [];
    const created = deferred<Awaited<ReturnType<
      typeof harness.dependencies.project.createTaskWorkspaces
    >>>();
    harness.dependencies.project.createTaskWorkspaces = async (ids) => {
      trace.push(`workspace:${ids.join(",")}:start`);
      const result = await created.promise;
      trace.push("workspace:end");
      return result;
    };
    harness.utility.request = (command) => {
      trace.push(`utility:${command.type}`);
      harness.utility.commands.push(command);
    };
    registerIpcHandlers(harness.dependencies);

    const pending = handlerFor(harness, ipcChannels.batchStart)(harness.event, {
      input: BATCH_INPUT,
      workspace: DEFAULT_WORKSPACE,
    });
    await settleIpc();
    expect(trace).toEqual([
      "workspace:task_batch,task_child_0,task_child_1:start",
    ]);
    created.resolve(Object.freeze(Object.create(null)) as never);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(trace).toEqual([
      "workspace:task_batch,task_child_0,task_child_1:start",
      "workspace:end",
      "utility:batch.start",
    ]);
  });

  it("retains every persisted batch workspace after Utility acceptance and a later failure", async () => {
    const storageRoot = await mkdtemp(join(tmpdir(), "onepix-batch-workspaces-"));
    const tasksRoot = join(storageRoot, "tasks");
    const projectsRoot = join(storageRoot, "projects");
    const taskIds = ["task_batch", "task_child_0", "task_child_1"];
    const trace: string[] = [];
    const accepted = deferred<void>();
    try {
      const workspaces = new FsTaskWorkspaceStore(tasksRoot);
      const service = new ProjectService({
        clock: { now: () => new Date("2026-08-13T00:00:00.000Z") },
        files: {
          registerRoot: async () => { throw Error("Unrelated registration forbidden"); },
          verifyRoot: async () => { throw Error("Unrelated root verification forbidden"); },
          deleteAgentReferenceIfOwned: async () => undefined,
          planningFileSource: async () => { throw Error("Planning source not configured in this unrelated fixture"); },
          invalidateScope: () => undefined,
          list: vi.fn(),
          openFolder: vi.fn(),
          preview: vi.fn(),
          reference: vi.fn(),
          referenceForAgent: vi.fn(),
        },
        mutationLease: {
          withLease: async (_projectId, operation) => await operation({
            signal: new AbortController().signal,
            verifyActive: async () => undefined,
          }),
        },
        nextProjectId: () => PROJECT_ID,
        nextSelectionId: () => `project_selection_${"s".repeat(26)}`,
        picker: { showOpenDialog: vi.fn() },
        projects: new FsProjectRepository(projectsRoot),
        workspaces,
      });
      const harness = createHarness({ ready: true });
      harness.dependencies.nextTaskId = () => taskIds.shift() ?? "task_extra";
      harness.dependencies.project.createTaskWorkspaces = async (ids, workspace) => {
        trace.push(`workspace:${ids.join(",")}:start`);
        const receipt = await service.createTaskWorkspaces(ids, workspace!);
        trace.push("workspace:persisted");
        return receipt;
      };
      harness.dependencies.project.deleteTaskWorkspaces = async (receipt) => {
        trace.push("workspace:rollback");
        await service.deleteTaskWorkspaces(receipt);
      };
      harness.utility.request = (command) => {
        trace.push(`utility:${command.type}:accepted`);
        harness.utility.commands.push(command);
        accepted.resolve();
      };
      registerIpcHandlers(harness.dependencies);

      const response = await handlerFor(harness, ipcChannels.batchStart)(harness.event, {
        input: BATCH_INPUT,
        workspace: DEFAULT_WORKSPACE,
      });
      await accepted.promise;
      harness.utility.emit({ type: "late.invalid" });
      await settleIpc();

      expect(response).toMatchObject({ ok: true });
      expect(trace).toEqual([
        "workspace:task_batch,task_child_0,task_child_1:start",
        "workspace:persisted",
        "utility:batch.start:accepted",
      ]);
      for (const taskId of ["task_batch", "task_child_0", "task_child_1"] as const) {
        await expect(workspaces.load(taskId)).resolves.toMatchObject({ task_id: taskId });
      }
      expect(trace).not.toContain("workspace:rollback");
    } finally {
      await rm(storageRoot, { force: true, recursive: true });
    }
  });

  it.each(["navigation", "destroy"] as const)(
    "rejects a stale %s sender after a deferred project operation without leaking its value",
    async (lifecycle) => {
      const harness = createHarness();
      const listed = deferred<readonly typeof PROJECT_SUMMARY[]>();
      harness.dependencies.project.list = () => listed.promise;
      registerIpcHandlers(harness.dependencies);

      const pending = handlerFor(harness, ipcChannels.projectList)(
        harness.event,
        {},
      );
      await settleIpc();
      if (lifecycle === "navigation") {
        harness.frame.frameToken = "stale-frame-token";
        harness.senderLifecycle.emitNavigation(harness.sender);
      } else {
        harness.senderLifecycle.emitDestroyed(harness.sender);
      }
      listed.resolve([{ ...PROJECT_SUMMARY, display_name: "/private/hidden" }]);

      const response = await pending;
      expect(response).toMatchObject({ ok: false });
      expect(JSON.stringify(response)).not.toContain("/private/hidden");
      expect(harness.sender.sent).toEqual([]);
    },
  );

  it("cancels relocation after sender destruction while its folder picker is pending", async () => {
    const harness = createHarness();
    const pickerEntered = deferred<void>();
    const pickerReturned = deferred<void>();
    let mutations = 0;
    let releases = 0;
    let observedSignal: AbortSignal | undefined;
    harness.dependencies.project.relocate = async (
      _projectId,
      _expectedRevision,
      signal,
    ) => {
      observedSignal = signal;
      try {
        pickerEntered.resolve();
        await pickerReturned.promise;
        if (signal?.aborted) throw signal.reason;
        mutations += 1;
        return { ...PROJECT_SUMMARY, revision: 1 };
      } finally {
        releases += 1;
      }
    };
    registerIpcHandlers(harness.dependencies);

    const pending = handlerFor(harness, ipcChannels.projectRelocate)(
      harness.event,
      { expected_revision: 0, project_id: PROJECT_ID },
    );
    await pickerEntered.promise;
    harness.senderLifecycle.emitDestroyed(harness.sender);
    pickerReturned.resolve();

    await expect(pending).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(observedSignal?.aborted).toBe(true);
    expect(mutations).toBe(0);
    expect(releases).toBe(1);
    expect(harness.sender.sent).toEqual([]);
  });

  it("cancels relocation after sender destruction while native lease acquisition waits", async () => {
    const harness = createHarness();
    const leaseWaiting = deferred<void>();
    const leaseAcquired = deferred<void>();
    let mutations = 0;
    let releases = 0;
    let observedSignal: AbortSignal | undefined;
    harness.dependencies.project.relocate = async (
      _projectId,
      _expectedRevision,
      signal,
    ) => {
      observedSignal = signal;
      leaseWaiting.resolve();
      await leaseAcquired.promise;
      try {
        if (signal?.aborted) throw signal.reason;
        mutations += 1;
        return { ...PROJECT_SUMMARY, revision: 1 };
      } finally {
        releases += 1;
      }
    };
    registerIpcHandlers(harness.dependencies);

    const pending = handlerFor(harness, ipcChannels.projectRelocate)(
      harness.event,
      { expected_revision: 0, project_id: PROJECT_ID },
    );
    await leaseWaiting.promise;
    harness.senderLifecycle.emitDestroyed(harness.sender);
    await settleIpc();
    expect(mutations).toBe(0);
    expect(releases).toBe(0);
    leaseAcquired.resolve();

    await expect(pending).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(observedSignal?.aborted).toBe(true);
    expect(mutations).toBe(0);
    expect(releases).toBe(1);
    expect(harness.sender.sent).toEqual([]);
  });

  it("does not undo a linearized removal when destruction occurs before response", async () => {
    const harness = createHarness();
    const mutated = deferred<void>();
    const respond = deferred<void>();
    let invalidations = 0;
    let mutations = 0;
    let releases = 0;
    let observedSignal: AbortSignal | undefined;
    harness.dependencies.project.remove = async (
      _projectId,
      _expectedRevision,
      signal,
    ) => {
      observedSignal = signal;
      try {
        mutations += 1;
        invalidations += 1;
        mutated.resolve();
        await respond.promise;
        return { removed: true };
      } finally {
        releases += 1;
      }
    };
    registerIpcHandlers(harness.dependencies);

    const pending = handlerFor(harness, ipcChannels.projectRemove)(
      harness.event,
      { expected_revision: 0, project_id: PROJECT_ID },
    );
    await mutated.promise;
    harness.senderLifecycle.emitDestroyed(harness.sender);
    respond.resolve();

    await expect(pending).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(observedSignal?.aborted).toBe(true);
    expect(mutations).toBe(1);
    expect(invalidations).toBe(1);
    expect(releases).toBe(1);
    expect(harness.sender.sent).toEqual([]);
  });

  it.each(["navigation", "destroy"] as const)(
    "rejects a stale %s sender after deferred project resource forwarding",
    async (lifecycle) => {
      const harness = createHarness();
      const referenced = deferred<{
        readonly display_name: string;
        readonly resource: typeof PREPARED_VIDEO_RESOURCE;
      }>();
      harness.dependencies.project.referenceFile = () => referenced.promise;
      registerIpcHandlers(harness.dependencies);
      await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
      const pending = handlerFor(harness, ipcChannels.projectFileReference)(
        harness.event,
        {
          node_id: PROJECT_NODE_ID,
          scope: { kind: "project", project_id: PROJECT_ID },
          task_id: "task_1",
        },
      );
      await settleIpc();
      if (lifecycle === "navigation") {
        harness.frame.frameToken = "stale-frame-token";
        harness.senderLifecycle.emitNavigation(harness.sender);
      } else {
        harness.senderLifecycle.emitDestroyed(harness.sender);
      }
      referenced.resolve({
        display_name: "/private/hidden.mp4",
        resource: PREPARED_VIDEO_RESOURCE,
      });

      const response = await pending;
      expect(response).toMatchObject({ ok: false });
      expect(JSON.stringify(response)).not.toContain("/private/hidden.mp4");
      expect(harness.sender.sent).toEqual([]);
    },
  );

  it.each(["navigation", "destroy"] as const)(
    "rejects stale %s sender original import without exposing or deleting the document",
    async (lifecycle) => {
      const harness = createHarness();
      const referenced = deferred<ImportedPlanningDocument>();
      const started = deferred<AbortSignal>();
      const owner = Object.freeze({ owner_id: `controlled_import_${lifecycle}`, owner_token: "c".repeat(64) });
      const draftRequests: unknown[] = [], importRequests: unknown[] = [], sourceRequests: unknown[] = [];
      const operationId = `controlled_original_${lifecycle}`;
      harness.dependencies.project.planningFileSource = async (scope, nodeId) => {
        sourceRequests.push({ scope, nodeId });
        return { node_id: nodeId, scope: { kind: "global" as const }, proof: "a".repeat(64), read: async () => ({ bytes: new TextEncoder().encode("Preserved controlled source"), display_name: "hidden.txt", scope: "user:global" as const }) };
      };
      Object.assign(harness.dependencies.agent, { documentImport: {
        ...unavailablePlanningInputFixture,
        async beginDraft(request) { draftRequests.push(request); return owner; },
        async importProjectDocument(request, source, signal = new AbortController().signal) {
          importRequests.push(request);
          if (!("bind" in source)) throw Error("Main must provide the original lazy source");
          await source.bind();
          started.resolve(signal);
          return referenced.promise;
        },
      } } satisfies Pick<IpcHandlerDependencies["agent"], "documentImport">);
      registerIpcHandlers(harness.dependencies);
      const pending = handlerFor(harness, ipcChannels.projectFileAgentReference)(harness.event, {
        node_id: PROJECT_NODE_ID, scope: { kind: "global" },
        workspace: DEFAULT_WORKSPACE, operation_id: operationId,
      });
      const signal = await started.promise;
      expect(draftRequests).toEqual([{ workspace: DEFAULT_WORKSPACE }]);
      expect(importRequests).toEqual([{ owner, operation_id: operationId }]);
      expect(sourceRequests).toEqual([{ scope: { kind: "global" }, nodeId: PROJECT_NODE_ID }]);
      expect(signal.aborted).toBe(false);
      if (lifecycle === "navigation") {
        harness.frame.frameToken = "stale-frame-token";
        harness.senderLifecycle.emitNavigation(harness.sender);
      } else {
        harness.senderLifecycle.emitDestroyed(harness.sender);
      }
      expect(signal.aborted).toBe(true);
      // Pure import result/receipt DTO: this controlled port is not persisted host admission.
      const ingested = ingestAgentDocument({ bytes: new TextEncoder().encode("Preserved controlled source"), display_name: "hidden.txt", document_id: "doc_private", scope: "user:global" });
      const imported: ImportedPlanningDocument = { ...ingested, receipt: {
        schema_version: 1, owner_id: owner.owner_id, operation_id: operationId,
        document_id: ingested.document_id, display_label: ingested.display_label,
        scope: ingested.scope, source_sha256: ingested.source_sha256,
        import_input: { kind: "project_file", request_digest: "d".repeat(64), source_node: PROJECT_NODE_ID, source_scope: { kind: "global" }, source_proof: "a".repeat(64) },
        chunks: ingested.chunks.map(chunk => ({ chunk_id: chunk.chunk_id, content_digest: chunk.content_sha256, display_label: chunk.label, byte_length: new TextEncoder().encode(chunk.content).byteLength })),
        receipt_digest: "f".repeat(64),
      } };
      const originalResult = structuredClone(imported);
      referenced.resolve(imported);
      const response = await pending;
      expect(response).toMatchObject({ ok: false });
      expect(JSON.stringify(response)).not.toContain("doc_private");
      expect(harness.effects.projectCalls.filter(call => call.method === "deleteAgentReferenceIfOwned")).toEqual([]);
      expect(harness.sender.sent).toEqual([]);
      expect(response).toMatchObject({ error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" } });
      expect(JSON.stringify(response)).not.toMatch(/hidden|private|controlled_import/u);
      expect(imported).toEqual(originalResult);
    },
  );

  it("routes project methods only after trusted-sender and strict-request validation", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);

    await expect(handlerFor(harness, ipcChannels.projectList)(
      { sender: harness.sender, senderFrame: undefined },
      {},
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
    await expect(handlerFor(harness, ipcChannels.projectRename)(harness.event, {
      display_name: "项目",
      expected_revision: 0,
      project_id: PROJECT_ID,
      root_path: "/private/project",
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.effects.projectCalls).toEqual([]);

    await expect(handlerFor(harness, ipcChannels.projectList)(harness.event, {}))
      .resolves.toEqual({ ok: true, value: { projects: [PROJECT_SUMMARY] } });
    expect(harness.effects.projectCalls).toEqual([{ method: "list", values: [] }]);
  });

  it("keeps compose imports in their selected workspace and consumes a separate production lease once", async () => {
    const h = createHarness({ ready: true });
    const calls: unknown[] = [];
    h.dependencies.productionManifest = async request => {
      calls.push(request);
      return { status: "ready", ready: true };
    };
    let next = 0;
    h.dependencies.nextTaskId = () => "task_" + (++next);
    registerIpcHandlers(h.dependencies);
    const prepare = handlerFor(h, ipcChannels.taskPrepare);
    const reference = handlerFor(h, ipcChannels.projectFileReference);
    const run = handlerFor(h, ipcChannels.productionManifest);
    const scope = { kind: "project", project_id: PROJECT_ID };
    const file = { node_id: PROJECT_NODE_ID, task_id: "task_1", scope, purpose: "compose" };
    await prepare(h.event, {});
    await expect(reference(h.event, file)).resolves.toMatchObject({ ok: true, value: { resource: PREPARED_VIDEO_RESOURCE } });
    expect(h.effects.projectCalls).toContainEqual({ method: "createTaskWorkspaces", values: [
      ["task_1"], expect.objectContaining({ output_policy: "project", project_id: PROJECT_ID }),
    ] });
    await expect(reference(h.event, file)).resolves.toMatchObject({ ok: false });
    const request = {
      action: "preflight", pipeline_id: "creation.compose", task_id: "task_2",
      workspace: { output_policy: "project", project_id: PROJECT_ID, display_title: "Episode" },
      input: { width: 854, height: 480, fps: { numerator: 24, denominator: 1 },
        clips: [{ shot_id: "14", video: PREPARED_VIDEO_RESOURCE, source_start_frame: 0, duration_frames: 264 }] },
    };
    await expect(run(h.event, request)).resolves.toMatchObject({ ok: false });
    await prepare(h.event, {});
    await expect(run(h.event, request)).resolves.toMatchObject({ ok: true });
    const start = { ...request, action: "start" };
    await expect(run(h.event, start)).resolves.toMatchObject({ ok: true });
    await expect(run(h.event, start)).resolves.toMatchObject({ ok: false });
    expect(calls).toEqual([request, start]);
  });

  it("launches a project browser only for an explicit trusted preview and returns no active document", async () => {
    const h = createHarness();
    const opens: unknown[] = [];
    registerIpcHandlers({...h.dependencies, async openProjectBrowser(sender, input, signal) {
      expect(sender).toBe(h.sender);
      expect(signal.aborted).toBe(false);
      opens.push(input);
    }});
    const request = {node_id:PROJECT_NODE_ID, scope:{kind:"project",project_id:PROJECT_ID}};
    const preview = handlerFor(h, ipcChannels.projectFilePreview);
    await expect(preview(h.event, request)).resolves.toMatchObject({ok:true,value:{kind:"unsupported"}});
    await expect(preview(h.event, {...request,view:"browser",url:"file:///tmp"})).resolves.toMatchObject({ok:false});
    await expect(preview({...h.event,senderFrame:{}}, {...request,view:"browser"})).resolves.toMatchObject({ok:false});
    expect(opens).toEqual([]);
    await expect(preview(h.event, {...request,view:"browser"})).resolves.toMatchObject({ok:true,value:{kind:"browser",schema_version:1}});
    expect(opens).toEqual([request]);
  });

  it("binds project file references to the current prepared-task lease", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const request = {
      node_id: PROJECT_NODE_ID,
      scope: { kind: "project" as const, project_id: PROJECT_ID },
      task_id: "task_1",
    };

    await expect(handlerFor(harness, ipcChannels.projectFileReference)(
      { sender: new FakeSender(), senderFrame: harness.frame },
      request,
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.effects.projectCalls).toEqual([]);

    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    await expect(handlerFor(harness, ipcChannels.projectFileReference)(
      harness.event,
      request,
    )).resolves.toMatchObject({
      ok: true,
      value: { resource: PREPARED_VIDEO_RESOURCE },
    });
    expect(harness.effects.projectCalls).toEqual([{
      method: "referenceFile",
      values: [request.scope, PROJECT_NODE_ID, "task_1"],
    }]);
    await expect(handlerFor(harness, ipcChannels.projectFileReference)(harness.event, {...request,purpose:"wan-video"}))
      .resolves.toMatchObject({ok:true,value:{resource:PREPARED_VIDEO_RESOURCE}});
    expect(harness.effects.projectCalls.at(-1)).toEqual({method:"referenceFile",values:[request.scope,PROJECT_NODE_ID,"task_1","wan-video"]});
  });

  it("preserves only sanitized project conflict codes across IPC", async () => {
    const harness = createHarness();
    harness.dependencies.project.rename = async () => {
      throw Object.assign(new Error("/private/project"), {
        code: "PROJECT_CONFLICT",
      });
    };
    registerIpcHandlers(harness.dependencies);

    const response = await handlerFor(harness, ipcChannels.projectRename)(
      harness.event,
      {
        display_name: "项目",
        expected_revision: 0,
        project_id: PROJECT_ID,
      },
    );

    expect(response).toEqual({
      error: { code: "PROJECT_CONFLICT", message: "Project operation failed" },
      ok: false,
    });
    expect(JSON.stringify(response)).not.toContain("/private/project");
  });

  it("reports Main-only subscription ownership across sender navigation", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);

    expect(registration.debugSnapshot()).toEqual({
      activeAgentSubscriptions: 0,
      activeBatchSubscriptions: 0,
      activeSenders: 0,
      activeTaskSubscriptions: 0,
    });
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });
    expect(registration.debugSnapshot()).toEqual({
      activeAgentSubscriptions: 0,
      activeBatchSubscriptions: 0,
      activeSenders: 1,
      activeTaskSubscriptions: 1,
    });

    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(registration.debugSnapshot()).toEqual({
      activeAgentSubscriptions: 0,
      activeBatchSubscriptions: 0,
      activeSenders: 0,
      activeTaskSubscriptions: 0,
    });
  });

  it("derives routes from ipcContract and disposes only handlers it owns", () => {
    const harness = createHarness();
    const registration = registerIpcHandlers(harness.dependencies);
    const owned = new Map(harness.ipcMain.handlers);

    expect([...owned.keys()].sort()).toEqual(
      Object.keys(ipcContract)
        .filter((channel) => channel !== ipcChannels.updatesStatus)
        .sort(),
    );
    registration.dispose();
    registration.dispose();
    expect(harness.ipcMain.handlers).toEqual(new Map());

    const foreign = async () => ({ ok: true, value: {} });
    harness.ipcMain.handlers.set(ipcChannels.healthGet, foreign);
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC handler registration failed");
    expect(harness.ipcMain.handlers.get(ipcChannels.healthGet)).toBe(foreign);
    expect(harness.ipcMain.handlers.size).toBe(1);
  });

  it("keeps the active registration when replacement fails without duplicate Utility ingress", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const original = new Map(harness.ipcMain.handlers);
    harness.ipcMain.failExchangeAt = ipcChannels.taskStart;

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC handler registration failed");
    expect(harness.ipcMain.handlers).toEqual(original);
    expect(harness.utility.listeners.size).toBe(1);
    expect(await handlerFor(harness, ipcChannels.healthGet)(harness.event, {})).toEqual({
      ok: true,
      value: {},
    });
  });

  it("treats a forward exchange throw as no mutation and rolls back only prior swaps", () => {
    const harness = createHarness();
    harness.ipcMain.forwardThrowAt = ipcChannels.healthGet;

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow(
      "IPC handler registration failed",
    );
    expect(harness.ipcMain.handlers).toEqual(new Map());
    expect(harness.utility.listeners.size).toBe(0);
  });

  it("retains failed rollback ownership and blocks registration until recovery", () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const original = new Map(harness.ipcMain.handlers);
    harness.ipcMain.failExchangeAt = ipcChannels.taskStart;
    harness.ipcMain.rollbackFailure = {
      channel: ipcChannels.settingsGet,
      remaining: 2,
      target: original.get(ipcChannels.settingsGet),
    };

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow(
      "IPC handler registration failed",
    );
    const subscribeCalls = harness.utility.subscribeCalls;
    harness.ipcMain.failExchangeAt = undefined;
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC cleanup pending");
    expect(harness.utility.subscribeCalls).toBe(subscribeCalls);

    harness.ipcMain.rollbackFailure.remaining = 0;
    expect(() => registerIpcHandlers(harness.dependencies)).not.toThrow();
    expect(harness.utility.listeners.size).toBe(1);
  });

  it("retains failed-install Utility unsubscribe work in the adapter barrier", () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    harness.ipcMain.failExchangeAt = ipcChannels.taskStart;
    harness.utility.failUnsubscribe = true;

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow(
      "IPC handler registration failed",
    );
    const subscribeCalls = harness.utility.subscribeCalls;
    harness.ipcMain.failExchangeAt = undefined;
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC cleanup pending");
    expect(harness.utility.subscribeCalls).toBe(subscribeCalls);

    harness.utility.failUnsubscribe = false;
    expect(() => registerIpcHandlers(harness.dependencies)).not.toThrow();
    expect(harness.utility.listeners.size).toBe(1);
  });

  it("makes replaced and disposed captured handlers unavailable before side effects", async () => {
    const harness = createHarness();
    const first = registerIpcHandlers(harness.dependencies);
    const stale = handlerFor(harness, ipcChannels.settingsGet);
    const second = registerIpcHandlers(harness.dependencies);

    expect(await stale(harness.event, {})).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.effects.settingsGet).toBe(0);
    first.dispose();
    expect(await handlerFor(harness, ipcChannels.settingsGet)(harness.event, {})).toEqual({
      ok: true,
      value: { settings: { theme: "dark" } },
    });

    const captured = handlerFor(harness, ipcChannels.settingsGet);
    second.dispose();
    expect(await captured(harness.event, {})).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.effects.settingsGet).toBe(1);
  });

  it("exposes path-free cache status and clear routes", async () => {
    const harness = createHarness();
    let clearCalls = 0;
    registerIpcHandlers({
      ...harness.dependencies,
      cacheService: {
        clear: async () => {
          clearCalls += 1;
          return { cleared: true, removed: { bytes: 12, entries: 3 } };
        },
        status: async () => ({ bytes: 12, entries: 3 }),
      },
    });

    await expect(handlerFor(harness, ipcChannels.storageCacheStatus)(harness.event, {}))
      .resolves.toEqual({ ok: true, value: { bytes: 12, entries: 3 } });
    await expect(handlerFor(harness, ipcChannels.storageCacheClear)(harness.event, {}))
      .resolves.toEqual({
        ok: true,
        value: { cleared: true, removed: { bytes: 12, entries: 3 } },
      });
    expect(clearCalls).toBe(1);
    await expect(handlerFor(harness, ipcChannels.storageCacheClear)(
      harness.event,
      { path: "/private/cache" },
    )).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(clearCalls).toBe(1);
  });

  it("retains successful-disposal route and unsubscribe cleanup in the adapter barrier", async () => {
    const harness = createHarness();
    const registration = registerIpcHandlers(harness.dependencies);
    const captured = handlerFor(harness, ipcChannels.settingsGet);
    harness.ipcMain.releaseFailures.set(ipcChannels.settingsGet, 2);
    harness.utility.failUnsubscribe = true;

    registration.dispose();
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).toBe(captured);
    expect(await captured(harness.event, {})).toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });

    const subscribeCalls = harness.utility.subscribeCalls;
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC cleanup pending");
    expect(harness.utility.subscribeCalls).toBe(subscribeCalls);
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).toBe(captured);

    harness.utility.failUnsubscribe = false;
    harness.ipcMain.releaseFailures.set(ipcChannels.settingsGet, 0);
    expect(() => registerIpcHandlers(harness.dependencies)).not.toThrow();
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).not.toBe(captured);
  });

  it("gates sender, request, and Utility health before service or Utility side effects", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);

    const select = handlerFor(harness, ipcChannels.resourceSelect);
    expect(await select({ sender: harness.sender, senderFrame: {} }, {
      kind: "audio",
      task_id: "task_1",
    })).toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
    expect(harness.effects.resourceSelect).toHaveLength(0);
    const hostileEvent = Object.defineProperty(
      { sender: harness.sender },
      "senderFrame",
      {
        get() {
          throw new Error("hostile sender frame getter");
        },
      },
    );
    await expect(select(hostileEvent, {
      kind: "audio",
      task_id: "task_1",
    })).resolves.toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
    expect(harness.effects.resourceSelect).toHaveLength(0);

    const settings = handlerFor(harness, ipcChannels.settingsUpdate);
    expect(await settings(harness.event, { settings: {}, unexpected: "secret" })).toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.effects.settingsUpdate).toBe(0);

    const start = handlerFor(harness, ipcChannels.taskStart);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});
    expect(await start(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).toEqual({
      error: { code: "DESKTOP_FOUNDATION_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.utility.commands).toEqual([]);

    expect(await handlerFor(harness, ipcChannels.healthGet)(harness.event, {})).toEqual({
      error: { code: "DESKTOP_FOUNDATION_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
  });

  it("validates constructed Utility commands before the request side effect", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const start = handlerFor(harness, ipcChannels.taskStart);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});

    expect(await start(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    }))
      .toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands).toHaveLength(1);
    expect(utilityCommandSchema.safeParse(harness.utility.commands[0]).success).toBe(true);
    expect(harness.utility.commands[0]).toMatchObject({ input: STANDARD_PIPELINE_REQUEST });

    expect(await start(harness.event, {
      input: { input: PIPELINE_REQUEST, schema_version: 1 },
      task_id: "task_1",
    })).toMatchObject({ error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" }, ok: false });
    expect(harness.utility.commands).toHaveLength(1);

    const invalid = createHarness({ ready: true });
    registerIpcHandlers(invalid.dependencies);
    await handlerFor(invalid, ipcChannels.taskPrepare)(invalid.event, {});
    invalid.dependencies.nextRequestId = () => "";
    expect(
      await handlerFor(invalid, ipcChannels.taskStart)(invalid.event, {
        input: STANDARD_PIPELINE_REQUEST,
        task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
      }),
    ).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_COMMAND", message: "Request failed" },
      ok: false,
    });
    expect(invalid.utility.commands).toEqual([]);
  });

  it("validates success responses and sanitizes service failures", async () => {
    const harness = createHarness();
    harness.dependencies.settingsService.get = async () => ({ unsupported: new Date() });
    harness.dependencies.settingsService.update = async () => {
      throw new Error("/private/settings provider-secret");
    };
    registerIpcHandlers(harness.dependencies);

    expect(await handlerFor(harness, ipcChannels.settingsGet)(harness.event, {})).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_RESPONSE", message: "Request failed" },
      ok: false,
    });
    const failureResponse = await handlerFor(harness, ipcChannels.settingsUpdate)(
      harness.event,
      { settings: { theme: "dark" } },
    );
    expect(failureResponse).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_INTERNAL", message: "Request failed" },
      ok: false,
    });
    expect(JSON.stringify(failureResponse)).not.toMatch(/private|provider-secret/);
  });

  it("never returns provider secrets from settings handlers", async () => {
    const harness = createHarness();
    harness.dependencies.settingsService.get = async () => ({
      api_key: "get-api-secret",
      api_key_configured: true,
      nested: {
        label: "ordinary",
        refresh_token: "get-refresh-secret",
      },
      provider_url: "https://api.onepix.invalid",
    });
    harness.dependencies.settingsService.update = async () => ({
      Authorization: "Bearer update-secret",
      api_key: "update-api-secret",
      api_key_configured: true,
      provider_url: "https://updated.onepix.invalid",
    });
    registerIpcHandlers(harness.dependencies);

    const loaded = await handlerFor(harness, ipcChannels.settingsGet)(harness.event, {});
    const updated = await handlerFor(harness, ipcChannels.settingsUpdate)(
      harness.event,
      { settings: { theme: "dark" } },
    );

    expect(loaded).toEqual({
      ok: true,
      value: {
        settings: {
          api_key_configured: true,
          nested: { label: "ordinary" },
          provider_url: "https://api.onepix.invalid",
        },
      },
    });
    expect(updated).toEqual({
      ok: true,
      value: {
        settings: {
          api_key_configured: true,
          provider_url: "https://updated.onepix.invalid",
        },
      },
    });
    expect(JSON.stringify({ loaded, updated })).not.toMatch(
      /get-api-secret|get-refresh-secret|update-secret|update-api-secret/,
    );
  });

  it("rejects nested sensitive ordinary settings before service side effects", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const update = handlerFor(harness, ipcChannels.settingsUpdate);
    const unsafeSettings = [
      { secret: "not-inspected" },
      { nested: { "API-Key": "not-inspected" } },
      { nested: [{ refresh_Token: "not-inspected" }] },
      { nested: { "database.password": "not-inspected" } },
      { "Provider Credential": "not-inspected" },
    ];

    for (const settings of unsafeSettings) {
      await expect(update(harness.event, { settings })).resolves.toEqual({
        error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST", message: "Invalid request" },
        ok: false,
      });
    }
    expect(harness.effects.settingsUpdate).toBe(0);

    await expect(update(harness.event, {
      settings: {
        api_key_configured: true,
        nested: [{ label: "ordinary" }],
        theme: "dark",
      },
    })).resolves.toEqual({
      ok: true,
      value: {
        settings: {
          api_key_configured: true,
          nested: [{ label: "ordinary" }],
          theme: "dark",
        },
      },
    });
    expect(harness.effects.settingsUpdate).toBe(1);
  });

  it("uses one contained Utility ingress and only parsed event data", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: "task_1" });

    expect(harness.utility.subscribeCalls).toBe(1);
    expect(() =>
      harness.utility.emit(
        Object.defineProperty({}, "type", {
          get() {
            throw new Error("hostile event getter");
          },
        }),
      ),
    ).not.toThrow();
    harness.utility.emit({ ...validTaskEvent, unexpected: "secret" });
    expect(harness.sender.sent).toEqual([]);

    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toEqual([
      {
        channel: ipcChannels.taskSubscribe,
        value: { event: projectedTaskEvent, task_id: "task_1" },
      },
    ]);
  });

  it("buffers a fast terminal event from task.start until the Renderer subscribes", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskPrepare)(harness.event, {});

    await expect(handlerFor(harness, ipcChannels.taskStart)(harness.event, {
      input: STANDARD_PIPELINE_REQUEST,
      task_id: "task_1",
      workspace: DEFAULT_WORKSPACE,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toEqual([]);

    await expect(handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    await settleIpc();
    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: { event: projectedTaskEvent, task_id: "task_1" },
    }]);
  });

  it("maps a strict Utility interruption into the existing task event contract", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit({
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "task.interrupted",
    });
    await settleIpc();

    expect(harness.sender.sent).toEqual([
      {
        channel: ipcChannels.taskSubscribe,
        value: {
          event: {
            action: "Utility restarting",
            event_type: "interrupted",
            progress: 0,
          },
          task_id: "task_1",
        },
      },
    ]);
  });

  it("maps a sanitized Utility task failure into the existing task event contract", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit({
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "task.failed",
    });
    await settleIpc();

    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: {
        event: {
          action: "Task failed",
          error: {
            code: "WORKFLOW_FAILED",
            message: "Task execution failed",
            retryable: false,
          },
          event_type: "failed",
          progress: 0,
        },
        task_id: "task_1",
      },
    }]);
  });

  it("accepts a new event cycle after an eligible failed task is resumed", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });
    harness.utility.emit({
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: true },
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "task.failed",
    });
    await settleIpc();

    await handlerFor(harness, ipcChannels.taskResume)(harness.event, {
      task_id: "task_1",
    });
    harness.utility.emit(validTaskEvent);
    await settleIpc();

    expect(harness.sender.sent.at(-1)).toEqual({
      channel: ipcChannels.taskSubscribe,
      value: { event: projectedTaskEvent, task_id: "task_1" },
    });
  });

  it("attaches sender-owned playback only after exact Standard output authorization", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);

    harness.utility.emit(standardCompleted());
    await settleIpc();
    expect(harness.effects.playbackAccess).toEqual([]);

    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });
    harness.utility.emit(standardCompleted());
    await settleIpc();

    expect(harness.effects.playbackAccess).toEqual([
      [FINAL_VIDEO, "final/video.mp4", 24, "task_1"],
    ]);
    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: {
        event: {
          action: "Pipeline completed",
          event_type: "completed",
          output: STANDARD_OUTPUT,
          playback: PLAYBACK_REF,
          progress: 1,
        },
        task_id: "task_1",
      },
    }]);
    expect(JSON.stringify(harness.sender.sent)).not.toMatch(
      /\/private|ActivePlaybackAccess|authorization_handle/,
    );

    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(harness.effects.playbackRevocations).toHaveLength(1);
    registration.dispose();
  });

  it("attaches sender-owned playback after exact AssetBased output authorization", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(standardCompleted(ASSET_BASED_OUTPUT));
    await settleIpc();

    expect(harness.effects.playbackAccess).toEqual([
      [FINAL_VIDEO, "final/video.mp4", 24, "task_1"],
    ]);
    expect(harness.sender.sent.at(-1)).toMatchObject({
      value: {
        event: {
          event_type: "completed",
          output: ASSET_BASED_OUTPUT,
          playback: PLAYBACK_REF,
        },
      },
    });
  });

  it("authorizes only the exact Digital Human final video publication", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(standardCompleted(DIGITAL_HUMAN_OUTPUT));
    await settleIpc();

    expect(harness.effects.playbackAccess).toEqual([
      [DIGITAL_HUMAN_FINAL_VIDEO, "video/final.mp4", 24, "task_1"],
    ]);
    expect(harness.sender.sent.at(-1)).toMatchObject({
      value: {
        event: {
          event_type: "completed",
          output: DIGITAL_HUMAN_OUTPUT,
          playback: expect.objectContaining({
            digest: DIGITAL_HUMAN_FINAL_VIDEO.digest,
            task_id: "task_1",
          }),
        },
      },
    });

    harness.utility.emit(standardCompleted({
      ...DIGITAL_HUMAN_OUTPUT,
      final_video: {
        ...DIGITAL_HUMAN_OUTPUT.final_video,
        path: "video/other.mp4",
      },
    }));
    await settleIpc();
    expect(harness.effects.playbackAccess).toHaveLength(1);
  });

  it("authorizes only the exact Image-to-Video final publication", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(standardCompleted(IMAGE_TO_VIDEO_OUTPUT));
    await settleIpc();

    expect(harness.effects.playbackAccess).toEqual([[
      IMAGE_TO_VIDEO_FINAL_VIDEO.artifact,
      "video/final.mp4",
      24,
      "task_1",
    ]]);
    expect(harness.sender.sent.at(-1)).toMatchObject({
      value: {
        event: {
          event_type: "completed",
          output: IMAGE_TO_VIDEO_OUTPUT,
          playback: expect.objectContaining({
            digest: IMAGE_TO_VIDEO_FINAL_VIDEO.artifact.digest,
            task_id: "task_1",
          }),
        },
      },
    });

    harness.utility.emit(standardCompleted({
      ...IMAGE_TO_VIDEO_OUTPUT,
      final_video: {
        ...IMAGE_TO_VIDEO_OUTPUT.final_video,
        path: "video/other.mp4",
      },
    }));
    await settleIpc();
    expect(harness.effects.playbackAccess).toHaveLength(1);
  });

  it("authorizes only the exact Action Transfer final publication", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(standardCompleted(ACTION_TRANSFER_OUTPUT));
    await settleIpc();

    expect(harness.effects.playbackAccess).toEqual([[
      ACTION_TRANSFER_OUTPUT.final_video.artifact,
      "video/final.mp4",
      24,
      "task_1",
    ]]);
    expect(harness.sender.sent.at(-1)).toMatchObject({
      value: {
        event: {
          event_type: "completed",
          output: ACTION_TRANSFER_OUTPUT,
          playback: expect.objectContaining({
            digest: ACTION_TRANSFER_OUTPUT.final_video.artifact.digest,
            task_id: "task_1",
          }),
        },
      },
    });

    harness.utility.emit(standardCompleted({
      ...ACTION_TRANSFER_OUTPUT,
      final_video: {
        ...ACTION_TRANSFER_OUTPUT.final_video,
        path: "video/other.mp4",
      },
    }));
    await settleIpc();
    expect(harness.effects.playbackAccess).toHaveLength(1);
  });

  it("keeps successful completed output when playback authorization fails", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.playbackAccess.authorize = async () => {
      throw new Error("/private/provider-secret");
    };
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(standardCompleted());
    await settleIpc();

    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: {
        event: {
          action: "Pipeline completed",
          event_type: "completed",
          output: STANDARD_OUTPUT,
          progress: 1,
        },
        task_id: "task_1",
      },
    }]);
    expect(JSON.stringify(harness.sender.sent)).not.toContain("/private/provider-secret");
  });

  it("keeps successful completed output without playback when expected final size is wrong", async () => {
    const harness = createHarness({ ready: true });
    harness.dependencies.playbackAccess.authorize = async (...values: unknown[]) => {
      harness.effects.playbackAccess.push(values);
      if (values[2] !== 24) {
        throw new Error("Playback access denied");
      }
      return { access: Object.freeze({}), playback: PLAYBACK_REF };
    };
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });
    const wrongSizeOutput = {
      ...STANDARD_OUTPUT,
      inventory: STANDARD_OUTPUT.inventory.map((item) => ({
        ...item,
        size_bytes: 25,
      })),
      size_bytes: 25,
    };

    harness.utility.emit(standardCompleted(wrongSizeOutput));
    await settleIpc();

    expect(harness.effects.playbackAccess).toEqual([
      [FINAL_VIDEO, "final/video.mp4", 25, "task_1"],
    ]);
    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: {
        event: {
          action: "Pipeline completed",
          event_type: "completed",
          output: wrongSizeOutput,
          progress: 1,
        },
        task_id: "task_1",
      },
    }]);
  });

  it("rejects cross-task pipeline and trace records without delivery or terminal poisoning", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const subscribe = handlerFor(harness, ipcChannels.taskSubscribe);
    await subscribe(harness.event, { task_id: "task_a" });
    await subscribe(harness.event, { task_id: "task_b" });

    harness.utility.emit(utilityTaskEvent("task_a", "task_b", {
      output: {
        private_output: "must-not-cross-task",
        warnings: ["must-not-cross-task"],
      },
      schema_version: 1,
      sequence: 8,
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "pipeline.completed",
    }));
    harness.utility.emit(utilityTaskEvent("task_a", "task_b", {
      detail: "must-not-cross-task",
      progress: 0.5,
      schema_version: 1,
      sequence: 6,
      stage: "produce_assets",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "stage.progress",
    }));
    harness.utility.emit(utilityTaskEvent("task_a", "task_b", {
      attributes: { private_trace: "must-not-cross-task" },
      name: "cross-task trace",
      schema_version: 1,
      sequence: 7,
      timestamp: "2026-07-12T00:00:00.000Z",
    }, "trace"));
    await settleIpc();

    expect(harness.sender.sent).toEqual([]);
    expect(harness.effects.playbackAccess).toEqual([]);

    harness.utility.emit(utilityTaskEvent("task_a", "task_a", {
      schema_version: 1,
      sequence: 1,
      stage: "setup_environment",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "stage.started",
    }));
    harness.utility.emit(utilityTaskEvent("task_b", "task_b", {
      schema_version: 1,
      sequence: 1,
      stage: "setup_environment",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "stage.started",
    }));
    await settleIpc();

    expect(harness.sender.sent.map(({ value }) =>
      (value as { task_id: string }).task_id,
    )).toEqual(["task_a", "task_b"]);
    expect(JSON.stringify(harness.sender.sent)).not.toMatch(
      /must-not-cross-task|private_output|private_trace/,
    );
  });

  it("serializes projection and authorization per task without reopening terminal state", async () => {
    const harness = createHarness({ ready: true });
    const authorization = deferred<{ access: object; playback: typeof PLAYBACK_REF }>();
    const access = Object.freeze({});
    harness.dependencies.playbackAccess.authorize = () => authorization.promise;
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(stageEvent("setup_environment"));
    harness.utility.emit(standardCompleted());
    harness.utility.emit(stageEvent("finalize", "stage.completed"));
    await settleIpc();
    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: {
        event: {
          action: "setup environment",
          event_type: "progress",
          progress: 0,
          stage: "setup_environment",
        },
        task_id: "task_1",
      },
    }]);

    authorization.resolve({ access, playback: PLAYBACK_REF });
    await settleIpc();
    await settleIpc();

    expect(harness.sender.sent.map(({ value }) =>
      (value as { event: { event_type: string } }).event.event_type,
    )).toEqual(["progress", "completed"]);
    expect(harness.sender.sent.at(-1)).toMatchObject({
      value: { event: { output: STANDARD_OUTPUT, playback: PLAYBACK_REF } },
    });
  });

  it.each(["navigation", "destruction", "disposal"] as const)(
    "revokes in-flight playback on sender %s",
    async (transition) => {
      const harness = createHarness({ ready: true });
      const authorization = deferred<{ access: object; playback: typeof PLAYBACK_REF }>();
      const access = Object.freeze({});
      harness.dependencies.playbackAccess.authorize = () => authorization.promise;
      const registration = registerIpcHandlers(harness.dependencies);
      await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
        task_id: "task_1",
      });
      harness.utility.emit(standardCompleted());
      await settleIpc();

      if (transition === "navigation") {
        harness.senderLifecycle.emitNavigation(harness.sender);
      } else if (transition === "destruction") {
        harness.senderLifecycle.emitDestroyed(harness.sender);
      } else {
        registration.dispose();
      }
      authorization.resolve({ access, playback: PLAYBACK_REF });
      await settleIpc();

      expect(harness.sender.sent).toEqual([]);
      expect(harness.effects.playbackRevocations).toEqual([access]);
    },
  );

  it("revokes prior playback when completed output is replaced", async () => {
    const harness = createHarness({ ready: true });
    const firstAccess = Object.freeze({ generation: 1 });
    const secondAccess = Object.freeze({ generation: 2 });
    const accesses = [firstAccess, secondAccess];
    harness.dependencies.playbackAccess.authorize = async () => ({
      access: accesses.shift()!,
      playback: PLAYBACK_REF,
    });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit(standardCompleted());
    await settleIpc();
    harness.utility.emit(standardCompleted());
    await settleIpc();

    expect(harness.sender.sent).toHaveLength(2);
    expect(harness.effects.playbackRevocations).toEqual([firstAccess]);
  });

  it("retains a completed tombstone across navigation and resubscription", async () => {
    const harness = createHarness({ ready: true });
    const firstAuthorization = deferred<{
      access: object;
      playback: typeof PLAYBACK_REF;
    }>();
    const firstAccess = Object.freeze({ generation: 1 });
    const replacementAccess = Object.freeze({ generation: 2 });
    let authorizationCalls = 0;
    harness.dependencies.playbackAccess.authorize = async () => {
      authorizationCalls += 1;
      return authorizationCalls === 1
        ? firstAuthorization.promise
        : { access: replacementAccess, playback: PLAYBACK_REF };
    };
    registerIpcHandlers(harness.dependencies);
    const subscribe = handlerFor(harness, ipcChannels.taskSubscribe);
    await subscribe(harness.event, { task_id: "task_1" });
    harness.utility.emit(standardCompleted());
    await settleIpc();

    harness.senderLifecycle.emitNavigation(harness.sender);
    firstAuthorization.resolve({ access: firstAccess, playback: PLAYBACK_REF });
    await settleIpc();
    await subscribe(harness.event, { task_id: "task_1" });
    harness.utility.emit(stageEvent("finalize", "stage.completed"));
    await settleIpc();

    expect(harness.sender.sent).toEqual([]);
    expect(harness.effects.playbackRevocations).toEqual([firstAccess]);

    harness.utility.emit(standardCompleted());
    await settleIpc();

    expect(harness.sender.sent).toHaveLength(1);
    expect(harness.sender.sent[0]).toMatchObject({
      value: {
        event: {
          event_type: "completed",
          playback: PLAYBACK_REF,
        },
      },
    });
  });

  it("deduplicates sender-frame-task entries and removes them on navigation or destruction", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);
    const subscribe = handlerFor(harness, ipcChannels.taskSubscribe);

    await subscribe(harness.event, { task_id: "task_1" });
    await subscribe(harness.event, { task_id: "task_1" });
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(2);
    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toHaveLength(1);

    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toHaveLength(1);

    await subscribe(harness.event, { task_id: "task_1" });
    harness.senderLifecycle.emitDestroyed(harness.sender);
    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toHaveLength(1);

    registration.dispose();
    expect(harness.utility.listeners.size).toBe(0);
  });

  it("rolls back lifecycle listeners when invalidated during watcher installation", async () => {
    const harness = createHarness({ ready: true });
    harness.senderLifecycle.invalidateDuringDestroyedRegistration = true;
    registerIpcHandlers(harness.dependencies);

    expect(
      await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
        task_id: "task_1",
      }),
    ).toMatchObject({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toEqual([]);
  });

  it("contains a throwing final destruction probe and reclaims both unpublished watchers", async () => {
    const harness = createHarness({ ready: true });
    harness.senderLifecycle.destroyProbes.push(false, new Error("final probe failed"));
    registerIpcHandlers(harness.dependencies);

    expect(
      await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
        task_id: "task_1",
      }),
    ).toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.senderLifecycle.disposeAttempts).toBe(2);
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    harness.utility.emit(validTaskEvent);
    await settleIpc();
    expect(harness.sender.sent).toEqual([]);
  });

  it("invalidates callbacks before lifecycle and Utility unsubscribe cleanup", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: "task_1" });
    harness.senderLifecycle.onDispose = () => harness.utility.emit(validTaskEvent);
    harness.utility.emitOnUnsubscribe = validTaskEvent;

    registration.dispose();
    await settleIpc();

    expect(harness.sender.sent).toEqual([]);
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    expect(harness.utility.listeners.size).toBe(0);
  });
});
it("rejects an existing-session task start when Main cannot verify its workspace ownership", async () => {
  const harness=createHarness({ready:true});
  registerIpcHandlers(harness.dependencies);
  await handlerFor(harness,ipcChannels.taskPrepare)(harness.event,{});
  const result=await handlerFor(harness,ipcChannels.taskStart)(harness.event,{input:STANDARD_PIPELINE_REQUEST,task_id:"task_1",workspace:DEFAULT_WORKSPACE,task_session_id:`task_session_${"a".repeat(26)}`});
  expect(result).toMatchObject({ok:false});
  expect(harness.utility.commands.filter(command=>command.type==="task.start")).toEqual([]);
});

it.each(["standalone", "project-task"] as const)("actual Main planning project reference %s binds a pinned node to the original owner receipt without rollback", async mode => {
  const { mkdir, writeFile, readFile } = await import("node:fs/promises");
  const { FileDocumentStore, FilePlanningAttachmentStore, FsProjectRepository, FileTaskSessionStore } = await import("@onepix/persistence");
  const { AgentDocumentGrantReader, AgentDocumentImportService } = await import("../src/main/agent-document-import-service.js");
  const { ProjectFileService } = await import("../src/main/project-file-service.js");
  const { ProjectPreviewProtocol } = await import("../src/main/project-preview-protocol.js");
  const { resolvePlanningWorkspace } = await import("../src/main/planning-workspace-resolution.js");
  const { installCleanupNativeEvidence } = await import("../../../tests/support/configuration-cleanup-native-evidence.js");
  const evidence = await installCleanupNativeEvidence("actual-main-project-reference");
  let registration: ReturnType<typeof registerIpcHandlers> | undefined;
  try {
    const root = join(evidence.path, "workspace");
    await mkdir(root);
    const sourcePath = join(root, "brief.md");
    await writeFile(sourcePath, "Actual pinned project source.");
    const documents = new FileDocumentStore(join(evidence.path, "store"));
    const attachments = new FilePlanningAttachmentStore(join(evidence.path, "store"));
    const storeRoot = join(evidence.path, "store");
    const projectIndexRoot = join(evidence.path, "project-index");
    const { taskSessionSchema } = await import("@onepix/domain");
    const projectId = `project_${"a".repeat(26)}`;
    const taskId = `task_session_${"a".repeat(26)}`;
    const projects = new FsProjectRepository(projectIndexRoot);
    const tasks = new FileTaskSessionStore(storeRoot);
    const timestamp = "2026-09-30T00:00:00Z";
    if (mode === "project-task") {
      await projects.create({ schema_version: 1, project_id: projectId, root_path: root, root_identity: await (await productEntryNativeFixture(root)).nativeSource.root(root), display_name: "Actual project", created_at: timestamp, updated_at: timestamp });
      await tasks.save(taskSessionSchema.parse({ schema_version: 1, task_session_id: taskId, project_id: projectId, display_title: "Actual project task", kind: "agent", phase: "draft", output_policy: "project", revision: 0, agent_session_ids: [], run_task_ids: [], created_at: timestamp, updated_at: timestamp }), null);
    }
    const scope = mode === "project-task" ? { kind: "project" as const, project_id: projectId } : { kind: "global" as const };
    const workspace = mode === "project-task" ? { project_id: projectId, display_title: "Plan", output_policy: "project" as const } : { display_title: "Plan", output_policy: "global" as const };
    const taskBinding = mode === "project-task" ? { task_session_id: taskId } : {};
    let nodeSequence = 0;
    const nativeBinding = await productEntryNativeFixture(root);
    const createFiles = () => new ProjectFileService({ ...nativeBinding,
      globalWorkspaceRoot: root,
      projects,
      previewProtocol: new ProjectPreviewProtocol({ ...nativeBinding, globalWorkspaceRoot: root, projects }),
      nextNodeId: () => `project_node_${String(nodeSequence++).padStart(26, "0")}`,
      agentDocuments: {
        ingest: async () => { throw Error("obsolete ingestion must not run"); },
        deleteIfOwned: async () => { throw Error("committed source must not be deleted"); },
      },
      resources: { import: async () => { throw Error("not a media resource operation"); } },
      shell: { openPath: async () => "" },
    } as ConstructorParameters<typeof ProjectFileService>[0]);
    let files = createFiles();
    const page = await files.list({ scope, parent_node_id: null, cursor: null });
    const node = page.items.find(item => item.relative_path === "brief.md")!;
    expect(node).toBeDefined();
    const imports = new AgentDocumentImportService({
      attachments, documents,
      nextOwner: () => ({ owner_id: "project_reference_owner", owner_token: "e".repeat(64) }),
      nextDocumentId: () => "actual-project-reference",
      now: () => "2026-09-30T00:00:00Z",
      resolveWorkspace: (request, signal) => resolvePlanningWorkspace({
        globalWorkspaceRoot: root, projects,
        tasks: new FileTaskSessionStore(storeRoot),
      }, request, signal),
      reader: new AgentDocumentGrantReader({
        dialog: { showOpenDialog: async () => { throw Error("project reference must not open a picker"); } },
        nextGrantId: () => `agent_grant_${"e".repeat(32)}`,
        now: () => Date.now(),
      }),
    });
    const harness = createHarness({ ready: true });
    Object.assign(harness.dependencies.agent, { documentImport: imports });
    let binds = 0;
    let reads = 0;
    Object.assign(harness.dependencies.project, {
      planningFileSource: async (requestedScope: typeof scope, nodeId: string) => {
        binds += 1;
        const source = await files.planningFileSource({ scope: requestedScope, node_id: nodeId });
        return { ...source, scope: requestedScope, read: async () => {
          reads += 1;
          return source.read();
        } };
      },
    });
    registration = registerIpcHandlers(harness.dependencies);
    const request = {
      scope, node_id: node.node_id, workspace, ...taskBinding,
      operation_id: "original_project_reference",
    };
    const invoke = handlerFor(harness, ipcChannels.projectFileAgentReference);
    const result = await invoke(harness.event, request) as { ok: boolean; value: any };
    expect(result.ok).toBe(true);
    expect(result.value.attachment).toMatchObject({ operation_id: request.operation_id });
    const owner = result.value.attachment.owner;
    const receipt = await attachments.verifyImport(owner, request.operation_id, documents);
    expect(receipt.receipt_digest).toBe(result.value.attachment.receipt_digest);
    expect(receipt.document_id).toBe(result.value.document_id);
    expect([binds, reads]).toEqual([1, 1]);
    expect(await invoke(harness.event, request)).toEqual(result);
    expect([binds, reads]).toEqual([1, 1]);
    expect(await invoke(harness.event, { ...request, node_id: `project_node_${"z".repeat(26)}` })).toMatchObject({ ok: false });
    expect([binds, reads]).toEqual([1, 1]);
    registration.dispose();
    files = createFiles();
    const restarted = new AgentDocumentImportService({
      attachments: new FilePlanningAttachmentStore(storeRoot), documents: new FileDocumentStore(storeRoot),
      nextOwner: () => { throw Error("Recovery must not mint another owner"); },
      nextDocumentId: () => { throw Error("Recovery must not import again"); }, now: () => timestamp,
      resolveWorkspace: (input, signal) => resolvePlanningWorkspace({ globalWorkspaceRoot: root,
        projects: new FsProjectRepository(projectIndexRoot), tasks: new FileTaskSessionStore(storeRoot),
      }, input, signal),
      reader: new AgentDocumentGrantReader({ dialog: { showOpenDialog: async () => { throw Error("No recovery picker"); } }, nextGrantId: () => { throw Error("No new grant"); }, now: () => Date.now() }),
    });
    Object.assign(harness.dependencies.agent, { documentImport: restarted });
    const recovered = await restarted.recoverPlanningControls({ workspace, ...taskBinding });
    expect(recovered.owner).toEqual(owner);
    expect(recovered.imports).toContainEqual(expect.objectContaining({ operation_id: request.operation_id, status: "committed" }));
    registration = registerIpcHandlers(harness.dependencies);
    expect(await handlerFor(harness, ipcChannels.projectFileAgentReference)(harness.event, request)).toEqual(result);
    expect([binds, reads]).toEqual([1, 1]);
    expect(harness.effects.projectCalls.filter(call => call.method.includes("Agent"))).toEqual([]);
    expect(await readFile(sourcePath, "utf8")).toBe("Actual pinned project source.");
  } finally {
    registration?.dispose();
    await evidence.drain();
  }
});
