import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createStandardInput,
  DefaultTaskCoordinator,
  type PipelineExecutionOutcome,
} from "@onepix/application";
import type { BatchSummaryStore } from "@onepix/application/batch";
import {
  pipelineRequestSchema,
  taskRunSchema,
  templateBundleRefSchema,
  type TaskEventRecordV1,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";
import type {
  CredentialRef,
  ProviderConfigSnapshot,
  ProviderProfileId,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  verifyProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import {
  FsProviderSnapshotStore,
  FsTaskStore,
} from "@onepix/persistence";
import { describe, expect, it } from "vitest";

import { DesktopAgentExecutionStartPort } from
  "../src/utility/agent/execution-start-port.js";
import {
  createUtilityBatchService,
  type UtilityBatchProgressObserver,
} from "../src/utility/batch/service.js";
import {
  ProviderRemovalReservationBarrier,
  ProviderRetainedReferenceIndex,
} from
  "../src/utility/provider/profile-references.js";

class ManualTimer {
  readonly callbacks = new Map<number, () => void>();
  #sequence = 0;

  clearTimeout(handle: unknown): void {
    this.callbacks.delete(Number(handle));
  }

  setTimeout(callback: () => void): number {
    const handle = ++this.#sequence;
    this.callbacks.set(handle, callback);
    return handle;
  }

  fire(handle: number): void {
    const callback = this.callbacks.get(handle);
    this.callbacks.delete(handle);
    callback?.();
  }
}

const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const OTHER_PROFILE_ID =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;
const CREDENTIAL_REF =
  "credential_01j00000000000000000000000" as CredentialRef;
const TASK_ID = "task_retained_provider" as TaskId;
const ACTIVE_TASK_ID = "task_active_provider" as TaskId;

const PROFILE = {
  ...createProfileFromTemplate({
    alias: "Production",
    profile_id: PROFILE_ID,
    template_id: "openai-compatible",
  }),
  credential_ref: CREDENTIAL_REF,
};
const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [PROFILE],
  revision: 1,
  agent_defaults: {},
  schema_version: 6,
});
const DEFAULT_TEMPLATE = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.1080x1920.reference-test",
  version: "1.0.0",
});

function run(taskId: TaskId, status: TaskRunV1["status"]): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: "2026-08-15T00:00:00.000Z",
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    ...(status === "awaiting_review" ? {
      review: {
        artifacts: [],
        checkpoint_digest: "a".repeat(64),
        phase_id: "phase_waiting_for_review",
        request_digest: "b".repeat(64),
        schema_version: 1,
        stage: "rough_cut",
        work: { id: "work_waiting_for_review", revision: 1 },
      },
    } : {}),
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: "2026-08-15T00:00:00.000Z",
  });
}

function indexHarness(options: {
  readonly load?: (taskId: TaskId) => Promise<ProviderConfigSnapshot | undefined>;
  readonly runs?: readonly TaskRunV1[];
}) {
  const loaded: TaskId[] = [];
  const runs = new Map((options.runs ?? []).map((value) => [value.task_id, value]));
  const taskRuns = {
    async listTaskIds() {
      return [...runs.keys()];
    },
    async loadRun(taskId: TaskId) {
      return runs.get(taskId);
    },
  };
  const references = new ProviderRetainedReferenceIndex({
    snapshots: {
      async loadForTask(taskId: TaskId) {
        loaded.push(taskId);
        return options.load?.(taskId) ?? SNAPSHOT;
      },
    },
    taskRuns,
  });
  return { loaded, references };
}

describe("ProviderRetainedReferenceIndex", () => {
  it("retains a credential while its original task is waiting for review", async () => {
    const harness = indexHarness({ runs: [run(TASK_ID, "awaiting_review")] });
    await expect(harness.references.hasCredentialReferences(CREDENTIAL_REF, []))
      .resolves.toBe(true);
    await expect(harness.references.hasCredentialReferences(
      "credential_01j00000000000000000000009" as CredentialRef,
      [],
    )).resolves.toBe(false);
  });

  it("protects the separate catalog credential in both active and retained snapshots", async () => {
    const catalogRef = "credential_01j00000000000000000000009" as CredentialRef;
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [{ ...createProfileFromTemplate({ alias: "Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" }), model_catalog_credential_ref: catalogRef }] });
    const harness = indexHarness({ load: async () => snapshot, runs: [run(TASK_ID, "interrupted")] });
    await expect(harness.references.hasCredentialReferences(catalogRef, [])).resolves.toBe(true);
    const barrier = new ProviderRemovalReservationBarrier({ nextReservationId: () => "provider_removal_01j00000000000000000000000", reservationTimeoutMs: 1000, timer: new ManualTimer(), references: { hasCredentialReferences: async () => false, hasProfileReferences: async () => false } });
    const release = barrier.trackSnapshot(snapshot);
    await expect(barrier.reserveCredential(catalogRef, [])).resolves.toMatchObject({ referenced: true });
    release();
  });
  it("renews only the matching live lease and ignores a queued stale expiry", async () => {
    const timer = new ManualTimer();
    const reservationIds = [
      "provider_removal_01j00000000000000000000000",
      "provider_removal_01j00000000000000000000001",
    ];
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => reservationIds.shift()!,
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer,
    });

    const first = await barrier.reserveProfile(PROFILE_ID, []);
    const firstExpiry = timer.callbacks.get(1)!;
    barrier.renew(first.reservation_id!);
    firstExpiry();
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );

    barrier.release(first.reservation_id!);
    expect(() => barrier.renew(first.reservation_id!)).toThrowError(
      expect.objectContaining({
        code: "PROVIDER_REMOVAL_RESERVATION_INVALID",
      }),
    );
    const second = await barrier.reserveProfile(PROFILE_ID, []);
    expect(second.reservation_id).toBe(
      "provider_removal_01j00000000000000000000001",
    );
    expect(() => barrier.renew(first.reservation_id!)).toThrowError(
      expect.objectContaining({
        code: "PROVIDER_REMOVAL_RESERVATION_INVALID",
      }),
    );
    barrier.release(second.reservation_id!);
  });

  it("expires a live lease after the heartbeat stops", async () => {
    const timer = new ManualTimer();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer,
    });

    await barrier.reserveProfile(PROFILE_ID, []);
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrow();
    timer.fire(1);
    expect(() => barrier.renew(
      "provider_removal_01j00000000000000000000000",
    )).toThrowError(expect.objectContaining({
      code: "PROVIDER_REMOVAL_RESERVATION_INVALID",
    }));
    const release = barrier.trackSnapshot(SNAPSHOT);
    release();
  });

  it("expires but does not reopen a protected destructive-operation gate", async () => {
    const timer = new ManualTimer();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer,
    });
    const reserved = await barrier.reserveProfile(PROFILE_ID, []);
    barrier.protect(reserved.reservation_id!);
    expect(() => barrier.assertProtected(reserved.reservation_id!)).not.toThrow();

    timer.fire(1);
    expect(() => barrier.renew(reserved.reservation_id!)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVATION_INVALID" }),
    );
    expect(() => barrier.protect(reserved.reservation_id!)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVATION_INVALID" }),
    );
    expect(() => barrier.assertProtected(reserved.reservation_id!)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVATION_INVALID" }),
    );
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );

    barrier.release(reserved.reservation_id!);
    expect(() => barrier.release(reserved.reservation_id!)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVATION_INVALID" }),
    );
    const release = barrier.trackSnapshot(SNAPSHOT);
    release();
  });

  it("cleans a protected reservation when its Utility owner epoch is disposed", async () => {
    const timer = new ManualTimer();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer,
    });
    const reserved = await barrier.reserveProfile(PROFILE_ID, []);
    barrier.protect(reserved.reservation_id!);

    barrier.dispose();
    expect(timer.callbacks.size).toBe(0);
    expect(() => barrier.release(reserved.reservation_id!)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVATION_INVALID" }),
    );
  });

  it("closes the retain/credential gate before checking and holds it until release", async () => {
    const checking = Promise.withResolvers<boolean>();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => checking.promise,
      },
      reservationTimeoutMs: 5_000,
      timer: {
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
      },
    });

    const reserving = barrier.reserveProfile(PROFILE_ID, []);
    await Promise.resolve();
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );
    expect(() => barrier.trackCredential(CREDENTIAL_REF)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );

    checking.resolve(false);
    const reservation = await reserving;
    expect(reservation).toEqual({
      referenced: false,
      reservation_id: "provider_removal_01j00000000000000000000000",
    });
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrow();

    barrier.release(reservation.reservation_id!);
    const releaseSnapshot = barrier.trackSnapshot(SNAPSHOT);
    const releaseCredential = barrier.trackCredential(CREDENTIAL_REF);
    releaseSnapshot();
    releaseCredential();
  });

  it.each(["ordinary", "agent", "batch"] as const)(
    "discovers a retained %s task from authoritative artifacts before restart",
    async (origin) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-references-"));
      try {
        const tasks = new FsTaskStore(root);
        const snapshots = new FsProviderSnapshotStore(root, {
          verify: verifyProviderConfigSnapshot,
        });
        let startedTaskId: TaskId | undefined;
        let releaseExecution: (() => void) | undefined;
        let journalSequence = 0;
        const started = Promise.withResolvers<void>();
        const coordinator = new DefaultTaskCoordinator({
          clock: { now: () => new Date("2026-08-15T00:00:00.000Z") },
          eventJournal: {
            async append(taskId, payload) {
              return {
                ...payload,
                journal_sequence: journalSequence++,
                schema_version: 1,
                task_id: taskId,
              } as TaskEventRecordV1;
            },
            async read() { return []; },
          },
          execution: {
            async cancel() {}, async interrupt() { throw Error("Unexpected targeted interruption"); },
            async resume() {
              throw new Error("The fixture does not resume");
            },
            async start(taskId): Promise<PipelineExecutionOutcome> {
              startedTaskId = taskId;
              await snapshots.saveForTask(taskId, SNAPSHOT);
              started.resolve();
              await new Promise<void>((resolve) => {
                releaseExecution = resolve;
              });
              return {
                error: {
                  code: "WORKFLOW_FAILED",
                  message: "Task failed",
                  retryable: false,
                },
                status: "failed",
              };
            },
          },
          publisher: { async publish() {} },
          taskStore: tasks,
        });
        const standard = createStandardInput({
          mode: "fixed",
          schema_version: 2,
          speech: {
            mode: "direct",
            selection: {
              model_id: PROFILE.models[0]!.model_id,
              profile_id: PROFILE_ID,
              provider_id: PROFILE.provider_id,
            },
          },
          text: "Retain the exact provider snapshot.",
          text_selection: {
            model_id: PROFILE.models[0]!.model_id,
            profile_id: PROFILE_ID,
            provider_id: PROFILE.provider_id,
          },
          visual: {
            model_id: PROFILE.models[0]!.model_id,
            profile_id: PROFILE_ID,
            provider_id: PROFILE.provider_id,
          },
        }, { defaultTemplate: DEFAULT_TEMPLATE });
        const request = pipelineRequestSchema.parse({
          input: standard,
          pipeline_id: "standard",
          pipeline_version: "1.0.0",
          schema_version: 1,
        });
        let completion: Promise<unknown>;

        if (origin === "ordinary") {
          completion = coordinator.start("task_ordinary_retained" as TaskId, request);
        } else if (origin === "agent") {
          const agent = new DesktopAgentExecutionStartPort({
            batches: { async start() {} },
            tasks: coordinator,
            workspace: {
              async bindBeforeStart() {},
              ownsRollback(_value: unknown): _value is object {
                return false;
              },
              async retryRollback() {
                throw new Error("The fixture has no workspace rollback");
              },
            },
          });
          completion = agent.start({ input: standard, kind: "standard" }, {
            approval: {
              approval_id: "approval-provider-retention-test",
              budget: {
                max_approval_points: 0,
                max_cost_microunits: 0,
                max_time_ms: 60_000,
                max_tool_calls: 1,
              },
              bundle_digest: "a".repeat(64),
            },
            idempotency_key: "a".repeat(64),
            provider_invocation_scope: "agent-interactive",
          });
        } else {
          const summaries: BatchSummaryStore = { async save() {} };
          const observer: UtilityBatchProgressObserver = {
            itemSettled() {},
            itemStarted() {},
            summaryReady() {},
          };
          const batch = createUtilityBatchService({
            coordinator,
            defaultTemplate: DEFAULT_TEMPLATE,
            providerSnapshots: {
              retainForTasks: () => Object.freeze({ release() {} }),
            },
            runIndex: { async put() {} },
            summaries,
            taskStore: tasks,
          });
          if ("mode" in standard.visual) {
            throw new TypeError("Expected an exact visual selection");
          }
          completion = batch.execute({
            batchId: "task_batch_retained" as TaskId,
            childTaskIds: ["task_batch_child_retained" as TaskId],
            input: {
              configuration: {
                n_scenes: 3,
                speech: standard.speech,
                text_selection: standard.text_selection,
                visual: {
                  ...standard.visual,
                  max_prompt_words: 60,
                  min_prompt_words: 30,
                },
              },
              schema_version: 2,
              topics: ["retained child"],
            },
          }, new AbortController().signal, observer);
        }

        await started.promise;
        if (origin === "ordinary") {
          releaseExecution?.();
          await completion;
        }

        const references = new ProviderRetainedReferenceIndex({
          snapshots,
          taskRuns: tasks,
        });
        await expect(references.hasProfileReferences(PROFILE_ID, []))
          .resolves.toBe(true);
        await expect(references.hasCredentialReferences(CREDENTIAL_REF, []))
          .resolves.toBe(true);

        releaseExecution?.();
        await completion;
        expect(startedTaskId).toBeDefined();
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  it("unions runtime-active and recoverable tasks and stops on exact references", async () => {
    const harness = indexHarness({
      runs: [
        run("task_completed" as TaskId, "completed"),
        run(TASK_ID, "interrupted"),
      ],
    });

    await expect(harness.references.hasProfileReferences(
      PROFILE_ID,
      [ACTIVE_TASK_ID],
    )).resolves.toBe(true);
    await expect(harness.references.hasCredentialReferences(
      CREDENTIAL_REF,
      [ACTIVE_TASK_ID],
    )).resolves.toBe(true);
    expect(harness.loaded).not.toContain("task_completed");
    expect(harness.loaded.length).toBeLessThanOrEqual(2);
  });

  it.each(["pending", "running", "failed", "interrupted"] as const)(
    "retains %s task snapshots and excludes only completed/cancelled",
    async (status) => {
      const retained = indexHarness({ runs: [run(TASK_ID, status)] });
      await expect(retained.references.hasProfileReferences(PROFILE_ID, []))
        .resolves.toBe(true);

      for (const terminal of ["completed", "cancelled"] as const) {
        const ignored = indexHarness({ runs: [run(TASK_ID, terminal)] });
        await expect(ignored.references.hasProfileReferences(PROFILE_ID, []))
          .resolves.toBe(false);
        expect(ignored.loaded).toEqual([]);
      }
    },
  );

  it("fails closed on corrupt index, missing snapshots, and unreadable snapshots", async () => {
    const corruptIndex = new ProviderRetainedReferenceIndex({
      snapshots: { async loadForTask() { return SNAPSHOT; } },
      taskRuns: {
        async listTaskIds() { throw new Error("/private/tasks/index.json"); },
        async loadRun() { return undefined; },
      },
    });
    await expect(corruptIndex.hasProfileReferences(OTHER_PROFILE_ID, []))
      .resolves.toBe(true);

    const unknownStatus = indexHarness({
      runs: [{ ...run(TASK_ID, "failed"), status: "future" } as never],
    });
    await expect(unknownStatus.references.hasProfileReferences(
      OTHER_PROFILE_ID,
      [],
    )).resolves.toBe(true);
    expect(unknownStatus.loaded).toEqual([]);

    const missing = indexHarness({
      load: async () => undefined,
      runs: [run(TASK_ID, "interrupted")],
    });
    await expect(missing.references.hasProfileReferences(OTHER_PROFILE_ID, []))
      .resolves.toBe(true);

    const unreadable = indexHarness({
      load: async () => { throw new Error("retained-secret /private/task"); },
      runs: [run(TASK_ID, "failed")],
    });
    await expect(unreadable.references.hasCredentialReferences(
      "credential_01j00000000000000000000009" as CredentialRef,
      [],
    )).resolves.toBe(true);
  });
});
