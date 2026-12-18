import { cloudFixture } from "./cloud-task-fixture.js";
import {
  historyDeleteResultSchema,
  historyExportResultSchema,
  historyPageSchema,
  historyUtilityDetailSchema,
  historyVideoSaveResultSchema,
  type HistoryListQueryV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import {
  HistoryUtilityClient,
  type HistoryUtilityClientSupervisor,
  type HistoryUtilityClientTimer,
} from "../src/main/history-utility-client.js";

const TASK_ID = "task_history_client" as TaskId;
const TIMESTAMP = "2026-08-04T09:00:00.000Z";
const QUERY: HistoryListQueryV1 = {
  page: 1,
  page_size: 20,
  schema_version: 1,
  sort: "created_desc",
};
const SUMMARY = {
  completed_at: TIMESTAMP,
  created_at: TIMESTAMP,
  diagnostic_code: null,
  duration_seconds: 4,
  export_available: true,
  frame_count: 2,
  has_final_video: true,
  persistence_warning: false,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1 as const,
  status: "completed" as const,
  task_id: TASK_ID,
  title: "History fixture",
  updated_at: TIMESTAMP,
};
const PAGE = historyPageSchema.parse({
  items: [SUMMARY],
  page: 1,
  page_size: 20,
  schema_version: 1,
  stats: {
    cancelled: 0,
    completed: 1,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1,
    total: 1,
  },
  total: 1,
  total_pages: 1,
});
const DETAIL = historyUtilityDetailSchema.parse({
  delete_eligible: true,
  export_eligible: true,
  facts: [],
  frames: [],
  schema_version: 1,
  summary: SUMMARY,
  terminal_diagnostic: null,
  warnings: [],
});
const EXPORT_RESULT = historyExportResultSchema.parse({
  display_name: "history.zip",
  schema_version: 1,
  status: "exported",
});
const DELETE_RESULT = historyDeleteResultSchema.parse({
  schema_version: 1,
  status: "deleted",
  task_id: TASK_ID,
});
const VIDEO_SAVE_RESULT = historyVideoSaveResultSchema.parse({
  display_name: "history.mp4",
  schema_version: 1,
  status: "saved",
});
const EXPORT_GRANT = {
  destination_path: "/Users/example/history.zip",
  expires_at: "2026-08-04T09:05:00.000Z",
  grant_id: `history_grant_${"b".repeat(32)}` as const,
  replace: false,
  schema_version: 1 as const,
  task_id: TASK_ID,
};
const VIDEO_SAVE_GRANT = {
  destination_path: "/Users/example/history.mp4",
  expires_at: "2026-08-04T09:05:00.000Z",
  grant_id: `history_grant_${"c".repeat(32)}` as const,
  replace: false,
  schema_version: 1 as const,
  task_id: TASK_ID,
};

class ManualTimer implements HistoryUtilityClientTimer {
  readonly scheduled: Array<{
    callback: () => void;
    cleared: boolean;
    delayMs: number;
    id: number;
  }> = [];
  #nextId = 1;

  clearTimeout(handle: unknown): void {
    const timer = this.scheduled.find(({ id }) => id === handle);
    if (timer !== undefined) timer.cleared = true;
  }

  runNext(): void {
    const timer = this.scheduled.find(({ cleared }) => !cleared);
    if (timer === undefined) throw new Error("No timer scheduled");
    timer.cleared = true;
    timer.callback();
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.#nextId++;
    this.scheduled.push({ callback, cleared: false, delayMs, id });
    return id;
  }
}

class FakeSupervisor implements HistoryUtilityClientSupervisor {
  readonly commands: UtilityCommand[] = [];
  readonly disposedListeners = new Set<() => void>();
  readonly eventListeners = new Set<(event: UtilityEvent) => void>();
  readonly readyListeners = new Set<() => void>();

  emit(event: UtilityEvent): void {
    for (const listener of [...this.eventListeners]) listener(event);
  }

  generationDisposed(): void {
    for (const listener of [...this.disposedListeners]) listener();
  }

  generationReady(): void {
    for (const listener of [...this.readyListeners]) listener();
  }

  onGenerationDisposed(listener: () => void): () => void {
    this.disposedListeners.add(listener);
    return () => this.disposedListeners.delete(listener);
  }

  onGenerationReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  request(command: UtilityCommand): void {
    this.commands.push(command);
  }

  subscribe(listener: (event: UtilityEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }
}

function harness(ids: readonly string[] = [
  "history_request_0001",
  "history_request_0002",
  "history_request_0003",
]) {
  const supervisor = new FakeSupervisor();
  const timer = new ManualTimer();
  let index = 0;
  const client = new HistoryUtilityClient({
    clock: { now: () => new Date(TIMESTAMP) },
    nextRequestId: () => ids[index++] ?? ids.at(-1)!,
    requestTimeoutMs: 5_000,
    supervisor,
    timer,
  });
  return { client, supervisor, timer };
}

function listed(requestId: string): UtilityEvent {
  return {
    page: PAGE,
    request_id: requestId,
    schema_version: 1,
    timestamp: TIMESTAMP,
    type: "history.listed",
  };
}

describe("HistoryUtilityClient", () => {
  it("forwards a manually supplied cloud task ID and accepts the resolved task key", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();
    const { result, downloaded } = cloudFixture(TASK_ID);
    const input = { task_id: TASK_ID, cloud_task_id: downloaded.cloud_task_id };
    const pending = client.recoverDownload(input);
    expect(timer.scheduled.at(-1)?.delayMs).toBeGreaterThan(3 * 120_000);
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({ type: "history.recover-download", input });
    supervisor.emit({
      type: "history.download-recovered", schema_version: 1, request_id: command.request_id,
      timestamp: TIMESTAMP, result,
    });
    await expect(pending).resolves.toEqual(result);
  });

  it.each([false, true])("matches the cloud task download result to its request (mismatch %s)", async mismatch => {
    const { client, supervisor } = harness();
    supervisor.generationReady();
    const { input, result } = cloudFixture(TASK_ID);
    const pending = client.recoverDownload(input);
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({ type: "history.recover-download", input });
    supervisor.emit({
      type: "history.download-recovered", schema_version: 1, request_id: command.request_id,
      timestamp: TIMESTAMP, result: mismatch ? { ...result, cloud_task_key: "b".repeat(64) } : result,
    });
    if (mismatch) await expect(pending).rejects.toBeDefined();
    else await expect(pending).resolves.toEqual(result);
  });

  it("waits for initialization and correlates exactly one list/get response", async () => {
    const { client, supervisor } = harness();
    await expect(client.list(QUERY)).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      message: "History request failed",
      retryable: true,
    });

    supervisor.generationReady();
    const listing = client.list(QUERY);
    const listCommand = supervisor.commands.at(-1)!;
    expect(listCommand).toEqual({
      query: QUERY,
      request_id: "history_request_0001",
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.list",
    });
    supervisor.emit(listed("history_request_unknown"));
    supervisor.emit(listed(listCommand.request_id));
    supervisor.emit(listed(listCommand.request_id));
    await expect(listing).resolves.toEqual(PAGE);

    const getting = client.get(TASK_ID);
    const getCommand = supervisor.commands.at(-1)!;
    expect(getCommand).toMatchObject({ task_id: TASK_ID, type: "history.get" });
    supervisor.emit({
      detail: DETAIL,
      request_id: getCommand.request_id,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.got",
    });
    await expect(getting).resolves.toEqual(DETAIL);
  });

  it("cancels Utility work on timeout or caller abort and ignores late events", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();

    const listing = client.list(QUERY);
    const listCommand = supervisor.commands.at(-1)!;
    timer.runNext();
    await expect(listing).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
    expect(supervisor.commands).toEqual([listCommand, listCommand]);
    supervisor.emit(listed(listCommand.request_id));

    const controller = new AbortController();
    const getting = client.get(TASK_ID, controller.signal);
    const getCommand = supervisor.commands.at(-1)!;
    controller.abort();
    await expect(getting).rejects.toMatchObject({
      code: "TASK_CANCELLED",
      retryable: true,
    });
    expect(supervisor.commands.slice(-2)).toEqual([getCommand, getCommand]);
  });

  it("sends private export grants with the extended mutation timeout", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();

    const exporting = client.exportTask(EXPORT_GRANT);
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      grant: EXPORT_GRANT,
      request_id: "history_request_0001",
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.export",
    });
    expect(timer.scheduled.at(-1)?.delayMs).toBe(5 * 60 * 1_000);
    supervisor.emit({
      request_id: command.request_id,
      result: EXPORT_RESULT,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.exported",
    });

    await expect(exporting).resolves.toEqual(EXPORT_RESULT);
  });

  it("sends private video save grants with the extended mutation timeout", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();

    const saving = client.saveVideo(VIDEO_SAVE_GRANT);
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      grant: VIDEO_SAVE_GRANT,
      request_id: "history_request_0001",
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.save-video",
    });
    expect(timer.scheduled.at(-1)?.delayMs).toBe(5 * 60 * 1_000);
    supervisor.emit({
      request_id: "history_request_unknown",
      result: VIDEO_SAVE_RESULT,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.video-saved",
    });
    supervisor.emit({
      request_id: command.request_id,
      result: VIDEO_SAVE_RESULT,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.video-saved",
    });

    await expect(saving).resolves.toEqual(VIDEO_SAVE_RESULT);
  });

  it("routes task deletion through one correlated mutation request", async () => {
    const { client, supervisor } = harness();
    supervisor.generationReady();

    const deleting = client.deleteTask(TASK_ID);
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({ task_id: TASK_ID, type: "history.delete" });
    supervisor.emit({
      request_id: command.request_id,
      result: DELETE_RESULT,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.deleted",
    });

    await expect(deleting).resolves.toEqual(DELETE_RESULT);
  });

  it("rejects pending work on Utility restart and waits for the next generation", async () => {
    const { client, supervisor } = harness();
    supervisor.generationReady();
    const listing = client.list(QUERY);

    supervisor.generationDisposed();
    await expect(listing).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
    await expect(client.get(TASK_ID)).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });

    supervisor.generationReady();
    const getting = client.get(TASK_ID);
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({
      detail: DETAIL,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "history.got",
    });
    await expect(getting).resolves.toEqual(DETAIL);
  });

  it("rejects reused IDs and bounds the lifetime-issued request set", async () => {
    const duplicate = harness(["history_request_same", "history_request_same"]);
    duplicate.supervisor.generationReady();
    const first = duplicate.client.list(QUERY);
    duplicate.supervisor.emit(listed(duplicate.supervisor.commands.at(-1)!.request_id));
    await first;
    await expect(duplicate.client.list(QUERY)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      retryable: false,
    });

    const ids = Array.from(
      { length: 4_097 },
      (_, index) => `history_request_${index.toString(36).padStart(4, "0")}`,
    );
    const bounded = harness(ids);
    bounded.supervisor.generationReady();
    for (let index = 0; index < 4_096; index += 1) {
      const request = bounded.client.list(QUERY);
      bounded.supervisor.emit(listed(bounded.supervisor.commands.at(-1)!.request_id));
      await request;
    }
    await expect(bounded.client.list(QUERY)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      retryable: false,
    });
  });

  it("disposal rejects pending work and clears every listener and timer", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();
    const listing = client.list(QUERY);

    client.dispose();
    client.dispose();

    await expect(listing).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
    expect(supervisor.disposedListeners.size).toBe(0);
    expect(supervisor.eventListeners.size).toBe(0);
    expect(supervisor.readyListeners.size).toBe(0);
    expect(timer.scheduled.every(({ cleared }) => cleared)).toBe(true);
  });
});
