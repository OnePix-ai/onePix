import { describe, expect, expectTypeOf, it } from "vitest";

import {
  ipcChannels,
  ipcContract,
  utilityCommandSchema,
  utilityEventSchema,
  type IpcRequest,
  type IpcResponse,
} from "@onepix/contracts";
import type { OnePixApi, TaskEvent } from "../../apps/desktop/src/preload/api.js";

describe("desktop IPC contract exports", () => {
  it("exports descriptors for every fixed IPC channel", () => {
    expect(Object.keys(ipcContract).sort()).toEqual(Object.values(ipcChannels).sort());

    for (const descriptor of Object.values(ipcContract)) {
      expect(descriptor.request).toBeDefined();
      expect(descriptor.response).toBeDefined();
    }
  });

  it("keeps the task subscription event schema alongside its descriptor", () => {
    expect(ipcContract[ipcChannels.taskSubscribe].event?.safeParse({
      event: {
        action: "produce assets",
        event_type: "progress",
        progress: 0.5,
        stage: "produce_assets",
      },
      task_id: "task_7f3e",
    }).success).toBe(true);
  });

  it("exports utility schemas through the package boundary", () => {
    expect(
      utilityCommandSchema.safeParse({
        request_id: "request_7f3e",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "health.check",
      }).success,
    ).toBe(true);
    expect(
      utilityEventSchema.safeParse({
        request_id: "request_7f3e",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "health.pong",
      }).success,
    ).toBe(true);
  });

  it("keeps the public preload surface closed and tied to frozen contract values", () => {
    type TaskStartValue = Extract<
      IpcResponse<typeof ipcChannels.taskStart>,
      { ok: true }
    >["value"];
    type SettingsValue = IpcRequest<typeof ipcChannels.settingsUpdate>["settings"];
    type ProviderUpdate = IpcRequest<typeof ipcChannels.providerUpdate>;
    type ProviderListValue = Extract<
      IpcResponse<typeof ipcChannels.providerList>,
      { ok: true }
    >["value"];
    type Subscription = ReturnType<OnePixApi["task"]["subscribe"]>;
    type HistoryVideoSaveValue = Extract<
      IpcResponse<typeof ipcChannels.historySaveVideo>,
      { ok: true }
    >["value"];

    expectTypeOf<keyof OnePixApi>().toEqualTypeOf<
      | "agent"
      | "app"
      | "batch"
      | "cliSkill"
      | "health"
      | "history"
      | "taskResources"
      | "project"
      | "providers"
      | "resource"
      | "searchConnectors"
      | "settings"
      | "storage"
      | "task"
      | "taskSession"
      | "templates"
      | "updates"
    >();
    expectTypeOf<keyof OnePixApi["app"]>().toEqualTypeOf<"openRepository" | "copyVideoScreenshot">();
    expectTypeOf<keyof OnePixApi["agent"]>().toEqualTypeOf<
      "activityForTask" | "approveAndStart" | "cancel" | "current" | "importDocument" | "plan" |
        "reject" | "removeDocument" | "subscribe"
    >();
    expectTypeOf<keyof OnePixApi["taskSession"]>().toEqualTypeOf<
      "creationBudgetExpand" | "creationNewIntent" | "creationPolicy" | "creationContinue" | "creationEdit" | "creationUndo" | "creationRedo" | "creationConfirmReview" | "creationAssessment" | "creationSeriesAdoption" |
      "approve" | "cancel" | "createAgent" | "createManual" | "delete" | "generate" |
        "get" | "list" | "onActivity" | "reject" | "send" | "subscribe" | "update"
    >();
    expectTypeOf<keyof OnePixApi["batch"]>().toEqualTypeOf<
      "cancel" | "start" | "subscribe"
    >();
    expectTypeOf<keyof OnePixApi["health"]>().toEqualTypeOf<"get">();
    expectTypeOf<keyof OnePixApi["history"]>().toEqualTypeOf<
      "deleteTask" | "exportTask" | "get" | "list" |
        "recoverDownload" | "resourceUsage" | "saveVideo"
    >();
    expectTypeOf<keyof OnePixApi["project"]>().toEqualTypeOf<
      | "create"
      | "list"
      | "listFiles"
      | "materialFiles" | "materialScopes" | "getWorkspaceGrant"
      | "updateWorkspaceGrant"
      | "onFilesChanged"
      | "openFolder"
      | "pickFolder"
      | "previewFile"
      | "referenceFile"
      | "referenceFileForAgent"
      | "captureFileForCreation"
      | "captureAttachment"
      | "importMessageImage"
      | "previewMessageImage"
      | "relocate"
      | "remove"
      | "rename"
      | "renameTask"
    >();
    expectTypeOf<HistoryVideoSaveValue>().toMatchTypeOf<
      | { readonly schema_version: 1; readonly status: "cancelled" }
      | {
        readonly display_name: string;
        readonly schema_version: 1;
        readonly status: "saved";
      }
    >();
    expectTypeOf<keyof OnePixApi["providers"]>().toEqualTypeOf<
      | "actionTransferCatalog"
      | "capabilityCatalog"
      | "catalog"
      | "create"
      | "i2vCatalog"
      | "list"
      | "settings"
      | "probeModelCapabilities"
      | "refreshModels"
      | "refreshVoices"
      | "remove"
      | "refreshWorkflows"
      | "setCredential"
      | "setAgentDefault"
      | "setDefault"
      | "setGlobalModelSettings"
      | "templates"
      | "test"
      | "update"
      | "voices"
      | "workflowCatalog"
    >();
    expectTypeOf<keyof OnePixApi["task"]>().toEqualTypeOf<
      "cancel" | "prepare" | "productionManifest" | "resume" | "start" | "subscribe"
    >();
    expectTypeOf<Parameters<NonNullable<OnePixApi["task"]["productionManifest"]>>[0]>()
      .toEqualTypeOf<IpcRequest<typeof ipcChannels.productionManifest>>();
    expectTypeOf<keyof OnePixApi["resource"]>().toEqualTypeOf<
      "select" | "selectAssets" | "selectImages"
    >();
    expectTypeOf<Parameters<OnePixApi["resource"]["select"]>[1]>()
      .toEqualTypeOf<"audio" | "image" | "video">();
    expectTypeOf<keyof OnePixApi["settings"]>().toEqualTypeOf<"get" | "update" | "voiceInput">();
    expectTypeOf<Parameters<NonNullable<OnePixApi["settings"]["voiceInput"]>>[0]>()
      .toEqualTypeOf<IpcRequest<typeof ipcChannels.voiceInput>>();
    expectTypeOf<keyof OnePixApi["templates"]>().toEqualTypeOf<"list" | "preview">();
    expectTypeOf<keyof OnePixApi["updates"]>().toEqualTypeOf<
      "check" | "dismissReminder" | "download" | "get" | "restartAndInstall" | "subscribe"
    >();
    expectTypeOf<Parameters<OnePixApi["updates"]["dismissReminder"]>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<OnePixApi["task"]["start"]>[0]>().toEqualTypeOf<
      IpcRequest<typeof ipcChannels.taskStart>["task_id"]
    >();
    expectTypeOf<Parameters<OnePixApi["task"]["start"]>[1]>().toEqualTypeOf<
      IpcRequest<typeof ipcChannels.taskStart>["input"]
    >();
    expectTypeOf<Awaited<ReturnType<OnePixApi["task"]["start"]>>>().toEqualTypeOf<
      TaskStartValue
    >();
    expectTypeOf<Parameters<OnePixApi["settings"]["update"]>[0]>().toEqualTypeOf<SettingsValue>();
    expectTypeOf<Parameters<OnePixApi["providers"]["update"]>[0]>()
      .toEqualTypeOf<ProviderUpdate>();
    expectTypeOf<Awaited<ReturnType<OnePixApi["providers"]["list"]>>>()
      .toEqualTypeOf<ProviderListValue["profiles"]>();
    expectTypeOf<ProviderUpdate>().not.toHaveProperty("credential_ref");
    expectTypeOf<ProviderListValue["profiles"][number]>()
      .not.toHaveProperty("credential_ref");
    expectTypeOf<Parameters<OnePixApi["task"]["subscribe"]>[1]>().toEqualTypeOf<
      (event: TaskEvent) => void
    >();
    expectTypeOf<Subscription>().toEqualTypeOf<() => void>();
    expectTypeOf<Window["onePix"]>().toEqualTypeOf<OnePixApi>();
  });
});
