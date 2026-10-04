import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  forkElectronUtilityChild,
  type ElectronUtilityProcess,
  type UtilityProcessForkAdapter,
} from "../src/main/electron-utility-child.js";

class FakeUtilityProcess implements ElectronUtilityProcess {
  readonly listeners = new Map<string, Set<(...args: never[]) => void>>();
  readonly offCalls: Array<{ event: string; listener: (...args: never[]) => void }> = [];
  readonly posted: unknown[] = [];
  readonly transfers: unknown[][] = [];
  killed = 0;
  killResult = true;
  readonly stderr = { resumeCalls: 0, resume: () => {
    this.stderr.resumeCalls += 1;
  } };
  readonly stdout = { resumeCalls: 0, resume: () => {
    this.stdout.resumeCalls += 1;
  } };

  emit(event: string, ...args: never[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }

  kill(): boolean {
    this.killed += 1;
    return this.killResult;
  }

  off(event: string, listener: (...args: never[]) => void): this {
    this.offCalls.push({ event, listener });
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  on(event: string, listener: (...args: never[]) => void): this {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  postMessage(message: unknown, transfer: unknown[] = []): void {
    this.posted.push(message);
    this.transfers.push(transfer);
  }
}

describe("forkElectronUtilityChild", () => {
  const appRoot = resolve("fixtures", "onepix-app");
  const nativeFsGuardResourcesRoot = resolve("fixtures", "onepix-native-resources");
  const resourcesRoot = resolve("fixtures", "onepix-resources");
  const userDataRoot = resolve("fixtures", "onepix-user-data", ".onepix");

  it("forks the built Utility entry with fixed Electron options", () => {
    const process = new FakeUtilityProcess();
    const calls: Parameters<UtilityProcessForkAdapter["fork"]>[] = [];
    const utilityProcess: UtilityProcessForkAdapter = {
      fork(...args) {
        calls.push(args);
        return process;
      },
    };

    const child = forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      utilityProcess,
    );

    expect(calls).toEqual([
      [
        join(appRoot, "out", "main", "utility.js"),
        [userDataRoot, resourcesRoot, nativeFsGuardResourcesRoot, "development"],
        { serviceName: "onepix-utility", stdio: "pipe" },
      ],
    ]);
    child.postMessage({
      request_id: "health_probe",
      schema_version: 1,
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "health.check",
    });
    expect(child.kill()).toBe(true);
    expect(process.posted).toHaveLength(1);
    expect(process.transfers).toEqual([[]]);
    expect(process.killed).toBe(1);
    expect(process.stdout.resumeCalls).toBe(1);
    expect(process.stderr.resumeCalls).toBe(1);
  });

  it("transfers exactly one fixed-purpose render bridge port", () => {
    const process = new FakeUtilityProcess();
    const child = forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      { fork: () => process },
    );
    const port = Object.freeze({});

    child.transferRenderPort({
      correlation_id: "correlation_01j00000000000000000000000",
      request_id: "render_01j00000000000000000000000",
      schema_version: 1,
      task_id: "task_01j00000000000000000000000",
      timestamp: "2026-07-18T00:00:00.000Z",
      type: "render.bridge",
    }, port);

    expect(process.posted.at(-1)).toMatchObject({ type: "render.bridge" });
    expect(process.transfers.at(-1)).toEqual([port]);
  });

  it("transfers exactly one strict credential bridge port out-of-band", () => {
    const process = new FakeUtilityProcess();
    const child = forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      { fork: () => process },
    );
    const port = Object.freeze({});

    child.transferCredentialPort({
      request_id: "credential_bridge_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "credential.bridge",
    }, port);

    expect(process.posted.at(-1)).toEqual({
      request_id: "credential_bridge_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "credential.bridge",
    });
    expect(process.transfers.at(-1)).toEqual([port]);
    expect(JSON.stringify(process.posted.at(-1))).not.toContain("secret");
  });

  it("transfers exactly one strict browser research bridge port out-of-band", () => {
    const process = new FakeUtilityProcess();
    const child = forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      { fork: () => process },
    );
    const port = Object.freeze({});
    child.transferBrowserResearchPort({
      request_id: `browser_bridge_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "browser.research.bridge",
    }, port);
    expect(process.posted.at(-1)).toMatchObject({
      request_id: `browser_bridge_${"a".repeat(26)}`,
      type: "browser.research.bridge",
    });
    expect(process.transfers.at(-1)).toEqual([port]);
  });

  it("preserves a failed Electron kill result", () => {
    const process = new FakeUtilityProcess();
    process.killResult = false;
    const child = forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      { fork: () => process },
    );

    expect(child.kill()).toBe(false);
    expect(process.killed).toBe(1);
  });

  it("adapts exact message and exit listeners with idempotent removal", () => {
    const process = new FakeUtilityProcess();
    const utilityProcess: UtilityProcessForkAdapter = {
      fork: () => process,
    };
    const child = forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      utilityProcess,
    );
    const messages: unknown[] = [];
    const exits: Array<number | null> = [];

    const removeMessage = child.onMessage((value) => messages.push(value));
    const removeExit = child.onExit((code) => exits.push(code));
    process.emit("message", { type: "health.ready" } as never);
    process.emit("exit", 9 as never);
    expect(messages).toEqual([{ type: "health.ready" }]);
    expect(exits).toEqual([9]);

    removeMessage();
    removeMessage();
    removeExit();
    removeExit();
    expect(process.offCalls.map(({ event }) => event)).toEqual(["message", "exit"]);
  });

  it.each([
    "relative/user-data",
    `${userDataRoot}/../escaped-user-data`,
    `${userDataRoot}\u0000suffix`,
  ])("rejects an untrusted user-data root before forking: %j", (invalidRoot) => {
    let forks = 0;
    expect(() => forkElectronUtilityChild(
      appRoot,
      invalidRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      {
        fork: () => {
          forks += 1;
          return new FakeUtilityProcess();
        },
      },
    )).toThrow("Invalid onePix data root");
    expect(forks).toBe(0);
  });

  it.each([
    "relative/resources",
    `${resourcesRoot}/../escaped-resources`,
    `${resourcesRoot}\u0000suffix`,
  ])("rejects an untrusted resources root before forking: %j", (invalidRoot) => {
    let forks = 0;
    expect(() => forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      invalidRoot,
      nativeFsGuardResourcesRoot,
      false,
      {
        fork: () => {
          forks += 1;
          return new FakeUtilityProcess();
        },
      },
    )).toThrow("Invalid resources root");
    expect(forks).toBe(0);
  });

  it("passes packaged identity independently of the resources root", () => {
    const process = new FakeUtilityProcess();
    const calls: Parameters<UtilityProcessForkAdapter["fork"]>[] = [];
    forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      true,
      {
        fork(...args) {
          calls.push(args);
          return process;
        },
      },
    );

    expect(calls[0]?.[1]).toEqual([
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      "packaged",
    ]);
  });

  it("passes native helper authority independently from fixture resources", () => {
    const process = new FakeUtilityProcess();
    const calls: Parameters<UtilityProcessForkAdapter["fork"]>[] = [];
    forkElectronUtilityChild(
      appRoot,
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      false,
      {
        fork(...args: Parameters<UtilityProcessForkAdapter["fork"]>) {
          calls.push(args);
          return process;
        },
      },
    );

    expect(calls[0]?.[1]).toEqual([
      userDataRoot,
      resourcesRoot,
      nativeFsGuardResourcesRoot,
      "development",
    ]);
  });
});
