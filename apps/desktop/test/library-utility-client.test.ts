import {
  rendererLibraryDetailSchema,
  rendererLibraryPageSchema,
  type RendererLibraryListQueryV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import { LibraryServiceError } from "@onepix/library-management";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  LibraryUtilityClient,
  type LibraryUtilityClientSupervisor,
  type LibraryUtilityClientTimer,
} from "../src/main/library-utility-client.js";
import {
  createUtilityRuntime,
  type UtilityPort,
} from "../src/utility/runtime.js";

const TIMESTAMP = "2026-08-12T09:00:00.000Z";
const QUERY: RendererLibraryListQueryV1 = {
  kind: "memory",
  limit: 20,
  offset: 0,
};
const RECORD = {
  content: "Keep responses concise.",
  created_at: TIMESTAMP,
  id: "memory.preferences",
  kind: "memory" as const,
  name: "Preferences",
  origin: "human-created" as const,
  revision: 2,
  schema_version: 1 as const,
  scope: { kind: "global" as const },
  status: "active" as const,
  updated_at: TIMESTAMP,
};
const PAGE = rendererLibraryPageSchema.parse({
  items: [{
    display_name: "Preferences",
    id: RECORD.id,
    kind: RECORD.kind,
    origin: RECORD.origin,
    revision: RECORD.revision,
    schema_version: 1,
    scope: RECORD.scope,
    status: RECORD.status,
    updated_at: RECORD.updated_at,
  }],
  schema_version: 1,
  total: 1,
});
const DETAIL = rendererLibraryDetailSchema.parse({
  audit: [],
  record: RECORD,
  schema_version: 1,
});
const APPLIED = {
  record: RECORD,
  schema_version: 1 as const,
  status: "applied" as const,
};
const PENDING = [{
  actor: "agent" as const,
  approval_id: "approval.preference",
  created_at: TIMESTAMP,
  expected_revision: 2,
  expires_at: "2026-08-12T10:00:00.000Z",
  operation: "delete" as const,
  record_id: RECORD.id,
  schema_version: 1 as const,
}];

class ManualTimer implements LibraryUtilityClientTimer {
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

class FakeSupervisor implements LibraryUtilityClientSupervisor {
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
  `library_request_${"a".repeat(26)}`,
  `library_request_${"b".repeat(26)}`,
  `library_request_${"c".repeat(26)}`,
]) {
  const supervisor = new FakeSupervisor();
  const timer = new ManualTimer();
  let index = 0;
  const client = new LibraryUtilityClient({
    clock: { now: () => new Date(TIMESTAMP) },
    nextRequestId: () => ids[index++] ?? ids.at(-1)!,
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
    type: "library.listed",
  };
}

describe("LibraryUtilityClient", () => {
  it("waits for a ready generation and uses 30-second correlated reads", async () => {
    const { client, supervisor, timer } = harness();
    await expect(client.list(QUERY)).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });

    supervisor.generationReady();
    const listing = client.list(QUERY);
    const command = supervisor.commands.at(-1)!;
    expect(command).toEqual({
      query: QUERY,
      request_id: `library_request_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.list",
    });
    expect(timer.scheduled.at(-1)?.delayMs).toBe(30_000);
    supervisor.emit(listed(`library_request_${"z".repeat(26)}`));
    supervisor.emit(listed(command.request_id));
    supervisor.emit(listed(command.request_id));
    await expect(listing).resolves.toEqual(PAGE);

    const getting = client.get(RECORD.id);
    const getCommand = supervisor.commands.at(-1)!;
    supervisor.emit({
      detail: DETAIL,
      request_id: getCommand.request_id,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.got",
    });
    await expect(getting).resolves.toEqual(DETAIL);

    const pending = client.pending();
    const pendingCommand = supervisor.commands.at(-1)!;
    expect(pendingCommand).toMatchObject({ type: "library.pending" });
    supervisor.emit({
      approvals: PENDING,
      request_id: pendingCommand.request_id,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.pending-listed",
    });
    await expect(pending).resolves.toEqual(PENDING);
  });

  it("uses five-minute timeouts for every mutation and correlates response types", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();
    const mutation = client.mutate({
      expected_revision: 2,
      operation: "disable",
      record_id: RECORD.id,
      schema_version: 1,
    });
    const mutateCommand = supervisor.commands.at(-1)!;
    expect(timer.scheduled.at(-1)?.delayMs).toBe(5 * 60_000);
    supervisor.emit({
      request_id: mutateCommand.request_id,
      result: APPLIED,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.approved",
    });
    await expect(mutation).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      retryable: false,
    });

    const approval = client.approve("library_approval_request");
    const approveCommand = supervisor.commands.at(-1)!;
    expect(timer.scheduled.at(-1)?.delayMs).toBe(5 * 60_000);
    supervisor.emit({
      request_id: approveCommand.request_id,
      result: APPLIED,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.approved",
    });
    await expect(approval).resolves.toEqual(APPLIED);
  });

  it("rejects timeout, caller abort, generation disposal, and all stale events", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();
    const listing = client.list(QUERY);
    const listCommand = supervisor.commands.at(-1)!;
    timer.runNext();
    await expect(listing).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
    supervisor.emit(listed(listCommand.request_id));

    const controller = new AbortController();
    const getting = client.get(RECORD.id, controller.signal);
    const getCommand = supervisor.commands.at(-1)!;
    controller.abort();
    await expect(getting).rejects.toMatchObject({
      code: "TASK_CANCELLED",
      retryable: true,
    });
    supervisor.emit({
      detail: DETAIL,
      request_id: getCommand.request_id,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.got",
    });

    const history = client.history(RECORD.id);
    supervisor.generationDisposed();
    await expect(history).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
    await expect(client.list(QUERY)).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
  });

  it("maps only sanitized matching failures and disposes all owned resources", async () => {
    const { client, supervisor, timer } = harness();
    supervisor.generationReady();
    const denying = client.deny("library_approval_request");
    const command = supervisor.commands.at(-1)!;
    supervisor.emit({
      error: { code: "APPROVAL_FAILED", retryable: false },
      operation: "deny",
      request_id: command.request_id,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.failed",
    });
    await expect(denying).rejects.toMatchObject({
      code: "APPROVAL_FAILED",
      message: "Library request failed",
      retryable: false,
    });

    const pending = client.list(QUERY);
    client.dispose();
    client.dispose();
    await expect(pending).rejects.toMatchObject({
      code: "TASK_INTERRUPTED",
      retryable: true,
    });
    expect(supervisor.disposedListeners.size).toBe(0);
    expect(supervisor.eventListeners.size).toBe(0);
    expect(supervisor.readyListeners.size).toBe(0);
    expect(timer.scheduled.every(({ cleared }) => cleared)).toBe(true);
  });

  it("caps active requests at 64 without dispatching the 65th", async () => {
    const ids = Array.from({ length: 65 }, (_, index) =>
      `library_request_${index.toString(36).padStart(26, "0")}`
    );
    const { client, supervisor } = harness(ids);
    supervisor.generationReady();
    const requests = Array.from({ length: 65 }, () => client.list(QUERY));

    await expect(requests[64]).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      retryable: false,
    });
    expect(supervisor.commands).toHaveLength(64);
    const first = supervisor.commands[0]!;
    supervisor.emit(listed(first.request_id));
    await expect(requests[0]).resolves.toEqual(PAGE);

    client.dispose();
    await Promise.allSettled(requests.slice(1, 64));
  });
});

class RuntimePort implements UtilityPort {
  readonly events: UtilityEvent[] = [];
  listener: ((value: unknown) => void) | undefined;

  onMessage(listener: (value: unknown) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = undefined;
    };
  }

  postMessage(message: UtilityEvent): void {
    this.events.push(message);
  }

  send(command: UtilityCommand): void {
    this.listener?.(command);
  }
}

describe("Utility library ownership", () => {
  it("wires the one production LibraryManagementService into the runtime", () => {
    const source = readFileSync(
      new URL("../src/utility/index.ts", import.meta.url),
      "utf8",
    );

    expect(source.match(/new LibraryManagementService\(/gu)).toHaveLength(1);
    expect(source).toMatch(
      /createUtilityRuntime\([\s\S]*?libraryService:\s*requireLibraryManagementService\(libraryManagementService\)/u,
    );
  });

  it("routes every operation through the one injected service and projects events", async () => {
    const calls: string[] = [];
    const service = {
      async approve() {
        calls.push("approve");
        return APPLIED;
      },
      async deny() {
        calls.push("deny");
        return { denied: true as const };
      },
      async get() {
        calls.push("get");
        return RECORD;
      },
      async history() {
        calls.push("history");
        return [];
      },
      async list() {
        calls.push("list");
        return [RECORD];
      },
      async mutate() {
        calls.push("mutate");
        return APPLIED;
      },
      async pendingApprovals() {
        calls.push("pending");
        return PENDING;
      },
    };
    const port = new RuntimePort();
    createUtilityRuntime(port, { now: () => new Date(TIMESTAMP) }, {
      libraryService: service,
    });
    const metadata = {
      schema_version: 1 as const,
      timestamp: TIMESTAMP,
    };
    const commands = [
      { ...metadata, query: QUERY, request_id: `library_request_${"d".repeat(26)}`, type: "library.list" as const },
      { ...metadata, record_id: RECORD.id, request_id: `library_request_${"e".repeat(26)}`, type: "library.get" as const },
      {
        ...metadata,
        request: {
          expected_revision: 2,
          operation: "disable" as const,
          record_id: RECORD.id,
          schema_version: 1 as const,
        },
        request_id: `library_request_${"f".repeat(26)}`,
        type: "library.mutate" as const,
      },
      { ...metadata, approval_id: "library_approval_request", request_id: `library_request_${"g".repeat(26)}`, type: "library.approve" as const },
      { ...metadata, approval_id: "library_approval_request", request_id: `library_request_${"h".repeat(26)}`, type: "library.deny" as const },
      { ...metadata, record_id: RECORD.id, request_id: `library_request_${"i".repeat(26)}`, type: "library.history" as const },
      { ...metadata, request_id: `library_request_${"l".repeat(26)}`, type: "library.pending" as const },
    ] satisfies UtilityCommand[];
    for (const command of commands) port.send(command);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls.filter((call) => call === "get")).toHaveLength(1);
    expect(calls.filter((call) => call !== "get").sort()).toEqual([
      "approve",
      "deny",
      "history",
      "history",
      "list",
      "mutate",
      "pending",
    ]);
    expect(port.events.filter(({ type }) => type.startsWith("library.")).map(({ type }) => type).sort())
      .toEqual([
        "library.approved",
        "library.denied",
        "library.got",
        "library.history-listed",
        "library.listed",
        "library.mutated",
        "library.pending-listed",
      ].sort());
  });

  it("derives human records inside Utility and never leaks service diagnostics", async () => {
    const received: unknown[] = [];
    const service = {
      async approve() { throw new LibraryServiceError("approval_error"); },
      async deny() { return { denied: true as const }; },
      async get() { return RECORD; },
      async history() { return []; },
      async list() { return [RECORD]; },
      async mutate(command: unknown) {
        received.push(command);
        return APPLIED;
      },
      async pendingApprovals() { return []; },
    };
    const port = new RuntimePort();
    createUtilityRuntime(port, { now: () => new Date(TIMESTAMP) }, {
      libraryService: service,
    });
    port.send({
      request: {
        expected_revision: null,
        operation: "upsert",
        record: {
          content: "Remember the language.",
          kind: "memory",
          name: "Language",
          scope: { kind: "global" },
        },
        record_id: "memory.language",
        schema_version: 1,
      },
      request_id: `library_request_${"j".repeat(26)}`,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.mutate",
    });
    port.send({
      approval_id: "library_approval_request",
      request_id: `library_request_${"k".repeat(26)}`,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.approve",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(received).toEqual([expect.objectContaining({
      actor: "human",
      operation: "upsert",
      record: expect.objectContaining({
        id: "memory.language",
        origin: "human-created",
      }),
    })]);
    expect(received[0]).not.toHaveProperty("approval_id");
    const failed = port.events.find(({ type }) => type === "library.failed");
    expect(failed).toMatchObject({
      error: { code: "APPROVAL_FAILED", retryable: false },
      operation: "approve",
      type: "library.failed",
    });
    expect(JSON.stringify(failed)).not.toMatch(/\/Users|private|approval_error/u);
  });

  it("caps active Utility operations at 64 while existing work can finish", async () => {
    let resolveLists!: (records: readonly typeof RECORD[]) => void;
    const pendingLists = new Promise<readonly typeof RECORD[]>((resolve) => {
      resolveLists = resolve;
    });
    let listCalls = 0;
    const service = {
      async approve() { return APPLIED; },
      async deny() { return { denied: true as const }; },
      async get() { return RECORD; },
      async history() { return []; },
      list() {
        listCalls += 1;
        return pendingLists;
      },
      async mutate() { return APPLIED; },
      async pendingApprovals() { return []; },
    };
    const port = new RuntimePort();
    createUtilityRuntime(port, { now: () => new Date(TIMESTAMP) }, {
      libraryService: service,
    });
    const command = (index: number): UtilityCommand => ({
      query: QUERY,
      request_id: `library_request_${index.toString(36).padStart(26, "0")}`,
      schema_version: 1,
      timestamp: TIMESTAMP,
      type: "library.list",
    });
    for (let index = 0; index < 64; index += 1) {
      port.send(command(index));
    }
    port.send(command(0));
    port.send(command(64));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(listCalls).toBe(64);
    expect(port.events).toContainEqual(expect.objectContaining({
      error: { code: "STORAGE_FAILED", retryable: false },
      request_id: `library_request_${(64).toString(36).padStart(26, "0")}`,
      type: "library.failed",
    }));

    resolveLists([RECORD]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(port.events).toContainEqual(expect.objectContaining({
      request_id: `library_request_${(1).toString(36).padStart(26, "0")}`,
      type: "library.listed",
    }));
    expect(port.events).not.toContainEqual(expect.objectContaining({
      request_id: `library_request_${(0).toString(36).padStart(26, "0")}`,
      type: "library.listed",
    }));
  });
});
