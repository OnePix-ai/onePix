import { describe, expect, it } from "vitest";

import { applyDeterministicElectronColorProfile } from "../../apps/desktop/src/main/electron-color-profile.js";

describe("deterministic Electron color profile", () => {
  it("keeps startup in the current process when the exact sRGB launch switch is active", () => {
    const events: unknown[] = [];

    const result = applyDeterministicElectronColorProfile({
      commandLine: {
        getSwitchValue(name) {
          events.push(["getSwitchValue", name]);
          return "srgb";
        },
      },
      exit(code) {
        events.push(["exit", code]);
      },
      relaunch(options) {
        events.push(["relaunch", options]);
      },
    }, ["/Electron", "main.cjs", "result.json"]);

    expect(result).toBe(true);
    expect(events).toEqual([["getSwitchValue", "force-color-profile"]]);
  });

  it("relaunches once with the exact sRGB switch before preserved app arguments", () => {
    const events: unknown[] = [];

    const result = applyDeterministicElectronColorProfile({
      commandLine: {
        getSwitchValue(name) {
          events.push(["getSwitchValue", name]);
          return "display-p3";
        },
      },
      exit(code) {
        events.push(["exit", code]);
      },
      relaunch(options) {
        events.push(["relaunch", options]);
      },
    }, [
      "/Electron",
      "--force-color-profile=display-p3",
      "main.cjs",
      "result.json",
    ]);

    expect(result).toBe(false);
    expect(events).toEqual([
      ["getSwitchValue", "force-color-profile"],
      [
        "relaunch",
        {
          args: [
            "--force-color-profile=srgb",
            "main.cjs",
            "result.json",
          ],
        },
      ],
      ["exit", 0],
    ]);
  });

  it("preserves every application argument at and after the option terminator", () => {
    const events: unknown[] = [];

    applyDeterministicElectronColorProfile({
      commandLine: {
        getSwitchValue() {
          return "display-p3";
        },
      },
      exit(code) {
        events.push(["exit", code]);
      },
      relaunch(options) {
        events.push(["relaunch", options]);
      },
    }, [
      "/Electron",
      "--force-color-profile=display-p3",
      "main.cjs",
      "--",
      "--force-color-profile=application-value",
      "result.json",
    ]);

    expect(events).toEqual([
      [
        "relaunch",
        {
          args: [
            "--force-color-profile=srgb",
            "main.cjs",
            "--",
            "--force-color-profile=application-value",
            "result.json",
          ],
        },
      ],
      ["exit", 0],
    ]);
  });
});
