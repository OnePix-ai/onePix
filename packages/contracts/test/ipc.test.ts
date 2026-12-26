import { describe, expect, expectTypeOf, it } from "vitest";
import type { WorkflowCatalogEntry } from "@onepix/model-ports";

import {
  agentIpcChannels,
  batchActivitySchema,
  desktopBatchCreateInputSchema,
  ipcErrorSchema,
  ipcChannels,
  ipcContract,
  projectTaskActivity,
  progressEventSchema,
  rendererProviderTemplateSchema,
  rendererCapabilityCatalogEntrySchema,
  taskActivitySchema,
  type IpcRequest,
  type IpcResponse,
  type ProviderUtilityClient,
  type ProviderUtilityControl,
  utilityCommandSchema,
  utilityEventSchema,
} from "../src/index.js";

describe("Renderer capability catalog", () => {
  const entry = {
    alias: "Narration",
    capability: "speech" as const,
    enabled: true,
    model_display_name: "Speech model",
    model_id: "speech-model",
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_display_name: "Speech provider",
    provider_id: "speech-provider",
    verified: true,
  };

  it("permits profile-scoped voices only on direct Speech entries", () => {
    expect(rendererCapabilityCatalogEntrySchema.safeParse({
      ...entry,
      voice_catalog: "profile-scoped",
    }).success).toBe(true);
    expect(rendererCapabilityCatalogEntrySchema.safeParse({
      ...entry,
      capability: "text",
      voice_catalog: "profile-scoped",
    }).success).toBe(false);
    expect(rendererCapabilityCatalogEntrySchema.safeParse({
      ...entry,
      voice_catalog: "profile-scoped",
      workflow_display_name: "Speech workflow",
      workflow_id: "workflow-speech",
    }).success).toBe(false);
  });
});

const PIPELINE_EVENT_BASE = {
  schema_version: 1 as const,
  sequence: 0,
  timestamp: "2026-07-27T00:00:00.000Z",
};

describe("task activity projection", () => {
  const completedPipelineEvent = {
    ...PIPELINE_EVENT_BASE,
    output: {
      final_video: {
        digest: "a".repeat(64),
        id: "art_01j00000000000000000000000",
        kind: "video",
        schema_version: 1,
        task_id: "task_01j00000000000000000000000",
      },
      warnings: [
        {
          code: "PERSISTENCE_WARNING",
          message: "Task metadata could not be saved",
          retryable: true,
          target: "metadata",
        },
      ],
    },
    type: "pipeline.completed" as const,
  };

  it("retains strict completed output and reserves progress 1 for completion", () => {
    expect(projectTaskActivity(completedPipelineEvent)).toMatchObject({
      action: "Pipeline completed",
      event_type: "completed",
      output: completedPipelineEvent.output,
      progress: 1,
    });

    const preterminalPipelineEvents = [
      {
        ...PIPELINE_EVENT_BASE,
        pipeline_id: "standard",
        pipeline_version: "1.0.0",
        type: "pipeline.started" as const,
      },
      {
        ...PIPELINE_EVENT_BASE,
        stage: "finalize" as const,
        type: "stage.completed" as const,
      },
      {
        ...PIPELINE_EVENT_BASE,
        error: {
          code: "TASK_CANCELLED" as const,
          message: "Task cancelled",
          retryable: false,
        },
        type: "pipeline.cancelled" as const,
      },
    ];
    for (const event of preterminalPipelineEvents) {
      expect(projectTaskActivity(event)?.progress).toBeLessThanOrEqual(0.99);
    }
    expect(projectTaskActivity(preterminalPipelineEvents[1])).toMatchObject({
      event_type: "progress",
      progress: 0.99,
      stage: "finalize",
    });
  });

  it("projects relative progress monotonically across all eight Standard stages", () => {
    const stages = [
      "setup_environment",
      "generate_content",
      "determine_title",
      "plan_visuals",
      "initialize_storyboard",
      "produce_assets",
      "post_production",
      "finalize",
    ] as const;
    const projected = stages.flatMap((stage, index) => [0, 0.5, 1].map((progress) =>
      projectTaskActivity({
        ...PIPELINE_EVENT_BASE,
        progress,
        sequence: index * 3 + progress * 2,
        stage,
        type: "stage.progress",
      })?.progress,
    ));

    expect(projected).toEqual([...projected].sort((left, right) => left! - right!));
    expect(projected.at(-1)).toBe(0.99);
  });

  it("projects every Digital Human stage without dropping activity", () => {
    const stages = [
      "setup_environment",
      "resolve_script",
      "compose_presenter",
      "synthesize_speech",
      "generate_talking_video",
      "finalize",
    ] as const;
    const projected = stages.map((stage, index) =>
      projectTaskActivity({
        ...PIPELINE_EVENT_BASE,
        sequence: index,
        stage,
        type: "stage.completed",
      })?.progress,
    );

    expect(projected).not.toContain(undefined);
    expect(projected).toEqual([...projected].sort((left, right) => left! - right!));
    expect(projected.at(-1)).toBe(0.99);
  });

  it("retains only stable error fields and rejects hostile or extra event data", () => {
    const failed = {
      ...PIPELINE_EVENT_BASE,
      error: {
        code: "WORKFLOW_FAILED" as const,
        message: "Task execution failed",
        retryable: false,
      },
      type: "pipeline.failed" as const,
    };
    expect(projectTaskActivity(failed)).toEqual({
      action: "Pipeline failed",
      error: failed.error,
      event_type: "failed",
      progress: 0,
    });
    expect(projectTaskActivity({ ...failed, private_path: "/private/final.mp4" }))
      .toBeUndefined();
    expect(() => projectTaskActivity(Object.defineProperty({}, "type", {
      get() {
        throw new Error("hostile getter");
      },
    }))).not.toThrow();
    expect(taskActivitySchema.safeParse({
      ...projectTaskActivity(completedPipelineEvent),
      output: { unsafe: undefined },
    }).success).toBe(false);
    expect(taskActivitySchema.safeParse({
      action: "Pipeline completed",
      event_type: "completed",
      output: null,
      progress: 0.99,
    }).success).toBe(false);
    expect(taskActivitySchema.safeParse({
      action: "Pipeline started",
      event_type: "running",
      progress: 1,
    }).success).toBe(false);
  });
});

describe("ipcContract", () => {
  it("registers every Agent request and event channel exactly once", () => {
    expect(Object.values(agentIpcChannels).sort()).toEqual([
      "agent:activity-for-task",
      "agent:approve-and-start",
      "agent:cancel",
      "agent:document-import",
      "agent:document-remove",
      "agent:plan",
      "agent:reject",
      "agent:session-current",
      "agent:subscribe",
    ]);
    for (const channel of Object.values(agentIpcChannels)) {
      expect(ipcContract).toHaveProperty(channel);
    }
    expect(ipcContract[agentIpcChannels.subscribe]).toHaveProperty("event");
  });

  const template = {
    agentMetadata: {
      compatibleInputs: ["image"],
      summary: "A quiet editorial image layout",
      tags: ["editorial"],
      visualTraits: ["minimal"],
    },
    canvas: { dpr: 1, height: 1920, width: 1080 },
    category: "image",
    digest: "a".repeat(64),
    displayName: "Editorial",
    hidden: false,
    id: "onepix.1080x1920.image-editorial",
    parameters: {
      accent: { default: "#087d77", type: "string" },
      count: { maximum: 8, minimum: 1, type: "integer" },
    },
    version: "1.0.0",
  } as const;
  const pipelineRequest = {
    input: { files: ["/media/clip.mov"] },
    pipeline_id: "asset-based",
    pipeline_version: "1.0.0",
    schema_version: 1 as const,
  };
  const preparedTaskId = "task_quick_create";
  const providerProfile = {
    adapter: { id: "openai-compatible", version: "1.0.0" },
    alias: "Production",
    connection_mode: "local-validation" as const,
    credential_kind: "bearer",
    credential_configured: true,
    display_name: "OpenAI-compatible Text",
    editable_config: {},
    editable_limits: {},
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
      capabilities: ["text"],
      input_modalities: ["text"],
      model_id: "gpt-4.1-mini",
      output_modalities: ["text", "json"],
      parameter_schema: {},
      provider_id: "openai-compatible",
      verified: true,
      version: "2025-04-14",
    }],
    endpoint: {
      kind: "https",
      origin: "https://api.openai.com",
      proxy: null,
    },
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "openai-compatible",
    result_origins: ["https://api.openai.com"],
    template_id: "openai-compatible",
    template_version: 1,
  } as const;
  const providerDraft = (({
    connection_mode: _connectionMode,
    credential_configured: _credentialConfigured,
    ...draft
  }) => draft)(providerProfile);
  const emptyGlobalModelSettings = {
    agent_defaults: {},
    defaults: {},
  } as const;
  const rendererTemplate = (parameterSchema: Record<string, unknown>) => ({
    capabilities: ["text"],
    display_name: "OpenAI-compatible Text",
    editable_fields: [{ kind: "origin", name: "origin" }],
    invocation_scopes: ["agent-interactive", "direct"],
    profile_defaults: {
      adapter: providerProfile.adapter,
      credential_kind: "bearer",
      enabled: false,
      endpoint: providerProfile.endpoint,
      limits: providerProfile.limits,
      models: [{ ...providerProfile.models[0], parameter_schema: parameterSchema }],
      result_origins: providerProfile.result_origins,
    },
    provider_id: "openai-compatible",
    template_id: "openai-compatible",
    template_version: 1,
  });
  const edgeSpeechProfile = {
    adapter: { id: "edge-speech", version: "1.0.0" },
    alias: "Edge Speech",
    connection_mode: "remote-safe" as const,
    credential_configured: false,
    credential_kind: "none" as const,
    display_name: "Edge Speech",
    editable_config: {},
    editable_limits: {},
    enabled: true,
    endpoint: {
      kind: "edge-speech" as const,
      origin: "https://speech.platform.bing.com" as const,
      proxy: null,
    },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000,
      max_attempts: 1,
      retry_base_delay_ms: 250,
      retry_max_delay_ms: 250,
      total_timeout_ms: 60_000,
    },
    models: [{
      adapter: { id: "edge-speech", version: "1.0.0" },
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: "edge-read-aloud",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "edge-speech",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: "provider_profile_01j00000000000000000000008",
    provider_id: "edge-speech",
    result_origins: [],
    template_id: "edge-speech",
    template_version: 1,
  } as const;
  const resource = {
    digest: "b".repeat(64),
    id: "res_01j00000000000000000000000",
    schema_version: 1,
    task_id: preparedTaskId,
  } as const;
  const resource2 = {
    digest: "c".repeat(64),
    id: "res_01j00000000000000000000001",
    schema_version: 1,
    task_id: preparedTaskId,
  } as const;
  const workflowCatalogEntries = [
    {
      availability: "ready",
      descriptor: {
        adapter: { id: "comfyui", version: "1.0.0" },
        capabilities: ["speech"],
        digest: "c".repeat(64),
        display_name: "Edge speech",
        model_id: "workflow-runtime",
        parameter_schema: {},
        provider_id: "comfyui.local",
        supports_cancel: true,
        version: "1.0.0",
        workflow_id: "tts-edge",
      },
    },
    {
      availability: "mapping-required",
      descriptor: {
        adapter: { id: "runninghub", version: "1.0.0" },
        capabilities: ["image"],
        digest: "d".repeat(64),
        display_name: "Flux image",
        model_id: "runninghub-workflows",
        parameter_schema: {},
        provider_id: "runninghub",
        supports_cancel: true,
        version: "1.0.0",
        workflow_id: "image-flux",
      },
    },
  ] as const;

  it("defines prepared-task and opaque media-import contracts without path fields", () => {
    expect(ipcChannels.taskPrepare).toBe("task:prepare");
    expect(ipcChannels.resourceSelect).toBe("resource:select");
    expect(ipcChannels.resourceSelectAssets).toBe("resource:select-assets");
    expect(ipcChannels.resourceSelectImages).toBe("resource:select-images");
    expect(
      ipcContract[ipcChannels.taskPrepare].request.safeParse({}).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.taskPrepare].response.safeParse({
        ok: true,
        value: { task_id: preparedTaskId },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelect].request.safeParse({
        kind: "audio",
        task_id: preparedTaskId,
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelect].request.safeParse({
        kind: "image",
        task_id: preparedTaskId,
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelect].request.safeParse({
        kind: "video",
        task_id: preparedTaskId,
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelect].request.safeParse({
        kind: "text",
        task_id: preparedTaskId,
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.resourceSelect].response.safeParse({
        ok: true,
        value: { display_name: "voice.wav", resource },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelect].response.safeParse({
        ok: true,
        value: { path: "/private/voice.wav", resource },
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.resourceSelect].response.safeParse({
        ok: true,
        value: {},
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelectAssets].request.safeParse({
        task_id: preparedTaskId,
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelectAssets].response.safeParse({
        ok: true,
        value: {
          assets: [
            { display_name: "cover.png", kind: "image", resource },
            { display_name: "clip.mp4", kind: "video", resource: resource2 },
          ],
        },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelectAssets].response.safeParse({
        ok: true,
        value: { assets: [{ kind: "image", path: "/private/cover.png", resource }] },
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.resourceSelectAssets].response.safeParse({
        ok: true,
        value: {},
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelectImages].request.safeParse({
        task_id: preparedTaskId,
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelectImages].response.safeParse({
        ok: true,
        value: {
          images: [
            { display_name: "first.png", resource },
            { display_name: "ignored.webp", resource: resource2 },
          ],
        },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.resourceSelectImages].response.safeParse({
        ok: true,
        value: {
          images: [
            { display_name: "first.png", resource },
            { display_name: "duplicate.png", resource },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.resourceSelectImages].response.safeParse({
        ok: true,
        value: {
          images: [{ display_name: "first.png", kind: "image", resource }],
        },
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.resourceSelectImages].response.safeParse({
        ok: true,
        value: {},
      }).success,
    ).toBe(true);
  });

  it("requires the prepared task ID beside exactly one PipelineRequestV1", () => {
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: pipelineRequest,
        task_id: preparedTaskId,
        workspace: { display_title: "新任务", output_policy: "global" },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: pipelineRequest,
        schema_version: 1,
      }).success,
    ).toBe(false);
  });

  it("keeps the approved channel list closed", () => {
    expect(ipcChannels).toEqual({
      agentActivityForTask: "agent:activity-for-task",
      agentApproveAndStart: "agent:approve-and-start",
      agentCancel: "agent:cancel",
      agentDocumentImport: "agent:document-import",
      agentDocumentRemove: "agent:document-remove",
      agentPlan: "agent:plan",
      agentReject: "agent:reject",
      agentSessionCurrent: "agent:session-current",
      agentSubscribe: "agent:subscribe",
      batchCancel: "batch:cancel",
      batchStart: "batch:start",
      batchSubscribe: "batch:subscribe",
      appCopyVideoScreenshot: "app:copy-video-screenshot",
      appOpenRepository: "app:open-repository",
      cliSkillStatus: "cli-skill:status",
      cliSkillInstall: "cli-skill:install",
      cliSkillDownload: "cli-skill:download",
      healthGet: "health:get",
      historyDeleteTask: "history:delete-task",
      historyExportTask: "history:export-task",
      historyGet: "history:get",
      historyList: "history:list",
      historyRecoverDownload: "history:recover-download",
      historySaveVideo: "history:save-video",
      materialFiles: "materials:files",
      projectCreate: "project:create",
      projectFileAgentReference: "project-files:agent-reference",
      projectFileCreationReference: "project-files:creation-reference",
      projectAttachmentCapture: "project-files:attachment-capture",
      projectFilePreview: "project-files:preview",
      projectFileReference: "project-files:reference",
      projectFilesList: "project-files:list",
      projectFolderOpen: "project-folder:open",
      projectList: "project:list",
      projectMessageImageImport: "project-files:message-image-import",
      projectMessageImagePreview: "project-files:message-image-preview",
      projectPickFolder: "project:pick-folder",
      projectRelocate: "project:relocate",
      projectRemove: "project:remove",
      projectRename: "project:rename",
      providerActionTransferCatalog: "provider:action-transfer-catalog",
      providerAgentDefaultSet: "provider:agent-default-set",
      providerCapabilityCatalog: "provider:capability-catalog",
      providerCatalog: "provider:catalog",
      providerCreate: "provider:create",
      providerCredentialSet: "provider:credential-set",
      providerGlobalModelSettingsSet: "provider:global-model-settings-set",
      providerI2vCatalog: "provider:i2v-catalog",
      providerList: "provider:list",
      providerModelCapabilityProbe: "provider:model-capability-probe",
      providerModelRefresh: "provider:model-refresh",
      providerRemove: "provider:remove",
      providerSetDefault: "provider:set-default",
      providerTemplateList: "provider:template-list",
      providerTest: "provider:test",
      providerUpdate: "provider:update",
      providerVoiceList: "provider:voice-list",
      providerVoiceRefresh: "provider:voice-refresh",
      providerWorkflowCatalog: "provider:workflow-catalog",
      providerWorkflowRefresh: "provider:workflow-refresh",
      resourceSelect: "resource:select",
      resourceSelectAssets: "resource:select-assets",
      resourceSelectImages: "resource:select-images",
      searchConnectorGet: "search-connector:get",
      searchConnectorRemoveCredential: "search-connector:remove-credential",
      searchConnectorSetCredential: "search-connector:set-credential",
      searchConnectorSetEnabled: "search-connector:set-enabled",
      searchConnectorSetPrimary: "search-connector:set-primary",
      searchConnectorTest: "search-connector:test",
      voiceInput: "voice:input",
      settingsGet: "settings:get",
      settingsUpdate: "settings:update",
      storageCacheClear: "storage:cache-clear",
      storageCacheStatus: "storage:cache-status",
      taskCancel: "task:cancel",
      taskPrepare: "task:prepare",
      taskResourceUsage: "task:resource-usage",
      taskRename: "task:rename",
      taskResume: "task:resume",
      taskSessionActivity: "task-session:activity",
      taskSessionApprove: "task-session:approve",
      taskSessionCancel: "task-session:cancel",
      taskSessionCreateAgent: "task-session:create-agent",
      taskSessionCreateManual: "task-session:create-manual",
      taskSessionDelete: "task-session:delete",
      taskSessionGenerate: "task-session:generate",
      taskSessionGet: "task-session:get",
      taskSessionList: "task-session:list",
      taskSessionReject: "task-session:reject",
      taskSessionSend: "task-session:send",
      taskSessionSubscribe: "task-session:subscribe",
      taskSessionUpdate: "task-session:update",
      taskStart: "task:start",
      productionManifest: "production:manifest",
      taskSubscribe: "task:subscribe",
      templateList: "template:list",
      templatePreview: "template:preview",
      updatesCheck: "updates:check",
      updatesDismissReminder: "updates:dismiss-reminder",
      updatesDownload: "updates:download",
      updatesGet: "updates:get",
      updatesRestartAndInstall: "updates:restart-and-install",
      updatesStatus: "updates:status",
      taskResourcesSettings: "task-resources:settings",
      taskResourcesList: "task-resources:list",
      taskResourcesResolve: "task-resources:resolve",
      taskResourcesRead: "task-resources:read",
      taskResourcesImport: "task-resources:import",
      taskResourcesImportSkill: "task-resources:import-skill",
      taskResourcesExportSkill: "task-resources:export-skill",
      workspaceGrantGet: "workspace-grant:get",
      workspaceGrantUpdate: "workspace-grant:update",
      workspaceFilesChanged: "workspace-files:changed",
      taskSessionCreationBudgetExpand: "task-session:creation-budget-expand",
      taskSessionCreationAssessment: "task-session:creation-assessment",
      taskSessionCreationSeriesAdoption: "task-session:creation-series-adoption",
      taskSessionCreationNewIntent: "task-session:creation-new-intent",
      taskSessionCreationPolicy: "task-session:creation-policy",
      taskSessionCreationContinue: "task-session:creation-continue",
      taskSessionCreationEdit: "task-session:creation-edit",
      taskSessionCreationUndo: "task-session:creation-undo",
      taskSessionCreationRedo: "task-session:creation-redo",
      taskSessionCreationConfirmReview: "task-session:creation-confirm-review",
    });
    expect(Object.keys(ipcContract).sort()).toEqual(Object.values(ipcChannels).sort());
  });

  it("keeps material files and creation references scoped and path-free", () => {
    const scope = { kind: "global" };
    const creationReference = { scope, node_id: `project_node_${"a".repeat(26)}` };
    expect(ipcContract[ipcChannels.projectFileCreationReference].request.safeParse(creationReference).success)
      .toBe(true);
    expect(ipcContract[ipcChannels.projectFileCreationReference].request.safeParse({scope,node_id:null}).success).toBe(true);
    expect(ipcContract[ipcChannels.projectFileCreationReference].request.safeParse({
      ...creationReference, task_session_id: `task_session_${"a".repeat(26)}`,
    }).success).toBe(true);
    for (const extra of [{ path: "/private/source.md" }, { task_id: preparedTaskId }, { task_session_id: "invalid" }]) {
      expect(ipcContract[ipcChannels.projectFileCreationReference].request.safeParse({
        ...creationReference, ...extra,
      }).success).toBe(false);
    }
    const openFolder = { kind: "open_folder", scope, version: { scope, asset_id: "material", revision: 0, digest: "a".repeat(64) } };
    expect(ipcContract[ipcChannels.materialFiles].request.safeParse(openFolder).success)
      .toBe(true);
    expect(ipcContract[ipcChannels.materialFiles].request.safeParse({
      ...openFolder, path: "/private/source.md",
    }).success).toBe(false);
    expect(ipcContract[ipcChannels.materialFiles].request.safeParse({ kind: "open_folder", scope }).success)
      .toBe(false);
    expect(ipcContract[ipcChannels.materialFiles].request.safeParse({ kind: "list_scopes" }).success)
      .toBe(true);
    expect(ipcContract[ipcChannels.materialFiles].request.safeParse({ kind: "list_scopes", scope }).success)
      .toBe(false);
  });

  it("keeps the repository opener path-free and fixed by contract", () => {
    expect(
      ipcContract[ipcChannels.appOpenRepository].request.safeParse({}).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.appOpenRepository].request.safeParse({
        url: "https://example.com/untrusted",
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.appOpenRepository].response.safeParse({
        ok: true,
        value: {},
      }).success,
    ).toBe(true);
  });

  it("defines strict path-free cache routes", () => {
    expect(ipcContract[ipcChannels.storageCacheStatus].request.safeParse({}).success)
      .toBe(true);
    expect(ipcContract[ipcChannels.storageCacheStatus].request.safeParse({ path: "/tmp" }).success)
      .toBe(false);
    expect(ipcContract[ipcChannels.storageCacheStatus].response.safeParse({
      ok: true,
      value: { bytes: 12, entries: 3 },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.storageCacheClear].request.safeParse({}).success)
      .toBe(true);
    expect(ipcContract[ipcChannels.storageCacheClear].response.safeParse({
      ok: true,
      value: { cleared: true, removed: { bytes: 12, entries: 3 } },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.storageCacheClear].response.safeParse({
      ok: true,
      value: { cleared: true, path: "/private/cache", removed: { bytes: 12, entries: 3 } },
    }).success).toBe(false);
  });

  it("limits browser preview to an opaque selection and a path-free receipt", () => {
    const { request, response } = ipcContract[ipcChannels.projectFilePreview];
    const input = {
      node_id: "project_node_01k00000000000000000000000",
      scope: { kind: "global" },
      view: "browser",
    };
    const value = { schema_version: 1, kind: "browser" };
    expect(request.safeParse(input).success).toBe(true);
    expect(request.safeParse({ ...input, view: "file:///tmp/page.html" }).success).toBe(false);
    expect(request.safeParse({ ...input, url: "https://example.org" }).success).toBe(false);
    expect(response.safeParse({ ok: true, value }).success).toBe(true);
    expect(response.safeParse({ ok: true, value: { ...value, url: "file:///tmp/page.html" } }).success).toBe(false);
  });

  it("defines strict path-free project and task routes", () => {
    const projectId = "project_01k00000000000000000000000";
    const nodeId = "project_node_01k00000000000000000000000";
    const selectionId = "project_selection_01k00000000000000000000000";
    const scope = { kind: "project" as const, project_id: projectId };
    const summary = {
      availability: "available" as const,
      display_name: "春季新品",
      project_id: projectId,
      revision: 3,
      schema_version: 1 as const,
    };
    const requests = [
      [ipcChannels.projectPickFolder, {}],
      [ipcChannels.projectCreate, { display_name: "春季新品", selection_id: selectionId }],
      [ipcChannels.projectList, {}],
      [ipcChannels.projectRelocate, { expected_revision: 3, project_id: projectId }],
      [ipcChannels.projectRemove, { expected_revision: 3, project_id: projectId }],
      [ipcChannels.projectRename, {
        display_name: "新品项目",
        expected_revision: 3,
        project_id: projectId,
      }],
      [ipcChannels.projectFilesList, { cursor: null, node_id: null, scope }],
      [ipcChannels.projectFilePreview, { node_id: nodeId, scope }],
      [ipcChannels.projectFileReference, {
        node_id: nodeId,
        scope,
        task_id: "task_7f3e",
      }],
      [ipcChannels.projectFileAgentReference, { node_id: nodeId, scope, workspace: { display_title: "春季新品", output_policy: "project", project_id: projectId }, operation_id: "project_agent_reference_contract" }],
      [ipcChannels.projectFolderOpen, { scope }],
      [ipcChannels.taskRename, { display_name: "新标题", task_id: "task_7f3e" }],
    ] as const;

    for (const [channel, request] of requests) {
      expect(ipcContract[channel].request.safeParse(request).success).toBe(true);
      expect(ipcContract[channel].request.safeParse({
        ...request,
        path: "/private/project",
      }).success).toBe(false);
    }

    expect(ipcContract[ipcChannels.projectPickFolder].response.safeParse({
      ok: true,
      value: {},
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectPickFolder].response.safeParse({
      ok: true,
      value: {
        derived_display_name: "春季新品",
        expires_at: "2026-08-12T10:05:00.000+08:00",
        selection_id: selectionId,
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectCreate].response.safeParse({
      ok: true,
      value: summary,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectList].response.safeParse({
      ok: true,
      value: { projects: [summary] },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectRelocate].response.safeParse({
      ok: true,
      value: {},
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectRemove].response.safeParse({
      ok: true,
      value: { removed: true },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectRename].response.safeParse({
      ok: true,
      value: summary,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectFilesList].response.safeParse({
      ok: true,
      value: {
        cursor: null,
        items: [],
        scope,
        scope_revision: 3,
        schema_version: 1,
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectFolderOpen].response.safeParse({
      ok: true,
      value: {},
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectFilePreview].response.safeParse({
      ok: true,
      value: {
        kind: "unsupported",
        label: "archive.zip",
        node_id: nodeId,
        schema_version: 1,
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectFileReference].response.safeParse({
      ok: true,
      value: { display_name: "brief.md", resource },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.projectFileAgentReference].response.safeParse({
      ok: true,
      value: {
        display_label: "brief.md",
        document_id: "project-brief",
        scope: { id: "project-one", kind: "project" },
        source_sha256: "a".repeat(64),
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.taskRename].response.safeParse({
      ok: true,
      value: {
        created_at: "2026-08-12T10:00:00.000+08:00",
        display_title: "新标题",
        output_policy: "global",
        schema_version: 1,
        task_id: "task_7f3e",
        updated_at: "2026-08-12T10:01:00.000+08:00",
      },
    }).success).toBe(true);
  });

  it("defines five fixed strict history routes without source-product import", () => {
    expect(ipcChannels.historyList).toBe("history:list");
    expect(ipcChannels.historyGet).toBe("history:get");
    expect(Object.values(ipcChannels)).not.toContain("history:import-legacy");
    expect(ipcChannels.historyExportTask).toBe("history:export-task");
    expect(ipcChannels.historyDeleteTask).toBe("history:delete-task");
    expect(ipcChannels.historySaveVideo).toBe("history:save-video");

    expect(ipcContract[ipcChannels.historyList].request.parse({
      query: { schema_version: 1 },
    })).toEqual({
      query: {
        page: 1,
        page_size: 20,
        schema_version: 1,
        sort: "created_desc",
      },
    });
    expect(ipcContract[ipcChannels.historyGet].request.safeParse({
      task_id: "task_history_contract",
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.historyExportTask].request.safeParse({
      task_id: "task_history_contract",
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.historyDeleteTask].request.safeParse({
      task_id: "task_history_contract",
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.historySaveVideo].request.safeParse({
      task_id: "task_history_contract",
    }).success).toBe(true);

    for (const channel of [
      ipcChannels.historyList,
      ipcChannels.historyGet,
      ipcChannels.historyExportTask,
      ipcChannels.historyDeleteTask,
      ipcChannels.historySaveVideo,
    ] as const) {
      expect(ipcContract[channel].request.safeParse({ unexpected: true }).success)
        .toBe(false);
    }
  });

  it("defines strict provider setup channels without credential references", () => {
    expect(ipcChannels.providerList).toBe("provider:list");
    expect(ipcChannels.providerGlobalModelSettingsSet).toBe(
      "provider:global-model-settings-set",
    );
    expect(ipcChannels.providerModelRefresh).toBe("provider:model-refresh");
    expect(ipcChannels.providerUpdate).toBe("provider:update");
    expect(ipcChannels.providerCredentialSet).toBe("provider:credential-set");
    expect(ipcChannels.providerTest).toBe("provider:test");
    expect(ipcChannels.providerCatalog).toBe("provider:catalog");
    expect(ipcChannels.providerCapabilityCatalog).toBe(
      "provider:capability-catalog",
    );
    expect(ipcChannels.providerTemplateList).toBe("provider:template-list");
    expect(ipcChannels.providerActionTransferCatalog).toBe(
      "provider:action-transfer-catalog",
    );
    expect(ipcChannels.providerI2vCatalog).toBe("provider:i2v-catalog");
    expect(ipcChannels.providerWorkflowCatalog).toBe(
      "provider:workflow-catalog",
    );
    expect(ipcChannels.providerWorkflowRefresh).toBe(
      "provider:workflow-refresh",
    );

    expect(ipcContract[ipcChannels.providerList].request.safeParse({}).success)
      .toBe(true);
    expect(ipcContract[ipcChannels.providerList].response.safeParse({
      ok: true,
      value: {
        global_model_settings: { agent_defaults: {}, defaults: {} },
        profiles: [providerProfile],
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerModelRefresh].request.safeParse({
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerModelRefresh].request.safeParse({
      models: providerProfile.models,
      profile_id: providerProfile.profile_id,
    }).success).toBe(false);
    expect(ipcContract[ipcChannels.providerModelRefresh].response.safeParse({
      ok: true,
      value: {
        models: providerProfile.models,
        profile_id: providerProfile.profile_id,
        stale: false,
      },
    }).success).toBe(true);
    expect(providerProfile).toMatchObject({
      credential_kind: "bearer",
      result_origins: ["https://api.openai.com"],
    });
    expect(ipcContract[ipcChannels.providerUpdate].request.safeParse({
      enabled: true,
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerCredentialSet].request.safeParse({
      credential: { kind: "bearer", secret: "provider-secret" },
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerCredentialSet].request.safeParse({
      credential: { kind: "api-key", secret: "provider-secret" },
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerCredentialSet].request.safeParse({
      credential: {
        access_key: "kling-access-key",
        kind: "kling-access-secret",
        secret_key: "kling-secret-key",
      },
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerTest].response.safeParse({
      ok: true,
      value: {
        mode: "local-validation",
        model_id: "gpt-4.1-mini",
        provider_id: "openai-compatible",
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerCatalog].response.safeParse({
      ok: true,
      value: {
        providers: [{
          adapter: { id: "openai-compatible", version: "1.0.0" },
          capabilities: ["text"],
          config_schema_version: 1,
          display_name: "OpenAI-compatible Text",
          provider_id: "openai-compatible",
          transport_kinds: ["https"],
        }],
      },
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerWorkflowRefresh].request.safeParse({
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerWorkflowRefresh].response.safeParse({
      ok: true,
      value: {
        profile_id: providerProfile.profile_id,
        workflow_availability: {
          mapping_required: 2,
          ready: 18,
          total: 21,
          unsupported_output: 1,
        },
      },
    }).success).toBe(true);
  });

  it("exposes only narrow provider mutation commands to Renderer", () => {
    expect(Reflect.has(ipcChannels, "providerUpsert")).toBe(false);
    expect(ipcContract[ipcChannels.providerCreate].request.parse({
      alias: "Production",
      endpoint: { origin: "https://production.example" },
      limits: { concurrency: 4, total_timeout_ms: 90_000 },
      model_ids: ["production-model"],
      template_id: "openai-compatible",
    })).toEqual({
      alias: "Production",
      endpoint: { origin: "https://production.example" },
      limits: { concurrency: 4, total_timeout_ms: 90_000 },
      model_ids: ["production-model"],
      template_id: "openai-compatible",
    });
    expect(ipcContract[ipcChannels.providerCreate].request.parse({
      alias: "Alibaba Qwen",
      config: { base_path: "/compatible-mode/v1" },
      endpoint: { origin: "https://dashscope.aliyuncs.com" },
      model_ids: ["deepseek-v4-pro-0813"],
      template_id: "alibaba-qwen",
    })).toEqual({
      alias: "Alibaba Qwen",
      config: { base_path: "/compatible-mode/v1" },
      endpoint: { origin: "https://dashscope.aliyuncs.com" },
      model_ids: ["deepseek-v4-pro-0813"],
      template_id: "alibaba-qwen",
    });
    expect(ipcContract[ipcChannels.providerCreate].request.safeParse({
      limits: {},
      template_id: "openai-compatible",
    }).success).toBe(false);
    for (const authority of [
      { adapter: providerProfile.adapter },
      { credential_ref: "credential_01j00000000000000000000000" },
      { enabled: true },
      { profile_id: providerProfile.profile_id },
      { provider_id: providerProfile.provider_id },
      { result_origins: providerProfile.result_origins },
      { template_version: 999 },
    ]) {
      expect(ipcContract[ipcChannels.providerCreate].request.safeParse({
        ...authority,
        template_id: "openai-compatible",
      }).success).toBe(false);
    }
    expect(ipcContract[ipcChannels.providerUpdate].request.parse({
      enabled: true,
      profile_id: providerProfile.profile_id,
    })).toEqual({
      enabled: true,
      profile_id: providerProfile.profile_id,
    });
    const modelTypeUpdate = { profile_id: providerProfile.profile_id, model_types: [{ model_id: "manual-image", type: "image" }] };
    const providerUpdate = ipcContract[ipcChannels.providerUpdate].request;
    expect(providerUpdate.parse(modelTypeUpdate)).toEqual(modelTypeUpdate);
    expect(providerUpdate.safeParse({ ...modelTypeUpdate, model_types: [
      ...modelTypeUpdate.model_types, { model_id: "manual-image", type: "text" },
    ] }).success).toBe(false);
    expect(ipcContract[ipcChannels.providerSetDefault].request.safeParse({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.providerAgentDefaultSet].request.parse({
      model_id: "gpt-4.1-mini",
      profile_id: providerProfile.profile_id,
    })).toEqual({
      model_id: "gpt-4.1-mini",
      profile_id: providerProfile.profile_id,
    });
    expect(ipcContract[ipcChannels.providerAgentDefaultSet].request.safeParse({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: providerProfile.profile_id,
      provider_id: providerProfile.provider_id,
    }).success).toBe(false);
    const globalSettings = {
      agent_defaults: {
        managed_tools: { max_calls: 3, tools: ["web_search", "web_extractor"] },
        planning: {
          model_id: "gpt-4.1-mini",
          profile_id: providerProfile.profile_id,
          provider_id: providerProfile.provider_id,
        },
      },
      defaults: {
        text: {
          model_id: "gpt-4.1-mini",
          profile_id: providerProfile.profile_id,
          provider_id: providerProfile.provider_id,
        },
      },
    } as const;
    expect(ipcContract[ipcChannels.providerGlobalModelSettingsSet].request.parse(
      globalSettings,
    )).toEqual(globalSettings);
    expect(ipcContract[ipcChannels.providerGlobalModelSettingsSet].request.parse({
      agent_defaults: {},
      defaults: {},
    })).toEqual({ agent_defaults: {}, defaults: {} });
    expect(ipcContract[ipcChannels.providerGlobalModelSettingsSet].request.safeParse({
      agent_defaults: {
        managed_tools: { max_calls: 1, tools: ["web_search"] },
      },
      defaults: {},
    }).success).toBe(false);
    expect(ipcContract[ipcChannels.providerRemove].request.safeParse({
      profile_id: providerProfile.profile_id,
    }).success).toBe(true);
    for (const authority of [
      { adapter: providerProfile.adapter },
      { credential_ref: "credential_01j00000000000000000000000" },
      { provider_id: providerProfile.provider_id },
      { result_origins: providerProfile.result_origins },
      { template_id: "runninghub" },
    ]) {
      expect(ipcContract[ipcChannels.providerUpdate].request.safeParse({
        enabled: true,
        profile_id: providerProfile.profile_id,
        ...authority,
      }).success).toBe(false);
    }
  });

  it("accepts only canonical HTTP and HTTPS proxy origins or an explicit clear in provider mutations", () => {
    const proxies = [
      { origin: "https://proxy.example:8443" },
      { origin: "http://proxy.example:8080" },
      { origin: "http://127.0.0.1:10808" },
      { origin: "http://localhost:7890" },
      { origin: "http://[::1]:7890" },
    ];
    const mutations = [
      { request: ipcContract[ipcChannels.providerCreate].request, identity: { template_id: "openai-compatible" } },
      { request: ipcContract[ipcChannels.providerUpdate].request, identity: { profile_id: providerProfile.profile_id } },
    ];
    for (const { request, identity } of mutations) {
      for (const proxy of proxies) {
        expect(request.parse({ ...identity, endpoint: { proxy } })).toEqual({ ...identity, endpoint: { proxy } });
      }
      expect(request.parse({ ...identity, endpoint: { proxy: null } })).toEqual({ ...identity, endpoint: { proxy: null } });
      expect(request.safeParse({ ...identity, endpoint: {} }).success).toBe(false);
      for (const invalid of [
        "https://proxy.example:8443",
        { origin: "socks5://127.0.0.1:10808" },
        { origin: "http://localhost:0" },
        { origin: "http://user:password@127.0.0.1:10808" },
        { origin: "http://127.0.0.1:10808/path" },
        { origin: "https://name:secret@proxy.example" },
        { origin: "https://proxy.example/path" },
        { origin: "https://proxy.example?option=1" },
        { origin: "https://proxy.example#banner" },
        { origin: "https://proxy.example:8443", credential_ref: "credential_01j00000000000000000000000" },
      ]) {
        expect(request.safeParse({ ...identity, endpoint: { proxy: invalid } }).success).toBe(false);
      }
    }
  });

  it("projects only complete Renderer-safe provider template values", () => {
    const template = {
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      editable_fields: [{ kind: "origin", name: "origin" }],
      invocation_scopes: ["agent-interactive", "direct"],
      profile_defaults: {
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_kind: "bearer",
        enabled: false,
        endpoint: {
          kind: "https",
          origin: "https://api.openai.com",
          proxy: null,
        },
        limits: providerProfile.limits,
        models: providerProfile.models,
        result_origins: ["https://api.openai.com"],
      },
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    };
    const response = ipcContract[ipcChannels.providerTemplateList].response;

    expect(response.safeParse({
      ok: true,
      value: { templates: [template] },
    }).success).toBe(true);
    const parsed = response.parse({
      ok: true,
      value: { templates: [template] },
    });
    if (!parsed.ok) throw new Error("Expected provider template response");
    expect(parsed.value.templates[0]?.invocation_scopes).toEqual([
      "agent-interactive",
      "direct",
    ]);
    expect(response.safeParse({
      ok: true,
      value: {
        templates: [{
          ...template,
          display_name: "OpenAI-compatible Empathy Text",
          editable_fields: [
            { default: "gpt-4.1-mini", kind: "single-line", name: "model_label" },
            {
              default: "websocket",
              kind: "enum",
              name: "progress",
              options: ["http", "websocket"],
            },
            {
              default: "/v1",
              kind: "single-line",
              name: "base_path",
            },
            {
              default: "/v1/chat/completions",
              kind: "single-line",
              name: "chat_path",
            },
          ],
        }],
      },
    }).success).toBe(true);
    const snapshotId = `provider_snapshot_${"a".repeat(64)}`;
    const snapshotBody = {
      profiles: [{ credential_ref: "credential_01j00000000000000000000000" }],
      snapshot_id: snapshotId,
    };
    for (const unsafeTemplate of [
      { ...template, credential_ref: "credential_01j00000000000000000000000" },
      { ...template, secret: "provider-secret" },
      { ...template, profile_defaults: { ...template.profile_defaults, path: "/private/provider.json" } },
      { ...template, display_name: "/private/provider.json" },
      { ...template, display_name: `snapshot ${snapshotId}` },
      { ...template, display_name: "sk-this-is-a-recognizable-secret-value" },
      { ...template, display_name: "/v1/sk-proj-1234567890abcdef" },
      { ...template, display_name: "/v1/task_render_job" },
      { ...template, display_name: `/v1/${snapshotId}` },
      {
        ...template,
        editable_fields: [{
          default: "/private/provider.json",
          kind: "single-line",
          name: "label",
        }],
      },
      {
        ...template,
        editable_fields: [{
          default: snapshotId,
          kind: "enum",
          name: "progress",
          options: ["http", snapshotId],
        }],
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          snapshot: snapshotBody,
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: {
              metadata: { api_key: "provider-secret" },
            },
          }],
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: {
              metadata: { credentialRef: "credential_01j00000000000000000000000" },
            },
          }],
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: {
              metadata: {
                credential_ref: "credential_01j00000000000000000000000",
              },
            },
          }],
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: {
              metadata: { access_token: "provider-secret" },
            },
          }],
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: {
              metadata: { task_id: "task_01j00000000000000000000000" },
            },
          }],
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: { output_path: "/private/provider.json" },
          }],
        },
      },
      {
        ...template,
        profile_defaults: {
          ...template.profile_defaults,
          models: [{
            ...template.profile_defaults.models[0]!,
            parameter_schema: { snapshot: snapshotBody },
          }],
        },
      },
    ]) {
      expect(response.safeParse({
        ok: true,
        value: { templates: [unsafeTemplate] },
      }).success).toBe(false);
    }
  });

  it("clones Renderer template metadata before freezing the parsed projection", () => {
    const nested = {
      description: "Authentication guidance is ordinary prose.",
      max_tokens: 8_192,
      schema: { type: "object" },
    };
    const input = rendererTemplate({ metadata: nested });
    const response = ipcContract[ipcChannels.providerTemplateList].response.parse({
      ok: true,
      value: { templates: [input] },
    });
    if (!response.ok) throw new Error("Expected Renderer template response");
    const outputMetadata = response.value.templates[0]!.profile_defaults.models[0]!
      .parameter_schema.metadata as { readonly schema: object };

    expect(outputMetadata).not.toBe(nested);
    expect(outputMetadata.schema).not.toBe(nested.schema);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(nested)).toBe(false);
    expect(Object.isFrozen(nested.schema)).toBe(false);
    expect(Object.isFrozen(outputMetadata)).toBe(true);
    expect(Object.isFrozen(outputMetadata.schema)).toBe(true);
  });

  it("rejects unsafe Renderer template descriptors without evaluating getters", () => {
    const response = ipcContract[ipcChannels.providerTemplateList].response;
    let getterReads = 0;
    const accessorMetadata = {} as Record<string, unknown>;
    Object.defineProperty(accessorMetadata, "description", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "getter executed";
      },
    });

    expect(response.safeParse({
      ok: true,
      value: { templates: [rendererTemplate(accessorMetadata)] },
    }).success).toBe(false);
    expect(getterReads).toBe(0);
  });

  it.each([
    ["getPrototypeOf", {
      getPrototypeOf() {
        throw new Error("prototype trap executed");
      },
    }],
    ["ownKeys", {
      ownKeys() {
        throw new Error("own keys trap executed");
      },
    }],
    ["getOwnPropertyDescriptor", {
      getOwnPropertyDescriptor() {
        throw new Error("descriptor trap executed");
      },
    }],
  ] as const)("contains hostile %s Proxy traps at the Renderer template boundary", (
    _trap,
    handler,
  ) => {
    const rootProxy = new Proxy(rendererTemplate({ metadata: { type: "object" } }), handler);
    const nestedProxy = new Proxy({ metadata: { type: "object" } }, handler);

    for (const input of [rootProxy, rendererTemplate(nestedProxy)]) {
      expect(() => rendererProviderTemplateSchema.safeParse(input)).not.toThrow();
      expect(rendererProviderTemplateSchema.safeParse(input).success).toBe(false);
    }
  });

  it.each([
    ["symbol", Object.assign({ metadata: { type: "object" } }, {
      [Symbol("hidden")]: "unsafe",
    })],
    ["non-enumerable", (() => {
      const metadata = { type: "object" } as Record<string, unknown>;
      Object.defineProperty(metadata, "hidden", {
        enumerable: false,
        value: "unsafe",
      });
      return { metadata };
    })()],
    ["custom prototype", { metadata: Object.create({ inherited: "unsafe" }) }],
  ])("rejects %s Renderer template metadata", (_label, parameterSchema) => {
    const response = ipcContract[ipcChannels.providerTemplateList].response;
    expect(response.safeParse({
      ok: true,
      value: { templates: [rendererTemplate(parameterSchema)] },
    }).success).toBe(false);
  });

  it("allows enabled Edge Speech without credentials and keeps HTTPS credential-bound", () => {
    const response = ipcContract[ipcChannels.providerList].response;

    expect(response.safeParse({
      ok: true,
      value: { global_model_settings: emptyGlobalModelSettings, profiles: [edgeSpeechProfile] },
    }).success).toBe(true);
    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [{ ...edgeSpeechProfile, credential_configured: true }],
      },
    }).success).toBe(false);
    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [{ ...providerProfile, credential_configured: false }],
      },
    }).success).toBe(false);
  });

  it("accepts explicit version-4 local HTTP and API-key safe projections", () => {
    const response = ipcContract[ipcChannels.providerList].response;
    const localHttpProfile = {
      ...edgeSpeechProfile,
      adapter: { id: "local-text", version: "1.0.0" },
      alias: "Local Text",
      display_name: "Local Text Runtime",
      editable_config: { region: "east" },
      editable_limits: { concurrency: 1 },
      endpoint: {
        kind: "local-http" as const,
        origin: "http://127.0.0.1:11434",
        proxy: null,
      },
      models: [{
        ...edgeSpeechProfile.models[0],
        adapter: { id: "local-text", version: "1.0.0" },
        model_id: "local-text-model",
        provider_id: "local-text",
      }],
      provider_id: "local-text",
      template_id: "local-text",
    };
    const apiKeyProfile = {
      ...providerProfile,
      credential_kind: "api-key" as const,
    };

    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [localHttpProfile, apiKeyProfile],
      },
    }).success).toBe(true);
    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [{
          ...localHttpProfile,
          credential_kind: "bearer",
          credential_required: false,
          enabled: true,
        }],
      },
    }).success).toBe(true);
    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [{
          ...localHttpProfile,
          credential_kind: "bearer",
          enabled: true,
        }],
      },
    }).success).toBe(false);
    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [{
          ...localHttpProfile,
          credential_kind: "api-key",
          credential_required: false,
        }],
      },
    }).success).toBe(false);
    expect(response.safeParse({
      ok: true,
      value: {
        global_model_settings: emptyGlobalModelSettings,
        profiles: [{
          ...localHttpProfile,
          editable_config: { authorization_token: "renderer-secret" },
        }],
      },
    }).success).toBe(false);
  });

  it("accepts only safe ready or mapping-required workflow catalog entries", () => {
    const response = ipcContract[ipcChannels.providerWorkflowCatalog].response;

    expect(response.safeParse({
      ok: true,
      value: { workflows: workflowCatalogEntries },
    }).success).toBe(true);
    for (const descriptor of [
      { ...workflowCatalogEntries[0].descriptor, graph: { nodes: [] } },
      { ...workflowCatalogEntries[0].descriptor, remote_workflow_id: "1983427617984585729" },
      { ...workflowCatalogEntries[0].descriptor, endpoint_path: "/task/openapi/create" },
      { ...workflowCatalogEntries[0].descriptor, workflow_id: "workflow.speech.reviewed" },
    ]) {
      expect(response.safeParse({
        ok: true,
        value: { workflows: [{ availability: "ready", descriptor }] },
      }).success).toBe(false);
    }
  });

  it("accepts only renderer-safe exact I2V catalog entries", () => {
    const response = ipcContract[ipcChannels.providerI2vCatalog].response;
    const capability = {
      display_name: "wan2.7-i2v (DashScope)",
      selection: {
        model_id: "wan2.7-i2v",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "dashscope",
      },
      source: "direct" as const,
    };

    expect(response.parse({
      ok: true,
      value: { capabilities: [capability] },
    })).toEqual({ ok: true, value: { capabilities: [capability] } });
    for (const hostile of [
      { ...capability, endpoint: "https://private.example" },
      {
        ...capability,
        selection: { ...capability.selection, workflow_id: "i2v-ltx2" },
      },
      { ...capability, source: "workflow" },
    ]) {
      expect(response.safeParse({
        ok: true,
        value: { capabilities: [hostile] },
      }).success).toBe(false);
    }
  });

  it("accepts only renderer-safe exact Action Transfer catalog entries", () => {
    const response = ipcContract[ipcChannels.providerActionTransferCatalog].response;
    const capability = {
      display_name: "wan2.7-videoedit (DashScope)",
      selection: {
        model_id: "wan2.7-videoedit",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "dashscope",
      },
      source: "direct" as const,
    };

    expect(response.parse({
      ok: true,
      value: { capabilities: [capability] },
    })).toEqual({ ok: true, value: { capabilities: [capability] } });
    for (const hostile of [
      { ...capability, duration_policy: { kind: "enum", values: [2, 10] } },
      { ...capability, endpoint: "https://private.example" },
      {
        ...capability,
        selection: { ...capability.selection, workflow_id: "af-scail" },
      },
      { ...capability, source: "workflow" },
    ]) {
      expect(response.safeParse({
        ok: true,
        value: { capabilities: [hostile] },
      }).success).toBe(false);
    }
  });

  it("keeps workflow refresh profile-only and returns one safe aggregate", () => {
    const request = ipcContract[ipcChannels.providerWorkflowRefresh].request;
    const response = ipcContract[ipcChannels.providerWorkflowRefresh].response;
    const summary = {
      mapping_required: 2,
      ready: 18,
      total: 21,
      unsupported_output: 1,
    };

    expect(request.safeParse({ profile_id: providerProfile.profile_id }).success)
      .toBe(true);
    for (const extra of [
      { credential: "provider-secret" },
      { mapping: {} },
      { snapshot: { snapshot_id: `provider_snapshot_${"a".repeat(64)}` } },
    ]) {
      expect(request.safeParse({
        profile_id: providerProfile.profile_id,
        ...extra,
      }).success).toBe(false);
    }

    expect(response.safeParse({
      ok: true,
      value: {
        profile_id: providerProfile.profile_id,
        workflow_availability: summary,
      },
    }).success).toBe(true);
    expect(response.safeParse({
      ok: true,
      value: {
        profile_id: providerProfile.profile_id,
        workflow_availability: { ...summary, total: 20 },
      },
    }).success).toBe(false);
    for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(response.safeParse({
        ok: true,
        value: {
          profile_id: providerProfile.profile_id,
          workflow_availability: { ...summary, ready: value },
        },
      }).success).toBe(false);
    }
    expect(response.safeParse({
      ok: true,
      value: {
        prepared_id: "provider_prepared_01j00000000000000000000000",
        profile_id: providerProfile.profile_id,
        snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
        workflow_availability: summary,
      },
    }).success).toBe(false);
  });

  it("accepts typed credentials only for credential set and rejects unsafe provider data", () => {
    const credentialRef = "credential_01j00000000000000000000000";
    const unsafeValues = [
      {
        schema: ipcContract[ipcChannels.providerUpdate].request,
        value: { profile: { ...providerDraft, credential_ref: credentialRef } },
      },
      {
        schema: ipcContract[ipcChannels.providerUpdate].request,
        value: { profile: { ...providerDraft, connection_mode: "remote-safe" } },
      },
      {
        schema: ipcContract[ipcChannels.providerCredentialSet].request,
        value: {
          credential: {
            access_key: "kling-access-key",
            kind: "kling-access-secret",
          },
          profile_id: providerProfile.profile_id,
        },
      },
      {
        schema: ipcContract[ipcChannels.providerUpdate].request,
        value: {
          profile: {
            ...providerDraft,
            result_origins: [
              "https://results.example",
              "https://api.openai.com",
            ],
          },
        },
      },
      {
        schema: ipcContract[ipcChannels.providerList].response,
        value: {
          ok: true,
          value: {
            global_model_settings: emptyGlobalModelSettings,
            profiles: [{ ...providerProfile, credential_ref: credentialRef }],
          },
        },
      },
      {
        schema: ipcContract[ipcChannels.providerUpdate].response,
        value: {
          ok: true,
          value: { profile: { ...providerProfile, secret: "provider-secret" } },
        },
      },
      {
        schema: ipcContract[ipcChannels.providerUpdate].request,
      value: { profile: { ...providerDraft, origin: "https://user:pass@example.com" } },
      },
      {
        schema: ipcContract[ipcChannels.providerUpdate].request,
      value: { profile: { ...providerDraft, origin: "https://example.com/v1" } },
      },
      {
        schema: ipcContract[ipcChannels.providerUpdate].request,
        value: {
          profile: {
            ...providerDraft,
            models: [{ ...providerDraft.models[0], provider_id: "other" }],
          },
        },
      },
      {
        schema: ipcContract[ipcChannels.providerCredentialSet].response,
        value: {
          ok: true,
          value: { credential_configured: true, secret: "provider-secret" },
        },
      },
    ];

    for (const candidate of unsafeValues) {
      expect(candidate.schema.safeParse(candidate.value).success).toBe(false);
    }
    for (const channel of [
      ipcChannels.providerCatalog,
      ipcChannels.providerList,
      ipcChannels.providerTest,
      ipcChannels.providerUpdate,
      ipcChannels.providerWorkflowCatalog,
      ipcChannels.providerWorkflowRefresh,
    ] as const) {
      expect(ipcContract[channel].request.safeParse({ secret: "provider-secret" }).success)
        .toBe(false);
    }
  });

  it.each([
    ["secret", { secret: "not-inspected" }],
    ["API key", { nested: { "API-Key": "not-inspected" } }],
    ["token in an array", { nested: [{ refresh_Token: "not-inspected" }] }],
    ["password variant", { nested: { "database.password": "not-inspected" } }],
    ["credential variant", { "Provider Credential": "not-inspected" }],
  ])("rejects nested %s keys from ordinary settings updates", (_name, settings) => {
    expect(
      ipcContract[ipcChannels.settingsUpdate].request.safeParse({ settings })
        .success,
    ).toBe(false);
  });

  it("keeps non-sensitive ordinary settings and presence flags compatible", () => {
    expect(
      ipcContract[ipcChannels.settingsUpdate].request.safeParse({
        settings: {
          api_key_configured: true,
          editor: {
            autosave: true,
            layouts: [{ name: "compact" }],
          },
          theme: "dark",
        },
      }).success,
    ).toBe(true);
  });

  it("exposes only closed template summaries and opaque preview references", () => {
    expect(
      ipcContract[ipcChannels.templateList].response.safeParse({
        ok: true,
        value: { templates: [template] },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.templatePreview].request.safeParse({
        bundle: {
          digest: template.digest,
          id: template.id,
          version: template.version,
        },
        parameters: { accent: "#087d77", count: 2 },
        resources: {},
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.templatePreview].response.safeParse({
        ok: true,
        value: {
          preview: {
            digest: "b".repeat(64),
            expires_at: "2026-07-18T00:05:00.000Z",
            id: "preview_01j00000000000000000000000",
            schema_version: 1,
            task_id: "task_01j00000000000000000000000",
          },
        },
      }).success,
    ).toBe(true);
  });

  it("rejects unsafe template canvas and numeric parameter bounds", () => {
    const response = ipcContract[ipcChannels.templateList].response;

    expect(
      response.safeParse({
        ok: true,
        value: {
          templates: [
            {
              ...template,
              canvas: { dpr: 1, height: 1920, width: 1_000_000 },
            },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      response.safeParse({
        ok: true,
        value: {
          templates: [
            {
              ...template,
              parameters: {
                count: {
                  default: 9,
                  enum: [1, 9],
                  maximum: 8,
                  minimum: 1,
                  type: "integer",
                },
              },
            },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      response.safeParse({
        ok: true,
        value: {
          templates: [
            {
              ...template,
              parameters: {
                count: {
                  maximum: 0.8,
                  minimum: 0.2,
                  type: "integer",
                },
              },
            },
          ],
        },
      }).success,
    ).toBe(false);
  });

  it.each([
    ["list path", { templates: [{ ...template, path: "/private/templates" }] }],
    ["list bytes", { templates: [{ ...template, bytes: new Uint8Array([1]) }] }],
    [
      "preview timeout",
      {
        bundle: { digest: template.digest, id: template.id, version: template.version },
        parameters: {},
        resources: {},
        timeout_ms: 60_000,
      },
    ],
    [
      "preview byte budget",
      {
        bundle: { digest: template.digest, id: template.id, version: template.version },
        max_png_bytes: 1,
        parameters: {},
        resources: {},
      },
    ],
    [
      "preview path",
      {
        bundle: { digest: template.digest, id: template.id, version: template.version },
        parameters: {},
        path: "/private/preview.png",
        resources: {},
      },
    ],
  ])("rejects renderer-controlled or leaking %s fields", (name, value) => {
    const schema = name.startsWith("list")
      ? ipcContract[ipcChannels.templateList].response
      : ipcContract[ipcChannels.templatePreview].request;
    const candidate = name.startsWith("list")
      ? { ok: true, value }
      : value;
    expect(schema.safeParse(candidate).success).toBe(false);
  });

  it("accepts exactly one typed Pipeline request inside the task-start envelope", () => {
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: pipelineRequest,
        task_id: preparedTaskId,
        workspace: { display_title: "新任务", output_policy: "global" },
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: { source: "clip.mov", steps: ["trim", "export"] },
        task_id: preparedTaskId,
      }).success,
    ).toBe(false);
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: { input: pipelineRequest, schema_version: 1 },
        task_id: preparedTaskId,
      }).success,
    ).toBe(false);
  });

  it.each([
    { channel: ipcChannels.healthGet, request: {} },
    { channel: ipcChannels.providerCatalog, request: {} },
    { channel: ipcChannels.providerI2vCatalog, request: {} },
    {
      channel: ipcChannels.providerCredentialSet,
      request: {
        credential: { kind: "bearer", secret: "provider-secret" },
        profile_id: providerProfile.profile_id,
      },
    },
    { channel: ipcChannels.providerList, request: {} },
    {
      channel: ipcChannels.providerTest,
      request: { profile_id: providerProfile.profile_id },
    },
    {
      channel: ipcChannels.providerUpdate,
      request: { enabled: true, profile_id: providerProfile.profile_id },
    },
    { channel: ipcChannels.providerWorkflowCatalog, request: {} },
    {
      channel: ipcChannels.providerWorkflowRefresh,
      request: { profile_id: providerProfile.profile_id },
    },
    {
      channel: ipcChannels.resourceSelect,
      request: { kind: "audio", task_id: "task_7f3e" },
    },
    {
      channel: ipcChannels.resourceSelectAssets,
      request: { task_id: "task_7f3e" },
    },
    {
      channel: ipcChannels.resourceSelectImages,
      request: { task_id: "task_7f3e" },
    },
    { channel: ipcChannels.settingsGet, request: {} },
    {
      channel: ipcChannels.settingsUpdate,
      request: { settings: { theme: "dark" } },
    },
    { channel: ipcChannels.taskCancel, request: { task_id: "task_7f3e" } },
    { channel: ipcChannels.taskPrepare, request: {} },
    { channel: ipcChannels.taskResume, request: { task_id: "task_7f3e" } },
    {
      channel: ipcChannels.taskStart,
      request: { input: pipelineRequest, task_id: "task_7f3e" },
    },
    { channel: ipcChannels.taskSubscribe, request: { task_id: "task_7f3e" } },
    { channel: ipcChannels.templateList, request: {} },
    {
      channel: ipcChannels.templatePreview,
      request: {
        bundle: {
          digest: template.digest,
          id: template.id,
          version: template.version,
        },
        parameters: {},
        resources: {},
      },
    },
  ])("rejects unknown keys on $channel requests", ({ channel, request }) => {
    expect(
      ipcContract[channel].request.safeParse({ ...request, unexpected: true }).success,
    ).toBe(false);
  });

  it("accepts only lower-case onePix task IDs", () => {
    expect(
      ipcContract[ipcChannels.taskCancel].request.safeParse({
        task_id: "task_7f3e",
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.taskCancel].request.safeParse({
        task_id: "Task_7F3E",
      }).success,
    ).toBe(false);
  });

  it("uses strict discriminated success and error responses", () => {
    const response = ipcContract[ipcChannels.taskStart].response;

    expect(
      response.safeParse({ ok: true, value: { task_id: "task_7f3e" } }).success,
    ).toBe(true);
    expect(
      response.safeParse({
        error: { code: "TASK_REJECTED", message: "Task cannot start" },
        ok: false,
      }).success,
    ).toBe(true);
    expect(
      response.safeParse({ ok: true, value: { task_id: "task_7f3e" }, extra: true })
        .success,
    ).toBe(false);
    expect(
      response.safeParse({ error: { code: "TASK_REJECTED" }, ok: false }).success,
    ).toBe(false);
  });

  it("keeps request and response types tied to known channel literals", () => {
    expectTypeOf<keyof typeof ipcContract>().toEqualTypeOf<
      (typeof ipcChannels)[keyof typeof ipcChannels]
    >();
    expectTypeOf<string>().not.toMatchTypeOf<keyof typeof ipcContract>();

    type StartRequest = IpcRequest<typeof ipcChannels.taskStart>;
    type StartResponse = IpcResponse<typeof ipcChannels.taskStart>;

    expectTypeOf<StartRequest>().toMatchTypeOf<{
      input: {
        input: Record<string, unknown>;
        pipeline_id: string;
        pipeline_version: string;
        schema_version: 1;
      };
      task_id: string;
    }>();
    expectTypeOf<Extract<StartResponse, { ok: true }>>().toMatchTypeOf<{
      ok: true;
    }>();
    expectTypeOf<Extract<StartResponse, { ok: false }>>().toMatchTypeOf<{
      ok: false;
    }>();

  });
});

describe("Batch IPC contracts", () => {
  const input = {
    configuration: {
      n_scenes: 3,
      narration_max_words: 24,
      narration_min_words: 8,
      speech: {
        mode: "direct" as const,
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
    schema_version: 2 as const,
    title_prefix: "Series",
    topics: ["first", "second"],
  };
  const running = {
    active_index: 0,
    batch_id: "task_batch",
    completed: 0,
    items: [
      { index: 0, status: "running", task_id: "task_first" },
      { index: 1, status: "pending" },
    ],
    phase: "running",
    schema_version: 1 as const,
    total: 2,
  };

  it("accepts the three exact Batch IPC methods", () => {
    expect(desktopBatchCreateInputSchema.parse(input)).toEqual(input);
    const workspace = { display_title: "新任务", output_policy: "global" };
    expect(ipcContract[ipcChannels.batchStart].request.parse({ input, workspace }))
      .toEqual({ input, workspace });
    const creation_authorization={schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard"],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed"}}};
    expect(ipcContract[ipcChannels.batchStart].request.safeParse({input,workspace,creation_authorization}).success).toBe(false);
    expect(ipcContract[ipcChannels.batchStart].request.parse({input,workspace,creation_authorization,task_session_id:`task_session_${"a".repeat(26)}`})).toMatchObject({creation_authorization});
    expect(ipcContract[ipcChannels.batchStart].response.parse({
      ok: true,
      value: { batch_id: "task_batch" },
    })).toEqual({ ok: true, value: { batch_id: "task_batch" } });
    expect(ipcContract[ipcChannels.batchCancel].request.parse({
      batch_id: "task_batch",
    })).toEqual({ batch_id: "task_batch" });
    expect(ipcContract[ipcChannels.batchSubscribe].event?.parse({
      activity: running,
      batch_id: "task_batch",
    })).toEqual({ activity: running, batch_id: "task_batch" });
  });

  it("rejects malformed Batch activity snapshots and ownership mismatches", () => {
    for (const activity of [
      { ...running, active_index: 1 },
      { ...running, completed: 1 },
      { ...running, items: [...running.items, { index: 2, status: "pending" }] },
      { ...running, items: [running.items[1], running.items[0]] },
      { ...running, private_path: "/private/final.mp4" },
    ]) {
      expect(batchActivitySchema.safeParse(activity).success).toBe(false);
    }
    expect(ipcContract[ipcChannels.batchSubscribe].event?.safeParse({
      activity: running,
      batch_id: "task_other",
    }).success).toBe(false);
  });
});

describe("nested contract payloads", () => {
  const error = { code: "TASK_REJECTED", message: "Task cannot start" };
  const progressEvent = { event_type: "frame_step", progress: 0.25 };
  const taskEventRecord = {
    event: {
      pipeline_id: "asset-based",
      pipeline_version: "1.0.0",
      schema_version: 1,
      sequence: 0,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "pipeline.started",
    },
    journal_sequence: 0,
    kind: "pipeline",
    schema_version: 1,
    task_id: "task_7f3e",
  };

  it.each([
    {
      name: "unknown ipcErrorSchema key",
      schema: ipcContract[ipcChannels.taskStart].response,
      value: { error: { ...error, unexpected: true }, ok: false },
    },
    {
      name: "missing ipcErrorSchema message",
      schema: utilityEventSchema,
      value: {
        error: { code: error.code },
        request_id: "request_7f3e",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "utility.error",
      },
    },
    {
      name: "non-string ipcErrorSchema code",
      schema: ipcErrorSchema,
      value: { ...error, code: 500 },
    },
    {
      name: "unknown progressEventSchema key",
      schema: ipcContract[ipcChannels.taskSubscribe].event,
      value: {
        event: { ...progressEvent, unexpected: true },
        task_id: "task_7f3e",
      },
    },
    {
      name: "unknown TaskEventRecord key",
      schema: utilityEventSchema,
      value: {
        event: { ...taskEventRecord, unexpected: true },
        request_id: "request_7f3e",
        schema_version: 1,
        task_id: "task_7f3e",
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "task.event",
      },
    },
    {
      name: "non-number progressEventSchema progress",
      schema: progressEventSchema,
      value: { ...progressEvent, progress: "0.25" },
    },
  ])("rejects $name", ({ schema, value }) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe("utility schemas", () => {
  const envelope = {
    request_id: "request_7f3e",
    schema_version: 1,
    timestamp: "2026-07-11T12:34:56.000Z",
  };
  const pipelineRequest = {
    input: { files: ["/media/clip.mov"] },
    pipeline_id: "asset-based",
    pipeline_version: "1.0.0",
    schema_version: 1,
  };
  const taskEventRecord = {
    event: {
      pipeline_id: "asset-based",
      pipeline_version: "1.0.0",
      schema_version: 1,
      sequence: 0,
      timestamp: envelope.timestamp,
      type: "pipeline.started",
    },
    journal_sequence: 0,
    kind: "pipeline",
    schema_version: 1,
    task_id: "task_7f3e",
  };
  const workflowCatalogEntry = {
    availability: "ready",
    descriptor: {
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "e".repeat(64),
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: {},
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-flux",
    },
  } as const;

  it.each([
    { ...envelope, type: "health.check" },
    { ...envelope, task_id: "task_7f3e", type: "task.cancel" },
    { ...envelope, task_id: "task_7f3e", type: "task.resume" },
    {
      ...envelope,
      input: pipelineRequest,
      task_id: "task_7f3e",
      type: "task.start",
    },
    { ...envelope, type: "utility.shutdown" },
  ])("accepts the utility command %s", (command) => {
    expect(utilityCommandSchema.safeParse(command).success).toBe(true);
  });

  it.each([
    { ...envelope, type: "health.ready" },
    { ...envelope, recovered_batch_ids: ["task_recovered"], type: "health.ready" },
    { ...envelope, type: "health.pong" },
    {
      ...envelope,
      event: taskEventRecord,
      task_id: "task_7f3e",
      type: "task.event",
    },
    { ...envelope, task_id: "task_7f3e", type: "task.interrupted" },
    {
      ...envelope,
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
      task_id: "task_7f3e",
      type: "task.failed",
    },
    {
      ...envelope,
      error: { code: "INVALID_COMMAND", message: "Unsupported command" },
      type: "utility.error",
    },
  ])("accepts the utility event %s", (event) => {
    expect(utilityEventSchema.safeParse(event).success).toBe(true);
  });

  it("carries only strict safe workflow catalog entries across Utility", () => {
    const providerEnvelope = {
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: envelope.timestamp,
    } as const;
    expect(utilityCommandSchema.safeParse({
      ...providerEnvelope,
      type: "provider.workflow-catalog",
    }).success).toBe(true);
    expect(utilityEventSchema.safeParse({
      ...providerEnvelope,
      type: "provider.workflow-cataloged",
      workflows: [workflowCatalogEntry],
    }).success).toBe(true);
    expect(utilityEventSchema.safeParse({
      ...providerEnvelope,
      type: "provider.workflow-cataloged",
      workflows: [{
        ...workflowCatalogEntry,
        descriptor: {
          ...workflowCatalogEntry.descriptor,
          uploaded_filename: "private-input.png",
        },
      }],
    }).success).toBe(false);
  });

  it("types workflow catalog listing on Provider Utility control and client", () => {
    type ListWorkflowCatalog = () => Promise<readonly WorkflowCatalogEntry[]>;
    expectTypeOf<ProviderUtilityControl["listWorkflowCatalog"]>()
      .toEqualTypeOf<ListWorkflowCatalog>();
    expectTypeOf<ProviderUtilityClient["listWorkflowCatalog"]>()
      .toEqualTypeOf<ListWorkflowCatalog>();
  });

  it.each([
    {
      event: {
        output: { private_result: "must-not-cross-task" },
        schema_version: 1,
        sequence: 8,
        timestamp: envelope.timestamp,
        type: "pipeline.completed",
      },
      kind: "pipeline",
      name: "pipeline completion",
    },
    {
      event: {
        detail: "producing assets",
        progress: 0.5,
        schema_version: 1,
        sequence: 4,
        stage: "produce_assets",
        timestamp: envelope.timestamp,
        type: "stage.progress",
      },
      kind: "pipeline",
      name: "pipeline progress",
    },
    {
      event: {
        attributes: { private_trace: "must-not-cross-task" },
        name: "cross-task trace",
        schema_version: 1,
        sequence: 3,
        timestamp: envelope.timestamp,
      },
      kind: "trace",
      name: "trace",
    },
  ] as const)("rejects cross-task $name ownership", ({ event, kind }) => {
    expect(utilityEventSchema.safeParse({
      ...envelope,
      event: {
        event,
        journal_sequence: 9,
        kind,
        schema_version: 1,
        task_id: "task_b",
      },
      task_id: "task_a",
      type: "task.event",
    }).success).toBe(false);
  });

  it.each([
    {
      name: "an unknown command type",
      schema: utilityCommandSchema,
      value: { ...envelope, type: "task.unknown" },
    },
    {
      name: "an unknown event type",
      schema: utilityEventSchema,
      value: { ...envelope, type: "task.unknown" },
    },
    {
      name: "a command missing request_id",
      schema: utilityCommandSchema,
      value: {
        schema_version: envelope.schema_version,
        timestamp: envelope.timestamp,
        type: "health.check",
      },
    },
    {
      name: "an event missing request_id",
      schema: utilityEventSchema,
      value: {
        schema_version: envelope.schema_version,
        timestamp: envelope.timestamp,
        type: "health.ready",
      },
    },
    {
      name: "a command missing timestamp",
      schema: utilityCommandSchema,
      value: {
        request_id: envelope.request_id,
        schema_version: envelope.schema_version,
        type: "health.check",
      },
    },
    {
      name: "an event missing timestamp",
      schema: utilityEventSchema,
      value: {
        request_id: envelope.request_id,
        schema_version: envelope.schema_version,
        type: "health.ready",
      },
    },
    {
      name: "a command missing schema_version",
      schema: utilityCommandSchema,
      value: {
        request_id: envelope.request_id,
        timestamp: envelope.timestamp,
        type: "health.check",
      },
    },
    {
      name: "an event missing schema_version",
      schema: utilityEventSchema,
      value: {
        request_id: envelope.request_id,
        timestamp: envelope.timestamp,
        type: "health.ready",
      },
    },
    {
      name: "task.cancel without task_id",
      schema: utilityCommandSchema,
      value: { ...envelope, type: "task.cancel" },
    },
    {
      name: "task.resume without task_id",
      schema: utilityCommandSchema,
      value: { ...envelope, type: "task.resume" },
    },
    {
      name: "task.start without task_id",
      schema: utilityCommandSchema,
      value: { ...envelope, input: pipelineRequest, type: "task.start" },
    },
    {
      name: "task.start without input",
      schema: utilityCommandSchema,
      value: { ...envelope, task_id: "task_7f3e", type: "task.start" },
    },
    {
      name: "task.event without task_id",
      schema: utilityEventSchema,
      value: {
        ...envelope,
        event: taskEventRecord,
        type: "task.event",
      },
    },
    {
      name: "task.interrupted without task_id",
      schema: utilityEventSchema,
      value: { ...envelope, type: "task.interrupted" },
    },
    {
      name: "task.failed with an unsanitized error",
      schema: utilityEventSchema,
      value: {
        ...envelope,
        error: { message: "raw provider response: secret" },
        task_id: "task_7f3e",
        type: "task.failed",
      },
    },
    {
      name: "a command with an unknown key",
      schema: utilityCommandSchema,
      value: { ...envelope, extra: true, type: "health.check" },
    },
    {
      name: "an invalid ISO timestamp",
      schema: utilityEventSchema,
      value: { ...envelope, timestamp: "not-a-timestamp", type: "health.ready" },
    },
    {
      name: "a schema version other than 1",
      schema: utilityEventSchema,
      value: { ...envelope, schema_version: 2, type: "health.ready" },
    },
  ])("rejects $name", ({ schema, value }) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});
