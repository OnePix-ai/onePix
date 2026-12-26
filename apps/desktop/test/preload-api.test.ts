import { cloudFixture } from "./cloud-task-fixture.js";
import {
  batchActivitySchema,
  desktopBatchCreateInputSchema,
  historyDetailSchema,
  historyDeleteResultSchema,
  historyExportResultSchema,
  historyPageSchema,
  historyVideoSaveResultSchema,
  ipcChannels,
  taskResourceUsageSchema,
  type IpcChannel,
} from "@onepix/contracts";

import { describe, expect, it, vi } from "vitest";

import {
  createOnePixApi,
  OnePixApiError,
  type IpcRendererPort,
  type BatchActivity,
  type TaskActivity,
} from "../src/preload/api.js";

type PortListener = (value: unknown) => void;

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
const DEFAULT_WORKSPACE = {
  display_title: "新任务",
  output_policy: "global" as const,
};
const PROJECT_ID = `project_${"a".repeat(26)}` as const;
const PROJECT_SELECTION_ID = `project_selection_${"b".repeat(26)}`;
const PROJECT_NODE_ID = `project_node_${"c".repeat(26)}`;

it("captures transferred files from a native File, never a supplied path, with a bounded virtual file fallback",async()=>{
 const port=new FakeIpcRendererPort();
 const file=new File(["notes"],"notes.md");
 const scope={kind:"global"} as const;
 const api=createOnePixApi(port, candidate=>{
   if (!(candidate instanceof File)) throw Error("not a File");
   return candidate===file?"/tmp/notes.md":"";
 });
 const value={status:"rejected",reason:"attachment_unsupported"};
 port.invokePlans.push({ok:true,value},{ok:true,value});
 expect(await api.project.captureAttachment!(scope,file)).toEqual(value);
 expect(port.invocations[0]).toEqual({channel:ipcChannels.projectAttachmentCapture,request:{scope,source:{kind:"local",absolute_path:"/tmp/notes.md"}}});
 await expect(api.project.captureAttachment!(scope,"/private/secret" as never)).rejects.toBeDefined();
 const pasted=new File(["copy"],"copy.md");
 await api.project.captureAttachment!(scope,pasted);
 expect(port.invocations[1]?.request).toMatchObject({scope,source:{kind:"clipboard",name:"copy.md",bytes:new TextEncoder().encode("copy")}});
 expect(port.invocations).toHaveLength(2);
});

it("captures durable Agent file references using only native node and task identities",async()=>{
 const port=new FakeIpcRendererPort(),api=createOnePixApi(port);
 const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"剧本.md",kind:"text" as const,scope:{kind:"global" as const}};
 port.invokePlans.push({ok:true,value:reference});
 expect(await api.project.captureFileForCreation!({kind:"global"},PROJECT_NODE_ID,"task_session_01k00000000000000000000000")).toEqual(reference);
 expect(port.invocations.at(-1)).toEqual({channel:ipcChannels.projectFileCreationReference,request:{scope:{kind:"global"},node_id:PROJECT_NODE_ID,task_session_id:"task_session_01k00000000000000000000000"}});
 await expect(api.project.captureFileForCreation!({kind:"global",root_path:"/private/secret"} as never,PROJECT_NODE_ID)).rejects.toBeInstanceOf(OnePixApiError);
 expect(port.invocations).toHaveLength(1);
});
const PROJECT_SUMMARY = {
  availability: "available" as const,
  display_name: "春季新品",
  project_id: PROJECT_ID,
  revision: 0,
  schema_version: 1 as const,
};
const BATCH_ACTIVITY = batchActivitySchema.parse({
  active_index: 0,
  batch_id: "task_batch",
  completed: 0,
  items: [
    { index: 0, status: "running", task_id: "task_child_0" },
    { index: 1, status: "pending" },
  ],
  phase: "running",
  schema_version: 1,
  total: 2,
});
const TEMPLATE_SUMMARY = {
  agentMetadata: {
    compatibleInputs: ["image" as const],
    summary: "A quiet editorial image layout",
    tags: ["editorial"],
    visualTraits: ["minimal"],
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
  task_id: "task_01j00000000000000000000000",
};
const HISTORY_TASK_ID = "task_history_preload";
const TASK_RESOURCE_USAGE = taskResourceUsageSchema.parse({
  active_execution_ms: 125,
  cache_eligible_lookups: 4,
  cache_hits: 3,
  first_response_ms: 42,
  generation_requests: 2,
  input_tokens: 120,
  output_tokens: 48,
  schema_version: 1,
  token_reporting: "complete",
});
const HISTORY_SUMMARY = {
  completed_at: "2026-07-18T00:00:00.000Z",
  created_at: "2026-07-18T00:00:00.000Z",
  diagnostic_code: null,
  duration_seconds: 4,
  export_available: true,
  frame_count: 0,
  has_final_video: false,
  persistence_warning: false,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1 as const,
  status: "completed" as const,
  task_id: HISTORY_TASK_ID,
  title: "History preload fixture",
  updated_at: "2026-07-18T00:00:00.000Z",
};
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
const HISTORY_DETAIL = historyDetailSchema.parse({
  delete_eligible: true,
  export_eligible: true,
  facts: [],
  frames: [],
  schema_version: 1,
  summary: HISTORY_SUMMARY,
  terminal_diagnostic: null,
  warnings: [],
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
const PROVIDER_PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const PROVIDER_PROFILE = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  alias: "OpenAI-compatible Text",
  connection_mode: "local-validation" as const,
  credential_kind: "bearer" as const,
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
};
const PROVIDER_GLOBAL_MODEL_SETTINGS = {
  agent_defaults: {},
  defaults: {},
} as const;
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
const PROVIDER_DESCRIPTOR = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  capabilities: ["text" as const],
  config_schema_version: 1 as const,
  display_name: "OpenAI-compatible Text",
  provider_id: "openai-compatible",
  transport_kinds: ["https" as const],
};
const CAPABILITY_CATALOG = {
  defaults: {
    text: {
      model_id: "gpt-4.1-mini",
      profile_id: PROVIDER_PROFILE_ID,
      provider_id: "openai-compatible",
    },
  },
  entries: [{
    alias: "OpenAI-compatible Text",
    capability: "text" as const,
    enabled: true,
    model_display_name: "gpt-4.1-mini",
    model_id: "gpt-4.1-mini",
    profile_id: PROVIDER_PROFILE_ID,
    provider_display_name: "OpenAI-compatible Text",
    provider_id: "openai-compatible",
    verified: true,
  }],
};
const WORKFLOW_CATALOG = [{
  availability: "ready" as const,
  descriptor: {
    adapter: { id: "comfyui", version: "1.0.0" },
    capabilities: ["speech" as const],
    digest: "c".repeat(64),
    display_name: "Edge speech",
    model_id: "workflow-runtime",
    parameter_schema: {},
    provider_id: "comfyui.local",
    supports_cancel: true,
    version: "1.0.0",
    workflow_id: "tts-edge",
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

interface Deferred<Value> {
  promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

class FakeIpcRendererPort implements IpcRendererPort {
  readonly invocations: Array<{ channel: IpcChannel; request: unknown }> = [];
  readonly invokePlans: Array<Promise<unknown> | unknown> = [];
  readonly listeners = new Set<PortListener>();
  readonly subscribedChannels: IpcChannel[] = [];
  beforeInvoke: ((channel: IpcChannel, request: unknown) => void) | undefined;
  disposeAttempts = 0;
  emitDuringSubscribe: unknown | undefined;
  failUnsubscribe: Error | undefined;
  invokeFailure: Error | undefined;
  nextResponse: unknown | undefined;
  onDispose: (() => void) | undefined;
  registrationFailure: "nonfunction" | "throw" | undefined;

  invoke(channel: IpcChannel, request: unknown): Promise<unknown> {
    this.invocations.push({ channel, request });
    this.beforeInvoke?.(channel, request);
    if (this.invokeFailure !== undefined) {
      return Promise.reject(this.invokeFailure);
    }
    if (this.invokePlans.length > 0) {
      return Promise.resolve(this.invokePlans.shift());
    }
    if (this.nextResponse !== undefined) {
      return Promise.resolve(this.nextResponse);
    }
    return Promise.resolve(responseFor(channel, request));
  }

  subscribe(
    channel:
      | typeof ipcChannels.batchSubscribe
      | typeof ipcChannels.taskSessionSubscribe
      | typeof ipcChannels.taskSubscribe,
    listener: PortListener,
  ): () => void {
    this.subscribedChannels.push(channel);
    this.listeners.add(listener);
    if (this.emitDuringSubscribe !== undefined) {
      listener(this.emitDuringSubscribe);
    }
    if (this.registrationFailure === "throw") {
      throw new Error("Electron /private/provider-secret");
    }
    if (this.registrationFailure === "nonfunction") {
      return undefined as unknown as () => void;
    }
    return () => {
      this.disposeAttempts += 1;
      this.listeners.delete(listener);
      this.onDispose?.();
      if (this.failUnsubscribe !== undefined) {
        throw this.failUnsubscribe;
      }
    };
  }

  emit(value: unknown): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }
}

function responseFor(channel: IpcChannel, request: unknown): unknown {
  switch (channel) {
    case ipcChannels.appOpenRepository:
    case ipcChannels.appCopyVideoScreenshot:
      return { ok: true, value: {} };
    case ipcChannels.batchCancel:
    case ipcChannels.batchSubscribe:
      return { ok: true, value: request };
    case ipcChannels.batchStart:
      return { ok: true, value: { batch_id: "task_batch" } };
    case ipcChannels.healthGet:
      return { ok: true, value: {} };
    case ipcChannels.historyList:
      return { ok: true, value: HISTORY_PAGE };
    case ipcChannels.historyGet:
      return { ok: true, value: HISTORY_DETAIL };
    case ipcChannels.taskResourceUsage:
      return { ok: true, value: TASK_RESOURCE_USAGE };
    case ipcChannels.historyExportTask:
      return { ok: true, value: HISTORY_EXPORT_RESULT };
    case ipcChannels.historyDeleteTask:
      return { ok: true, value: HISTORY_DELETE_RESULT };
    case ipcChannels.historyRecoverDownload:
      return { ok: true, value: cloudFixture(HISTORY_TASK_ID).result };
    case ipcChannels.historySaveVideo:
      return { ok: true, value: HISTORY_VIDEO_SAVE_RESULT };
    case ipcChannels.projectCreate:
    case ipcChannels.projectRename:
      return { ok: true, value: PROJECT_SUMMARY };
    case ipcChannels.projectList:
      return { ok: true, value: { projects: [PROJECT_SUMMARY] } };
    case ipcChannels.projectPickFolder:
      return {
        ok: true,
        value: {
          derived_display_name: "春季新品",
          expires_at: "2026-08-12T09:05:00.000Z",
          selection_id: PROJECT_SELECTION_ID,
        },
      };
    case ipcChannels.projectRelocate:
      return { ok: true, value: { ...PROJECT_SUMMARY, revision: 1 } };
    case ipcChannels.projectRemove:
      return { ok: true, value: { removed: true } };
    case ipcChannels.projectFilesList:
      return {
        ok: true,
        value: {
          cursor: null,
          items: [],
          schema_version: 1,
          scope: { kind: "project", project_id: PROJECT_ID },
          scope_revision: 0,
        },
      };
    case ipcChannels.materialFiles:
      return { ok: true, value: { kind: "scopes", project_ids: [PROJECT_ID] } };
    case ipcChannels.projectFilePreview:
      return {
        ok: true,
        value: {
          kind: "unsupported",
          label: "brief.txt",
          node_id: PROJECT_NODE_ID,
          schema_version: 1,
        },
      };
    case ipcChannels.projectFileReference:
      return {
        ok: true,
        value: {
          display_name: "clip.mp4",
          resource: {
            digest: "d".repeat(64),
            id: `res_${"e".repeat(26)}`,
            schema_version: 1,
            task_id: "task_1",
          },
        },
      };
    case ipcChannels.projectFileAgentReference:
      return {
        ok: true,
        value: {
          display_label: "brief.txt",
          document_id: "doc_1",
          scope: { id: PROJECT_ID, kind: "project" },
          source_sha256: "f".repeat(64),
        },
      };
    case ipcChannels.projectFolderOpen:
      return { ok: true, value: {} };
    case ipcChannels.providerCatalog:
      return { ok: true, value: { providers: [PROVIDER_DESCRIPTOR] } };
    case ipcChannels.providerCapabilityCatalog:
      return { ok: true, value: CAPABILITY_CATALOG };
    case ipcChannels.providerTemplateList:
      return { ok: true, value: { templates: [PROVIDER_TEMPLATE] } };
    case ipcChannels.providerActionTransferCatalog:
      return { ok: true, value: { capabilities: ACTION_TRANSFER_CATALOG } };
    case ipcChannels.providerI2vCatalog:
      return { ok: true, value: { capabilities: I2V_CATALOG } };
    case ipcChannels.providerCredentialSet:
      return { ok: true, value: { credential_configured: true } };
    case ipcChannels.providerCreate:
    case ipcChannels.providerUpdate:
      return {
        ok: true,
        value: {
          alias: "OpenAI-compatible Text",
          enabled: true,
          profile_id: PROVIDER_PROFILE_ID,
        },
      };
    case ipcChannels.providerList:
      return {
        ok: true,
        value: {
          global_model_settings: PROVIDER_GLOBAL_MODEL_SETTINGS,
          profiles: [PROVIDER_PROFILE],
        },
      };
    case ipcChannels.providerRemove:
      return { ok: true, value: { profile_id: PROVIDER_PROFILE_ID } };
    case ipcChannels.providerAgentDefaultSet:
    case ipcChannels.providerSetDefault:
      return {
        ok: true,
        value: {
          ...(request as object),
          provider_id: "openai-compatible",
        },
      };
    case ipcChannels.providerGlobalModelSettingsSet:
      return { ok: true, value: request };
    case ipcChannels.providerTest:
      return {
        ok: true,
        value: {
          mode: "local-validation",
          model_id: "gpt-4.1-mini",
          provider_id: "openai-compatible",
        },
      };
    case ipcChannels.providerModelRefresh:
      return {
        ok: true,
        value: {
          models: PROVIDER_PROFILE.models,
          profile_id: PROVIDER_PROFILE_ID,
          stale: false,
        },
      };
    case ipcChannels.providerVoiceList:
      return {
        ok: true,
        value: { catalog: null, custom_voice_id_allowed: false },
      };
    case ipcChannels.providerVoiceRefresh:
      return {
        ok: true,
        value: { catalog: null, custom_voice_id_allowed: true },
      };
    case ipcChannels.providerWorkflowCatalog:
      return { ok: true, value: { workflows: WORKFLOW_CATALOG } };
    case ipcChannels.providerWorkflowRefresh:
      return {
        ok: true,
        value: {
          profile_id: PROVIDER_PROFILE_ID,
          workflow_availability: {
            mapping_required: 0,
            ready: 21,
            total: 21,
            unsupported_output: 0,
          },
        },
      };
    case ipcChannels.resourceSelect:
      return {
        ok: true,
        value: {
          display_name: "voice.wav",
          resource: {
            digest: "d".repeat(64),
            id: "res_01j00000000000000000000000",
            schema_version: 1,
            task_id: "task_1",
          },
        },
      };
    case ipcChannels.resourceSelectAssets:
      return {
        ok: true,
        value: {
          assets: [
            {
              display_name: "cover.png",
              kind: "image",
              resource: {
                digest: "e".repeat(64),
                id: "res_01j00000000000000000000001",
                schema_version: 1,
                task_id: "task_1",
              },
            },
          ],
        },
      };
    case ipcChannels.resourceSelectImages:
      return {
        ok: true,
        value: {
          images: [
            {
              display_name: "first.png",
              resource: {
                digest: "f".repeat(64),
                id: "res_01j00000000000000000000002",
                schema_version: 1,
                task_id: "task_1",
              },
            },
          ],
        },
      };
    case ipcChannels.voiceInput:
      return {ok:true,value:{status:"unprepared"}};
    case ipcChannels.settingsGet:
      return { ok: true, value: { settings: { theme: "dark" } } };
    case ipcChannels.settingsUpdate:
      return { ok: true, value: request };
    case ipcChannels.taskCancel:
    case ipcChannels.taskResume:
      return { ok: true, value: request };
    case ipcChannels.updatesCheck:
    case ipcChannels.updatesDismissReminder:
    case ipcChannels.updatesDownload:
    case ipcChannels.updatesGet:
    case ipcChannels.updatesRestartAndInstall:
      return {
        ok: true,
        value: {
          current_version: "0.1.0",
          schema_version: 1,
          state: "idle",
        },
      };
    case ipcChannels.taskSubscribe:
      return { ok: true, value: request };
    case ipcChannels.taskPrepare:
      return { ok: true, value: { task_id: "task_1" } };
    case ipcChannels.taskRename:
      return {
        ok: true,
        value: {
          created_at: "2026-08-12T09:00:00.000Z",
          display_title: "新标题",
          output_policy: "global",
          schema_version: 1,
          task_id: "task_1",
          updated_at: "2026-08-12T09:01:00.000Z",
        },
      };
    case ipcChannels.taskStart:
      return { ok: true, value: { task_id: "task_1" } };
    case ipcChannels.productionManifest:
      return { ok: true, value: { status: "ready", shots: [] } };
    case ipcChannels.templateList:
      return { ok: true, value: { templates: [TEMPLATE_SUMMARY] } };
    case ipcChannels.templatePreview:
      return { ok: true, value: { preview: PREVIEW_REF } };
  }
}

function expectFailure(
  error: unknown,
  code: string,
  message: string,
  forbidden: string[] = [],
): void {
  expect(error).toBeInstanceOf(OnePixApiError);
  expect(error).toMatchObject({ code, message, name: "OnePixApiError" });
  for (const value of forbidden) {
    expect(String(error)).not.toContain(value);
    expect(JSON.stringify(error)).not.toContain(value);
  }
}

function expectSyncFailure(action: () => void, code: string, message: string): void {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  expectFailure(thrown, code, message, ["Electron", "/private", "provider-secret"]);
}

async function settleBackground(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function taskEvent(action: string, progress = 0.5): unknown {
  return { event: { action, event_type: "progress", progress }, task_id: "task_1" };
}

describe("createOnePixApi", () => {
  it("exposes a fixed repository opener without renderer-controlled input", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.app.openRepository()).resolves.toBeUndefined();
    expect(port.invocations).toEqual([{
      channel: ipcChannels.appOpenRepository,
      request: {},
    }]);
  });

  it("forwards screenshot bytes through the dedicated app channel", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    await expect(api.app.copyVideoScreenshot("cG5n")).resolves.toBeUndefined();
    expect(port.invocations).toEqual([{
      channel: ipcChannels.appCopyVideoScreenshot,
      request: { png_base64: "cG5n" },
    }]);
  });

  it("requests a browser preview by node and preserves static reads for other callers", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const scope = { kind: "global" } as const;
    const value = { kind: "browser", schema_version: 1 };
    const html = {
      kind: "html", schema_version: 1, label: "页面.html", node_id: PROJECT_NODE_ID, html: "<p>页面</p>",
    };
    port.invokePlans.push({ ok: true, value }, { ok: true, value: html });
    await expect(api.project.previewFile(scope, PROJECT_NODE_ID, "browser")).resolves.toEqual(value);
    await expect(api.project.previewFile(scope, PROJECT_NODE_ID)).resolves.toEqual(html);
    await expect(api.project.previewFile(scope, PROJECT_NODE_ID, "file:///" as never)).rejects.toBeInstanceOf(OnePixApiError);
    expect(port.invocations).toEqual([
      { channel: ipcChannels.projectFilePreview, request: { node_id: PROJECT_NODE_ID, scope, view: "browser" } },
      { channel: ipcChannels.projectFilePreview, request: { node_id: PROJECT_NODE_ID, scope } },
    ]);
  });

  it("serializes the closed project API without paths or raw handles", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const scope = { kind: "project" as const, project_id: PROJECT_ID };

    await expect(api.project.pickFolder()).resolves.toMatchObject({
      selection_id: PROJECT_SELECTION_ID,
    });
    await expect(api.project.create(PROJECT_SELECTION_ID, "春季新品"))
      .resolves.toEqual(PROJECT_SUMMARY);
    await expect(api.project.list()).resolves.toEqual([PROJECT_SUMMARY]);
    await expect(api.project.relocate(PROJECT_ID, 0)).resolves.toMatchObject({
      revision: 1,
    });
    await expect(api.project.remove(PROJECT_ID, 1)).resolves.toEqual({
      removed: true,
    });
    await api.project.rename(PROJECT_ID, "新品", 0);
    await api.project.listFiles(scope, null, null);
    await expect(api.project.materialScopes?.()).resolves.toEqual([PROJECT_ID]);
    expect(port.invocations).toContainEqual({channel:ipcChannels.materialFiles,request:{kind:"list_scopes"}});
    await api.project.previewFile(scope, PROJECT_NODE_ID);
    await api.project.referenceFile(scope, PROJECT_NODE_ID, "task_1");
    await api.project.referenceFileForAgent(scope, PROJECT_NODE_ID, {
      workspace: DEFAULT_WORKSPACE, operation_id: "original_project_reference",
    });
    expect(port.invocations).toContainEqual({ channel: ipcChannels.projectFileAgentReference,
      request: { scope, node_id: PROJECT_NODE_ID, workspace: DEFAULT_WORKSPACE,
        operation_id: "original_project_reference" } });
    await expect(api.project.openFolder(scope)).resolves.toBeUndefined();
    await api.project.renameTask("task_1", "新标题");

    expect(JSON.stringify(port.invocations)).not.toMatch(
      /root_path|filePaths|directoryHandle|\/Users\//u,
    );
  });

  it("rejects unknown project, scope, and workspace fields before invoke", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.project.listFiles(
      { kind: "project", project_id: PROJECT_ID, root_path: "/private/project" } as never,
      null,
      null,
    )).rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST" });
    await expect(api.task.start("task_1", PIPELINE_REQUEST, {
      ...DEFAULT_WORKSPACE,
      unexpected: true,
    } as never)).rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST" });
    await expect(api.batch.start(BATCH_INPUT, {
      ...DEFAULT_WORKSPACE,
      root_path: "/private/project",
    } as never)).rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST" });
    expect(port.invocations).toEqual([]);
  });

  it("rejects task and batch starts that omit an explicit workspace", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(Reflect.apply(api.task.start, api.task, ["task_1", PIPELINE_REQUEST]))
      .rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST" });
    await expect(Reflect.apply(api.batch.start, api.batch, [BATCH_INPUT]))
      .rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST" });
    expect(port.invocations).toEqual([]);
  });

  it("maps prepared Quick Create and opaque resource selection to fixed channels", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const prepared = await api.task.prepare();
    const selected = await api.resource.select(prepared.task_id, "audio");
    await api.resource.select(prepared.task_id, "image");
    await api.resource.select(prepared.task_id, "video");
    const selectedAssets = await api.resource.selectAssets(prepared.task_id);
    const selectedImages = await api.resource.selectImages(prepared.task_id);
    await api.task.start(prepared.task_id, PIPELINE_REQUEST, DEFAULT_WORKSPACE);

    expect(prepared).toEqual({ task_id: "task_1" });
    expect(selected).toEqual({
      display_name: "voice.wav",
      resource: {
        digest: "d".repeat(64),
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_1",
      },
    });
    expect(selectedAssets).toEqual({
      assets: [{
        display_name: "cover.png",
        kind: "image",
        resource: {
          digest: "e".repeat(64),
          id: "res_01j00000000000000000000001",
          schema_version: 1,
          task_id: "task_1",
        },
      }],
    });
    expect(selectedImages).toMatchObject({
      images: [{ display_name: "first.png" }],
    });
    expect(port.invocations.slice(-7)).toEqual([
      { channel: ipcChannels.taskPrepare, request: {} },
      {
        channel: ipcChannels.resourceSelect,
        request: { kind: "audio", task_id: "task_1" },
      },
      {
        channel: ipcChannels.resourceSelect,
        request: { kind: "image", task_id: "task_1" },
      },
      {
        channel: ipcChannels.resourceSelect,
        request: { kind: "video", task_id: "task_1" },
      },
      {
        channel: ipcChannels.resourceSelectAssets,
        request: { task_id: "task_1" },
      },
      {
        channel: ipcChannels.resourceSelectImages,
        request: { task_id: "task_1" },
      },
      {
        channel: ipcChannels.taskStart,
        request: {
          input: PIPELINE_REQUEST,
          task_id: "task_1",
          workspace: DEFAULT_WORKSPACE,
        },
      },
    ]);
    expect(JSON.stringify(selected)).not.toMatch(/\/private|\/media|path/i);
  });
  it("admits only scoped production manifest operations through the task API", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const query = { action: "episode-status" as const, project_id: "project_" + "p".repeat(26), series_id: "Mumu", episode_id: "E01" };
    await expect(api.task.productionManifest!(query)).resolves.toEqual({ status: "ready", shots: [] });
    await expect(api.task.productionManifest!({ ...query, action: "export" } as never)).rejects.toThrow();
    expect(port.invocations).toEqual([{ channel: ipcChannels.productionManifest, request: query }]);
  });
  it("exposes only the fixed method groups and no raw IPC or filesystem capability", () => {
    const api = createOnePixApi(new FakeIpcRendererPort());

    expect(Object.keys(api)).toEqual([
      "agent",
      "taskSession",
      "cliSkill",
      "app",
      "batch",
      "health",
      "history",
      "taskResources",
      "project",
      "providers",
      "resource",
      "searchConnectors",
      "settings",
      "storage",
      "task",
      "templates",
      "updates",
    ]);
    expect(Object.keys(api.batch)).toEqual(["start", "cancel", "subscribe"]);
    expect(Object.keys(api.cliSkill ?? {})).toEqual(["status", "install", "download"]);
    expect(Object.keys(api.health)).toEqual(["get"]);
    expect(Object.keys(api.history).sort()).toEqual([
      "deleteTask",
      "exportTask",
      "get",
      "list",
      "recoverDownload",
      "resourceUsage",
      "saveVideo",
    ]);
    expect(Object.keys(api.project)).toEqual([
      "getWorkspaceGrant",
      "updateWorkspaceGrant",
      "onFilesChanged",
      "pickFolder",
      "create",
      "list",
      "relocate",
      "remove",
      "rename",
      "listFiles",
      "materialFiles",
      "materialScopes",
      "previewFile",
      "referenceFile",
      "referenceFileForAgent",
      "importMessageImage",
      "previewMessageImage",
      "captureFileForCreation",
      "captureAttachment",
      "openFolder",
      "renameTask",
    ]);
    expect(Object.keys(api.providers)).toEqual([
      "actionTransferCatalog",
      "catalog",
      "capabilityCatalog",
      "create",
      "i2vCatalog",
      "list",
      "settings",
      "probeModelCapabilities",
      "refreshModels",
      "refreshVoices",
      "remove",
      "setCredential",
      "setDefault",
      "setAgentDefault",
      "setGlobalModelSettings",
      "templates",
      "test",
      "update",
      "voices",
      "workflowCatalog",
      "refreshWorkflows",
    ]);
    expect(Object.keys(api.task)).toEqual(["productionManifest", "prepare", "start", "cancel", "resume", "subscribe"]);
    expect(Object.keys(api.resource)).toEqual(["select", "selectAssets", "selectImages"]);
    expect(Object.keys(api.settings)).toEqual(["voiceInput","get", "update"]);
    expect(Object.keys(api.templates)).toEqual(["list", "preview"]);
    expect(Object.keys(api.updates)).toEqual([
      "get",
      "check",
      "dismissReminder",
      "download",
      "restartAndInstall",
      "subscribe",
    ]);

    for (const forbidden of ["fs", "invoke", "ipcRenderer", "on", "send", "shell", "path"]) {
      expect(api).not.toHaveProperty(forbidden);
    }
  });

  it("maps update commands through the validated closed response boundary", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.updates.get()).resolves.toEqual({
      current_version: "0.1.0",
      schema_version: 1,
      state: "idle",
    });
    await api.updates.check();
    await api.updates.dismissReminder();
    await api.updates.download();
    await api.updates.restartAndInstall();
    expect(port.invocations.slice(-5)).toEqual([
      { channel: ipcChannels.updatesGet, request: {} },
      { channel: ipcChannels.updatesCheck, request: {} },
      { channel: ipcChannels.updatesDismissReminder, request: {} },
      { channel: ipcChannels.updatesDownload, request: {} },
      { channel: ipcChannels.updatesRestartAndInstall, request: {} },
    ]);

    port.nextResponse = {
      ok: true,
      value: {
        artifact_path: "/private/update.zip",
        current_version: "0.1.0",
        schema_version: 1,
        state: "idle",
      },
    };
    await expect(api.updates.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE", "Request failed", [
        "/private",
        "update.zip",
      ]);
      return true;
    });
  });

  it("exposes fixed provider methods and never echoes the credential", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.providers.setCredential(PROVIDER_PROFILE_ID, {
      kind: "bearer",
      secret: "provider-secret",
    }))
      .resolves.toEqual({ credential_configured: true });
    expect(JSON.stringify(port.invocations.at(-1))).toContain("provider-secret");
    expect(JSON.stringify(await api.providers.list())).not.toContain("provider-secret");
    expect(Object.keys(api.providers)).toEqual([
      "actionTransferCatalog",
      "catalog",
      "capabilityCatalog",
      "create",
      "i2vCatalog",
      "list",
      "settings",
      "probeModelCapabilities",
      "refreshModels",
      "refreshVoices",
      "remove",
      "setCredential",
      "setDefault",
      "setAgentDefault",
      "setGlobalModelSettings",
      "templates",
      "test",
      "update",
      "voices",
      "workflowCatalog",
      "refreshWorkflows",
    ]);
    expect(Object.isFrozen(api.providers)).toBe(true);
  });

  it("sends separate catalog signing keys through the existing fixed credential channel", async () => {
    const port = new FakeIpcRendererPort(), api = createOnePixApi(port);
    const credential = { kind: "volcengine-access-secret" as const, access_key: "catalog-ak", secret_key: "catalog-sk" };
    await expect(api.providers.setCredential(PROVIDER_PROFILE_ID, credential, "model-catalog")).resolves.toEqual({ credential_configured: true });
    expect(port.invocations.at(-1)).toEqual({ channel: ipcChannels.providerCredentialSet, request: { credential, profile_id: PROVIDER_PROFILE_ID, purpose: "model-catalog" } });
  });

  it("exposes strict narrow provider mutation methods without legacy upsert", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    expect(api.providers).not.toHaveProperty("upsert");
    await api.providers.create({ template_id: "openai-compatible" });
    await api.providers.update({
      enabled: false,
      profile_id: PROVIDER_PROFILE_ID,
    });
    await api.providers.setDefault({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: PROVIDER_PROFILE_ID,
    });
    await api.providers.setAgentDefault({
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      model_id: "gpt-4.1-mini",
      profile_id: PROVIDER_PROFILE_ID,
    });
    await api.providers.setGlobalModelSettings(PROVIDER_GLOBAL_MODEL_SETTINGS);
    await api.providers.remove({ profile_id: PROVIDER_PROFILE_ID });
    expect(port.invocations.slice(-7)).toEqual([
      {
        channel: ipcChannels.providerCreate,
        request: { template_id: "openai-compatible" },
      },
      {
        channel: ipcChannels.providerUpdate,
        request: { enabled: false, profile_id: PROVIDER_PROFILE_ID },
      },
      { channel: ipcChannels.providerList, request: {} },
      {
        channel: ipcChannels.providerSetDefault,
        request: {
          capability: "text",
          model_id: "gpt-4.1-mini",
          profile_id: PROVIDER_PROFILE_ID,
        },
      },
      {
        channel: ipcChannels.providerAgentDefaultSet,
        request: {
          managed_tools: {
            max_calls: 2,
            tools: ["web_search", "web_extractor"],
          },
          model_id: "gpt-4.1-mini",
          profile_id: PROVIDER_PROFILE_ID,
        },
      },
      {
        channel: ipcChannels.providerGlobalModelSettingsSet,
        request: PROVIDER_GLOBAL_MODEL_SETTINGS,
      },
      {
        channel: ipcChannels.providerRemove,
        request: { profile_id: PROVIDER_PROFILE_ID },
      },
    ]);
  });

  it("lists safe provider templates through the fixed channel", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.providers.templates()).resolves.toEqual([PROVIDER_TEMPLATE]);
    expect(port.invocations.at(-1)).toEqual({
      channel: ipcChannels.providerTemplateList,
      request: {},
    });
  });

  it("maps every public operation to exactly one fixed channel with ergonomic values", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const unsubscribe = api.task.subscribe("task_1", () => undefined);

    expect(unsubscribe).toBeTypeOf("function");
    await expect(api.health.get()).resolves.toEqual({});
    await expect(api.history.list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    })).resolves.toEqual(HISTORY_PAGE);
    await expect(api.history.get(HISTORY_TASK_ID)).resolves.toEqual(HISTORY_DETAIL);
    await expect(api.history.resourceUsage(HISTORY_TASK_ID)).resolves.toEqual(
      TASK_RESOURCE_USAGE,
    );
    await expect(api.history.exportTask(HISTORY_TASK_ID)).resolves.toEqual(
      HISTORY_EXPORT_RESULT,
    );
    await expect(api.history.deleteTask(HISTORY_TASK_ID)).resolves.toEqual(
      HISTORY_DELETE_RESULT,
    );
    const cloud = cloudFixture(HISTORY_TASK_ID);
    await expect(api.history.recoverDownload(cloud.input)).resolves.toEqual(cloud.result);
    await expect(api.history.saveVideo(HISTORY_TASK_ID)).resolves.toEqual(
      HISTORY_VIDEO_SAVE_RESULT,
    );
    await expect(api.providers.actionTransferCatalog()).resolves.toEqual(
      ACTION_TRANSFER_CATALOG,
    );
    await expect(api.providers.catalog()).resolves.toEqual([PROVIDER_DESCRIPTOR]);
    await expect(api.providers.capabilityCatalog()).resolves.toEqual(CAPABILITY_CATALOG);
    await expect(api.providers.i2vCatalog()).resolves.toEqual(I2V_CATALOG);
    await expect(api.providers.list()).resolves.toEqual([PROVIDER_PROFILE]);
    await expect(api.providers.settings()).resolves.toEqual({
      global_model_settings: PROVIDER_GLOBAL_MODEL_SETTINGS,
      profiles: [PROVIDER_PROFILE],
    });
    await expect(api.providers.setCredential(PROVIDER_PROFILE_ID, {
      kind: "bearer",
      secret: "provider-secret",
    }))
      .resolves.toEqual({ credential_configured: true });
    await expect(api.providers.test(PROVIDER_PROFILE_ID)).resolves.toEqual({
      mode: "local-validation",
      model_id: "gpt-4.1-mini",
      provider_id: "openai-compatible",
    });
    await expect(api.providers.update({
      enabled: true,
      profile_id: PROVIDER_PROFILE_ID,
    })).resolves.toEqual(PROVIDER_PROFILE);
    await expect(api.providers.workflowCatalog()).resolves.toEqual(WORKFLOW_CATALOG);
    await expect(api.providers.refreshWorkflows(PROVIDER_PROFILE_ID)).resolves.toEqual({
      profile_id: PROVIDER_PROFILE_ID,
      workflow_availability: {
        mapping_required: 0,
        ready: 21,
        total: 21,
        unsupported_output: 0,
      },
    });
    await expect(api.providers.refreshModels(PROVIDER_PROFILE_ID)).resolves.toEqual({
      models: PROVIDER_PROFILE.models,
      profile_id: PROVIDER_PROFILE_ID,
      stale: false,
    });
    await expect(api.providers.voices(
      PROVIDER_PROFILE_ID,
      "eleven_multilingual_v2",
    )).resolves.toEqual({ catalog: null, custom_voice_id_allowed: false });
    await expect(api.providers.refreshVoices(
      PROVIDER_PROFILE_ID,
      "eleven_multilingual_v2",
    )).resolves.toEqual({ catalog: null, custom_voice_id_allowed: true });
    await expect(api.task.prepare()).resolves.toEqual({ task_id: "task_1" });
    await expect(api.task.start("task_1", PIPELINE_REQUEST, DEFAULT_WORKSPACE))
      .resolves.toEqual({ task_id: "task_1" });
    await expect(api.task.cancel("task_1")).resolves.toEqual({ task_id: "task_1" });
    await expect(api.task.resume("task_1")).resolves.toEqual({ task_id: "task_1" });
    await expect(api.resource.selectAssets("task_1")).resolves.toMatchObject({
      assets: [{ kind: "image" }],
    });
    await expect(api.resource.selectImages("task_1")).resolves.toMatchObject({
      images: [{ display_name: "first.png" }],
    });
    await expect(api.settings.voiceInput!({action:"status"})).resolves.toEqual({status:"unprepared"});
    await expect(api.settings.get()).resolves.toEqual({ theme: "dark" });
    await expect(api.settings.update({ theme: "light" })).resolves.toEqual({ theme: "light" });
    await expect(api.templates.list()).resolves.toEqual([TEMPLATE_SUMMARY]);
    await expect(api.templates.preview(TEMPLATE_PREVIEW_REQUEST)).resolves.toEqual(PREVIEW_REF);
    unsubscribe();

    expect(port.invocations).toEqual([
      { channel: ipcChannels.taskSubscribe, request: { task_id: "task_1" } },
      { channel: ipcChannels.healthGet, request: {} },
      {
        channel: ipcChannels.historyList,
        request: { query: {
          page: 1,
          page_size: 20,
          schema_version: 1,
          sort: "created_desc",
        } },
      },
      {
        channel: ipcChannels.historyGet,
        request: { task_id: HISTORY_TASK_ID },
      },
      {
        channel: ipcChannels.taskResourceUsage,
        request: { task_id: HISTORY_TASK_ID },
      },
      {
        channel: ipcChannels.historyExportTask,
        request: { task_id: HISTORY_TASK_ID },
      },
      {
        channel: ipcChannels.historyDeleteTask,
        request: { task_id: HISTORY_TASK_ID },
      },
      {
        channel: ipcChannels.historyRecoverDownload,
        request: cloud.input,
      },
      {
        channel: ipcChannels.historySaveVideo,
        request: { task_id: HISTORY_TASK_ID },
      },
      { channel: ipcChannels.providerActionTransferCatalog, request: {} },
      { channel: ipcChannels.providerCatalog, request: {} },
      { channel: ipcChannels.providerCapabilityCatalog, request: {} },
      { channel: ipcChannels.providerI2vCatalog, request: {} },
      { channel: ipcChannels.providerList, request: {} },
      { channel: ipcChannels.providerList, request: {} },
      {
        channel: ipcChannels.providerCredentialSet,
        request: {
          credential: { kind: "bearer", secret: "provider-secret" },
          profile_id: PROVIDER_PROFILE_ID,
        },
      },
      {
        channel: ipcChannels.providerTest,
        request: { profile_id: PROVIDER_PROFILE_ID },
      },
      {
        channel: ipcChannels.providerUpdate,
        request: { enabled: true, profile_id: PROVIDER_PROFILE_ID },
      },
      { channel: ipcChannels.providerList, request: {} },
      { channel: ipcChannels.providerWorkflowCatalog, request: {} },
      {
        channel: ipcChannels.providerWorkflowRefresh,
        request: { profile_id: PROVIDER_PROFILE_ID },
      },
      {
        channel: ipcChannels.providerModelRefresh,
        request: { profile_id: PROVIDER_PROFILE_ID },
      },
      {
        channel: ipcChannels.providerVoiceList,
        request: {
          model_id: "eleven_multilingual_v2",
          profile_id: PROVIDER_PROFILE_ID,
        },
      },
      {
        channel: ipcChannels.providerVoiceRefresh,
        request: {
          model_id: "eleven_multilingual_v2",
          profile_id: PROVIDER_PROFILE_ID,
        },
      },
      { channel: ipcChannels.taskPrepare, request: {} },
      {
        channel: ipcChannels.taskStart,
        request: {
          input: PIPELINE_REQUEST,
          task_id: "task_1",
          workspace: DEFAULT_WORKSPACE,
        },
      },
      { channel: ipcChannels.taskCancel, request: { task_id: "task_1" } },
      { channel: ipcChannels.taskResume, request: { task_id: "task_1" } },
      { channel: ipcChannels.resourceSelectAssets, request: { task_id: "task_1" } },
      { channel: ipcChannels.resourceSelectImages, request: { task_id: "task_1" } },
      { channel: ipcChannels.voiceInput, request:{action:"status"} },
      { channel: ipcChannels.settingsGet, request: {} },
      { channel: ipcChannels.settingsUpdate, request: { settings: { theme: "light" } } },
      { channel: ipcChannels.templateList, request: {} },
      { channel: ipcChannels.templatePreview, request: TEMPLATE_PREVIEW_REQUEST },
    ]);
  });

  it("exposes only the exact authorized model probe and validates the safe bound result", async () => {
    const port = new FakeIpcRendererPort();
    const request = {
      probe_authorization: { allow_unknown_cost: true, max_calls: 1 }, model_id: "selected-model",
      profile_id: PROVIDER_PROFILE_ID, schema_version: 1,
    } as const;
    const result = {
      model_id: "selected-model", profile_id: PROVIDER_PROFILE_ID, schema_version: 1,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
      observation: {
        execution_fingerprint: "a".repeat(64), feature: "json_object", observed_at: "2026-10-22T00:00:00.000Z",
        reason: "verified-json-object", schema_version: 1, source: "probe", state: "supported",
      },
    } as const;
    port.nextResponse = { ok: true, value: result };
    const api = createOnePixApi(port);
    await expect(api.providers.probeModelCapabilities(request)).resolves.toEqual(result);
    expect(port.invocations).toEqual([{ channel: ipcChannels.providerModelCapabilityProbe, request }]);
    await expect(api.providers.probeModelCapabilities({ ...request, probe_authorization: undefined } as never)).rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST" });
    expect(port.invocations).toHaveLength(1);
    port.nextResponse = { ok: true, value: { ...result, model_id: "another-model" } };
    await expect(api.providers.probeModelCapabilities(request)).rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE" });
    port.nextResponse = { ok: true, value: { ...result, observation: { ...result.observation, raw_response: "secret" } } };
    await expect(api.providers.probeModelCapabilities(request)).rejects.toMatchObject({ code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE" });
  });

  it("deeply isolates refreshed model metadata returned through preload", async () => {
    const port = new FakeIpcRendererPort();
    const parameterSchema = {
      properties: {
        temperature: {
          maximum: 2,
          minimum: 0,
          type: "number",
        },
      },
      type: "object",
    };
    port.nextResponse = {
      ok: true,
      value: {
        models: [{
          ...PROVIDER_PROFILE.models[0]!,
          parameter_schema: parameterSchema,
        }],
        profile_id: PROVIDER_PROFILE_ID,
        stale: false,
      },
    };
    const api = createOnePixApi(port);

    const result = await api.providers.refreshModels(PROVIDER_PROFILE_ID);
    const returnedSchema = result.models[0]!.parameter_schema;
    expect(returnedSchema).not.toBe(parameterSchema);
    expect(Object.isFrozen(returnedSchema)).toBe(true);
    expect(Object.isFrozen(returnedSchema.properties)).toBe(true);

    parameterSchema.properties.temperature.maximum = 1;
    expect(returnedSchema).toEqual({
      properties: {
        temperature: {
          maximum: 2,
          minimum: 0,
          type: "number",
        },
      },
      type: "object",
    });
  });

  it("rejects invalid preview intents before invoking IPC", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(
      api.templates.preview({
        ...TEMPLATE_PREVIEW_REQUEST,
        parameters: { accent: { nested: "not a scalar" } },
      } as never),
    ).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    await expect(
      api.templates.preview({
        ...TEMPLATE_PREVIEW_REQUEST,
        timeout_ms: 60_000,
      } as never),
    ).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    expect(port.invocations).toEqual([]);
  });

  it("rejects unsafe history requests and path-bearing responses", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.history.get("/Users/example/private-task" as never))
      .rejects.toSatisfy((error: unknown) => {
        expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
        return true;
      });
    await expect(api.history.list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      search: "https://example.test/?token=secret",
      sort: "created_desc",
    } as never)).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    expect(port.invocations).toEqual([]);

    port.nextResponse = {
      ok: true,
      value: { ...HISTORY_DETAIL, path: "/Users/example/private-task" },
    };
    await expect(api.history.get(HISTORY_TASK_ID)).rejects.toSatisfy(
      (error: unknown) => {
        expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE", "Request failed", [
          "/Users/example",
          "private-task",
        ]);
        return true;
      },
    );
  });

  it("rejects template responses that expose paths, bytes, or extra roots", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    port.nextResponse = {
      ok: true,
      value: {
        templates: [{ ...TEMPLATE_SUMMARY, root: "/private/templates" }],
      },
    };
    await expect(api.templates.list()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE", "Request failed", [
        "/private",
        "templates",
      ]);
      return true;
    });

    port.nextResponse = {
      ok: true,
      value: {
        preview: {
          ...PREVIEW_REF,
          bytes: new Uint8Array([1, 2, 3]),
          path: "/private/preview.png",
        },
      },
    };
    await expect(api.templates.preview(TEMPLATE_PREVIEW_REQUEST)).rejects.toSatisfy(
      (error: unknown) => {
        expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE", "Request failed", [
          "/private",
          "preview.png",
        ]);
        return true;
      },
    );
  });

  it("rejects workflow catalog responses with sensitive descriptor fields", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    port.nextResponse = {
      ok: true,
      value: {
        workflows: [{
          ...WORKFLOW_CATALOG[0],
          descriptor: {
            ...WORKFLOW_CATALOG[0]!.descriptor,
            output_url: "https://private.example/output.png?token=secret",
          },
        }],
      },
    };

    await expect(api.providers.workflowCatalog()).rejects.toMatchObject({
      code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_RESPONSE",
      message: "Request failed",
    });
  });

  it("rejects invalid and hostile caller values before any port side effect", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const hostileSettings = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("/private/provider-secret");
        },
      },
    );

    await expect(api.task.cancel("Task_1")).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    await expect(api.settings.update(hostileSettings)).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });
    await expect(api.task.start(
      "task_1",
      { source: "clip.mov" } as never,
      DEFAULT_WORKSPACE,
    )).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    await expect(api.task.start(
      "Task_1" as never,
      PIPELINE_REQUEST,
      DEFAULT_WORKSPACE,
    )).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    expectSyncFailure(
      () => api.task.subscribe("Task_1", () => undefined),
      "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST",
      "Invalid request",
    );
    expectSyncFailure(
      () => api.task.subscribe("task_1", undefined as never),
      "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST",
      "Invalid request",
    );

    expect(port.invocations).toEqual([]);
    expect(port.listeners).toEqual(new Set());
  });

  it("validates returned responses and sanitizes contract, transport, and desktop-foundation failures", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    port.nextResponse = {
      error: { code: "DESKTOP_FOUNDATION_UTILITY_NOT_READY", message: "/private/provider-secret" },
      ok: false,
    };
    await expect(api.task.start(
      "task_1",
      PIPELINE_REQUEST,
      DEFAULT_WORKSPACE,
    )).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_UTILITY_NOT_READY", "Service unavailable", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });

    port.nextResponse = {
      error: { code: "DESKTOP_FOUNDATION_EXTERNAL_/private", message: "provider-secret" },
      ok: false,
    };
    await expect(api.health.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_FAILURE", "Request failed", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });

    port.nextResponse = undefined;
    port.invokeFailure = new Error("Electron /private/provider-secret");
    await expect(api.health.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_UNAVAILABLE", "Service unavailable", [
        "/private",
        "provider-secret",
        "Electron",
      ]);
      return true;
    });
  });

  it("retains safe provider mutation codes while discarding Main messages", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    port.nextResponse = {
      error: {
        code: "PROVIDER_PROFILE_REFERENCED",
        message: "/private/provider.json Authorization secret",
      },
      ok: false,
    };

    await expect(api.providers.remove({ profile_id: PROVIDER_PROFILE_ID }))
      .rejects.toSatisfy((error: unknown) => {
        expectFailure(
          error,
          "PROVIDER_PROFILE_REFERENCED",
          "Provider mutation rejected",
          ["/private", "Authorization", "secret"],
        );
        return true;
      });
  });

  it("does not expose provider secrets from schema-valid settings responses", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    port.invokePlans.push(
      {
        ok: true,
        value: {
          settings: {
            api_key: "loaded-api-secret",
            api_key_configured: true,
            nested: {
              label: "ordinary",
              refresh_token: "loaded-refresh-secret",
            },
            provider_url: "https://api.onepix.invalid",
          },
        },
      },
      {
        ok: true,
        value: {
          settings: {
            Authorization: "Bearer returned-secret",
            api_key: "returned-api-secret",
            api_key_configured: true,
            provider_url: "https://updated.onepix.invalid",
          },
        },
      },
    );

    const loaded = await api.settings.get();
    const updated = await api.settings.update({
      theme: "dark",
      provider_url: "https://updated.onepix.invalid",
    });

    expect(loaded).toEqual({
      api_key_configured: true,
      nested: { label: "ordinary" },
      provider_url: "https://api.onepix.invalid",
    });
    expect(updated).toEqual({
      api_key_configured: true,
      provider_url: "https://updated.onepix.invalid",
    });
    expect(JSON.stringify({ loaded, updated })).not.toMatch(
      /loaded-api-secret|loaded-refresh-secret|returned-secret|returned-api-secret/,
    );
  });

  it.each([
    { secret: "not-inspected" },
    { nested: { "API-Key": "not-inspected" } },
    { nested: [{ refresh_Token: "not-inspected" }] },
    { nested: { "database.password": "not-inspected" } },
    { "Provider Credential": "not-inspected" },
  ])("rejects sensitive ordinary settings before invoking IPC", async (settings) => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.settings.update(settings)).rejects.toMatchObject({
      code: "DESKTOP_FOUNDATION_PRELOAD_INVALID_REQUEST",
      message: "Invalid request",
    });
    expect(port.invocations).toEqual([]);
  });

  it("delivers only validated matching task events without envelope or Electron metadata", async () => {
    const port = new FakeIpcRendererPort();
    const callback = vi.fn();
    const unsubscribe = createOnePixApi(port).task.subscribe("task_1", callback);
    const event = {
      action: "produce assets",
      event_type: "progress",
      progress: 0.5,
      stage: "produce_assets",
    };

    expect(() =>
      port.emit(
        Object.defineProperty({}, "task_id", {
          get() {
            throw new Error("/private/hostile-event");
          },
        }),
      ),
    ).not.toThrow();
    port.emit({ event, task_id: "task_2" });
    port.emit({ event: { ...event, secret: "provider-secret" }, task_id: "task_1" });
    port.emit({ event, task_id: "task_1" });
    await settleBackground();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(event);
    expect(callback.mock.calls[0]).toHaveLength(1);
    unsubscribe();
  });

  it("queues and delivers inferred complete activity without losing output or playback", async () => {
    const port = new FakeIpcRendererPort();
    const handshake = deferred<unknown>();
    port.invokePlans.push(handshake.promise);
    const received: TaskActivity[] = [];
    const dispose = createOnePixApi(port).task.subscribe("task_1", (event) => {
      received.push(event);
    });
    const completed = {
      action: "Pipeline completed",
      event_type: "completed" as const,
      output: {
        final_video: { digest: "a".repeat(64) },
        warnings: [{
          code: "PERSISTENCE_WARNING",
          message: "Task metadata could not be saved",
          retryable: true,
          target: "metadata",
        }],
      },
      playback: {
        digest: "a".repeat(64),
        expires_at: "2026-07-27T00:30:00.000Z",
        id: "playback_01j00000000000000000000000",
        media_type: "video/mp4" as const,
        schema_version: 1 as const,
        task_id: "task_1",
        url: `onepix-media://playback_01j00000000000000000000000/${"a".repeat(64)}.mp4`,
      },
      progress: 1 as const,
    };

    port.emit({ event: completed, task_id: "task_1" });
    expect(received).toEqual([]);
    handshake.resolve({ ok: true, value: { task_id: "task_1" } });
    await settleBackground();

    expect(received).toEqual([completed]);
    expect(JSON.stringify(received)).not.toMatch(/\/private|authorization_handle/);
    dispose();
  });

  it("disposes immediately while registration is pending, late-settling, or never-settling", async () => {
    const port = new FakeIpcRendererPort();
    const handshake = deferred<unknown>();
    port.invokePlans.push(handshake.promise);
    const callback = vi.fn();
    const unsubscribe = createOnePixApi(port).task.subscribe("task_1", callback);

    port.emit(taskEvent("queued"));
    unsubscribe();
    unsubscribe();
    expect(port.listeners).toEqual(new Set());
    expect(port.disposeAttempts).toBe(1);
    port.emit(taskEvent("after-dispose"));
    handshake.resolve({ ok: true, value: { task_id: "task_1" } });
    await settleBackground();
    expect(callback).not.toHaveBeenCalled();

    const neverPort = new FakeIpcRendererPort();
    neverPort.invokePlans.push(new Promise<unknown>(() => undefined));
    const neverCallback = vi.fn();
    const disposeNever = createOnePixApi(neverPort).task.subscribe("task_1", neverCallback);
    neverPort.emit(taskEvent("queued-forever"));
    disposeNever();
    neverPort.emit(taskEvent("after-never-dispose"));
    expect(neverPort.listeners).toEqual(new Set());
    expect(neverCallback).not.toHaveBeenCalled();
  });

  it("contains background registration rejection and permits a clean later resubscribe", async () => {
    const port = new FakeIpcRendererPort();
    const failedHandshake = deferred<unknown>();
    port.invokePlans.push(failedHandshake.promise);
    const callback = vi.fn();
    const api = createOnePixApi(port);
    const staleDispose = api.task.subscribe("task_1", callback);
    port.emit(taskEvent("discard-me"));
    const unhandled: unknown[] = [];
    const captureUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", captureUnhandled);
    try {
      failedHandshake.reject(new Error("Electron /private/provider-secret"));
      await settleBackground();
    } finally {
      process.off("unhandledRejection", captureUnhandled);
    }

    expect(unhandled).toEqual([]);
    expect(callback).not.toHaveBeenCalled();
    expect(port.listeners).toEqual(new Set());
    expect(port.disposeAttempts).toBe(1);

    const currentDispose = api.task.subscribe("task_1", callback);
    await settleBackground();
    expect(port.invocations).toHaveLength(2);
    expect(port.listeners).toHaveLength(1);
    staleDispose();
    expect(port.listeners).toHaveLength(1);
    port.emit(taskEvent("current"));
    expect(callback).toHaveBeenCalledTimes(1);
    currentDispose();
  });

  it("preserves FIFO arrival order across handshake flushing and callback reentrancy", async () => {
    const port = new FakeIpcRendererPort();
    const handshake = deferred<unknown>();
    port.invokePlans.push(handshake.promise);
    const received: string[] = [];
    const unsubscribe = createOnePixApi(port).task.subscribe("task_1", (event) => {
      received.push(event.action ?? "");
      if (event.action === "A") {
        port.emit(taskEvent("C"));
      }
    });

    port.emit(taskEvent("A"));
    port.emit(taskEvent("B"));
    handshake.resolve({ ok: true, value: { task_id: "task_1" } });
    await settleBackground();

    expect(received).toEqual(["A", "B", "C"]);
    unsubscribe();
  });

  it("isolates synchronous, async, and hostile-thenable callback failures", async () => {
    const port = new FakeIpcRendererPort();
    const asyncCallback = vi.fn(async () => {
      throw new Error("renderer /private/provider-secret");
    });
    const disposeAsync = createOnePixApi(port).task.subscribe("task_1", asyncCallback);
    await settleBackground();
    const unhandled: unknown[] = [];
    const captureUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", captureUnhandled);
    try {
      expect(() => port.emit(taskEvent("async"))).not.toThrow();
      await settleBackground();
    } finally {
      process.off("unhandledRejection", captureUnhandled);
      disposeAsync();
    }
    expect(unhandled).toEqual([]);

    const thenCall = vi.fn((_resolve: unknown, reject: (reason: unknown) => void) => {
      reject(new Error("renderer /private/provider-secret"));
      throw new Error("hostile then call");
    });
    const thenable = Object.defineProperty({}, "then", {
      get() {
        return thenCall;
      },
    });
    const hostileCallback = vi.fn(() => thenable as never);
    const disposeHostile = createOnePixApi(port).task.subscribe("task_1", hostileCallback);
    await settleBackground();
    expect(() => port.emit(taskEvent("thenable"))).not.toThrow();
    expect(thenCall).toHaveBeenCalledTimes(1);
    disposeHostile();

    const syncCallback = vi.fn(() => {
      throw new Error("renderer callback failed");
    });
    const disposeSync = createOnePixApi(port).task.subscribe("task_1", syncCallback);
    await settleBackground();
    expect(() => port.emit(taskEvent("sync"))).not.toThrow();
    disposeSync();
  });

  it("supplies a safe fulfillment callback to an asynchronously-settling hostile thenable", async () => {
    const port = new FakeIpcRendererPort();
    const asyncErrors: unknown[] = [];
    const thenCall = vi.fn((fulfill: unknown, _reject: unknown) => {
      setImmediate(() => {
        try {
          (fulfill as (value: unknown) => void)("/private/provider-secret");
        } catch (error) {
          asyncErrors.push(error);
        }
      });
    });
    const callback = vi.fn(() => ({ then: thenCall }) as never);
    const dispose = createOnePixApi(port).task.subscribe("task_1", callback);
    await settleBackground();

    port.emit(taskEvent("async-fulfill"));
    await settleBackground();

    expect(thenCall).toHaveBeenCalledTimes(1);
    expect(thenCall.mock.calls[0]?.[0]).toBeTypeOf("function");
    expect(thenCall.mock.calls[0]?.[1]).toBeTypeOf("function");
    expect(asyncErrors).toEqual([]);
    dispose();
  });

  it("contains a rejected promise returned directly by a hostile then method", async () => {
    const port = new FakeIpcRendererPort();
    let returnedPromise: Promise<never> | undefined;
    const returnedThenCalls: unknown[][] = [];
    let thenCallCount = 0;
    const thenCall = () => {
      thenCallCount += 1;
      const rejected = Promise.reject<never>(
        new Error("renderer /private/provider-secret"),
      );
      const trackedThen = (...handlers: unknown[]): unknown => {
        returnedThenCalls.push(handlers);
        return Reflect.apply(Promise.prototype.then, rejected, handlers);
      };
      Object.defineProperty(rejected, "then", { value: trackedThen });
      returnedPromise = rejected;
      return rejected;
    };
    const callback = vi.fn(() => ({ then: thenCall }) as never);
    const dispose = createOnePixApi(port).task.subscribe("task_1", callback);
    await settleBackground();
    const unhandled: unknown[] = [];
    const captureUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", captureUnhandled);
    try {
      port.emit(taskEvent("returned-rejection"));
      expect(returnedThenCalls).toHaveLength(1);
      await settleBackground();
      expect(unhandled).toEqual([]);
    } finally {
      if (returnedPromise !== undefined) {
        Reflect.apply(Promise.prototype.then, returnedPromise, [
          undefined,
          () => undefined,
        ]);
      }
      process.off("unhandledRejection", captureUnhandled);
      dispose();
    }

    expect(thenCallCount).toBe(1);
  });

  it("deduplicates identical subscriptions with independent refcounted disposers", async () => {
    const port = new FakeIpcRendererPort();
    const callback = vi.fn();
    const api = createOnePixApi(port);
    const disposeFirst = api.task.subscribe("task_1", callback);
    const disposeSecond = api.task.subscribe("task_1", callback);

    expect(port.listeners).toHaveLength(1);
    expect(port.invocations).toHaveLength(1);
    await settleBackground();
    port.emit(taskEvent("first"));
    expect(callback).toHaveBeenCalledTimes(1);

    disposeFirst();
    disposeFirst();
    expect(port.listeners).toHaveLength(1);
    expect(port.disposeAttempts).toBe(0);
    port.emit(taskEvent("second"));
    expect(callback).toHaveBeenCalledTimes(2);

    disposeSecond();
    disposeSecond();
    expect(port.listeners).toEqual(new Set());
    expect(port.disposeAttempts).toBe(1);
  });

  it.each(["throw", "nonfunction"] as const)(
    "permanently gates a side-effecting hostile registration that returns %s",
    (failure) => {
      const port = new FakeIpcRendererPort();
      port.registrationFailure = failure;
      port.emitDuringSubscribe = taskEvent("during-failure");
      const callback = vi.fn();
      const api = createOnePixApi(port);

      expectSyncFailure(
        () => api.task.subscribe("task_1", callback),
        "DESKTOP_FOUNDATION_PRELOAD_UNAVAILABLE",
        "Service unavailable",
      );
      expect(port.invocations).toEqual([]);
      expect(port.listeners).toHaveLength(1);
      expect(port.disposeAttempts).toBe(0);
      port.emit(taskEvent("after-failure"));
      expect(callback).not.toHaveBeenCalled();
    },
  );

  it("contains hostile port property access without leaking port details", async () => {
    const port = Object.defineProperties(
      {},
      {
        invoke: {
          get() {
            throw new Error("Electron /private/provider-secret");
          },
        },
        subscribe: {
          get() {
            throw new Error("Electron /private/provider-secret");
          },
        },
      },
    ) as IpcRendererPort;
    const api = createOnePixApi(port);

    await expect(api.health.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "DESKTOP_FOUNDATION_PRELOAD_UNAVAILABLE", "Service unavailable", [
        "Electron",
        "/private",
        "provider-secret",
      ]);
      return true;
    });
    expectSyncFailure(
      () => api.task.subscribe("task_1", () => undefined),
      "DESKTOP_FOUNDATION_PRELOAD_UNAVAILABLE",
      "Service unavailable",
    );
  });

  it("keeps cleanup idempotent despite disposer throws and reentrancy", async () => {
    const port = new FakeIpcRendererPort();
    const callback = vi.fn();
    const unsubscribe = createOnePixApi(port).task.subscribe("task_1", callback);
    await settleBackground();
    port.failUnsubscribe = new Error("Electron disposer /private/provider-secret");
    port.onDispose = () => {
      port.emit(taskEvent("during-dispose"));
      unsubscribe();
    };

    expect(() => unsubscribe()).not.toThrow();
    expect(() => unsubscribe()).not.toThrow();
    expect(port.disposeAttempts).toBe(1);
    expect(port.listeners).toEqual(new Set());
    expect(callback).not.toHaveBeenCalled();
  });

  it("maps the three Batch methods without exposing child IDs", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    await expect(api.batch.start(BATCH_INPUT, DEFAULT_WORKSPACE)).resolves.toEqual({
      batch_id: "task_batch",
    });
    await expect(api.batch.cancel("task_batch")).resolves.toEqual({
      batch_id: "task_batch",
    });
    expect(port.invocations).toEqual([
      {
        channel: ipcChannels.batchStart,
        request: { input: BATCH_INPUT, workspace: DEFAULT_WORKSPACE },
      },
      { channel: ipcChannels.batchCancel, request: { batch_id: "task_batch" } },
    ]);
    expect(JSON.stringify(await api.batch.start(BATCH_INPUT, DEFAULT_WORKSPACE))).not.toMatch(
      /child_task_ids|output|path/iu,
    );
  });

  it("queues validated matching Batch activity until subscribe acknowledgement", async () => {
    const port = new FakeIpcRendererPort();
    const acknowledgement = deferred<unknown>();
    port.invokePlans.push(acknowledgement.promise);
    const callback = vi.fn<(activity: BatchActivity) => void>();
    const dispose = createOnePixApi(port).batch.subscribe("task_batch", callback);

    port.emit({ activity: BATCH_ACTIVITY, batch_id: "task_other" });
    port.emit({
      activity: { ...BATCH_ACTIVITY, private_path: "/private/final.mp4" },
      batch_id: "task_batch",
    });
    port.emit({ activity: BATCH_ACTIVITY, batch_id: "task_batch" });
    await settleBackground();
    expect(callback).not.toHaveBeenCalled();

    acknowledgement.resolve({
      ok: true,
      value: { batch_id: "task_batch" },
    });
    await settleBackground();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(BATCH_ACTIVITY);
    expect(port.subscribedChannels).toEqual([ipcChannels.batchSubscribe]);
    dispose();
  });

  it("deduplicates Batch listener ownership with independent disposers", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const callback = vi.fn<(activity: BatchActivity) => void>();
    const first = api.batch.subscribe("task_batch", callback);
    const second = api.batch.subscribe("task_batch", callback);
    await settleBackground();

    expect(port.listeners).toHaveLength(1);
    expect(port.invocations.filter(({ channel }) =>
      channel === ipcChannels.batchSubscribe
    )).toHaveLength(1);
    first();
    port.emit({ activity: BATCH_ACTIVITY, batch_id: "task_batch" });
    expect(callback).toHaveBeenCalledTimes(1);
    second();
    second();
    expect(port.listeners).toEqual(new Set());
    expect(port.disposeAttempts).toBe(1);
  });

  it("contains hostile Batch listeners and deactivates a rejected acknowledgement", async () => {
    const port = new FakeIpcRendererPort();
    let thenReads = 0;
    const hostile = Object.defineProperty({}, "then", {
      get() {
        thenReads += 1;
        throw new Error("listener /private/provider-secret");
      },
    });
    const callback = vi.fn(() => hostile as never);
    const dispose = createOnePixApi(port).batch.subscribe("task_batch", callback);
    await settleBackground();
    expect(() => port.emit({
      activity: BATCH_ACTIVITY,
      batch_id: "task_batch",
    })).not.toThrow();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(thenReads).toBe(1);
    dispose();

    const rejectedPort = new FakeIpcRendererPort();
    rejectedPort.invokePlans.push(Promise.reject(new Error("ack failed")));
    const rejectedCallback = vi.fn();
    createOnePixApi(rejectedPort).batch.subscribe("task_batch", rejectedCallback);
    await settleBackground();
    rejectedPort.emit({ activity: BATCH_ACTIVITY, batch_id: "task_batch" });
    expect(rejectedPort.listeners).toEqual(new Set());
    expect(rejectedCallback).not.toHaveBeenCalled();
  });
});

it("forwards explicit creation session ownership with the existing task start request", async () => {
  const port = new FakeIpcRendererPort();
  const api = createOnePixApi(port);
  const authorization={schema_version:1 as const,execution_policy:{mode:"direct" as const},capabilities:["standard" as const],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed" as const}}};
  await api.task.start("task_1", PIPELINE_REQUEST, DEFAULT_WORKSPACE, `task_session_${"a".repeat(26)}`,authorization);
  expect(port.invocations.at(-1)).toMatchObject({request:{task_session_id:`task_session_${"a".repeat(26)}`,creation_authorization:authorization}});
});

it("forwards typed source-read grant CAS while preserving omitted values and whole-work revocation",async()=>{
 const port=new FakeIpcRendererPort(),api=createOnePixApi(port),id=`task_session_${"a".repeat(26)}`;
 const grant={schema_version:1,root_id:"root_global",task_id:"task_source",output_prefix:"onepix-output/task_source",writable_prefixes:["assets"],revoked:true,source_read_revoked:true,revision:3};
 port.invokePlans.push({ok:true,value:grant});await Reflect.apply(api.project.updateWorkspaceGrant!,undefined,[id,2,["assets"],true,true]);expect(port.invocations.at(-1)).toMatchObject({request:{task_session_id:id,expected_revision:2,writable_prefixes:["assets"],revoked:true,source_read_revoked:true}});
 port.invokePlans.push({ok:true,value:grant});await api.project.updateWorkspaceGrant!(id,3,["assets"],true);expect(port.invocations.at(-1)?.request).not.toHaveProperty("source_read_revoked");
 const path_permissions=[{schema_version:1 as const,path:"assets/private",read:false,write:true}];
 port.invokePlans.push({ok:true,value:{...grant,path_permissions}});
 const updated=await api.project.updateWorkspaceGrant!(id,3,["assets"],true,undefined,path_permissions);
 expect(port.invocations.at(-1)?.request).toEqual({task_session_id:id,expected_revision:3,writable_prefixes:["assets"],revoked:true,path_permissions});
 expect(updated.path_permissions).toEqual(path_permissions);
});

it("forwards one task authorization and owner with an ordinary batch start",async()=>{
 const port=new FakeIpcRendererPort(),api=createOnePixApi(port),id=`task_session_${"b".repeat(26)}`;
 const authorization={schema_version:1 as const,execution_policy:{mode:"direct" as const},capabilities:["standard" as const],budget:{max_calls:2,cost_policy:{kind:"bounded" as const,max_cost_microunits:0}}};
 await Reflect.apply(api.batch.start,api.batch,[BATCH_INPUT,DEFAULT_WORKSPACE,id,authorization]);
 expect(port.invocations.at(-1)).toMatchObject({request:{task_session_id:id,creation_authorization:authorization}});
});
