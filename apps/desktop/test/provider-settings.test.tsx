// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../src/preload/api.js";
import { ProviderSettings } from
  "../src/renderer/src/features/settings/ProviderSettings.js";
import { LocaleProvider } from
  "../src/renderer/src/localization/LocaleProvider.js";

type RendererProviderProfile =
  Awaited<ReturnType<OnePixApi["providers"]["list"]>>[number];

const PROFILE_ID = "provider_profile_01j00000000000000000000000";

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

function profile(
  overrides: Partial<RendererProviderProfile> &
    Pick<RendererProviderProfile, "display_name" | "profile_id" | "provider_id">,
): RendererProviderProfile {
  const providerId = overrides.provider_id;
  return {
    adapter: { id: providerId, version: "1.0.0" },
    connection_mode: "local-validation",
    credential_configured: false,
    credential_kind: "bearer",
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
  }),
  EDGE_PROFILE,
];

function harness(profiles: RendererProviderProfile[] = PROFILES): {
  api: OnePixApi;
  setCredential: ReturnType<typeof vi.fn<OnePixApi["providers"]["setCredential"]>>;
  test: ReturnType<typeof vi.fn<OnePixApi["providers"]["test"]>>;
  upsert: ReturnType<typeof vi.fn<OnePixApi["providers"]["upsert"]>>;
} {
  const setCredential = vi.fn<OnePixApi["providers"]["setCredential"]>()
    .mockResolvedValue({ credential_configured: true });
  const test = vi.fn<OnePixApi["providers"]["test"]>()
    .mockImplementation(async (profileId) => {
      const selected = profiles.find((candidate) => candidate.profile_id === profileId)!;
      return {
        mode: selected.connection_mode === "remote-safe"
          ? "remote-safe"
          : "local-validation",
        model_id: selected.models[0]!.model_id,
        provider_id: selected.provider_id,
      };
    });
  const upsert = vi.fn<OnePixApi["providers"]["upsert"]>()
    .mockImplementation(async (draft) => {
      if (draft.profile_id === undefined) throw new Error("Missing profile ID");
      return {
        ...draft,
        connection_mode: profiles.find(
          (candidate) => candidate.profile_id === draft.profile_id,
        )?.connection_mode,
        credential_configured: true,
        profile_id: draft.profile_id,
      };
    });
  return {
    api: {
      agent: {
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
        resourceUsage: async () => {
          throw new Error("not used");
        },
        importLegacy: async () => {
          throw new Error("not used");
        },
        saveVideo: async () => {
          throw new Error("not used");
        },
      },
      library: {
        approve: async () => { throw new Error("not used"); },
        deny: async () => { throw new Error("not used"); },
        get: async () => { throw new Error("not used"); },
        history: async () => { throw new Error("not used"); },
        list: async () => { throw new Error("not used"); },
        mutate: async () => { throw new Error("not used"); },
        pending: async () => [],
      },
      project: {} as OnePixApi["project"],
      providers: {
        actionTransferCatalog: async () => [],
        catalog: async () => [],
        i2vCatalog: async () => [],
        list: async () => profiles,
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
        test,
        upsert,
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
      task: {
        cancel: async (taskId) => ({ task_id: taskId }),
        prepare: async () => ({ task_id: "task_unused" }),
        resume: async (taskId) => ({ task_id: taskId }),
        start: async (taskId) => ({ task_id: taskId }),
        subscribe: () => () => undefined,
      },
      taskTemplates: {
        create: async () => { throw new Error("not used"); },
        list: async () => [],
        remove: async () => ({ removed: true }),
        update: async () => { throw new Error("not used"); },
      },
      templates: {
        list: async () => [],
        preview: async () => {
          throw new Error("not used");
        },
      },
      updates: {
        check: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        download: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        get: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        restartAndInstall: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
        subscribe: () => () => undefined,
      },
    },
    setCredential,
    test,
    upsert,
  };
}

afterEach(cleanup);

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
    expect(screen.getByLabelText("启用")).toBeDefined();
    expect(screen.getByLabelText("模型 ID")).toBeDefined();
    expect(screen.getByLabelText("支持 JSON 响应")).toBeDefined();
    expect(screen.getByLabelText("超时（毫秒）")).toBeDefined();
    expect(screen.getByLabelText("并发数")).toBeDefined();
    expect(screen.getByLabelText("代理地址（可选）")).toBeDefined();
    expect(screen.getByLabelText("结果来源地址")).toBeDefined();
    expect(screen.getByLabelText("API Key")).toBeDefined();
    expect(screen.getByRole("button", {
      name: "验证 OpenAI-compatible Text",
    })).toBeDefined();
    expect(screen.getByRole("button", { name: "保存服务商" })).toBeDefined();
  });
});

describe("ProviderSettings direct media profiles", () => {
  it("lists eight starters and shows fixed direct models in one inline editor", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    for (const candidate of PROFILES) {
      expect(await screen.findByRole("button", { name: candidate.display_name }))
        .toBeDefined();
    }
    await userEvent.click(screen.getByRole("button", { name: "OpenAI Image" }));
    expect(screen.getByText("gpt-image-2")).toBeDefined();
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    expect(screen.getByRole("button", { name: "Test OpenAI Image" })).toBeDefined();

    await userEvent.click(screen.getByRole("button", {
      name: "DashScope Direct Media",
    }));
    expect(screen.getByText("wan2.7-t2v-2026-06-12")).toBeDefined();
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    expect(document.querySelector("dialog")).toBeNull();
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

  it("hands off typed Kling credentials and editable result origins without persisting mode", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Kling Video" }));

    await userEvent.type(screen.getByLabelText("Access Key"), "access-key");
    await userEvent.type(screen.getByLabelText("Secret Key"), "secret-key");
    await userEvent.clear(screen.getByLabelText("Result origins"));
    await userEvent.type(
      screen.getByLabelText("Result origins"),
      "https://media.example\nhttps://cdn.klingai.com",
    );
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
    const draft = fixture.upsert.mock.calls[0]![0];
    expect(draft.result_origins).toEqual([
      "https://cdn.klingai.com",
      "https://media.example",
    ]);
    expect(draft).not.toHaveProperty("connection_mode");
    await waitFor(() => {
      expect(screen.getByLabelText("Access Key")).toHaveProperty("value", "");
      expect(screen.getByLabelText("Secret Key")).toHaveProperty("value", "");
    });
  });

  it("renders Edge as one closed credential-free editor with an explicit enabled control", async () => {
    const fixture = harness();
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    for (const candidate of PROFILES) {
      await userEvent.click(await screen.findByRole("button", {
        name: candidate.display_name,
      }));
      expect(screen.getByRole("checkbox", { name: "Enabled" })).toHaveProperty(
        "checked",
        candidate.enabled,
      );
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

  it("enables, saves, tests, and adopts the canonical Edge profile without credentials", async () => {
    const fixture = harness([EDGE_PROFILE]);
    const testResult = deferred<Awaited<ReturnType<OnePixApi["providers"]["test"]>>>();
    const canonical: RendererProviderProfile = {
      ...EDGE_PROFILE,
      enabled: true,
      limits: {
        ...EDGE_PROFILE.limits,
        concurrency: 4,
        total_timeout_ms: 75_000,
      },
    };
    fixture.upsert.mockResolvedValueOnce(canonical);
    fixture.test.mockReturnValueOnce(testResult.promise);
    render(<ProviderSettings api={fixture.api} onWorkflowCatalogChanged={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Edge Speech" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Enabled" }));
    await userEvent.clear(screen.getByLabelText("Timeout (ms)"));
    await userEvent.type(screen.getByLabelText("Timeout (ms)"), "70000");
    await userEvent.clear(screen.getByLabelText("Concurrency"));
    await userEvent.type(screen.getByLabelText("Concurrency"), "3");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(fixture.setCredential).not.toHaveBeenCalled();
    expect(fixture.upsert).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      endpoint: {
        kind: "edge-speech",
        origin: "https://speech.platform.bing.com",
        proxy: null,
      },
      result_origins: [],
    }));
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty(
      "value",
      "75000",
    );
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("value", "4");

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
    fixture.upsert.mockRejectedValueOnce(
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
    expect(fixture.upsert).toHaveBeenCalledTimes(1);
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
