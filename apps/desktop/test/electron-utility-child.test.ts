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

  postMessage(message: unknown): void {
    this.posted.push(message);
  }
}

describe("forkElectronUtilityChild", () => {
  const appRoot = resolve("fixtures", "onepix-app");
  const userDataRoot = resolve("fixtures", "onepix-user-data");

  it("forks the built Utility entry with fixed Electron options", () => {
    const process = new FakeUtilityProcess();
    const calls: Parameters<UtilityProcessForkAdapter["fork"]>[] = [];
    const utilityProcess: UtilityProcessForkAdapter = {
      fork(...args) {
        calls.push(args);
        return process;
      },
    };

    const child = forkElectronUtilityChild(appRoot, userDataRoot, utilityProcess);

    expect(calls).toEqual([
      [
        join(appRoot, "out", "main", "utility.js"),
        [userDataRoot],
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
    expect(process.killed).toBe(1);
    expect(process.stdout.resumeCalls).toBe(1);
    expect(process.stderr.resumeCalls).toBe(1);
  });

  it("preserves a failed Electron kill result", () => {
    const process = new FakeUtilityProcess();
    process.killResult = false;
    const child = forkElectronUtilityChild(appRoot, userDataRoot, {
      fork: () => process,
    });

    expect(child.kill()).toBe(false);
    expect(process.killed).toBe(1);
  });

  it("adapts exact message and exit listeners with idempotent removal", () => {
    const process = new FakeUtilityProcess();
    const utilityProcess: UtilityProcessForkAdapter = {
      fork: () => process,
    };
    const child = forkElectronUtilityChild(appRoot, userDataRoot, utilityProcess);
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
    expect(() => forkElectronUtilityChild(appRoot, invalidRoot, {
      fork: () => {
        forks += 1;
        return new FakeUtilityProcess();
      },
    })).toThrow("Invalid user-data root");
    expect(forks).toBe(0);
  });
});
