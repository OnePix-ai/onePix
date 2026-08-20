import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import type { UtilityCommand, UtilityEvent } from "@onepix/contracts";

import {
  ConfigurationUtilityClient,
  type ConfigurationUtilityClientSupervisor,
  type ConfigurationUtilityClientTimer,
} from "../../src/main/configuration-utility-client.js";

const timestamp = "2026-08-20T00:00:00.000Z";

class Timer implements ConfigurationUtilityClientTimer {
  callback: (() => void) | undefined;
  delay = 0;
  clearTimeout(): void { this.callback = undefined; }
  setTimeout(callback: () => void, delay: number): unknown {
    this.callback = callback;
    this.delay = delay;
    return 1;
  }
}

class Supervisor implements ConfigurationUtilityClientSupervisor {
  readonly commands: UtilityCommand[] = [];
  disposed = new Set<() => void>();
  events = new Set<(event: UtilityEvent) => void>();
  ready = new Set<() => void>();
  onGenerationDisposed(listener: () => void) { this.disposed.add(listener); return () => this.disposed.delete(listener); }
  onGenerationReady(listener: () => void) { this.ready.add(listener); return () => this.ready.delete(listener); }
  request(command: UtilityCommand) { this.commands.push(command); }
  subscribe(listener: (event: UtilityEvent) => void) { this.events.add(listener); return () => this.events.delete(listener); }
  emit(event: UtilityEvent) { for (const listener of this.events) listener(event); }
  markDisposed() { for (const listener of this.disposed) listener(); }
  markReady() { for (const listener of this.ready) listener(); }
}

function harness(nextRequestId = () => `configuration_request_${"a".repeat(26)}`) {
  const supervisor = new Supervisor();
  const timer = new Timer();
  const client = new ConfigurationUtilityClient({
    clock: { now: () => new Date(timestamp) },
    nextRequestId,
    supervisor,
    timer,
  });
  return { client, supervisor, timer };
}

describe("ConfigurationUtilityClient", () => {
  it("keeps writable configuration service ownership in Utility", () => {
    const mainSource = readFileSync(new URL("../../src/main/index.ts", import.meta.url), "utf8");
    const utilitySource = readFileSync(new URL("../../src/utility/index.ts", import.meta.url), "utf8");
    expect(mainSource).not.toMatch(/new (?:TaskTemplateService|RenderStyleService)/u);
    expect(mainSource).toContain("new ConfigurationUtilityClient");
    expect(utilitySource.match(/new TaskTemplateService/gu)).toHaveLength(1);
    expect(utilitySource.match(/new RenderStyleService/gu)).toHaveLength(1);
  });

  it("waits for readiness and strictly correlates a bounded list response", async () => {
    const { client, supervisor, timer } = harness();
    await expect(client.listTaskTemplates()).rejects.toMatchObject({ code: "TASK_INTERRUPTED" });
    supervisor.markReady();
    const pending = client.listTaskTemplates();
    const command = supervisor.commands[0]!;
    expect(command).toMatchObject({ type: "configuration.task-template.list" });
    expect(timer.delay).toBe(30_000);
    supervisor.emit({
      request_id: `configuration_request_${"z".repeat(26)}`,
      schema_version: 1,
      templates: [],
      timestamp,
      type: "configuration.task-template.listed",
    });
    supervisor.emit({
      request_id: command.request_id,
      schema_version: 1,
      styles: { builtins: [], managed: [] },
      timestamp,
      type: "configuration.render-style.listed",
    });
    await expect(pending).rejects.toMatchObject({ code: "CONFIGURATION_STORAGE_UNAVAILABLE" });
  });

  it("uses five-minute mutations, rejects reused ids, and forwards cancellation", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.markReady();
    const controller = new AbortController();
    const pending = client.removeTaskTemplate({
      expected_revision: 0,
      task_template_id: `task_template_${"b".repeat(26)}`,
    }, controller.signal);
    expect(timer.delay).toBe(5 * 60_000);
    expect(supervisor.commands).toHaveLength(1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "TASK_CANCELLED", retryable: true });
    expect(supervisor.commands).toHaveLength(2);
    await expect(client.listRenderStyles()).rejects.toMatchObject({
      code: "CONFIGURATION_STORAGE_UNAVAILABLE",
      retryable: false,
    });
    client.dispose();
    expect(supervisor.events.size).toBe(0);
  });

  it("resets issued request capacity only after the active generation is disposed", async () => {
    let sequence = 0;
    const { client, supervisor } = harness(() =>
      `configuration_request_${(sequence++).toString(36).padStart(26, "0")}`
    );
    supervisor.markReady();
    for (let index = 0; index < 4_095; index += 1) {
      const pending = client.listRenderStyles();
      const command = supervisor.commands.at(-1)!;
      supervisor.emit({
        request_id: command.request_id,
        schema_version: 1,
        styles: { builtins: [], managed: [] },
        timestamp,
        type: "configuration.render-style.listed",
      });
      await expect(pending).resolves.toEqual({ builtins: [], managed: [] });
    }

    const oldGenerationPending = client.listRenderStyles();
    expect(supervisor.commands).toHaveLength(4_096);
    supervisor.markDisposed();
    await expect(oldGenerationPending).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });

    supervisor.markReady();
    const nextGenerationPending = client.listRenderStyles();
    if (supervisor.commands.length === 4_097) {
      supervisor.emit({
        request_id: supervisor.commands.at(-1)!.request_id,
        schema_version: 1,
        styles: { builtins: [], managed: [] },
        timestamp,
        type: "configuration.render-style.listed",
      });
    }
    await expect(nextGenerationPending).resolves.toEqual({ builtins: [], managed: [] });
    expect(supervisor.commands).toHaveLength(4_097);
  });
});
