import {taskResourceApi} from "./task-resource-fixtures.js";
// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  listTokenPlanReviewedModelDescriptors,
  providerTemplateById,
} from "@onepix/provider-adapters";

import { modelTextSettingsSchema, providerTemplateHasEditableModelList } from "@onepix/model-ports";

import type { OnePixApi } from "../src/preload/api.js";
import { ProviderSettings } from
  "../src/renderer/src/features/settings/ProviderSettings.js";
import { SettingsPanel } from "../src/renderer/src/features/settings/SettingsPanel.js";
import { LocaleProvider } from
  "../src/renderer/src/localization/LocaleProvider.js";
import { SettingsProvider } from "../src/renderer/src/settings/SettingsProvider.js";
import { ThemeProvider } from "../src/renderer/src/theme/ThemeProvider.js";

type RendererProviderProfile =
  Awaited<ReturnType<OnePixApi["providers"]["list"]>>[number];
type RendererProviderTemplate =
  Awaited<ReturnType<OnePixApi["providers"]["templates"]>>[number];
type RendererGlobalModelSettings =
  Awaited<ReturnType<OnePixApi["providers"]["settings"]>>["global_model_settings"];

const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const CREDENTIAL_MASK = "••••••••••••";

interface Deferred<Value> {
  promise: Promise<Value>;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function openModelSettings(modelId: string): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("button", { name: `Model settings ${modelId}` }));
  return screen.getByRole("dialog", { name: "Model settings" });
}

async function applyModelSettings(dialog: HTMLElement): Promise<void> {
  await userEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
}

async function renameModel(modelId: string, nextId: string): Promise<void> {
  const dialog = await openModelSettings(modelId);
  fireEvent.change(within(dialog).getByLabelText("Model ID"), { target: { value: nextId } });
  await applyModelSettings(dialog);
}

function profile(
  overrides: Partial<RendererProviderProfile> &
    Pick<RendererProviderProfile, "display_name" | "profile_id" | "provider_id">,
): RendererProviderProfile {
  const providerId = overrides.provider_id;
  return {
    adapter: { id: providerId, version: "1.0.0" },
    alias: overrides.display_name,
    connection_mode: "local-validation",
    credential_configured: false,
    credential_kind: "bearer",
    editable_config: {},
    editable_limits: {},
    enabled: false,
    endpoint: {
      kind: "https",
      origin: `https://${providerId}.example`,
      proxy: null,
    },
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
      adapter: { id: providerId, version: "1.0.0" },
      capabilities: ["image"],
      input_modalities: ["text"],
      model_id: `${providerId}-model`,
      output_modalities: ["image"],
      parameter_schema: {},
      provider_id: providerId,
      verified: true,
      version: "1.0.0",
    }],
    result_origins: [],
    template_id: providerId,
    template_version: 1,
    ...overrides,
  };
}

const EDGE_PROFILE = profile({
  adapter: { id: "edge-speech", version: "1.0.0" },
  connection_mode: "remote-safe",
  credential_kind: "none",
  display_name: "Edge Speech",
  endpoint: {
    kind: "edge-speech",
    origin: "https://speech.platform.bing.com",
    proxy: null,
  },
  models: [{
    adapter: { id: "edge-speech", version: "1.0.0" },
    capabilities: ["speech"],
    input_modalities: ["text"],
    model_id: "edge-tts",
    output_modalities: ["audio"],
    parameter_schema: {},
    provider_id: "edge-speech",
    verified: true,
    version: "1.0.0",
  }],
  profile_id: `${PROFILE_ID.slice(0, -1)}7`,
  provider_id: "edge-speech",
  result_origins: [],
});

const PROFILES: RendererProviderProfile[] = [
  profile({
    adapter: { id: "openai-compatible", version: "1.0.0" },
    display_name: "OpenAI-compatible Text",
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
    profile_id: PROFILE_ID,
    provider_id: "openai-compatible",
  }),
  profile({
    adapter: { id: "comfyui", version: "1.0.0" },
    credential_kind: "none",
    display_name: "Local ComfyUI",
    endpoint: {
      kind: "comfyui-local",
      origin: "http://127.0.0.1:8188",
      progress: "http",
      proxy: null,
    },
    profile_id: `${PROFILE_ID.slice(0, -1)}1`,
    provider_id: "comfyui.local",
  }),
  profile({
    adapter: { id: "runninghub", version: "1.0.0" },
    display_name: "RunningHub Workflows",
    profile_id: `${PROFILE_ID.slice(0, -1)}2`,
    provider_id: "runninghub",
  }),
  profile({
    adapter: { id: "dashscope-media", version: "1.0.0" },
    display_name: "DashScope Direct Media",
    models: [
      ...profile({ display_name: "", profile_id: PROFILE_ID, provider_id: "dashscope" }).models,
      {
        ...profile({ display_name: "", profile_id: PROFILE_ID, provider_id: "dashscope" }).models[0]!,
        capabilities: ["video"],
        model_id: "wan2.7-t2v-2026-06-12",
        output_modalities: ["video"],
      },
    ],
    profile_id: `${PROFILE_ID.slice(0, -1)}3`,
    provider_id: "dashscope",
  }),
  profile({
    adapter: { id: "openai-image", version: "1.0.0" },
    connection_mode: "remote-safe",
    display_name: "OpenAI Image",
    models: [{
      ...profile({ display_name: "", profile_id: PROFILE_ID, provider_id: "openai-image" }).models[0]!,
      model_id: "gpt-image-2",
    }],
    profile_id: `${PROFILE_ID.slice(0, -1)}4`,
    provider_id: "openai-image",
  }),
  profile({
    adapter: { id: "volcengine-ark-media", version: "1.0.0" },
    display_name: "Volcengine Ark",
    profile_id: `${PROFILE_ID.slice(0, -1)}5`,
    provider_id: "volcengine-ark",
  }),
  profile({
    adapter: { id: "kling-video", version: "1.0.0" },
    credential_kind: "kling-access-secret",
    display_name: "Kling Video",
    profile_id: `${PROFILE_ID.slice(0, -1)}6`,
    provider_id: "kling",
    result_origins: ["https://cdn.klingai.com"],
    result_sources: { origins: ["https://cdn.klingai.com"], provider_managed: true },
  }),
  EDGE_PROFILE,
];

function providerTemplate(
  source: RendererProviderProfile,
  editableFields: RendererProviderTemplate["editable_fields"] = [],
): RendererProviderTemplate {
  const {
    connection_mode: _connectionMode,
    credential_configured: _credentialConfigured,
    editable_config: _editableConfig,
    editable_limits: _editableLimits,
    profile_id: _profileId,
    alias: _alias,
    display_name: displayName,
    ...defaults
  } = source;
  return {
    capabilities: [...new Set(source.models.flatMap(({ capabilities }) => capabilities))],
    display_name: displayName,
    editable_fields: editableFields,
    invocation_scopes: ["agent-interactive", "direct"],
    profile_defaults: defaults,
    provider_id: source.provider_id,
    template_id: source.template_id,
    template_version: source.template_version,
  };
}

const OPENAI_IMAGE_TEMPLATE = providerTemplateById("openai-image") as RendererProviderTemplate;

const PROVIDER_TEMPLATES: readonly RendererProviderTemplate[] = [
  providerTemplate(PROFILES[0]!, [
    { kind: "origin", name: "origin" },
    { kind: "model-id", name: "model_id" },
  ]),
  providerTemplate(PROFILES[1]!, [
    { kind: "origin", name: "origin" },
    { default: "http", kind: "enum", name: "progress", options: ["http", "websocket"] },
  ]),
  ...PROFILES.slice(2).map((candidate) => candidate.template_id === "openai-image"
    ? OPENAI_IMAGE_TEMPLATE
    : providerTemplate(candidate)),
];

function rendererTemplateDefaults(template: RendererProviderTemplate) {
  return {
    ...template.profile_defaults,
    models: template.profile_defaults.models.map((model) => ({
      ...model,
      capabilities: [...model.capabilities],
      input_modalities: [...model.input_modalities],
      output_modalities: [...model.output_modalities],
    })),
    result_origins: [...template.profile_defaults.result_origins],
  };
}

const TOKEN_PLAN_TEMPLATE = providerTemplateById(
  "aliyun-token-plan-personal",
) as RendererProviderTemplate;
const TOKEN_PLAN_PROFILE = profile({
  ...TOKEN_PLAN_TEMPLATE.profile_defaults,
  alias: "My Token Plan",
  connection_mode: "remote-safe",
  credential_configured: true,
  display_name: TOKEN_PLAN_TEMPLATE.display_name,
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors().map((model) => ({
    ...model,
    capabilities: [...model.capabilities],
    input_modalities: [...model.input_modalities],
    output_modalities: [...model.output_modalities],
  })),
  profile_id: `${PROFILE_ID.slice(0, -1)}8`,
  provider_id: TOKEN_PLAN_TEMPLATE.provider_id,
  result_origins: [...TOKEN_PLAN_TEMPLATE.profile_defaults.result_origins],
  template_id: TOKEN_PLAN_TEMPLATE.template_id,
  template_version: TOKEN_PLAN_TEMPLATE.template_version,
});

const LOCAL_HTTP_TEMPLATE: RendererProviderTemplate = {
  capabilities: ["text"],
  display_name: "Local Text Runtime",
  editable_fields: [
    { kind: "origin", name: "origin" },
    { kind: "model-id", name: "model_id" },
  ],
  invocation_scopes: ["agent-interactive", "direct"],
  profile_defaults: {
    adapter: { id: "local-text", version: "1.0.0" },
    credential_kind: "none",
    enabled: false,
    endpoint: {
      kind: "local-http",
      origin: "http://127.0.0.1:11434",
      proxy: null,
    },
    limits: { ...PROFILES[0]!.limits, concurrency: 1 },
    models: [{
      ...PROFILES[0]!.models[0]!,
      adapter: { id: "local-text", version: "1.0.0" },
      model_id: "local-text-model",
      provider_id: "local-text",
    }],
    result_origins: [],
  },
  provider_id: "local-text",
  template_id: "local-text",
  template_version: 1,
};

function harness(
  profiles: RendererProviderProfile[] = PROFILES,
  templates: readonly RendererProviderTemplate[] = PROVIDER_TEMPLATES,
  initialGlobalModelSettings: RendererGlobalModelSettings = {
    agent_defaults: {},
    defaults: {},
  },
): {
  api: OnePixApi;
  create: ReturnType<typeof vi.fn<OnePixApi["providers"]["create"]>>;
  remove: ReturnType<typeof vi.fn<OnePixApi["providers"]["remove"]>>;
  refreshModels: ReturnType<typeof vi.fn<OnePixApi["providers"]["refreshModels"]>>;
  refreshVoices: ReturnType<typeof vi.fn<OnePixApi["providers"]["refreshVoices"]>>;
  setCredential: ReturnType<typeof vi.fn<OnePixApi["providers"]["setCredential"]>>;
  setAgentDefault: ReturnType<typeof vi.fn<OnePixApi["providers"]["setAgentDefault"]>>;
  setDefault: ReturnType<typeof vi.fn<OnePixApi["providers"]["setDefault"]>>;
  setGlobalModelSettings: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["setGlobalModelSettings"]>
  >;
  test: ReturnType<typeof vi.fn<OnePixApi["providers"]["test"]>>;
  update: ReturnType<typeof vi.fn<OnePixApi["providers"]["update"]>>;
  voices: ReturnType<typeof vi.fn<OnePixApi["providers"]["voices"]>>;
} {
  const storedProfiles = [...profiles];
  let storedGlobalModelSettings = initialGlobalModelSettings;
  const clearGlobalSelectionsForProfile = (profileId: string): void => {
    const defaults = Object.fromEntries(Object.entries(
      storedGlobalModelSettings.defaults,
    ).filter(([, selection]) => selection?.profile_id !== profileId));
    storedGlobalModelSettings = {
      agent_defaults:
        storedGlobalModelSettings.agent_defaults.planning?.profile_id === profileId
          ? {}
          : storedGlobalModelSettings.agent_defaults,
      defaults,
    };
  };
  const setCredential = vi.fn<OnePixApi["providers"]["setCredential"]>()
    .mockResolvedValue({ credential_configured: true });
  const test = vi.fn<OnePixApi["providers"]["test"]>()
    .mockImplementation(async (profileId) => {
      const selected = storedProfiles.find((candidate) => candidate.profile_id === profileId)!;
      return {
        mode: selected.connection_mode === "remote-safe"
          ? "remote-safe"
          : "local-validation",
        model_id: selected.models[0]?.model_id ?? "discovery",
        provider_id: selected.provider_id,
      };
    });
  const update = vi.fn<OnePixApi["providers"]["update"]>()
    .mockImplementation(async (draft) => {
      const index = storedProfiles.findIndex(
        (candidate) => candidate.profile_id === draft.profile_id,
      );
      const current = storedProfiles[index];
      if (current === undefined) throw new Error("Missing profile ID");
      const limits = { ...current.limits };
      Object.assign(limits, draft.limits);
      const template = templates.find(({ template_id }) => template_id === current.template_id);
      const templateModels = template === undefined ? [] : rendererTemplateDefaults(template).models;
      const models = draft.model_ids?.map(modelId => {
        const descriptor = current.models.find(model => model.model_id === modelId) ??
          templateModels.find(model => model.model_id === modelId) ?? templateModels[0];
        if (descriptor === undefined) throw new Error("No model descriptor in fixture");
        return { ...descriptor, model_id: modelId };
      }) ?? current.models;
      const committed = {
        ...current,
        alias: draft.alias ?? current.alias,
        enabled: draft.enabled ?? current.enabled,
        credential_configured: true,
        limits,
        models: models.map(model => {
          const settings = draft.model_settings?.find(value => value.model_id === model.model_id);
          return settings === undefined ? model : {
            ...model,
            context_window_tokens: settings.context_window_tokens === null
              ? undefined : settings.context_window_tokens ?? model.context_window_tokens,
            reasoning_capability: settings.reasoning_capability === null
              ? undefined : settings.reasoning_capability ?? model.reasoning_capability,
          };
        }),
        endpoint: current.endpoint.kind === "https" && draft.endpoint?.proxy !== undefined
          ? { ...current.endpoint, proxy: draft.endpoint.proxy }
          : current.endpoint,
      };
      const currentProjection = current as RendererProviderProfile & {
        readonly editable_config?: Readonly<Record<string, unknown>>;
        readonly editable_limits?: Readonly<Record<string, number>>;
      };
      Object.assign(committed, {
        editable_config: {
          ...currentProjection.editable_config,
          ...draft.config,
        },
        editable_limits: {
          ...currentProjection.editable_limits,
          ...draft.limits,
        },
      });
      storedProfiles[index] = committed;
      if (!committed.enabled) clearGlobalSelectionsForProfile(committed.profile_id);
      return committed;
    });
  const create = vi.fn<OnePixApi["providers"]["create"]>()
    .mockImplementation(async (command) => {
      const template = templates.find(({ template_id }) =>
        template_id === command.template_id
      );
      if (template === undefined) throw new Error("Missing template");
      const credentialKind = template.profile_defaults.credential_kind;
      const profileId = `provider_profile_01j00000000000000000000${String(
        storedProfiles.length + 10,
      ).padStart(3, "0")}`;
      const profileValue: RendererProviderProfile = {
        ...template.profile_defaults,
        adapter: { ...template.profile_defaults.adapter },
        alias: command.alias ?? template.display_name,
        connection_mode: "local-validation",
        credential_kind: credentialKind,
        credential_configured: false,
        display_name: template.display_name,
        editable_config: {},
        editable_limits: {},
        enabled: false,
        endpoint: command.endpoint?.origin === undefined
          ? template.profile_defaults.endpoint
          : template.profile_defaults.endpoint.kind === "edge-speech"
          ? template.profile_defaults.endpoint
          : { ...template.profile_defaults.endpoint, origin: command.endpoint.origin },
        models: (template.template_id !== "openai-image" &&
          providerTemplateHasEditableModelList(template) &&
          template.model_catalog?.descriptor_source !== "pinned"
          ? []
          : template.profile_defaults.models).map((model) => ({
          ...model,
          capabilities: [...model.capabilities],
          input_modalities: [...model.input_modalities],
          output_modalities: [...model.output_modalities],
        })),
        limits: { ...template.profile_defaults.limits },
        profile_id: profileId,
        provider_id: template.provider_id,
        result_origins: [...template.profile_defaults.result_origins],
        template_id: template.template_id,
        template_version: template.template_version,
      };
      Object.assign(profileValue, {
        editable_config: { ...command.config },
        editable_limits: { ...command.limits },
      });
      storedProfiles.push(profileValue);
      return { alias: profileValue.alias, enabled: false, profile_id: profileId };
    });
  const remove = vi.fn<OnePixApi["providers"]["remove"]>()
    .mockImplementation(async ({ profile_id }) => {
      const index = storedProfiles.findIndex((candidate) =>
        candidate.profile_id === profile_id
      );
      if (index >= 0) {
        storedProfiles.splice(index, 1);
        clearGlobalSelectionsForProfile(profile_id);
      }
      return { profile_id };
    });
  const setDefault = vi.fn<OnePixApi["providers"]["setDefault"]>()
    .mockImplementation(async (command) => ({
      ...command,
      provider_id: storedProfiles.find(({ profile_id }) =>
        profile_id === command.profile_id
      )?.provider_id ?? "fixture-provider",
    }));
  const setAgentDefault = vi.fn<OnePixApi["providers"]["setAgentDefault"]>()
    .mockImplementation(async (command) => ({
      ...command,
      provider_id: storedProfiles.find(({ profile_id }) =>
        profile_id === command.profile_id
      )?.provider_id ?? "openai-compatible",
    }));
  const setGlobalModelSettings = vi.fn<
    OnePixApi["providers"]["setGlobalModelSettings"]
  >().mockImplementation(async (command) => {
    storedGlobalModelSettings = command;
    return command;
  });
  const refreshModels = vi.fn<OnePixApi["providers"]["refreshModels"]>()
    .mockImplementation(async (profileId) => {
      const index = storedProfiles.findIndex(({ profile_id }) => profile_id === profileId);
      const current = storedProfiles[index];
      if (current === undefined) throw new Error("Missing profile ID");
      const models = ["alpha-model", current.models[0]!.model_id].sort().map(
        (modelId) => ({ ...current.models[0]!, model_id: modelId }),
      );
      storedProfiles[index] = { ...current, models };
      return { models, profile_id: profileId, stale: false };
    });
  const voices = vi.fn<OnePixApi["providers"]["voices"]>()
    .mockResolvedValue({ catalog: null, custom_voice_id_allowed: false });
  const refreshVoices = vi.fn<OnePixApi["providers"]["refreshVoices"]>()
    .mockResolvedValue({ catalog: null, custom_voice_id_allowed: false });
  return {
    api: {
      agent: {
        activityForTask: async () => null,
        approveAndStart: async () => { throw new Error("not used"); },
        cancel: async () => { throw new Error("not used"); },
        current: async () => ({
          availability: { available: false, reason: "provider_unavailable" },
          session: null,
        }),
        importDocument: async () => { throw new Error("not used"); },
        plan: async () => { throw new Error("not used"); },
        reject: async () => { throw new Error("not used"); },
        removeDocument: async () => undefined,
        subscribe: () => () => undefined,
      },
      taskSession: {} as OnePixApi["taskSession"],
      app: {
        openRepository: async () => undefined,
        copyVideoScreenshot: async () => undefined,
      },
      batch: {
        cancel: async (batchId) => ({ batch_id: batchId }),
        start: async () => ({ batch_id: "task_unused" }),
        subscribe: () => () => undefined,
      },
      health: { get: async () => ({}) },
      history: {
        deleteTask: async () => {
          throw new Error("not used");
        },
        exportTask: async () => {
          throw new Error("not used");
        },
        get: async () => {
          throw new Error("not used");
        },
        list: async () => {
          throw new Error("not used");
        },
        recoverDownload: vi.fn(),
        resourceUsage: async () => {
          throw new Error("not used");
        },
        saveVideo: async () => {
          throw new Error("not used");
        },
      },
      taskResources:taskResourceApi(),

      project: {} as OnePixApi["project"],
      providers: {
        actionTransferCatalog: async () => [],
        capabilityCatalog: async () => ({ defaults: {}, entries: [] }),
        catalog: async () => [],
        create,
        i2vCatalog: async () => [],
        list: async () => storedProfiles,
        settings: async () => ({
          global_model_settings: storedGlobalModelSettings,
          profiles: storedProfiles,
        }),
        probeModelCapabilities: async () => { throw new Error("No probe in fixture"); },
        refreshModels,
        refreshVoices,
        remove,
        refreshWorkflows: async (profileId) => ({
          profile_id: profileId,
          workflow_availability: {
            mapping_required: 0,
            ready: 1,
            total: 1,
            unsupported_output: 0,
          },
        }),
        setCredential,
        setAgentDefault,
        setDefault,
        setGlobalModelSettings,
        templates: async () => [...templates],
        test,
        update,
        voices,
        workflowCatalog: async () => [],
      },
      resource: {
        select: async () => {
          throw new Error("not used");
        },
        selectAssets: async () => {
          throw new Error("not used");
        },
        selectImages: async () => {
          throw new Error("not used");
        },
      },
      settings: {
        get: async () => ({ theme: "system" }),
        update: async (settings) => settings,
      },
      storage: {
        cacheStatus: async () => ({ bytes: 0, entries: 0 }),
        clearCache: async () => ({ cleared: true, removed: { bytes: 0, entries: 0 } }),
      },
      task: {
        cancel: async (taskId) => ({ task_id: taskId }),
        prepare: async () => ({ task_id: "task_unused" }),
        resume: async (taskId) => ({ task_id: taskId }),
        start: async (taskId) => ({ task_id: taskId }),
        subscribe: () => () => undefined,
      },

      templates: {
        list: async () => [],
        preview: async () => {
          throw new Error("not used");
        },
      },
      updates: {
        check: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        dismissReminder: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        download: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        get: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        restartAndInstall: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        subscribe: () => () => undefined,
      },
    },
    create,
    remove,
    refreshModels,
    refreshVoices,
    setCredential,
    setAgentDefault,
    setDefault,
    setGlobalModelSettings,
    test,
    update,
    voices,
  };
}

afterEach(cleanup);

it("places the add-provider action in the localized provider settings group", async () => {
  const { api } = harness();
  render(
    <SettingsProvider settings={api.settings}>
      <LocaleProvider systemLanguages={["zh-CN"]}>
        <ThemeProvider>
          <SettingsPanel api={api} onWorkflowCatalogChanged={vi.fn()} />
        </ThemeProvider>
      </LocaleProvider>
    </SettingsProvider>,
  );

  expect(await screen.findByRole("heading", { name: "设置", level: 2 })).toBeTruthy();
  const heading = screen.getByRole("heading", { name: "模型服务商", level: 3 });
  const add = screen.getByRole("button", { name: "添加服务商" });
  expect(heading.closest("section")).toBe(add.closest('section[aria-labelledby]'));
  expect(screen.getAllByRole("heading", { name: /^模型服务商$/u })).toEqual([heading]);
});

it("creates a native Bailian chat profile with a regional workspace", async () => {
  const template = providerTemplateById("alibaba-qwen") as RendererProviderTemplate;
  const fixture = harness([], [template]);
  render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", {name: "Add provider"}));
  const form = within(screen.getByRole("form", {name: "Add provider"}));
  const origin = form.getByLabelText("Base URL");
  expect(origin.closest(".management-input")).toBeTruthy();
  await userEvent.clear(origin);
  await userEvent.type(origin, "https://ws-demo.cn-beijing.maas.aliyuncs.com");
  await userEvent.selectOptions(form.getByLabelText("Base path"), "/api/v1");
  await userEvent.click(form.getByRole("button", {name: "Create provider"}));
  expect(fixture.create).toHaveBeenCalledWith(expect.objectContaining({
    template_id: "alibaba-qwen", config:{base_path:"/api/v1"}, endpoint: {origin:"https://ws-demo.cn-beijing.maas.aliyuncs.com"},
  }));
});

it("saves an official HappyWan workspace URL in the ordinary Bailian provider form", async () => {
  const template = providerTemplateById("dashscope-media") as RendererProviderTemplate;
  const fixture = harness([], [template]);
  render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
  const form = screen.getByRole("form", {name: "Add provider"});
  const origin = within(form).getByLabelText("Base URL");
  expect(within(form).getByText(/HappyWan, Wan 3.0, speech and transcription require the dedicated workspace URL/)).toBeTruthy();
  await userEvent.clear(origin);
  await userEvent.type(origin, "https://llm-myspace.cn-beijing.maas.aliyuncs.com");
  await userEvent.click(within(form).getByRole("button", {name: "Create provider"}));
  expect(fixture.create).toHaveBeenCalledWith(expect.objectContaining({
    template_id: "dashscope-media", endpoint: {origin: "https://llm-myspace.cn-beijing.maas.aliyuncs.com"},
  }));
});

describe("ProviderSettings Ark Agent Plan", () => {
  function planFixture(overrides: Partial<RendererProviderProfile> = {}) {
    const template = providerTemplateById("volcengine-agent-plan") as RendererProviderTemplate;
    const selected = profile({ ...rendererTemplateDefaults(template), connection_mode: "remote-safe", display_name: template.display_name, profile_id: PROFILE_ID, provider_id: template.provider_id, template_id: template.template_id, template_version: template.template_version, model_catalog_credential_configured: false, ...overrides });
    return { ...harness([selected], [template]), selected };
  }

  it("keeps Plan edition optional during provider creation", async () => {
    const template = providerTemplateById("volcengine-agent-plan") as RendererProviderTemplate;
    const fixture = harness([], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    const form = screen.getByRole("form", { name: "Add provider" });
    const catalog = within(form).getByText("Model list refresh (optional)").closest("details")!;
    expect(catalog).toHaveProperty("open", false);
    expect(within(form).getByLabelText("Plan edition").closest("details")).toBe(catalog);
    await userEvent.click(within(catalog).getByText("Model list refresh (optional)"));
    await userEvent.selectOptions(within(catalog).getByRole("combobox", { name: "Plan edition" }), "enterprise");
    await userEvent.click(within(form).getByRole("button", { name: "Create provider" }));
    expect(fixture.create).toHaveBeenCalledWith(expect.objectContaining({ template_id: "volcengine-agent-plan", config: expect.objectContaining({ model_catalog_edition: "enterprise" }) }));
  });

  it("keeps Plan edition inside optional catalog settings and saves the selected edition", async () => {
    const fixture = planFixture();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    const catalog = screen.getByText("Model list refresh (optional)").closest("details")!;
    const edition = screen.getByLabelText("Plan edition");
    expect(edition.closest("details")).toBe(catalog);
    expect(edition).toHaveProperty("value", "personal");
    expect(catalog).toHaveProperty("open", false);
    await userEvent.click(within(catalog).getByText("Model list refresh (optional)"));
    await userEvent.selectOptions(within(catalog).getByRole("combobox", { name: "Plan edition" }), "enterprise");
    expect(within(edition).getByRole("option", { name: "Personal" })).toHaveProperty("value", "personal");
    expect(within(edition).getByRole("option", { name: "Enterprise" })).toHaveProperty("value", "enterprise");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({ profile_id: PROFILE_ID, config: expect.objectContaining({ model_catalog_edition: "enterprise" }) }));
    expect(fixture.setCredential).not.toHaveBeenCalled();
  });

  it("keeps model-list credentials optional and separate from enabling Agent Plan", async () => {
    const fixture = planFixture();
    fixture.update.mockResolvedValueOnce({ ...fixture.selected, credential_configured: true });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    const catalog = screen.getByText("Model list refresh (optional)").closest("details")!;
    expect(catalog).toHaveProperty("open", false);
    expect(screen.getByLabelText("API key").closest("details")).toBeNull();
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "plan-api-private" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.setCredential).toHaveBeenCalledExactlyOnceWith(PROFILE_ID, { kind: "bearer", secret: "plan-api-private" });
    expect(screen.getByRole("button", { name: "Enable Volcengine Ark Agent Plan" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", true);
    fixture.update.mockResolvedValueOnce({ ...fixture.selected, credential_configured: true, enabled: true });
    await userEvent.click(screen.getByRole("button", { name: "Enable Volcengine Ark Agent Plan" }));
    await screen.findByRole("button", { name: "Disable Volcengine Ark Agent Plan" });
    expect(fixture.update).toHaveBeenLastCalledWith({ profile_id: PROFILE_ID, enabled: true });
    expect(fixture.setCredential).toHaveBeenCalledTimes(1);
    expect(catalog).toHaveProperty("open", false);
    await userEvent.click(within(catalog).getByText("Model list refresh (optional)"));
    expect(catalog).toHaveProperty("open", true);
    expect(within(catalog).getByLabelText("Model catalog Access Key")).toHaveProperty("type", "password");
    expect(within(catalog).getByText(/Refreshing through ListArkAgentPlanModel requires separate Access Key authentication/)).toBeDefined();
  });

  it("shows the complete dedicated base URL and plan credential guidance", async () => {
    const template = providerTemplateById("volcengine-agent-plan") as RendererProviderTemplate;
    const selected = profile({ ...rendererTemplateDefaults(template), display_name: template.display_name, profile_id: PROFILE_ID, provider_id: template.provider_id, template_id: template.template_id, template_version: template.template_version });
    const fixture = harness([selected], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe("https://ark.cn-beijing.volces.com/api/plan/v3");
    expect(screen.getByText(/Use an Agent Plan API Key/)).toBeDefined();
    expect(screen.getByText(/Local reference videos are not supported/)).toBeDefined();
    expect(screen.getByText("doubao-seedance-2.5")).toBeDefined();
    expect(screen.getByText("doubao-seedream-5.0-flash")).toBeDefined();
  });

  it("saves catalog AK/SK to the separate slot and allows refresh without invocation credentials or enablement", async () => {
    const fixture = planFixture();
    fixture.update.mockResolvedValueOnce({ ...fixture.selected, model_catalog_credential_configured: true });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", true);
    expect(screen.getByText("Save catalog Access Key and Secret Key to refresh models.")).toBeDefined();
    fireEvent.change(screen.getByLabelText("Model catalog Access Key"), { target: { value: "catalog-ak-private" } });
    fireEvent.change(screen.getByLabelText("Model catalog Secret Key"), { target: { value: "catalog-sk-private" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.setCredential).toHaveBeenCalledExactlyOnceWith(PROFILE_ID, { kind: "volcengine-access-secret", access_key: "catalog-ak-private", secret_key: "catalog-sk-private" }, "model-catalog");
    expect(screen.getByLabelText("API key")).toHaveProperty("placeholder", "");
    expect(screen.getByLabelText("Model catalog Access Key")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Model catalog Secret Key")).toHaveProperty("placeholder", CREDENTIAL_MASK);
    expect(screen.getByRole("button", { name: "Test Volcengine Ark Agent Plan" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", false);
    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    await screen.findByText("Models refreshed");
    expect(fixture.refreshModels).toHaveBeenCalledExactlyOnceWith(PROFILE_ID);
    expect(fixture.test).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/catalog-ak-private|catalog-sk-private/);
  });

  it("keeps the invocation API key independent and rejects partial catalog credentials", async () => {
    const fixture = planFixture({ credential_configured: true, enabled: true });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Model catalog Access Key"), { target: { value: "catalog-ak-private" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Enter both model catalog access and secret keys.");
    expect(fixture.setCredential).not.toHaveBeenCalled(); expect(fixture.update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Model catalog Access Key"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "plan-api-private" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.setCredential).toHaveBeenCalledExactlyOnceWith(PROFILE_ID, { kind: "bearer", secret: "plan-api-private" });
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", true);
  });

  it("keeps catalog refresh busy and renders a safe failure without changing invocation credentials", async () => {
    const fixture = planFixture({ model_catalog_credential_configured: true });
    const pending = deferred<Awaited<ReturnType<OnePixApi["providers"]["refreshModels"]>>>();
    fixture.refreshModels.mockImplementationOnce(() => pending.promise);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    const refresh = screen.getByRole("button", { name: "Refresh models" });
    expect(refresh.closest("[data-provider-actions]")).not.toBeNull();
    await userEvent.click(refresh);
    expect(refresh).toHaveProperty("disabled", true);
    expect(screen.getByText("Refreshing models")).toBeDefined();
    pending.resolve({ profile_id: PROFILE_ID, models: fixture.selected.models, stale: false });
    await screen.findByText("Models refreshed");
    fixture.refreshModels.mockRejectedValueOnce(new Error("private provider credential detail"));
    await userEvent.click(refresh);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Model refresh failed.");
    expect(refresh).toHaveProperty("disabled", false);
    expect(fixture.setCredential).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("private provider credential detail");
  });

  it.each(["stale", "other-profile"] as const)("reports a rejected %s catalog response without remaining pending", async kind => {
    const fixture = planFixture({ model_catalog_credential_configured: true });
    // Deliberately malformed external response: the real API only returns stale=false.
    fixture.refreshModels.mockResolvedValueOnce({ profile_id: kind === "other-profile" ? `${PROFILE_ID.slice(0, -1)}1` : PROFILE_ID, models: fixture.selected.models, stale: kind === "stale" } as unknown as Awaited<ReturnType<typeof fixture.refreshModels>>);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Model refresh failed.");
    expect(screen.queryByText("Refreshing models")).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", false);
  });

  it("retains catalog fields edited while their captured keys are saving", async () => {
    const fixture = planFixture(), pending = deferred<{ credential_configured: true }>();
    fixture.setCredential.mockImplementationOnce(() => pending.promise);
    fixture.update.mockResolvedValueOnce({ ...fixture.selected, model_catalog_credential_configured: true });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    fireEvent.change(screen.getByLabelText("Model catalog Access Key"), { target: { value: "captured-ak" } });
    fireEvent.change(screen.getByLabelText("Model catalog Secret Key"), { target: { value: "captured-sk" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    fireEvent.change(screen.getByLabelText("Model catalog Secret Key"), { target: { value: "new-sk" } });
    pending.resolve({ credential_configured: true });
    await screen.findByText("Provider saved");
    expect(screen.getByLabelText("Model catalog Access Key")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Model catalog Secret Key")).toHaveProperty("value", "new-sk");
  });

  it("labels unknown refreshed models pending adaptation and keeps them out of capability choices", async () => {
    const fixture = planFixture({ credential_configured: true, enabled: true });
    fixture.selected.models.push({ ...fixture.selected.models[0]!, model_id: "future-model", catalog_status: "pending", verified: false, capabilities: [], input_modalities: [], output_modalities: [] });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    const pending = screen.getByText("future-model").closest("li")!;
    expect(within(pending).getByText("Pending adapter support")).toBeDefined();
    expect(screen.queryByRole("option", { name: /future-model/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "future-model" })).toBeNull();
    expect(document.querySelector(".provider-row__summary")?.textContent).not.toContain("Embedding");
  });

  it("saves and clears an Ark Agent Plan model type while leaving recognized types read-only", async () => {
    const fixture = planFixture();
    const unknown = {
      ...fixture.selected.models[0]!,
      model_id: "future-model",
      catalog_status: "pending" as const,
      verified: false,
      capabilities: [],
      input_modalities: [],
      output_modalities: [],
    };
    fixture.selected.models.push(unknown);
    fixture.update
      .mockResolvedValueOnce({ ...fixture.selected, models: fixture.selected.models.map(model => model === unknown ? {
        ...unknown,
        capabilities: ["image"],
        catalog_status: "available",
        input_modalities: ["text", "image"],
        output_modalities: ["image"],
        verified: true,
      } : model) })
      .mockResolvedValueOnce(fixture.selected);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));

    const models = within(screen.getByRole("group", { name: "Models" }));
    const known = within(models.getByText("doubao-seed-2.1-pro").closest("li")!);
    expect(known.getByText("Text")).toBeDefined();
    expect(known.queryByRole("combobox")).toBeNull();
    const type = screen.getByRole("combobox", { name: "Model type for future-model" });
    expect(within(type).getAllByRole("option").map(option => option.textContent)).toEqual([
      "Unspecified", "Text", "Image", "Video",
    ]);
    await userEvent.selectOptions(type, "image");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenLastCalledWith(expect.objectContaining({
      model_types: [{ model_id: "future-model", type: "image" }],
    }));
    expect(fixture.update.mock.lastCall?.[0]).not.toHaveProperty("model_ids");
    expect(type).toHaveProperty("value", "image");

    await userEvent.selectOptions(type, "");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenLastCalledWith(expect.objectContaining({
      model_types: [{ model_id: "future-model", type: null }],
    }));
    expect(within(screen.getByText("future-model").closest("li")!).getByText("Pending adapter support")).toBeDefined();
  });

  it("saves a manually added Ark Agent Plan ID with its type and scopes the choice to the exact ID", async () => {
    const fixture = planFixture();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    const models = within(screen.getByRole("group", { name: "Models" }));
    await userEvent.click(models.getByRole("button", { name: "Add model" }));
    fireEvent.change(models.getByLabelText("Model ID"), { target: { value: "future-original" } });
    await userEvent.selectOptions(models.getByRole("combobox", { name: "Model type for future-original" }), "image");

    await renameModel("future-original", "future-renamed");
    const type = models.getByRole("combobox", { name: "Model type for future-renamed" });
    expect(type).toHaveProperty("value", "");
    await userEvent.selectOptions(type, "video");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model_ids: expect.arrayContaining(["future-renamed"]),
      model_types: [{ model_id: "future-renamed", type: "video" }],
    }));
  });

  it("keeps a renamed Ark text model's type and settings in the same update", async () => {
    const fixture = planFixture({ credential_configured: true });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Volcengine Ark Agent Plan" }));
    const dialog = await openModelSettings("doubao-seed-2.1-pro");
    fireEvent.change(within(dialog).getByLabelText("Model ID"), { target: { value: "renamed-ark-text" } });
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model_ids: expect.arrayContaining(["renamed-ark-text"]),
      model_types: [{ model_id: "renamed-ark-text", type: "text" }],
      model_settings: [expect.objectContaining({ model_id: "renamed-ark-text", context_window_tokens: 65536 })],
    }));
  });

  it("lets a new Ark text model declare image input before its first save in Chinese", async () => {
    const fixture = planFixture({ credential_configured: true });
    render(<LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async settings => settings }}>
      <ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />
    </LocaleProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "火山方舟 Agent Plan" }));
    await userEvent.click(screen.getByRole("button", { name: "添加模型" }));
    fireEvent.change(screen.getByLabelText("模型 ID"), { target: { value: "future-ark" } });
    await userEvent.selectOptions(screen.getByLabelText("future-ark 的模型类型"), "text");
    await userEvent.click(screen.getByRole("button", { name: "模型设置 future-ark" }));
    const dialog = within(screen.getByRole("dialog", { name: "模型设置" }));
    expect(dialog.queryByRole("button", { name: "检测图片输入" })).toBeNull();
    await userEvent.selectOptions(dialog.getByLabelText("图片输入"), dialog.getByRole("option", { name: "文本和图片" }));
    await userEvent.click(dialog.getByRole("button", { name: "应用" }));
    await userEvent.click(screen.getByRole("button", { name: "保存服务商" }));
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      model_types: [{ model_id: "future-ark", type: "text" }],
      model_settings: [expect.objectContaining({ model_id: "future-ark", vision_override: true })],
    }));
  });

  it("localizes catalog credential fields without unused vector settings", async () => {
    const fixture = planFixture();
    render(<LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async settings => settings }}><ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} /></LocaleProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "火山方舟 Agent Plan" }));
    const catalog = screen.getByText("模型列表刷新（可选）").closest("details")!;
    await userEvent.click(within(catalog).getByText("模型列表刷新（可选）"));
    const edition = within(catalog).getByRole("combobox", { name: "套餐版本" });
    expect(within(edition).getByRole("option", { name: "个人版" })).toHaveProperty("value", "personal");
    expect(within(edition).getByRole("option", { name: "企业版" })).toHaveProperty("value", "enterprise");
    expect(screen.getByLabelText("模型目录 Access Key")).toHaveProperty("type", "password");
    expect(screen.getByLabelText("模型目录 Secret Key")).toHaveProperty("type", "password");
    expect(screen.getByText("保存模型目录的 Access Key 和 Secret Key 后可刷新模型。")).toBeDefined();
    expect(document.querySelector(".provider-row__summary")?.textContent).not.toContain("向量化");
  });
});

describe("ProviderSettings localization", () => {
  it("renders a complete provider editor in Simplified Chinese", async () => {
    const fixture = harness([PROFILES[0]!]);
    render(
      <LocaleProvider settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}>
        <ProviderSettings
          api={fixture.api}
          onWorkflowCatalogChanged={vi.fn()}
        />
      </LocaleProvider>,
    );

    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    expect(screen.getByLabelText("基础地址")).toBeDefined();
    expect(screen.getByRole("button", {
      name: "启用 OpenAI-compatible Text",
    })).toBeDefined();
    expect(screen.getByRole("button", { name: "添加模型" })).toBeDefined();
    expect(screen.getByLabelText("超时（毫秒）")).toBeDefined();
    expect(screen.getByLabelText("并发数")).toBeDefined();
    expect(screen.getByLabelText("代理地址（可选）")).toBeDefined();
    expect(screen.queryByLabelText("结果来源地址")).toBeNull();
    expect(screen.getByLabelText("API Key")).toBeDefined();
    expect(screen.getByRole("button", {
      name: "验证 OpenAI-compatible Text",
    })).toBeDefined();
    expect(screen.getByRole("button", { name: "保存服务商" })).toBeDefined();
    const automatic = within(screen.getByLabelText("Agent 规划模型")).getByRole(
      "option",
      { name: "自动" },
    );
    expect(automatic.textContent).toBe("自动");
    expect(screen.queryByRole("option", { name: "【自动】" })).toBeNull();
    expect(screen.getByText("设置整个 App 的默认模型；选择自动时，由 Agent 从可用模型中决定。"))
      .toBeDefined();
  });
});

describe("ProviderSettings text model capabilities", () => {
  async function openNewModel() {
    const template = providerTemplateById("oneapi") as RendererProviderTemplate;
    const fixture = harness([], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add model" }));
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "custom-text-model" } });
    return { fixture, dialog: await openModelSettings("custom-text-model") };
  }

  it("previews the effective Agent input budget when a model context window is declared", async () => {
    await openNewModel();

    expect(screen.getByText(/524,288 tokens \(onePix fallback\)/u)).toBeDefined();
    expect(screen.getByText(/Effective Agent input budget is 483,328 tokens/u)).toBeDefined();

    const window = screen.getByLabelText("Context window (tokens)");
    fireEvent.change(window, { target: { value: "1000000" } });
    expect(screen.getByText(/1,000,000 tokens \(declared model limit\)/u)).toBeDefined();
    expect(screen.getByText(/Effective Agent input budget is 959,040 tokens/u)).toBeDefined();

    fireEvent.change(window, { target: { value: "131072" } });
    expect(screen.getByText(/Effective Agent input budget is 90,112 tokens/u)).toBeDefined();

    fireEvent.change(window, { target: { value: "" } });
    expect(screen.getByText(/Effective Agent input budget is 483,328 tokens/u)).toBeDefined();
  });

  it("saves optional capabilities for a newly added model", async () => {
    const { fixture, dialog } = await openNewModel();

    fireEvent.change(screen.getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await userEvent.selectOptions(screen.getByLabelText("Thinking interface"), "reasoning-effort");
    await userEvent.click(screen.getByRole("checkbox", { name: "xhigh" }));
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      model_ids: ["custom-text-model"],
      model_settings: [{
        model_id: "custom-text-model", context_window_tokens: 65_536,
        reasoning_capability: { schema_version: 1, dialect: "reasoning-effort", json_mode: "unknown", efforts: ["low", "high", "xhigh"] },
      }],
    }));
  });

  it("discards cancelled and invalid text capabilities before a model is renamed", async () => {
    const { fixture, dialog } = await openNewModel();

    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "2097153" } });
    expect(within(dialog).getByRole("button", { name: "Apply" })).toHaveProperty("disabled", true);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await renameModel("custom-text-model", "different-text-model");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(fixture.update.mock.calls[0]?.[0]).toMatchObject({ model_ids: ["different-text-model"] });
    expect(fixture.update.mock.calls[0]?.[0]).not.toHaveProperty("model_settings");
  });
});

describe("ProviderSettings Token Plan Personal", () => {
  it("creates the fixed preset without product-side restriction notices", async () => {
    const fixture = harness([], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    expect(screen.queryByText("Token Plan Personal restrictions")).toBeNull();
    expect(screen.queryByText(/17 reviewed models/iu)).toBeNull();
    expect(screen.queryByText(/sk-sp-/u)).toBeNull();
    expect(screen.queryByText(/protocol verification/iu)).toBeNull();
    expect(screen.queryByText(
      "For interactive Agent use only. It is unavailable for direct tasks or batch calls.",
    )).toBeNull();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    expect(screen.queryByText("Advanced model capabilities")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));
    expect(fixture.create).toHaveBeenCalledWith({
      alias: "Alibaba Cloud Model Studio Token Plan Personal",
      limits: {
        concurrency: 2,
        first_byte_timeout_ms: 600_000,
        idle_timeout_ms: 600_000,
        total_timeout_ms: 600_000,
      },
      template_id: "aliyun-token-plan-personal",
    });
  });

  it("renders an existing credential as a fixed mask without exposing its value", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    const credential = screen.getByLabelText("API key");
    expect(credential).toHaveProperty("type", "password");
    expect(credential).toHaveProperty("value", "");
    expect(credential).toHaveProperty("placeholder", CREDENTIAL_MASK);
  });

  it.each([
    ["Concurrency", "5", "concurrency", 5],
    ["First byte timeout ms", "1800000", "first_byte_timeout_ms", 1_800_000],
    ["Idle timeout ms", "1800000", "idle_timeout_ms", 1_800_000],
    ["Timeout (ms)", "1800000", "total_timeout_ms", 1_800_000],
  ] as const)("saves a legal change to only %s without replacing the credential", async (label, value, limit, expected) => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));

    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(screen.getByRole("button", { name: "Save Provider" })).toHaveProperty("disabled", false);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      limits: expect.objectContaining({ [limit]: expected }),
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
    }));
    expect(fixture.setCredential).not.toHaveBeenCalled();
    expect(screen.getByLabelText("API key")).toHaveProperty("placeholder", CREDENTIAL_MASK);
  });

  it("explains out-of-range saved timeouts and allows saving after they are corrected", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    for (const [label, value] of [
      ["Concurrency", "5"],
      ["First byte timeout ms", "900000"],
      ["Idle timeout ms", "1800001"],
      ["Timeout (ms)", "1800001"],
    ]) {
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    }

    expect(screen.getByRole("button", { name: "Save Provider" })).toHaveProperty("disabled", true);
    const idle = screen.getByLabelText("Idle timeout ms");
    const total = screen.getByLabelText("Timeout (ms)");
    for (const [input, message] of [
      [idle, "Enter a whole number from 30000 to 1800000."],
      [total, "Enter a whole number from 60000 to 1800000."],
    ] as const) {
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const errorId = input.getAttribute("aria-describedby");
      expect(errorId).not.toBeNull();
      expect(document.getElementById(errorId!)?.textContent).toBe(message);
    }
    expect(fixture.update).not.toHaveBeenCalled();
    fireEvent.change(idle, { target: { value: "1800000" } });
    fireEvent.change(total, { target: { value: "1800000" } });
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(idle.getAttribute("aria-invalid")).toBeNull();
    expect(total.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByRole("button", { name: "Save Provider" })).toHaveProperty("disabled", false);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      limits: { concurrency: 5, first_byte_timeout_ms: 900_000, idle_timeout_ms: 1_800_000, total_timeout_ms: 1_800_000 },
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
    }));
    expect(fixture.setCredential).not.toHaveBeenCalled();
  });

  it("explains saved timeout bounds in Simplified Chinese", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<LocaleProvider settings={{
      get: async () => ({ ui_language: "zh-CN" }),
      update: async (settings) => settings,
    }}><ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} /></LocaleProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    fireEvent.change(screen.getByLabelText("超时（毫秒）"), { target: { value: "1800001" } });
    expect(screen.getByRole("alert").textContent).toBe("请输入 60000 到 1800000 之间的整数。");
    expect(screen.getByRole("button", { name: "保存服务商" })).toHaveProperty("disabled", true);
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it("configures global defaults and Harness settings atomically above providers", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    const heading = await screen.findByRole("heading", { name: "Global model settings" });
    expect(screen.queryByLabelText("Realtime speech model")).toBeNull();
    const addProvider = screen.getByRole("button", { name: "Add provider" });
    expect(heading.compareDocumentPosition(addProvider) & Node.DOCUMENT_POSITION_FOLLOWING)
      .not.toBe(0);
    for (const label of [
      "Agent planning model",
      "Text model",
      "Vision model",
      "Image model",
      "Video model",
      "Speech model",
      "Transcription model",
    ]) {
      expect(within(screen.getByLabelText(label)).getByRole("option", {
        name: "Automatic",
      })).toBeDefined();
    }

    const planning = screen.getByLabelText("Agent planning model") as HTMLSelectElement;
    const tokenPlanGroup = planning.querySelector('optgroup[label="My Token Plan"]');
    expect(tokenPlanGroup).not.toBeNull();
    const qwen38 = within(tokenPlanGroup as HTMLOptGroupElement).getByRole("option", {
      name: "qwen3.8-max",
    }) as HTMLOptionElement;
    expect(qwen38.textContent).toBe("qwen3.8-max");
    await userEvent.selectOptions(planning, qwen38.value);
    let harnessTools = await screen.findByRole("group", {
      name: "Provider-managed Harness tools",
    });
    await userEvent.click(within(harnessTools).getByRole("checkbox", {
      name: "Web extractor",
    }));
    expect(within(harnessTools).getByRole("checkbox", { name: "Web search" }))
      .toHaveProperty("checked", true);
    await userEvent.selectOptions(
      within(harnessTools).getByRole("combobox", {
        name: "Managed tool call limit",
      }),
      "3",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
    expect(fixture.setGlobalModelSettings).toHaveBeenCalledWith({
      agent_defaults: {
        planning: {
          model_id: "qwen3.8-max",
          profile_id: TOKEN_PLAN_PROFILE.profile_id,
          provider_id: TOKEN_PLAN_PROFILE.provider_id,
        },
        managed_tools: {
          max_calls: 3,
          tools: ["web_extractor", "web_search"],
        },
      },
      defaults: {},
    });
    expect(await screen.findByText("Global model settings saved")).toBeDefined();

    harnessTools = screen.getByRole("group", {
      name: "Provider-managed Harness tools",
    });
    expect(within(harnessTools).getByRole("checkbox", { name: "Web extractor" }))
      .toHaveProperty("checked", true);
    expect(within(harnessTools).getByRole("checkbox", { name: "Web search" }))
      .toHaveProperty("checked", true);
    expect(within(harnessTools).getByRole("combobox", {
      name: "Managed tool call limit",
    })).toHaveProperty("value", "3");

    await userEvent.selectOptions(planning, "");
    expect(screen.queryByRole("group", {
      name: "Provider-managed Harness tools",
    })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
    expect(fixture.setGlobalModelSettings).toHaveBeenLastCalledWith({
      agent_defaults: {},
      defaults: {},
    });
  });

  it("keeps planning verification and retry in the global heading outside the model grid", async () => {
    const planningSelection = {
      model_id: "qwen3.8-max",
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
      provider_id: TOKEN_PLAN_PROFILE.provider_id,
    };
    const fixture = harness(
      [{
        ...TOKEN_PLAN_PROFILE,
        models: TOKEN_PLAN_PROFILE.models.map((model) => ({
          ...model,
          planning_capability: "unknown",
        })),
      }],
      [TOKEN_PLAN_TEMPLATE],
      { agent_defaults: { planning: planningSelection }, defaults: {} },
    );
    const retryResponse = deferred<void>();
    vi.spyOn(fixture.api.providers, "probeModelCapabilities")
      .mockRejectedValueOnce(new Error("Connection unavailable"))
      .mockImplementationOnce(async () => {
        await retryResponse.promise;
        throw new Error("Connection unavailable");
      });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    const title = await screen.findByRole("heading", { name: "Global model settings" });
    const description = title.parentElement!;
    const grid = title.closest("section")!.querySelector<HTMLElement>(
      ".global-model-settings__grid",
    )!;
    const notice = screen.getByText(
      /first planning selection is verified automatically with up to two small requests/iu,
    );
    const retry = await screen.findByRole("button", { name: "Retry verification" });
    expect(description.contains(notice)).toBe(true);
    expect(description.contains(retry)).toBe(true);
    expect(grid.contains(notice)).toBe(false);
    expect(within(grid).queryByRole("alert")).toBeNull();
    expect(within(grid).queryByRole("button", { name: "Retry verification" })).toBeNull();

    for (const label of [
      "Agent planning model",
      "Text model",
      "Vision model",
      "Image model",
      "Video model",
      "Speech model",
      "Transcription model",
    ]) {
      const select = within(grid).getByRole("combobox", { name: label });
      const expectedValue = label === "Agent planning model"
        ? JSON.stringify([planningSelection.provider_id, planningSelection.profile_id, "qwen3.8-max", ""])
        : "";
      expect(select).toHaveProperty("value", expectedValue);
      expect(within(select).getByRole("option", { name: "Automatic" })).toBeDefined();
      expect(description.contains(select)).toBe(false);
    }
    const controls = within(grid).getAllByRole("combobox");
    expect(controls).toHaveLength(8);
    expect(controls.at(-1)).toBe(within(grid).getByRole("combobox", { name: "Thinking" }));

    await userEvent.click(retry);
    expect(await within(description).findByRole("status")).toHaveProperty(
      "textContent", "Verifying planning capability…",
    );
    expect(within(grid).queryByRole("status")).toBeNull();
    expect(within(grid).getByRole("combobox", { name: "Agent planning model" }))
      .toHaveProperty("value", JSON.stringify([
        planningSelection.provider_id, planningSelection.profile_id, "qwen3.8-max", "",
      ]));
    retryResponse.resolve(undefined);
    expect(await within(description).findByRole("button", { name: "Retry verification" }))
      .toBeDefined();
  });

  it("disables the global settings save action until a provider exists", async () => {
    const fixture = harness([], []);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "Save global settings" }))
      .toHaveProperty("disabled", true);
  });

  it("hydrates the persisted global Agent Harness settings when settings reopen", async () => {
    const fixture = harness(
      [TOKEN_PLAN_PROFILE],
      [TOKEN_PLAN_TEMPLATE],
      {
        agent_defaults: {
          managed_tools: {
            max_calls: 3,
            tools: ["web_search", "web_extractor"],
          },
          planning: {
            model_id: "qwen3.8-max",
            profile_id: TOKEN_PLAN_PROFILE.profile_id,
            provider_id: TOKEN_PLAN_PROFILE.provider_id,
          },
        },
        defaults: {
          text: {
            model_id: "deepseek-v4-flash-0731",
            profile_id: TOKEN_PLAN_PROFILE.profile_id,
            provider_id: TOKEN_PLAN_PROFILE.provider_id,
          },
        },
      },
    );
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    const planning = await screen.findByLabelText("Agent planning model");
    expect((planning as HTMLSelectElement).selectedOptions[0]?.textContent)
      .toBe("qwen3.8-max");
    expect((screen.getByLabelText("Text model") as HTMLSelectElement)
      .selectedOptions[0]?.textContent).toBe("deepseek-v4-flash-0731");
    const tools = screen.getByRole("group", { name: "Provider-managed Harness tools" });
    expect(within(tools).getByRole("checkbox", { name: "Web search" }))
      .toHaveProperty("checked", true);
    expect(within(tools).getByRole("checkbox", { name: "Web extractor" }))
      .toHaveProperty("checked", true);
    expect(within(tools).getByRole("combobox", { name: "Managed tool call limit" }))
      .toHaveProperty("value", "3");
  });

  it("reloads canonical global settings when disabling a referenced provider clears defaults", async () => {
    const selection = {
      model_id: "qwen3.8-max",
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
      provider_id: TOKEN_PLAN_PROFILE.provider_id,
    } as const;
    const fixture = harness(
      [TOKEN_PLAN_PROFILE],
      [TOKEN_PLAN_TEMPLATE],
      {
        agent_defaults: {
          managed_tools: { max_calls: 2, tools: ["web_search"] },
          planning: selection,
        },
        defaults: { text: selection },
      },
    );
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    expect((await screen.findByLabelText("Agent planning model") as HTMLSelectElement)
      .selectedOptions[0]?.textContent).toMatch(/qwen3\.8-max/u);
    await userEvent.click(screen.getByRole("button", { name: /^My Token Plan/u }));
    await userEvent.click(screen.getByRole("button", { name: "Disable My Token Plan" }));

    await waitFor(() => {
      expect(screen.getByLabelText("Agent planning model")).toHaveProperty("value", "");
      expect(screen.getByLabelText("Text model")).toHaveProperty("value", "");
    });
    expect(screen.queryByRole("group", { name: "Provider-managed Harness tools" }))
      .toBeNull();
    fixture.setGlobalModelSettings.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
    expect(fixture.setGlobalModelSettings).toHaveBeenCalledWith({
      agent_defaults: {},
      defaults: {},
    });
  });

  it("keeps provider saves independent from global model defaults", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    expect(screen.queryByRole("button", { name: /Set default/u })).toBeNull();
    expect(screen.queryByLabelText("Agent planning model", {
      selector: ".provider-row select",
    })).toBeNull();
    expect(screen.queryByRole("group", { name: "Provider-managed Harness tools" }))
      .toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenCalled();
    expect(fixture.setGlobalModelSettings).not.toHaveBeenCalled();
    expect(fixture.setAgentDefault).not.toHaveBeenCalled();
    expect(fixture.setDefault).not.toHaveBeenCalled();
  });

  it("keeps legacy Agent default mutations available only through the IPC facade", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    await fixture.api.providers.setAgentDefault({
      managed_tools: {
        max_calls: 2,
        tools: ["web_extractor", "web_search"],
      },
      model_id: "qwen3.8-max",
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
    });
    expect(fixture.setAgentDefault).toHaveBeenCalledWith({
      managed_tools: {
        max_calls: 2,
        tools: ["web_extractor", "web_search"],
      },
      model_id: "qwen3.8-max",
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
    });
  });

  it("uses Test to authenticate without changing the disabled profile's model list", async () => {
    const fixture = harness([{ ...TOKEN_PLAN_PROFILE, enabled: false, models: [] }], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    await userEvent.click(screen.getByRole("button", { name: "Test My Token Plan" }));

    expect(fixture.refreshModels).not.toHaveBeenCalled();
    expect(fixture.test).toHaveBeenCalledExactlyOnceWith(TOKEN_PLAN_PROFILE.profile_id);
    expect(await screen.findByText("Connection successful")).toBeDefined();
    expect(within(screen.getByRole("group", { name: "Models" })).getByText("No models configured.")).toBeDefined();
  });
});

const OLLAMA_TEMPLATE = providerTemplateById("ollama") as RendererProviderTemplate;
const ollamaDefaults = rendererTemplateDefaults(OLLAMA_TEMPLATE);
const OLLAMA_PROFILE = profile({
  ...ollamaDefaults,
  display_name: OLLAMA_TEMPLATE.display_name,
  enabled: true,
  models: [{ ...ollamaDefaults.models[0]!, model_id: "current-model" }],
  profile_id: PROFILE_ID,
  provider_id: OLLAMA_TEMPLATE.provider_id,
  template_id: OLLAMA_TEMPLATE.template_id,
});

describe("ProviderSettings model refresh", () => {
  it.each([
    ["openai", ["gpt-4.1-mini"]],
    ["deepseek", ["deepseek-chat", "deepseek-reasoner"]],
  ] as const)("offers refresh alongside manually configured %s models", async (templateId, modelIds) => {
    const template = providerTemplateById(templateId) as RendererProviderTemplate;
    const defaults = rendererTemplateDefaults(template);
    const configuredProfile = profile({
      ...defaults,
      connection_mode: "remote-safe",
      credential_configured: true,
      display_name: template.display_name,
      enabled: true,
      models: modelIds.map(model_id => ({ ...defaults.models[0]!, model_id })),
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
    });
    const fixture = harness([configuredProfile], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: template.display_name }));

    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", false);
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    for (const modelId of modelIds) {
      expect(screen.getAllByRole("listitem").some(item => item.textContent === modelId)).toBe(true);
    }
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update.mock.calls[0]?.[0]).not.toHaveProperty("model_ids");
  });

  it("saves added, renamed, and removed IDs as one edited model list", async () => {
    const secondary = { ...OLLAMA_PROFILE.models[0]!, model_id: "second-model" };
    const fixture = harness([{ ...OLLAMA_PROFILE, models: [...OLLAMA_PROFILE.models, secondary] }], [OLLAMA_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));

    await renameModel("current-model", "renamed-model");
    await userEvent.click(screen.getByRole("button", { name: "Remove model second-model" }));
    await userEvent.click(screen.getByRole("button", { name: "Add model" }));
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "manual-model" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(await screen.findByText("Provider saved")).toBeDefined();
    expect(fixture.update.mock.calls[0]?.[0].model_ids).toEqual(["renamed-model", "manual-model"]);
    expect(within(screen.getByRole("group", { name: "Models" })).getByText("manual-model")).toBeDefined();
  });

  it("can remove the last manually configured model", async () => {
    const fixture = harness([OLLAMA_PROFILE], [OLLAMA_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove model current-model" }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(await screen.findByText("Provider saved")).toBeDefined();
    expect(fixture.update.mock.calls[0]?.[0].model_ids).toEqual([]);
  });

  it("keeps model edits after a failed refresh and replaces them after a successful refresh", async () => {
    const fixture = harness([OLLAMA_PROFILE], [OLLAMA_TEMPLATE]);
    fixture.refreshModels.mockRejectedValueOnce(new Error("provider unavailable"));
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));
    await userEvent.click(screen.getByRole("button", { name: "Add model" }));
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "manual-model" } });
    const models = within(screen.getByRole("group", { name: "Models" }));
    const refresh = screen.getByRole("button", { name: "Refresh models" });

    await userEvent.click(refresh);
    expect(await screen.findByText("Model refresh failed.")).toBeDefined();
    expect(models.getByText("manual-model")).toBeDefined();
    await userEvent.click(refresh);
    expect(await screen.findByText("Models refreshed")).toBeDefined();
    expect(models.queryByText("manual-model")).toBeNull();
    expect(models.getByText("alpha-model")).toBeDefined();

    await userEvent.click(models.getByRole("button", { name: "Remove model alpha-model" }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update.mock.calls[0]?.[0].model_ids).toEqual(["current-model"]);
  });

  it("refreshes the Ollama catalog by profile ID and preserves the refreshed models on save", async () => {
    const fixture = harness([OLLAMA_PROFILE], [OLLAMA_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));

    expect(fixture.refreshModels).toHaveBeenCalledWith(OLLAMA_PROFILE.profile_id);
    expect(await screen.findByText("Models refreshed")).toBeDefined();
    expect(screen.getAllByText("alpha-model").length).toBeGreaterThan(0);
    expect(screen.getAllByText("current-model").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Model ID")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    const command = fixture.update.mock.calls.at(-1)?.[0];
    expect(command).toMatchObject({
      alias: "Ollama",
      profile_id: OLLAMA_PROFILE.profile_id,
    });
    expect(command).not.toHaveProperty("model_ids");
    expect(screen.getAllByText("alpha-model").length).toBeGreaterThan(0);
  });

  it("keeps refresh available for a provider-discovered catalog", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));

    expect(await screen.findByText("Models refreshed")).toBeDefined();
    expect(fixture.refreshModels).toHaveBeenCalledExactlyOnceWith(TOKEN_PLAN_PROFILE.profile_id);
  });

  it("shows Token Plan models pending until a successful refresh validates them", async () => {
    const reviewed = TOKEN_PLAN_PROFILE.models.find(model => model.capabilities.includes("text"))!;
    const pending = {
      ...reviewed,
      catalog_status: "pending" as const,
      capabilities: [],
      input_modalities: [],
      output_modalities: [],
      verified: false,
    };
    const fixture = harness([{ ...TOKEN_PLAN_PROFILE, enabled: false, models: [pending] }], [TOKEN_PLAN_TEMPLATE]);
    fixture.refreshModels.mockResolvedValueOnce({
      models: [reviewed],
      profile_id: TOKEN_PLAN_PROFILE.profile_id,
      stale: false,
    });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    const models = within(screen.getByRole("group", { name: "Models" }));
    expect(models.getByText(reviewed.model_id)).toBeDefined();
    expect(models.getByText("Pending validation")).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    expect(await screen.findByText("Models refreshed")).toBeDefined();
    expect(models.getByText(reviewed.model_id)).toBeDefined();
    expect(models.queryByText("Pending validation")).toBeNull();
    expect(models.getByRole("button", { name: `Model settings ${reviewed.model_id}` })).toBeDefined();
  });

  it("keeps a manually typed Token Plan model pending until refresh", async () => {
    const reviewed = TOKEN_PLAN_PROFILE.models.find(model => model.capabilities.includes("text"))!;
    const pending = {
      ...reviewed,
      model_id: "future-token-plan-model",
      catalog_status: "pending" as const,
      capabilities: [] as typeof reviewed.capabilities,
      input_modalities: [],
      output_modalities: [],
      verified: false,
    };
    const selected = { ...TOKEN_PLAN_PROFILE, models: [reviewed, pending] };
    const fixture = harness([selected], [TOKEN_PLAN_TEMPLATE]);
    const typed = { ...pending, capabilities: ["video" as const], output_modalities: ["video" as const] };
    fixture.update.mockResolvedValueOnce({ ...selected, models: [reviewed, typed] });
    fixture.refreshModels.mockResolvedValueOnce({
      models: [reviewed, { ...typed, catalog_status: "available", verified: true }],
      profile_id: selected.profile_id,
      stale: false,
    });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    const models = within(screen.getByRole("group", { name: "Models" }));
    expect(models.queryByRole("combobox", { name: `Model type for ${reviewed.model_id}` })).toBeNull();
    const type = models.getByRole("combobox", { name: "Model type for future-token-plan-model" });
    await userEvent.selectOptions(type, "video");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenLastCalledWith(expect.objectContaining({
      model_types: [{ model_id: "future-token-plan-model", type: "video" }],
    }));
    expect(type).toHaveProperty("value", "video");
    expect(models.getByText("Pending validation")).toBeDefined();
    expect(screen.queryByRole("option", { name: /future-token-plan-model/u })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    await screen.findByText("Models refreshed");
    expect(models.queryByText("Pending validation")).toBeNull();
    expect(type).toHaveProperty("value", "video");
  });

  it("keeps a renamed Token Plan Text model pending with its settings", async () => {
    const original = TOKEN_PLAN_PROFILE.models.find(model => model.capabilities.includes("text"))!;
    const fixture = harness([{ ...TOKEN_PLAN_PROFILE, models: [original] }], [TOKEN_PLAN_TEMPLATE]);
    const renamed = { ...original, model_id: "renamed-token-model", catalog_status: "pending" as const, verified: false, context_window_tokens: 65536 };
    fixture.update.mockResolvedValueOnce({ ...TOKEN_PLAN_PROFILE, models: [renamed] });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    const dialog = await openModelSettings(original.model_id);
    fireEvent.change(within(dialog).getByLabelText("Model ID"), { target: { value: renamed.model_id } });
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model_ids: [renamed.model_id],
      model_types: [{ model_id: renamed.model_id, type: "text" }],
      model_settings: [expect.objectContaining({ model_id: renamed.model_id, context_window_tokens: 65536 })],
    }));
    expect(screen.getByText("Pending validation")).toBeDefined();
    expect(screen.queryByRole("option", { name: /renamed-token-model/u })).toBeNull();
  });

  it("restores download sources and planning verification from the saved catalog", async () => {
    const planningModel = TOKEN_PLAN_PROFILE.models.find(model => model.capabilities.includes("text"))!;
    const projected = {
      ...TOKEN_PLAN_PROFILE,
      models: TOKEN_PLAN_PROFILE.models.map(model => model.model_id === planningModel.model_id
        ? { ...model, planning_capability: "supported" as const, planning_verification_key: "a".repeat(64) }
        : model),
    };
    const fixture = harness([projected], [TOKEN_PLAN_TEMPLATE], {
      agent_defaults: { planning: {
        model_id: planningModel.model_id,
        profile_id: projected.profile_id,
        provider_id: projected.provider_id,
      } },
      defaults: {},
    });
    const verify = vi.spyOn(fixture.api.providers, "probeModelCapabilities");
    const readSettings = fixture.api.providers.settings;
    let catalogRefreshed = false;
    fixture.api.providers.settings = async () => {
      const settings = await readSettings();
      return catalogRefreshed ? {
        ...settings,
        profiles: settings.profiles.map((entry) => ({
          ...entry,
          result_sources: { origins: ["https://dashscope.aliyuncs.com"], provider_managed: true },
        })),
      } : settings;
    };
    fixture.refreshModels.mockImplementationOnce(async (profile_id) => {
      catalogRefreshed = true;
      return { models: TOKEN_PLAN_PROFILE.models, profile_id, stale: false };
    });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    expect(screen.queryByRole("group", { name: "Result origins" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    const sources = await screen.findByRole("group", { name: "Result origins" });
    expect(within(sources).getByText("https://dashscope.aliyuncs.com")).toBeDefined();
    expect(verify).not.toHaveBeenCalled();
  });

  it("does not expose model refresh for templates without closed refresh metadata", async () => {
    const fixture = harness([PROFILES[0]!], [PROVIDER_TEMPLATES[0]!]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    expect(screen.queryByRole("button", { name: "Refresh models" })).toBeNull();
  });

  it("can refresh a disabled profile with no required credential", async () => {
    const fixture = harness([{ ...OLLAMA_PROFILE, enabled: false }], [OLLAMA_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));

    await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    expect(await screen.findByText("Models refreshed")).toBeDefined();
    expect(fixture.refreshModels).toHaveBeenCalledExactlyOnceWith(OLLAMA_PROFILE.profile_id);
  });
});

describe("ProviderSettings voice catalog", () => {
  it("lists and refreshes one enabled direct TTS profile without exposing raw provider data", async () => {
    const speechProfile = profile({
      adapter: { id: "direct-tts", version: "1.0.0" },
      connection_mode: "remote-safe",
      credential_configured: true,
      credential_kind: "api-key",
      display_name: "ElevenLabs",
      enabled: true,
      models: [{
        adapter: { id: "direct-tts", version: "1.0.0" },
        capabilities: ["speech"],
        input_modalities: ["text"],
        model_id: "eleven_multilingual_v2",
        output_modalities: ["audio"],
        parameter_schema: {},
        provider_id: "elevenlabs",
        verified: true,
        version: "1.0.0",
      }],
      profile_id: `${PROFILE_ID.slice(0, -1)}9`,
      provider_id: "elevenlabs",
      template_id: "elevenlabs",
    });
    const voiceResult = (revision: number, voiceId: string) => ({
      catalog: {
        model_id: speechProfile.models[0]!.model_id,
        profile_id: speechProfile.profile_id,
        provider_id: speechProfile.provider_id,
        revision,
        schema_version: 1 as const,
        stale: false,
        voices: [{
          display_name: voiceId === "voice-a" ? "Narrator Alpha" : "Narrator Beta",
          locales: ["en-US"],
          model_id: speechProfile.models[0]!.model_id,
          profile_id: speechProfile.profile_id,
          provider_id: speechProfile.provider_id,
          verified: true,
          voice_id: voiceId,
        }],
      },
      custom_voice_id_allowed: false,
    });
    const fixture = harness([speechProfile], [providerTemplate(speechProfile)]);
    fixture.voices.mockResolvedValueOnce(voiceResult(1, "voice-a"));
    fixture.refreshVoices.mockResolvedValueOnce(voiceResult(2, "voice-b"));
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "ElevenLabs" }));
    expect(await screen.findByText("Narrator Alpha")).toBeDefined();
    expect(fixture.voices).toHaveBeenCalledWith(
      speechProfile.profile_id,
      speechProfile.models[0]!.model_id,
    );

    await userEvent.click(screen.getByRole("button", { name: "Refresh voices" }));
    expect(await screen.findByText("Narrator Beta")).toBeDefined();
    expect(fixture.refreshVoices).toHaveBeenCalledWith(
      speechProfile.profile_id,
      speechProfile.models[0]!.model_id,
    );
    expect(document.body.textContent).not.toMatch(/credential_|private|secret|snapshot|path/iu);
  });

  it("rejects a voice catalog returned for another exact profile", async () => {
    const speechProfile = profile({
      adapter: { id: "direct-tts", version: "1.0.0" },
      connection_mode: "remote-safe",
      credential_configured: true,
      credential_kind: "api-key",
      display_name: "ElevenLabs",
      enabled: true,
      models: [{
        adapter: { id: "direct-tts", version: "1.0.0" },
        capabilities: ["speech"],
        input_modalities: ["text"],
        model_id: "eleven_multilingual_v2",
        output_modalities: ["audio"],
        parameter_schema: {},
        provider_id: "elevenlabs",
        verified: true,
        version: "1.0.0",
      }],
      profile_id: `${PROFILE_ID.slice(0, -1)}9`,
      provider_id: "elevenlabs",
      template_id: "elevenlabs",
    });
    const fixture = harness([speechProfile], [providerTemplate(speechProfile)]);
    fixture.voices.mockResolvedValueOnce({
      catalog: {
        model_id: speechProfile.models[0]!.model_id,
        profile_id: PROFILE_ID,
        provider_id: speechProfile.provider_id,
        revision: 1,
        schema_version: 1,
        stale: false,
        voices: [{
          display_name: "Foreign voice",
          locales: [],
          model_id: speechProfile.models[0]!.model_id,
          profile_id: PROFILE_ID,
          provider_id: speechProfile.provider_id,
          verified: true,
          voice_id: "foreign-voice",
        }],
      },
      custom_voice_id_allowed: false,
    });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "ElevenLabs" }));
    expect(await screen.findByText("Voice catalog unavailable.")).toBeDefined();
    expect(screen.queryByText("Foreign voice")).toBeNull();
  });
});

describe("ProviderSettings direct media profiles", () => {
  it("lists eight starters and shows their models in one inline editor", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    for (const candidate of PROFILES) {
      expect(await screen.findByRole("button", { name: candidate.display_name }))
        .toBeDefined();
    }
    await userEvent.click(screen.getByRole("button", { name: "OpenAI Image" }));
    expect(screen.getAllByText("gpt-image-2").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    expect(screen.getByRole("button", { name: "Model settings gpt-image-2" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Test OpenAI Image" })).toBeDefined();

    await userEvent.click(screen.getByRole("button", {
      name: "DashScope Direct Media",
    }));
    expect(screen.getAllByText("wan2.7-t2v-2026-06-12").length)
      .toBeGreaterThan(0);
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("creates an OpenAI Image profile with editable preset models", async () => {
    const fixture = harness([], [OPENAI_IMAGE_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    const form = within(screen.getByRole("form", { name: "Add provider" }));
    expect(form.queryByLabelText("Model ID")).toBeNull();
    await userEvent.click(form.getByRole("button", { name: "Create provider" }));
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      alias: "OpenAI Image",
      template_id: "openai-image",
    }));
    expect(fixture.create.mock.calls[0]?.[0]).not.toHaveProperty("model_ids");

    const models = within(await screen.findByRole("group", { name: "Models" }));
    expect(models.getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "gpt-image-2.6-sunburst",
      "gpt-image-2.6-flare",
    ]);
    expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty("disabled", true);

    const dialog = await openModelSettings("gpt-image-2.6-sunburst");
    expect(within(dialog).queryByLabelText("Context window (tokens)")).toBeNull();
    expect(within(dialog).queryByLabelText("Thinking interface")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Model ID"), { target: { value: "gpt-image-2.5-sunburst" } });
    await applyModelSettings(dialog);
    await userEvent.click(models.getByRole("button", { name: "Remove model gpt-image-2.6-flare" }));
    await userEvent.click(models.getByRole("button", { name: "Add model" }));
    fireEvent.change(models.getByLabelText("Model ID"), { target: { value: "chatgpt-image-latest" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(fixture.update.mock.calls[0]?.[0].model_ids).toEqual([
      "gpt-image-2.5-sunburst",
      "chatgpt-image-latest",
    ]);
    expect(models.getByText("gpt-image-2.5-sunburst")).toBeDefined();
    expect(models.getByText("chatgpt-image-latest")).toBeDefined();
    expect(models.queryByText("gpt-image-2.6-flare")).toBeNull();
  });

  it("edits a fixed DashScope catalog using known model IDs filtered by type", async () => {
    const template = providerTemplateById("dashscope-media") as RendererProviderTemplate;
    const defaults = rendererTemplateDefaults(template);
    const selected = profile({
      ...defaults,
      display_name: template.display_name,
      models: defaults.models.filter(model => ["qwen3.8-max", "wan2.6-t2i"].includes(model.model_id)),
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
    });
    const fixture = harness([selected], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "DashScope Direct Media" }));
    const models = within(screen.getByRole("group", { name: "Models" }));

    const dialog = await openModelSettings("wan2.6-t2i");
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Filter models by type" }), "video");
    const video = within(dialog).getByRole("combobox", { name: "Model ID" });
    expect(within(video).queryByRole("option", { name: "wan2.7-image" })).toBeNull();
    await userEvent.selectOptions(video, "wan2.7-r2v");
    await applyModelSettings(dialog);
    expect(within(models.getByText("wan2.7-r2v").closest("li")!).getByText("Video")).toBeDefined();

    await userEvent.click(models.getByRole("button", { name: "Add model" }));
    const newModel = models.getByRole("combobox", { name: "Model ID" });
    expect(within(newModel).queryByRole("option", { name: "wan2.7-r2v" })).toBeNull();
    await userEvent.selectOptions(models.getByRole("combobox", { name: "Filter models by type" }), "image");
    await userEvent.selectOptions(newModel, "wan2.7-image");
    await userEvent.click(models.getByRole("button", { name: "Remove model qwen3.8-max" }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model_ids: ["wan2.7-r2v", "wan2.7-image"],
    }));
    expect(fixture.update.mock.lastCall?.[0]).not.toHaveProperty("model_types");
    expect(within(models.getByText("wan2.7-image").closest("li")!).getByText("Image")).toBeDefined();
  });

  it("refreshes OpenAI Image models with a saved API key while the profile is disabled", async () => {
    const selected = profile({
      ...rendererTemplateDefaults(OPENAI_IMAGE_TEMPLATE),
      display_name: "OpenAI Image",
      profile_id: PROFILE_ID,
      provider_id: "openai-image",
    });
    const fixture = harness([selected], [OPENAI_IMAGE_TEMPLATE]);
    const discovered = { ...selected.models[0]!, model_id: "gpt-image-2.5-flare" };
    fixture.refreshModels
      .mockRejectedValueOnce(new Error("provider unavailable"))
      .mockResolvedValueOnce({ models: [discovered], profile_id: PROFILE_ID, stale: false });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI Image" }));

    const models = within(screen.getByRole("group", { name: "Models" }));
    const refresh = screen.getByRole("button", { name: "Refresh models" });
    expect(refresh).toHaveProperty("disabled", true);
    await userEvent.type(screen.getByLabelText("API key"), "image-api-key");
    expect(refresh).toHaveProperty("disabled", true);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.setCredential).toHaveBeenCalledExactlyOnceWith(PROFILE_ID, {
      kind: "bearer",
      secret: "image-api-key",
    });
    expect(screen.getByRole("button", { name: "Enable OpenAI Image" })).toBeDefined();
    expect(refresh).toHaveProperty("disabled", false);

    await userEvent.click(refresh);
    await screen.findByText("Model refresh failed.");
    expect(models.getByText("gpt-image-2.6-sunburst")).toBeDefined();
    expect(models.getByText("gpt-image-2.6-flare")).toBeDefined();

    await userEvent.click(refresh);
    await screen.findByText("Models refreshed");
    expect(fixture.refreshModels.mock.calls).toEqual([[PROFILE_ID], [PROFILE_ID]]);
    expect(models.getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "gpt-image-2.5-flare",
    ]);

    await renameModel("gpt-image-2.5-flare", "chatgpt-image-latest");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(models.getByText("chatgpt-image-latest")).toBeDefined();
  });

  it("fails closed to Validate and uses the returned mode for success copy", async () => {
    const missingMode = profile({
      connection_mode: undefined,
      credential_configured: true,
      display_name: "Unknown Mode",
      enabled: true,
      profile_id: `${PROFILE_ID.slice(0, -1)}7`,
      provider_id: "unknown",
    });
    const fixture = harness([PROFILES[0]!, PROFILES[4]!, missingMode]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    expect(screen.getByRole("button", {
      name: "Validate OpenAI-compatible Text",
    })).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "OpenAI Image" }));
    expect(screen.getByRole("button", { name: "Test OpenAI Image" })).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "Unknown Mode" }));
    await userEvent.click(screen.getByRole("button", { name: "Validate Unknown Mode" }));
    expect(await screen.findByText("Configuration valid")).toBeDefined();
  });

  it("hands off typed Kling credentials and displays the approved download sources as a list", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Kling Video" }));

    await userEvent.type(screen.getByLabelText("Access Key"), "access-key");
    await userEvent.type(screen.getByLabelText("Secret Key"), "secret-key");
    const sources = screen.getByRole("group", { name: "Result origins" });
    expect(within(sources).getByText("https://cdn.klingai.com")).toBeDefined();
    expect(within(sources).queryByRole("textbox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(fixture.setCredential).toHaveBeenCalledWith(
      PROFILES[6]!.profile_id,
      {
        access_key: "access-key",
        kind: "kling-access-secret",
        secret_key: "secret-key",
      },
    );
    const draft = fixture.update.mock.calls[0]![0];
    expect(draft).not.toHaveProperty("result_origins");
    expect(draft).not.toHaveProperty("adapter");
    expect(draft).not.toHaveProperty("connection_mode");
    await waitFor(() => {
      expect(screen.getByLabelText("Access Key")).toHaveProperty("value", "");
      expect(screen.getByLabelText("Secret Key")).toHaveProperty("value", "");
      expect(screen.getByLabelText("Access Key")).toHaveProperty(
        "placeholder",
        CREDENTIAL_MASK,
      );
      expect(screen.getByLabelText("Secret Key")).toHaveProperty(
        "placeholder",
        CREDENTIAL_MASK,
      );
    });
  });

  it("rejects a partial Kling credential instead of reporting a successful save", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Kling Video" }));

    await userEvent.type(screen.getByLabelText("Access Key"), "access-key-only");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    const error = await screen.findByText("Enter both Kling access and secret keys.");
    expect(error).toBeDefined();
    expect(screen.getByLabelText("Access Key").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Secret Key").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Access Key").getAttribute("aria-describedby"))
      .toBe(error.id);
    expect(error.id).not.toBe("");
    expect(fixture.setCredential).not.toHaveBeenCalled();
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it("clears only the Kling credential field that was not edited during save", async () => {
    const pendingCredential = deferred<{ credential_configured: true }>();
    const fixture = harness();
    fixture.setCredential.mockReturnValueOnce(pendingCredential.promise);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Kling Video" }));

    const accessKey = screen.getByLabelText("Access Key");
    const secretKey = screen.getByLabelText("Secret Key");
    await userEvent.type(accessKey, "access-key");
    await userEvent.type(secretKey, "secret-key");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await waitFor(() => expect(fixture.setCredential).toHaveBeenCalledTimes(1));

    await userEvent.clear(accessKey);
    await userEvent.type(accessKey, "new-access-key");
    pendingCredential.resolve({ credential_configured: true });

    await screen.findByText("Provider saved");
    expect(accessKey).toHaveProperty("value", "new-access-key");
    expect(secretKey).toHaveProperty("value", "");
    expect(secretKey).toHaveProperty("placeholder", CREDENTIAL_MASK);
  });

  it("rotates an API-key credential through the typed secret-only command", async () => {
    const apiKeyProfile: RendererProviderProfile = {
      ...PROFILES[0]!,
      credential_kind: "api-key",
    };
    const fixture = harness([apiKeyProfile], [providerTemplate(apiKeyProfile)]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));

    await userEvent.type(screen.getByLabelText("API key"), "rotated-api-key");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(fixture.setCredential).toHaveBeenCalledWith(
      apiKeyProfile.profile_id,
      { kind: "api-key", secret: "rotated-api-key" },
    );
    await waitFor(() => {
      expect(screen.getByLabelText("API key")).toHaveProperty("value", "");
      expect(screen.getByLabelText("API key")).toHaveProperty(
        "placeholder",
        CREDENTIAL_MASK,
      );
    });
  });

  it("allows an optional-Bearer profile to validate and enable without a secret", async () => {
    const optionalProfile = profile({
      adapter: { id: "llm-text", version: "1.0.0" },
      credential_required: false,
      display_name: "LiteLLM Proxy",
      endpoint: {
        kind: "local-http",
        origin: "http://127.0.0.1:4000",
        proxy: null,
      },
      profile_id: `${PROFILE_ID.slice(0, -1)}8`,
      provider_id: "litellm-proxy",
      template_id: "litellm-proxy",
    });
    const fixture = harness([optionalProfile], [providerTemplate(optionalProfile, [{
      endpoint_policy: "https-or-loopback",
      kind: "origin",
      name: "origin",
    }])]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "LiteLLM Proxy" }));
    const validate = screen.getByRole("button", { name: "Validate LiteLLM Proxy" });
    const enable = screen.getByRole("button", { name: "Enable LiteLLM Proxy" });
    expect(screen.getByLabelText("API key")).toHaveProperty("type", "password");
    expect(screen.getByLabelText("API key")).toHaveProperty("placeholder", "");
    expect(validate).toHaveProperty("disabled", false);
    expect(enable).toHaveProperty("disabled", false);

    await userEvent.click(validate);
    expect(fixture.test).toHaveBeenCalledWith(optionalProfile.profile_id);
    await userEvent.click(enable);
    expect(fixture.update).toHaveBeenCalledWith({
      enabled: true,
      profile_id: optionalProfile.profile_id,
    });
    expect(fixture.setCredential).not.toHaveBeenCalled();
  });

  it("masks a configured optional Bearer credential on a loopback provider", async () => {
    const configuredProxy = profile({
      adapter: { id: "llm-text", version: "1.0.0" },
      credential_configured: true,
      credential_required: false,
      display_name: "Configured LiteLLM Proxy",
      endpoint: {
        kind: "local-http",
        origin: "http://127.0.0.1:4000",
        proxy: null,
      },
      profile_id: `${PROFILE_ID.slice(0, -1)}9`,
      provider_id: "litellm-proxy",
      template_id: "litellm-proxy",
    });
    const fixture = harness([configuredProxy], [providerTemplate(configuredProxy)]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", {
      name: "Configured LiteLLM Proxy",
    }));
    expect(screen.getByLabelText("API key")).toHaveProperty("value", "");
    expect(screen.getByLabelText("API key")).toHaveProperty(
      "placeholder",
      CREDENTIAL_MASK,
    );
  });

  it("renders Edge as one closed credential-free editor with an explicit enabled control", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    for (const candidate of PROFILES) {
      await userEvent.click(await screen.findByRole("button", {
        name: candidate.display_name,
      }));
      expect(screen.getByRole("button", {
        name: `${candidate.enabled ? "Disable" : "Enable"} ${candidate.alias}`,
      })).toBeDefined();
    }

    expect(screen.getByLabelText("Service")).toHaveProperty(
      "value",
      "Microsoft Edge Speech",
    );
    expect(screen.getByLabelText("Service")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Timeout (ms)")).toBeDefined();
    expect(screen.getByLabelText("Concurrency")).toBeDefined();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(screen.queryByLabelText("ComfyUI URL")).toBeNull();
    expect(screen.queryByLabelText("Proxy URL (optional)")).toBeNull();
    expect(screen.queryByLabelText("Result origins")).toBeNull();
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.queryByLabelText("Access Key")).toBeNull();
    expect(screen.queryByLabelText("Secret Key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh workflows" })).toBeNull();
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.querySelector("[data-provider-editor] details")).toBeNull();
  });

  it("enables, saves, and tests Edge without editing template-owned limits", async () => {
    const fixture = harness([EDGE_PROFILE]);
    const testResult = deferred<Awaited<ReturnType<OnePixApi["providers"]["test"]>>>();
    const canonical: RendererProviderProfile = {
      ...EDGE_PROFILE,
      enabled: true,
    };
    fixture.update.mockResolvedValueOnce(canonical);
    fixture.test.mockReturnValueOnce(testResult.promise);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Edge Speech" }));
    await userEvent.click(screen.getByRole("button", { name: "Enable Edge Speech" }));
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("readOnly", true);
    await screen.findByText("Enabled");
    expect(fixture.setCredential).not.toHaveBeenCalled();
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      profile_id: PROFILES[7]!.profile_id,
    }));
    expect(fixture.update.mock.calls[0]![0]).not.toHaveProperty("endpoint");
    expect(fixture.update.mock.calls[0]![0]).not.toHaveProperty("limits");
    expect(fixture.update.mock.calls[0]![0]).not.toHaveProperty("result_origins");
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty(
      "value",
      "60000",
    );
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("value", "2");

    const testButton = screen.getByRole("button", { name: "Test Edge Speech" });
    await userEvent.click(testButton);
    expect(testButton).toHaveProperty("disabled", true);
    expect(screen.getByText("Testing connection")).toBeDefined();
    testResult.resolve({
      mode: "remote-safe",
      model_id: "edge-tts",
      provider_id: "edge-speech",
    });
    await screen.findByText("Connection successful");
  });

  it("keeps Edge test pending while another row saves and reports a safe save failure", async () => {
    const enabledEdge = { ...EDGE_PROFILE, enabled: true };
    const configuredText = { ...PROFILES[0]!, credential_configured: true, enabled: true };
    const fixture = harness([enabledEdge, configuredText]);
    const testResult = deferred<Awaited<ReturnType<OnePixApi["providers"]["test"]>>>();
    fixture.test.mockReturnValueOnce(testResult.promise);
    fixture.update.mockRejectedValueOnce(
      new Error("/private/provider.json Authorization: Bearer secret"),
    );
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Edge Speech" }));
    await userEvent.click(screen.getByRole("button", { name: "Test Edge Speech" }));
    await userEvent.click(screen.getByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider could not be saved.");
    expect(fixture.test).toHaveBeenCalledTimes(1);
    expect(fixture.update).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toMatch(/private|Authorization|secret/u);

    await userEvent.click(screen.getByRole("button", { name: "Edge Speech" }));
    expect(screen.getByText("Testing connection")).toBeDefined();
    testResult.resolve({
      mode: "remote-safe",
      model_id: "edge-tts",
      provider_id: "edge-speech",
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Test Edge Speech" }))
        .toHaveProperty("disabled", false);
    });
  });
});

describe("ProviderSettings aliased profiles", () => {
  it("selects any provider template directly without a capability step", async () => {
    const fixture = harness([], [
      PROVIDER_TEMPLATES[0]!,
      PROVIDER_TEMPLATES[3]!,
      PROVIDER_TEMPLATES[7]!,
    ]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    const form = screen.getByRole("form", { name: "Add provider" });
    const providerType = within(form).getByLabelText("Provider type");
    expect(within(form).queryByLabelText("Model ID")).toBeNull();
    expect(within(providerType).getAllByRole("option").map((option) =>
      (option as HTMLOptionElement).value
    )).toEqual(["openai-compatible", "dashscope", "edge-speech"]);

    await userEvent.selectOptions(providerType, "dashscope");
    expect(within(form).queryByText("Advanced model capabilities")).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: "Create provider" }));

    expect(fixture.create).toHaveBeenCalledWith({
      alias: "DashScope Direct Media",
      template_id: "dashscope",
    });
  });

  it("discloses an Agent-only template before provider creation", async () => {
    const agentOnlyTemplate: RendererProviderTemplate = {
      ...PROVIDER_TEMPLATES[0]!,
      invocation_scopes: ["agent-interactive"],
    };
    const fixture = harness([], [agentOnlyTemplate]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));

    expect(screen.getByText(
      "For interactive Agent use only. It is unavailable for direct tasks or batch calls.",
    )).toBeDefined();
  });

  it("creates and reopens an exact-loopback local HTTP profile", async () => {
    const fixture = harness([], [LOCAL_HTTP_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    const createButton = screen.getByRole("button", { name: "Create provider" });
    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "http://127.0.0.1:11434",
    );
    expect(createButton).toHaveProperty("disabled", false);
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    await userEvent.click(createButton);

    expect(fixture.create).toHaveBeenCalledWith({
      alias: "Local Text Runtime",
      endpoint: { origin: "http://127.0.0.1:11434" },
      template_id: "local-text",
    });
    const createdTrigger = await screen.findByRole("button", {
      name: "Local Text Runtime",
    });
    await waitFor(() => expect(createdTrigger.getAttribute("aria-expanded")).toBe("true"));
    expect(screen.getByRole("button", { name: "Add model" })).toBeDefined();
    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "http://127.0.0.1:11434",
    );
  });

  it("suggests a deterministic schema-valid alias for a long provider name", async () => {
    const longName = `Provider ${"x".repeat(100)}`;
    const longTemplate = {
      ...PROVIDER_TEMPLATES[0]!,
      display_name: longName,
    };
    const fixture = harness([], [longTemplate]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));

    expect(screen.getByLabelText("Alias")).toHaveProperty(
      "value",
      [...longName].slice(0, 64).join(""),
    );
    expect(screen.getByRole("button", { name: "Create provider" }))
      .toHaveProperty("disabled", false);
  });

  it("edits saved built-in limits and retains them when settings reopen", async () => {
    const template = providerTemplateById("openai-compatible") as RendererProviderTemplate;
    const saved = profile({
      ...rendererTemplateDefaults(template),
      display_name: template.display_name,
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
    });
    const fixture = harness([saved], [template]);
    const view = render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: template.display_name }));
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("readOnly", false);
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty("readOnly", false);
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), "4");
    await userEvent.clear(screen.getByLabelText("Timeout (ms)"));
    await userEvent.type(screen.getByLabelText("Timeout (ms)"), "1800000");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      limits: { concurrency: 4, total_timeout_ms: 1_800_000 },
      profile_id: PROFILE_ID,
    }));

    view.unmount();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: template.display_name }));
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("value", "4");
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty("value", "1800000");
  });

  it("shows both WaveSpeed models and allows settings saves before a Key is configured", async () => {
    const template = providerTemplateById("wavespeed") as RendererProviderTemplate;
    const saved = profile({
      ...rendererTemplateDefaults(template), display_name: "WaveSpeed", profile_id: PROFILE_ID,
      provider_id: "wavespeed", template_id: "wavespeed",
    });
    const fixture = harness([saved], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "WaveSpeed" }));
    const models = within(screen.getByRole("group", { name: "Models" }));
    expect(models.getByText("wavespeed-ai/longcat-avatar-1.5/multi")).toBeDefined();
    expect(models.getByText("wavespeed-ai/infinitetalk/multi")).toBeDefined();
    expect(models.getAllByText("Video")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Refresh models" })).toBeNull();
    expect(screen.getByRole("button", { name: "Enable WaveSpeed" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Save Provider" })).toHaveProperty("disabled", false);
    expect(screen.getByLabelText("Base URL")).toHaveProperty("readOnly", false);
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), "4");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      profile_id: PROFILE_ID, limits: { concurrency: 4, total_timeout_ms: 600_000 },
    }));
    expect(fixture.update.mock.calls[0]![0]).not.toHaveProperty("model_ids");
    expect(fixture.setCredential).not.toHaveBeenCalled();
  });

  it("saves unrelated fields while the refreshable built-in model placeholder is hidden", async () => {
    const template = providerTemplateById("openai") as RendererProviderTemplate;
    const saved = profile({
      ...rendererTemplateDefaults(template),
      credential_configured: true,
      display_name: template.display_name,
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
    });
    const fixture = harness([saved], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "OpenAI" }));
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    await userEvent.clear(screen.getByLabelText("Alias"));
    await userEvent.type(screen.getByLabelText("Alias"), "Primary account");
    const save = screen.getByRole("button", { name: "Save Provider" });
    expect(save).toHaveProperty("disabled", false);
    await userEvent.click(save);
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      alias: "Primary account",
      profile_id: PROFILE_ID,
    }));
    expect(fixture.update.mock.calls[0]![0]).not.toHaveProperty("model_ids");
    expect(fixture.refreshModels).not.toHaveBeenCalled();
    expect(fixture.test).not.toHaveBeenCalled();
  });

  it("reports the invalid visible field instead of a hidden model placeholder", async () => {
    const canonical = providerTemplateById("azure-openai") as RendererProviderTemplate;
    const template = {
      ...canonical,
      editable_fields: [
        ...canonical.editable_fields.filter((field) => field.kind === "model-id"),
        ...canonical.editable_fields.filter((field) => field.kind !== "model-id"),
      ],
    };
    const saved = profile({
      ...rendererTemplateDefaults(template),
      endpoint: { kind: "https", origin: "https://northwind.openai.azure.com", proxy: null },
      display_name: template.display_name,
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
    });
    const fixture = harness([saved], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Azure OpenAI" }));
    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(screen.getByLabelText("Base URL"), "https://evil.example");
    fireEvent.submit(screen.getByRole("button", { name: "Save Provider" }).closest("form")!);
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent", "Enter an exact HTTPS origin.",
    );
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it.each(["https://proxy.example:8443", "http://127.0.0.1:10808"])("saves and clears optional proxy %s while leaving the official endpoint fixed", async (proxyOrigin) => {
    const template = providerTemplateById("openai") as RendererProviderTemplate;
    const fixed = profile({
      ...rendererTemplateDefaults(template),
      display_name: template.display_name,
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
      models: [{ ...rendererTemplateDefaults(template).models[0]!, model_id: "explicit-model" }],
    });
    const fixture = harness([fixed], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI" }));
    const proxy = screen.getByLabelText("Proxy URL (optional)");
    expect(screen.getByLabelText("Base URL")).toHaveProperty("readOnly", true);
    expect(proxy).toHaveProperty("readOnly", false);
    fireEvent.change(proxy, { target: { value: `${proxyOrigin}/path` } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(proxy.getAttribute("aria-invalid")).toBe("true");
    expect(fixture.update).not.toHaveBeenCalled();

    fireEvent.change(proxy, { target: { value: proxyOrigin } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenLastCalledWith(expect.objectContaining({
      alias: fixed.alias,
      endpoint: { proxy: { origin: proxyOrigin } },
      profile_id: fixed.profile_id,
    }));
    await userEvent.click(screen.getByRole("button", { name: "OpenAI" }));
    await userEvent.click(screen.getByRole("button", { name: "OpenAI" }));
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty("value", proxyOrigin);
    fireEvent.change(screen.getByLabelText("Proxy URL (optional)"), { target: { value: "" } });
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenLastCalledWith(expect.objectContaining({ endpoint: { proxy: null } }));
  });

  it("shows only model rows until one model's settings are opened", async () => {
    const template = providerTemplateById("openai") as RendererProviderTemplate;
    const fixed = profile({
      ...rendererTemplateDefaults(template),
      display_name: template.display_name,
      profile_id: PROFILE_ID,
      provider_id: template.provider_id,
      template_id: template.template_id,
      models: [{ ...rendererTemplateDefaults(template).models[0]!, model_id: "explicit-model" }],
      result_origins: ["https://api.openai.com"],
    });
    const fixture = harness([fixed], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI" }));
    const list = document.querySelector("[data-provider-models]")!;
    expect(within(list as HTMLElement).getByText("explicit-model")).toBeDefined();
    expect(screen.queryByLabelText("Context window (tokens)")).toBeNull();
    const dialog = await openModelSettings("explicit-model");
    expect(within(dialog).getByLabelText("Context window (tokens)")).toBeDefined();
    expect(screen.queryByText("Result origins")).toBeNull();
  });

  it("explains fixed official origins while keeping saved compatible URLs editable", async () => {
    const fixedTemplate = providerTemplateById("openai") as RendererProviderTemplate;
    const fixed = profile({
      ...rendererTemplateDefaults(fixedTemplate),
      display_name: fixedTemplate.display_name,
      profile_id: `${PROFILE_ID.slice(0, -1)}9`,
      provider_id: fixedTemplate.provider_id,
      template_id: fixedTemplate.template_id,
    });
    const fixture = harness([fixed, PROFILES[0]!], [fixedTemplate, PROVIDER_TEMPLATES[0]!]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI" }));
    const fixedOrigin = screen.getByLabelText("Base URL");
    expect(fixedOrigin).toHaveProperty("readOnly", true);
    const hintId = fixedOrigin.getAttribute("aria-describedby");
    expect(hintId).not.toBeNull();
    expect(document.getElementById(hintId!)?.textContent).toBe(
      "This provider uses a fixed official Base URL.",
    );
    await userEvent.click(screen.getByRole("button", { name: "OpenAI-compatible Text" }));
    expect(screen.getByLabelText("Base URL")).toHaveProperty("readOnly", false);
    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(screen.getByLabelText("Base URL"), "https://custom.example");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: { origin: "https://custom.example" },
      profile_id: PROFILE_ID,
    }));
  });

  it.each(["0", "65", "1.5"])("rejects typed saved concurrency %s outside the built-in bounds", async (value) => {
    const template = providerTemplateById("openai-compatible") as RendererProviderTemplate;
    const fixture = harness([PROFILES[0]!], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: template.display_name }));
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), value);
    expect(screen.getByRole("button", { name: "Save Provider" })).toHaveProperty("disabled", true);
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it.each(["29999", "1800001", "30000.5"])("rejects typed saved total timeout %s outside the built-in bounds", async (value) => {
    const template = providerTemplateById("openai-compatible") as RendererProviderTemplate;
    const fixture = harness([PROFILES[0]!], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: template.display_name }));
    await userEvent.clear(screen.getByLabelText("Timeout (ms)"));
    await userEvent.type(screen.getByLabelText("Timeout (ms)"), value);
    expect(screen.getByRole("button", { name: "Save Provider" })).toHaveProperty("disabled", true);
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it("creates template-declared integer config and limit fields as numbers", async () => {
    const integerTemplate: RendererProviderTemplate = {
      ...PROVIDER_TEMPLATES[0]!,
      editable_fields: [
        { kind: "integer", maximum: 8, minimum: 1, name: "concurrency" },
        { default: 7, kind: "integer", maximum: 10, minimum: 0, name: "seed" },
      ],
    };
    const fixture = harness([], [integerTemplate]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), "4");
    await userEvent.clear(screen.getByLabelText("Seed"));
    await userEvent.type(screen.getByLabelText("Seed"), "9");
    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));

    expect(fixture.create).toHaveBeenCalledWith({
      alias: "OpenAI-compatible Text",
      config: { seed: 9 },
      limits: { concurrency: 4 },
      template_id: "openai-compatible",
    });
  });

  it("reopens declared config and limits, edits them, and saves only closed fields", async () => {
    const editableTemplate: RendererProviderTemplate = {
      ...PROVIDER_TEMPLATES[0]!,
      editable_fields: [
        { kind: "single-line", minimum: 1, name: "region" },
        { default: 7, kind: "integer", maximum: 10, minimum: 0, name: "seed" },
        { kind: "integer", maximum: 8, minimum: 1, name: "concurrency" },
      ],
    };
    const fixture = harness([], [editableTemplate]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    await userEvent.type(screen.getByLabelText("Region"), "east");
    await userEvent.clear(screen.getByLabelText("Seed"));
    await userEvent.type(screen.getByLabelText("Seed"), "8");
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), "3");
    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));

    const createdTrigger = await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    });
    if (createdTrigger.getAttribute("aria-expanded") !== "true") {
      await userEvent.click(createdTrigger);
    }
    expect(screen.getByLabelText("Region")).toHaveProperty("value", "east");
    expect(screen.getByLabelText("Seed")).toHaveProperty("value", "8");
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("value", "3");
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("readOnly", false);

    await userEvent.clear(screen.getByLabelText("Region"));
    await userEvent.type(screen.getByLabelText("Region"), "west");
    await userEvent.clear(screen.getByLabelText("Seed"));
    await userEvent.type(screen.getByLabelText("Seed"), "9");
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), "4");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(fixture.update).toHaveBeenCalledWith({
      alias: "OpenAI-compatible Text",
      config: { region: "west", seed: 9 },
      limits: { concurrency: 4 },
      profile_id: expect.stringMatching(/^provider_profile_/u),
    });
  });

  it("completes a profile save after the development StrictMode effect replay", async () => {
    const configured = { ...PROFILES[0]!, credential_configured: true };
    const fixture = harness([configured]);
    render(
      <StrictMode>
        <ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />
      </StrictMode>,
    );

    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    expect(await screen.findByText("Provider saved")).toBeDefined();
    expect(fixture.update).toHaveBeenCalledTimes(1);
  });

  it("preserves fields edited during save while synchronizing untouched committed fields", async () => {
    const pending = deferred<RendererProviderProfile>();
    const configured = { ...PROFILES[0]!, credential_configured: true };
    const committed: RendererProviderProfile = {
      ...configured,
      endpoint: {
        kind: "https",
        origin: "https://canonical.example",
        proxy: null,
      },
    };
    const fixture = harness([configured]);
    fixture.update.mockReturnValueOnce(pending.promise);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await renameModel("gpt-4.1-mini", "newer-model");

    pending.resolve(committed);
    await screen.findByText("Provider saved");

    expect(screen.getByRole("button", { name: "Model settings newer-model" })).toBeDefined();
    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "https://canonical.example",
    );
  });

  it("creates the same template twice atomically with distinct aliases and suggested names", async () => {
    const fixture = harness([], [PROVIDER_TEMPLATES[0]!]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    expect(screen.getByLabelText("Alias")).toHaveProperty(
      "value",
      "OpenAI-compatible Text",
    );
    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(screen.getByLabelText("Base URL"), "https://production.example");
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));

    expect(fixture.create).toHaveBeenNthCalledWith(1, {
      alias: "OpenAI-compatible Text",
      endpoint: { origin: "https://production.example" },
      template_id: "openai-compatible",
    });
    expect(await screen.findByRole("button", { name: /^OpenAI-compatible Text/u }))
      .toBeDefined();
    await waitFor(() => {
      expect(screen.queryByRole("form", { name: "Add provider" })).toBeNull();
    });

    await userEvent.click(screen.getByRole("button", { name: "Add provider" }));
    expect(screen.getByLabelText("Alias")).toHaveProperty(
      "value",
      "OpenAI-compatible Text 2",
    );
    await userEvent.clear(screen.getByLabelText("Alias"));
    await userEvent.type(screen.getByLabelText("Alias"), "Staging");
    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));

    expect(fixture.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
      alias: "Staging",
      template_id: "openai-compatible",
    }));
    expect(fixture.create.mock.results[0]?.value).not.toBe(
      fixture.create.mock.results[1]?.value,
    );
    expect(await screen.findByRole("button", { name: /^Staging/u })).toBeDefined();
  });

  it("rejects a normalized alias collision in one provider but allows it across providers", async () => {
    const production = { ...PROFILES[0]!, alias: "Production" };
    const fixture = harness(
      [production],
      [PROVIDER_TEMPLATES[0]!, PROVIDER_TEMPLATES[4]!],
    );
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    await userEvent.clear(screen.getByLabelText("Alias"));
    await userEvent.type(screen.getByLabelText("Alias"), " ＰＲＯＤＵＣＴＩＯＮ ");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This alias is already used for this provider type.",
    );
    expect(screen.getByRole("button", { name: "Create provider" }))
      .toHaveProperty("disabled", true);

    await userEvent.selectOptions(screen.getByLabelText("Provider type"), "openai-image");
    await userEvent.clear(screen.getByLabelText("Alias"));
    await userEvent.type(screen.getByLabelText("Alias"), "Production");
    await userEvent.click(screen.getByRole("button", { name: "Create provider" }));
    expect(fixture.create).toHaveBeenCalledWith(expect.objectContaining({
      alias: "Production",
      template_id: "openai-image",
    }));
  });

  it("shows alias first and changes enablement explicitly", async () => {
    const production = {
      ...PROFILES[0]!,
      alias: "Production",
      credential_configured: true,
    };
    const fixture = harness([production]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    const trigger = await screen.findByRole("button", { name: /^Production/u });
    expect(trigger.textContent).toMatch(/^Production/u);
    expect(trigger.textContent).toContain("OpenAI-compatible Text");
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("button", { name: "Enable Production" }));
    expect(fixture.update).toHaveBeenCalledWith({
      enabled: true,
      profile_id: production.profile_id,
    });
    expect(screen.queryByRole("button", { name: /Set Production.*as default/u }))
      .toBeNull();
  });

  it("guards removal inline and localizes a referenced-profile rejection without leakage", async () => {
    const production = { ...PROFILES[0]!, alias: "Production" };
    const fixture = harness([production]);
    fixture.remove.mockRejectedValueOnce(Object.assign(
      new Error("/private/provider.json Authorization secret"),
      { code: "PROVIDER_PROFILE_REFERENCED" },
    ));
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: /^Production/u }));
    await userEvent.click(screen.getByRole("button", { name: "Remove Production" }));
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirm remove Production" }))
      .toBeDefined();
    await userEvent.click(screen.getByRole("button", {
      name: "Confirm remove Production",
    }));
    expect(fixture.remove).toHaveBeenCalledWith({ profile_id: production.profile_id });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This provider is still referenced. Disable it instead.",
    );
    expect(document.body.textContent).not.toMatch(/private|Authorization|secret/u);
  });

  it("explains that an exact default must move before profile removal", async () => {
    const production = { ...PROFILES[0]!, alias: "Production" };
    const fixture = harness([production]);
    fixture.remove.mockRejectedValueOnce(Object.assign(
      new Error("private default details"),
      { code: "PROVIDER_PROFILE_DEFAULT" },
    ));
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: /^Production/u }));
    await userEvent.click(screen.getByRole("button", { name: "Remove Production" }));
    await userEvent.click(screen.getByRole("button", {
      name: "Confirm remove Production",
    }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Choose another default before removing this provider.",
    );
    expect(document.body.textContent).not.toContain("private default details");
  });

  it("keeps add and profile editors flat, labeled, and limited to one expanded row", async () => {
    const fixture = harness(PROFILES.slice(0, 2));
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    expect(screen.getByRole("form", { name: "Add provider" }).classList)
      .toContain("provider-add-form");
    expect(document.querySelector("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: /^OpenAI-compatible Text/u }));
    await userEvent.click(screen.getByRole("button", { name: /^Local ComfyUI/u }));
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    expect(document.querySelector("[data-provider-settings]")?.classList)
      .toContain("provider-settings--responsive");
  });
});

describe("Provider model settings dialog", () => {
  function visionFixture() {
    const template: RendererProviderTemplate = { ...PROVIDER_TEMPLATES[0]!, capabilities: ["text", "vision"] };
    const selected: RendererProviderProfile = {
      ...PROFILES[0]!, enabled: true, credential_configured: true,
      models: [{ ...PROFILES[0]!.models[0]!, model_id: "ep-custom", image_probe_state: "unknown" }],
    };
    const withVision: RendererProviderProfile = {
      ...selected, models: [{ ...selected.models[0]!, capabilities: ["text", "vision"], input_modalities: ["text", "image"] }],
    };
    return { ...harness([selected], [template]), selected, withVision };
  }

  it("accepts only boolean or cleared image input overrides in text model settings", () => {
    for (const value of [true, false, null]) {
      const setting = { model_id: "ep-custom", vision_override: value };
      expect(modelTextSettingsSchema.parse(setting)).toEqual(setting);
    }
    expect(modelTextSettingsSchema.safeParse({ model_id: "ep-custom", vision_override: "image" }).success).toBe(false);
  });

  it("saves, reopens and clears an image input override without losing the text selection", async () => {
    const fixture = visionFixture();
    fixture.update.mockResolvedValueOnce({
      ...fixture.withVision,
      models: [{ ...fixture.withVision.models[0]!, vision_override: true }],
    });
    const probe = vi.spyOn(fixture.api.providers, "probeModelCapabilities");
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^OpenAI-compatible Text/u }));
    const vision = within(screen.getByRole("combobox", { name: "Vision model" }));
    expect(vision.queryByRole("option", { name: "ep-custom" })).toBeNull();
    const dialog = await openModelSettings("ep-custom");
    const selector = within(dialog).getByRole("combobox", { name: "Image input" });
    expect(selector).toHaveProperty("value", "auto");
    await userEvent.selectOptions(selector, "supported");
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      model_settings: [expect.objectContaining({ model_id: "ep-custom", vision_override: true })],
    }));
    expect(await vision.findByRole("option", { name: "ep-custom" })).toBeDefined();
    expect(within(screen.getByRole("combobox", { name: "Text model" })).getByRole("option", { name: "ep-custom" })).toBeDefined();
    const reopened = await openModelSettings("ep-custom");
    const updated = within(reopened).getByLabelText("Image input");
    expect(updated).toHaveProperty("value", "supported");
    await userEvent.selectOptions(updated, "auto");
    await applyModelSettings(reopened);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenLastCalledWith(expect.objectContaining({
      model_settings: [expect.objectContaining({ model_id: "ep-custom", vision_override: null })],
    }));
    expect(probe).not.toHaveBeenCalled();
  });

  it("checks a saved model's image input only on request and reloads the verified vision choice", async () => {
    const fixture = visionFixture();
    const proof = {
      schema_version: 1, source: "probe", state: "supported", observed_at: "2026-11-01T00:00:00.000Z",
      execution_fingerprint: "a".repeat(64),
    } as const;
    const probe = vi.spyOn(fixture.api.providers, "probeModelCapabilities").mockImplementation(async command => {
      fixture.api.providers.settings = async () => ({
        global_model_settings: { agent_defaults: {}, defaults: {} },
        profiles: [{ ...fixture.withVision, models: [{ ...fixture.withVision.models[0]!, image_probe_state: "supported" }] }],
      });
      return {
        schema_version: 1, profile_id: command.profile_id, model_id: command.model_id,
        snapshot_id: "provider_snapshot_" + "b".repeat(64),
        observation: { ...proof, feature: "json_object", reason: "verified-json-object" },
        vision_observation: { ...proof, feature: "vision", reason: "verified-image-input" },
      };
    });
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^OpenAI-compatible Text/u }));
    const text = screen.getByRole("combobox", { name: "Text model" });
    await userEvent.selectOptions(text, within(text).getByRole("option", { name: "ep-custom" }));
    const dialog = await openModelSettings("ep-custom");
    expect(probe).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/up to two.*charge/iu)).toBeDefined();
    await userEvent.click(within(dialog).getByRole("button", { name: "Check image input" }));
    expect(probe).toHaveBeenCalledExactlyOnceWith({
      schema_version: 1, profile_id: PROFILE_ID, model_id: "ep-custom",
      probe_authorization: { allow_unknown_cost: true, max_calls: 2 },
    });
    expect(await within(dialog).findByText("Image input verified.")).toBeDefined();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(screen.getByRole("combobox", { name: "Vision model" })).getByRole("option", { name: "ep-custom" })).toBeDefined();
    expect(within(text).getByRole("option", { name: "ep-custom" })).toHaveProperty("selected", true);
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it("lets users limit a Token Plan vision model to text and hides the control on generated media", async () => {
    const fixture = harness([TOKEN_PLAN_PROFILE], [TOKEN_PLAN_TEMPLATE]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: /^My Token Plan/u }));
    const media = await openModelSettings("happywan");
    expect(within(media).queryByLabelText("Image input")).toBeNull();
    await userEvent.click(within(media).getByRole("button", { name: "Cancel" }));
    const dialog = await openModelSettings("qwen4-max");
    await userEvent.selectOptions(within(dialog).getByLabelText("Image input"), "unsupported");
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({
      model_settings: [expect.objectContaining({ model_id: "qwen4-max", vision_override: false })],
    }));
  });

  it("saves the model ID, context window and thinking settings together", async () => {
    const fixture = harness([{ ...PROFILES[0]!, credential_configured: true }]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI-compatible Text" }));
    expect(screen.queryByText("Advanced model capabilities")).toBeNull();
    const dialog = await openModelSettings("gpt-4.1-mini");
    expect(dialog.closest("form")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    fireEvent.change(within(dialog).getByLabelText("Model ID"), { target: { value: "renamed-model" } });
    await userEvent.selectOptions(within(dialog).getByLabelText("Thinking interface"), "provider-default");
    await userEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fixture.update).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Model settings renamed-model" })).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await waitFor(() => expect(fixture.update).toHaveBeenCalledOnce());
    expect(fixture.update.mock.calls[0]![0]).toMatchObject({
      model_ids: ["renamed-model"],
      model_settings: [{ model_id: "renamed-model", context_window_tokens: 65536, reasoning_capability: { schema_version: 1, dialect: "provider-default" } }],
    });
  });

  it("discards all changes and restores focus when a model edit is cancelled", async () => {
    const fixture = harness([{ ...PROFILES[0]!, credential_configured: true }]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI-compatible Text" }));
    const trigger = screen.getByRole("button", { name: "Model settings gpt-4.1-mini" });
    const dialog = await openModelSettings("gpt-4.1-mini");
    fireEvent.change(within(dialog).getByLabelText("Model ID"), { target: { value: "abandoned-model" } });
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await userEvent.selectOptions(within(dialog).getByLabelText("Thinking interface"), "provider-default");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    const reopened = await openModelSettings("gpt-4.1-mini");
    expect(within(reopened).getByLabelText("Model ID")).toHaveProperty("value", "gpt-4.1-mini");
    expect(within(reopened).getByLabelText("Context window (tokens)")).toHaveProperty("value", "");
    expect(within(reopened).getByLabelText("Thinking interface")).toHaveProperty("value", "auto");
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it("retains unsaved capabilities after a provider enablement change", async () => {
    const configured = { ...PROFILES[0]!, credential_configured: true };
    const fixture = harness([configured]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI-compatible Text" }));
    const dialog = await openModelSettings("gpt-4.1-mini");
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Enable OpenAI-compatible Text" }));
    await waitFor(() => expect(fixture.update).toHaveBeenCalledOnce());
    const reopened = await openModelSettings("gpt-4.1-mini");
    expect(within(reopened).getByLabelText("Context window (tokens)")).toHaveProperty("value", "65536");
    await userEvent.click(within(reopened).getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await waitFor(() => expect(fixture.update).toHaveBeenCalledTimes(2));
    expect(fixture.update.mock.calls[1]![0].model_settings).toEqual([{ model_id: configured.models[0]!.model_id, context_window_tokens: 65536, reasoning_capability: null }]);
  });

  it("saves only edited capabilities in a refreshed catalog with over 64 text models", async () => {
    const base = { ...PROFILES[0]!, credential_configured: true };
    const configured = { ...base, models: Array.from({ length: 65 }, (_, index) => ({ ...base.models[0]!, model_id: `catalog-model-${index}` })) };
    const template = { ...PROVIDER_TEMPLATES[0]!, model_catalog: { mode: "refreshable" as const, max_models: 10_000 as const } };
    const fixture = harness([configured], [template]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI-compatible Text" }));
    const dialog = await openModelSettings("catalog-model-64");
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await applyModelSettings(dialog);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await waitFor(() => expect(fixture.update).toHaveBeenCalledOnce());
    expect(fixture.update.mock.calls[0]![0].model_settings).toEqual([{ model_id: "catalog-model-64", context_window_tokens: 65536, reasoning_capability: null }]);
  });

  it("retains staged text settings when a later edit renames the model", async () => {
    const fixture = harness([{ ...PROFILES[0]!, credential_configured: true }]);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "OpenAI-compatible Text" }));
    const dialog = await openModelSettings("gpt-4.1-mini");
    fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
    await applyModelSettings(dialog);
    await renameModel("gpt-4.1-mini", "renamed-model");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await waitFor(() => expect(fixture.update).toHaveBeenCalledOnce());
    expect(fixture.update.mock.calls[0]![0]).toMatchObject({
      model_ids: ["renamed-model"],
      model_settings: [{ model_id: "renamed-model", context_window_tokens: 65536 }],
    });
  });
});

it("excludes retired capability drafts after refreshing model identities", async () => {
  const fixture = harness([OLLAMA_PROFILE], [OLLAMA_TEMPLATE]);
  const replacement = { ...OLLAMA_PROFILE.models[0]!, model_id: "replacement-model" };
  fixture.refreshModels.mockResolvedValueOnce({ models: [replacement], profile_id: OLLAMA_PROFILE.profile_id, stale: false });
  render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));
  const dialog = await openModelSettings(OLLAMA_PROFILE.models[0]!.model_id);
  fireEvent.change(within(dialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
  await applyModelSettings(dialog);
  await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
  await screen.findByText("Models refreshed");
  await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
  await waitFor(() => expect(fixture.update).toHaveBeenCalledOnce());
  expect(fixture.update.mock.calls[0]![0].model_settings?.some(value => value.model_id === OLLAMA_PROFILE.models[0]!.model_id)).not.toBe(true);
});

it("merges retained capability drafts with newly refreshed model fields", async () => {
  const retained = { ...OLLAMA_PROFILE.models[0]!, model_id: "retained-model" };
  const removed = { ...OLLAMA_PROFILE.models[0]!, model_id: "removed-model" };
  const replacement = { ...OLLAMA_PROFILE.models[0]!, model_id: "replacement-model" };
  const fixture = harness([{ ...OLLAMA_PROFILE, models: [removed, retained] }], [OLLAMA_TEMPLATE]);
  fixture.refreshModels.mockResolvedValueOnce({ models: [replacement, retained], profile_id: OLLAMA_PROFILE.profile_id, stale: false });
  render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Ollama" }));
  const retainedDialog = await openModelSettings("retained-model");
  fireEvent.change(within(retainedDialog).getByLabelText("Context window (tokens)"), { target: { value: "65536" } });
  await applyModelSettings(retainedDialog);
  const removedDialog = await openModelSettings("removed-model");
  fireEvent.change(within(removedDialog).getByLabelText("Context window (tokens)"), { target: { value: "32768" } });
  await applyModelSettings(removedDialog);
  await userEvent.click(screen.getByRole("button", { name: "Refresh models" }));
  await screen.findByText("Models refreshed");
  expect(screen.queryByRole("button", { name: "Model settings removed-model" })).toBeNull();
  const reopened = await openModelSettings("retained-model");
  expect(within(reopened).getByLabelText("Context window (tokens)")).toHaveProperty("value", "65536");
  await userEvent.click(within(reopened).getByRole("button", { name: "Cancel" }));
  const replacementDialog = await openModelSettings("replacement-model");
  fireEvent.change(within(replacementDialog).getByLabelText("Context window (tokens)"), { target: { value: "131072" } });
  await applyModelSettings(replacementDialog);
  await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
  await waitFor(() => expect(fixture.update).toHaveBeenCalledOnce());
  expect(fixture.update.mock.calls[0]![0].model_settings).toEqual([
    { model_id: "replacement-model", context_window_tokens: 131072, reasoning_capability: null },
    { model_id: "retained-model", context_window_tokens: 65536, reasoning_capability: null },
  ]);
});
