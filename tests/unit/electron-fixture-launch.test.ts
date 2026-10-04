import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { awaitElectronFixture } from "../support/electron-fixture-launch.js";

describe("Electron fixture launch diagnostics", () => {
  it("reports the structured fatal result before the process exit error", async () => {
    const launchError = Object.assign(new Error("Command failed"), {
      stderr: "native stderr",
      stdout: "native stdout",
    });

    await expect(
      awaitElectronFixture(
        Promise.resolve({ fatal: "TypeError: fixture root cause" }),
        Promise.reject(launchError),
      ),
    ).rejects.toThrow(
      /TypeError: fixture root cause[\s\S]*native stderr[\s\S]*native stdout/u,
    );
  });

  it("returns a successful structured result after a clean process exit", async () => {
    const result = { fatal: undefined, templates: 31 };

    await expect(
      awaitElectronFixture(Promise.resolve(result), Promise.resolve()),
    ).resolves.toBe(result);
  });

  it("preserves a process failure when no structured fatal was written", async () => {
    const launchError = new Error("Electron exited before diagnostics");

    await expect(
      awaitElectronFixture(
        Promise.resolve({ fatal: undefined, templates: 0 }),
        Promise.reject(launchError),
      ),
    ).rejects.toBe(launchError);
  });

  it("surfaces an early launch failure without waiting for a missing result", async () => {
    const launchError = Object.assign(new Error("Command failed"), {
      stderr: "native launch failure",
    });
    const missingResult = new Promise<{ fatal?: string }>(() => undefined);

    await expect(
      Promise.race([
        awaitElectronFixture(
          missingResult,
          Promise.reject(launchError),
          { diagnosticGraceMs: 1 },
        ),
        delay(100).then(() => {
          throw new Error("diagnostic wait exceeded its bound");
        }),
      ]),
    ).rejects.toThrow(/Command failed[\s\S]*native launch failure/u);
  });

  it("surfaces a structured fatal without waiting for a hung launch", async () => {
    const hungLaunch = new Promise<unknown>(() => undefined);

    await expect(
      Promise.race([
        awaitElectronFixture(
          Promise.resolve({ fatal: "fixture failed before shutdown" }),
          hungLaunch,
          { diagnosticGraceMs: 1 },
        ),
        delay(100).then(() => {
          throw new Error("launch wait exceeded its bound");
        }),
      ]),
    ).rejects.toThrow("fixture failed before shutdown");
  });
});
