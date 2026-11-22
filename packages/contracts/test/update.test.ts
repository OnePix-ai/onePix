import { describe, expect, it } from "vitest";

import {
  ipcChannels,
  ipcContract,
  updateErrorCodeSchema,
  updateStatusV1Schema,
} from "../src/index.js";

const currentVersion = "1.2.3";
const version = "1.3.0-rc.2";

const statuses = [
  { current_version: currentVersion, schema_version: 1, state: "idle" },
  { current_version: currentVersion, schema_version: 1, state: "checking" },
  { current_version: currentVersion, schema_version: 1, state: "not_available" },
  { current_version: currentVersion, schema_version: 1, state: "available", version },
  {
    current_version: currentVersion,
    percent: 42.5,
    schema_version: 1,
    state: "downloading",
    version,
  },
  { current_version: currentVersion, schema_version: 1, state: "ready", version },
  {
    current_version: currentVersion,
    reason: "active_tasks",
    schema_version: 1,
    state: "deferred",
    version,
  },
  {
    code: "NETWORK",
    current_version: currentVersion,
    retryable: true,
    schema_version: 1,
    state: "error",
  },
] as const;

describe("UpdateStatusV1", () => {
  it("carries a reminder only while the update can be downloaded or installed", () => {
    for (const status of [statuses[3], statuses[5], statuses[6]]) {
      expect(updateStatusV1Schema.parse({ ...status, reminder: true }))
        .toMatchObject({ reminder: true });
    }
    for (const status of [statuses[0], statuses[4], statuses[7]]) {
      expect(updateStatusV1Schema.safeParse({ ...status, reminder: true }).success).toBe(false);
    }
  });
  it("accepts bounded release metadata and rejects unsafe or oversized fields", () => {
    const release = { published_at: "2026-10-29T00:00:00.000Z", notes: "Fix video export" };
    expect(updateStatusV1Schema.parse({ ...statuses[3], release })).toMatchObject({ release });
    for (const invalid of [
      { notes: "x".repeat(16_385) }, { published_at: "yesterday" },
      { notes: "ok", download_url: "https://example.invalid" },
    ]) expect(updateStatusV1Schema.safeParse({ ...statuses[3], release: invalid }).success).toBe(false);
  });
  it("accepts exactly the eight closed Renderer-visible states", () => {
    expect(statuses.map((status) => updateStatusV1Schema.parse(status).state))
      .toEqual([
        "idle",
        "checking",
        "not_available",
        "available",
        "downloading",
        "ready",
        "deferred",
        "error",
      ]);
    expect(() => updateStatusV1Schema.parse({
      ...statuses[0],
      state: "installing",
    })).toThrow();
    expect(() => updateStatusV1Schema.parse({
      ...statuses[3],
      download_url: "https://updates.example.invalid/onepix.zip",
    })).toThrow();
  });

  it("accepts only the declared error codes", () => {
    const codes = [
      "NETWORK",
      "INTEGRITY",
      "SIGNATURE",
      "CHANNEL",
      "STATE",
      "UNAVAILABLE",
    ] as const;
    expect(codes.map((code) => updateErrorCodeSchema.parse(code))).toEqual(codes);
    expect(() => updateErrorCodeSchema.parse("NATIVE_ERROR")).toThrow();
    expect(() => updateStatusV1Schema.parse({
      ...statuses[7],
      code: "NATIVE_ERROR",
    })).toThrow();
  });

  it.each([-1, 100.01, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid download progress %s",
    (percent) => {
      expect(() => updateStatusV1Schema.parse({
        ...statuses[4],
        percent,
      })).toThrow();
    },
  );

  it.each(["1", "01.2.3", "1.2.3-beta.1", "1.2.3-rc.0"])(
    "rejects invalid release version %s",
    (invalidVersion) => {
      expect(() => updateStatusV1Schema.parse({
        ...statuses[3],
        version: invalidVersion,
      })).toThrow();
      expect(() => updateStatusV1Schema.parse({
        ...statuses[0],
        current_version: invalidVersion,
      })).toThrow();
    },
  );
});

describe("update IPC contract", () => {
  it("uses six sender-safe update channels", () => {
    expect({
      check: ipcChannels.updatesCheck,
      dismissReminder: ipcChannels.updatesDismissReminder,
      download: ipcChannels.updatesDownload,
      get: ipcChannels.updatesGet,
      restartAndInstall: ipcChannels.updatesRestartAndInstall,
      status: ipcChannels.updatesStatus,
    }).toEqual({
      check: "updates:check",
      dismissReminder: "updates:dismiss-reminder",
      download: "updates:download",
      get: "updates:get",
      restartAndInstall: "updates:restart-and-install",
      status: "updates:status",
    });
  });

  it.each([
    "updates:get",
    "updates:check",
    "updates:dismiss-reminder",
    "updates:download",
    "updates:restart-and-install",
  ] as const)("strictly parses %s requests and responses", (channel) => {
    expect(ipcContract[channel].request.parse({})).toEqual({});
    expect(() => ipcContract[channel].request.parse({ path: "/private/update" }))
      .toThrow();
    expect(ipcContract[channel].response.parse({
      ok: true,
      value: statuses[0],
    })).toEqual({ ok: true, value: statuses[0] });
    expect(() => ipcContract[channel].response.parse({
      ok: true,
      value: { ...statuses[0], native_error: "private" },
    })).toThrow();
  });

  it("strictly parses update status events", () => {
    expect(ipcContract[ipcChannels.updatesStatus].event.parse(statuses[4]))
      .toEqual(statuses[4]);
    expect(() => ipcContract[ipcChannels.updatesStatus].event.parse({
      ...statuses[4],
      artifact_path: "/private/update.zip",
    })).toThrow();
  });
});
