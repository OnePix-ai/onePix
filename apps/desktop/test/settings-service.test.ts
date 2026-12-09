import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  themePreferenceSchema,
  ipcContract,
  ipcChannels,
  workspacePanelPreferencesSchema,
} from "@onepix/contracts";
import { readTemporaryVideoHostingEnabled } from "@onepix/node-engine/host";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import type { AtomicFileAdapter } from "../src/main/credential-service.js";
import { PersistentSettingsService } from "../src/main/settings-service.js";

class GateFile implements AtomicFileAdapter {
  readonly writes: Uint8Array[] = [];
  value: Uint8Array | undefined;
  writeGate: Promise<void> | undefined;

  async readAtomic(): Promise<Uint8Array | undefined> {
    return this.value === undefined ? undefined : new Uint8Array(this.value);
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    this.writes.push(new Uint8Array(value));
    await this.writeGate;
    this.value = new Uint8Array(value);
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.value !== undefined) return false;
    await this.writeAtomic(value);
    return true;
  }
}

describe("PersistentSettingsService", () => {
  it("notifies language observers only after a successful save and isolates listener failures", async () => {
    const file = new GateFile();
    const service = new PersistentSettingsService(file);
    const snapshots: unknown[] = [];
    const off = service.subscribe(value => { snapshots.push(value); });
    service.subscribe(() => { throw new Error("listener failure"); });
    let release!: () => void;
    file.writeGate = new Promise<void>(done => { release = done; });
    const saving = service.update({ ui_language: "zh-CN" });
    await Promise.resolve();
    expect(snapshots).toEqual([]);
    release();
    await expect(saving).resolves.toEqual({ ui_language: "zh-CN" });
    expect(snapshots).toEqual([{ ui_language: "zh-CN" }]);
    file.writeGate = Promise.reject(new Error("disk failed"));
    await expect(service.update({ ui_language: "en-US" })).rejects.toThrow();
    expect(snapshots).toHaveLength(1);
    file.writeGate = undefined;
    off();
    await service.update({ ui_language: "en-US" });
    expect(snapshots).toHaveLength(1);
  });
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-settings-service-"));
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function createService(
    file: AtomicFileAdapter = createAtomicFileAdapter(root, "settings.json"),
  ): PersistentSettingsService {
    return new PersistentSettingsService(file);
  }

  it("requires an explicit boolean opt-in for beacon.host through settings IPC and shared runtime reads", async () => {
    const service = createService();
    expect(await readTemporaryVideoHostingEnabled(root)).toBe(false);
    const request = ipcContract[ipcChannels.settingsUpdate].request;
    for (const value of ["true", 1, { enabled: true }]) {
      expect(request.safeParse({ settings: { beacon_enabled: value } }).success).toBe(false);
      await expect(service.update({ beacon_enabled: value })).rejects.toMatchObject({ code: "SETTINGS_INVALID" });
    }
    const { settings } = request.parse({ settings: { theme: "dark", beacon_enabled: true } });
    await service.update(settings);
    expect((await createService().get()).beacon_enabled).toBe(true);
    expect(await readTemporaryVideoHostingEnabled(root)).toBe(true);
    await service.update({ ...settings, beacon_enabled: false });
    expect(await readTemporaryVideoHostingEnabled(root)).toBe(false);
    const file = createAtomicFileAdapter(root, "settings.json");
    await file.writeAtomic(new TextEncoder().encode('{"filebin_enabled":true,"theme":"light"}'));
    expect(await readTemporaryVideoHostingEnabled(root)).toBe(false);
    expect((await createService().get()).beacon_enabled).toBeUndefined();
    await file.writeAtomic(new TextEncoder().encode('{"beacon_enabled":"true","theme":"light"}'));
    expect(await readTemporaryVideoHostingEnabled(root)).toBe(false);
    expect(await createService().get()).toEqual({theme: "light"});
    await file.writeAtomic(new TextEncoder().encode("{"));
    expect(await readTemporaryVideoHostingEnabled(root)).toBe(false);
  });

  it("persists only ordinary settings across reconstruction", async () => {
    const service = createService();

    const updated = await service.update({
      locale: "zh-CN",
      theme: "dark",
    });

    expect(updated).toEqual({ locale: "zh-CN", theme: "dark" });
    expect(await createService().get()).toEqual(updated);
    expect(JSON.parse(await readFile(join(root, "settings.json"), "utf8")))
      .toEqual(updated);
  });

  it("reads and saves existing task settings without the retired amount limit", async () => {
    const file = new GateFile();
    const config = {schema_version: 2, max_calls: 3, max_tool_calls: 7, max_no_progress_retries: 1};
    const legacy = {theme: "dark", task_configuration: {...config, cost_policy: {kind: "bounded", max_cost_microunits: 2_000_000}}};
    file.value = new TextEncoder().encode(JSON.stringify(legacy));
    const service = createService(file);

    await expect(service.get()).resolves.toEqual({theme: "dark", task_configuration: config});
    expect(file.writes).toHaveLength(0);
    await expect(service.update(legacy)).resolves.toEqual({theme: "dark", task_configuration: config});
    expect(JSON.parse(new TextDecoder().decode(file.value))).toEqual({theme: "dark", task_configuration: config});
  });

  it("preserves reminder counts across ordinary setting writes and reconstruction", async () => {
    const service = createService();
    const version = "1.0.0";
    const result = await Promise.all([
      service.incrementUpdateReminderCount(version),
      service.update({ update_auto_download: false, update_reminder_counts: { [version]: 0 } }),
      service.incrementUpdateReminderCount(version),
      service.incrementUpdateReminderCount(version),
    ]);
    expect(result).toEqual([true, { update_auto_download: false }, true, false]);
    const reopened = createService();
    await expect(reopened.get()).resolves.toEqual({ update_auto_download: false });
    await expect(reopened.getUpdateReminderCount(version)).resolves.toBe(2);
    await expect(reopened.getUpdateReminderCount("1.0.1")).resolves.toBe(0);
    await reopened.decrementUpdateReminderCount(version);
    await expect(createService().getUpdateReminderCount(version)).resolves.toBe(1);
  });

  it("defines closed theme and bounded workspace panel preferences", () => {
    expect(themePreferenceSchema.options).toEqual(["system", "light", "dark"]);
    expect(workspacePanelPreferencesSchema.parse({
      workspace_context_width: 260,
      workspace_sidebar_width: 220,
    })).toEqual({
      workspace_context_width: 260,
      workspace_sidebar_width: 220,
    });
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 183, 361]) {
      expect(workspacePanelPreferencesSchema.safeParse({
        workspace_context_width: 260,
        workspace_sidebar_width: value,
      }).success).toBe(false);
    }
    expect(workspacePanelPreferencesSchema.safeParse({
      extra: true,
      workspace_context_width: 260,
      workspace_sidebar_width: 220,
    }).success).toBe(false);
  });

  it("drops provider and recursively sensitive keys without deleting unrelated settings", async () => {
    const service = createService();

    const result = await service.update({
      access_token: "access-secret",
      api_key: "api-secret",
      api_key_configured: true,
      locale: "zh-CN",
      nested: {
        label: "ordinary",
        password: "nested-secret",
        refresh_token: "refresh-secret",
      },
      provider_url: "https://legacy.example",
      theme: "dark",
    });

    expect(result).toEqual({
      locale: "zh-CN",
      nested: { label: "ordinary" },
      theme: "dark",
    });
    const persisted = await readFile(join(root, "settings.json"), "utf8");
    expect(persisted).not.toMatch(
      /access-secret|api-secret|nested-secret|refresh-secret|provider_url/,
    );
  });

  it("serializes concurrent ordinary writes", async () => {
    const file = new GateFile();
    let releaseFirst: (() => void) | undefined;
    file.writeGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const service = createService(file);

    const first = service.update({ theme: "dark" });
    const second = service.update({ theme: "light" });
    await vi.waitFor(() => expect(file.writes).toHaveLength(1));

    file.writeGate = undefined;
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(file.writes).toHaveLength(2);
    expect(await service.get()).toEqual({ theme: "light" });
  });

  it("sanitizes malformed input and persistence errors", async () => {
    const service = createService();

    await expect(service.update(null)).rejects.toMatchObject({
      code: "SETTINGS_INVALID",
      message: "Settings are invalid",
    });

    await rm(root, { recursive: true });
    await mkdir(join(root, "settings.json"), { recursive: true });
    await expect(
      service.update({ api_key: "provider-secret", theme: "dark" }),
    ).rejects.toMatchObject({
      code: "SETTINGS_PERSISTENCE_FAILED",
      message: "Settings persistence failed",
    });
    await expect(
      service.update({ api_key: "provider-secret", theme: "dark" }),
    ).rejects.not.toThrow(/provider-secret|onepix-settings-service/);
  });
});
