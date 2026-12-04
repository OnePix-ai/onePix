import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { taskSessionSchema } from "@onepix/domain";
import { FilePlanningAttachmentStore, FileTaskSessionStore } from "@onepix/persistence";
import { completeStandaloneCreationAction, createStandaloneCreationHost } from "../src/standalone.js";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { prepareOnePixUserDataLayout } from "../src/internal/main/onepix-user-data-bootstrap.js";
import { AgentDocumentImportService } from "../src/internal/main/agent-document-import-service.js";
import { CreationTaskSessionService } from "../src/internal/utility/task-session/creation-service.js";
import { AgentUtilityService } from "../src/internal/utility/agent/service.js";
import { NativeFsGuardResolver, type ResolvedNativeFsGuardChild } from "../src/internal/native-fs-guard/resolver.js";
import { nativeFsGuardTarget } from "../src/internal/native-fs-guard/startup.js";
import { OwnedTaskCoordinator } from "../src/owned-task-coordinator.js";
import { NativeEvidenceJournal, runCleanupOwnerOperation } from "../../../tests/support/configuration-cleanup-native-evidence.js";

it("requires explicit host installation and never supplies a replacement user root",async()=>{
 const {standaloneInstallationSchema}=await import("../src/standalone.js");
 expect(standaloneInstallationSchema.safeParse({schema_version:1}).success).toBe(false);
 expect(standaloneInstallationSchema.safeParse({schema_version:1,onePixRoot:"relative/.onepix"}).success).toBe(false);
});

it("cancels host startup before creating the user layout or acquiring credentials", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "onepix-startup-aborted-")));
  const controller = new AbortController();
  const reason = Error("startup_cancelled");
  controller.abort(reason);
  const desktopCredentialStorage = vi.fn(async () => { throw Error("credential_storage_touched"); });
  try {
    await expect(createStandaloneCreationHost({
      schema_version: 1,
      onePixRoot: join(home, ".onepix"),
      resourcesRoot: resolve("resources"),
      nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard"),
      repositoryRoot: resolve("."),
      documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"),
      executionMode: "development",
    }, { startupSignal: controller.signal, desktopCredentialStorage })).rejects.toBe(reason);
    expect(desktopCredentialStorage).not.toHaveBeenCalled();
    expect(await readdir(home)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("advances a durable planning-ready reply once through its original host request", async () => {
  const task_session_id = `task_session_${"a".repeat(26)}`;
  const request = { schema_version: 1 as const, task_session_id, expected_revision: 4, idempotency_key: `task_session_operation_${"c".repeat(26)}` };
  const userEventId = `task_session_operation_${"b".repeat(26)}`;
  const waiting = { task_session_id, revision: 4, creation_planning_ready: { reply_sequence: 55, user_event_id: userEventId, request } } as TaskSessionDetailViewV1;
  const started = { ...waiting, revision: 5, creation_planning_ready: null, phase: "planning" as const };
  const dispatch = vi.fn();
  const read = vi.fn().mockResolvedValueOnce(waiting).mockResolvedValueOnce(started);
  expect(await completeStandaloneCreationAction(read, dispatch, userEventId)).toEqual(started);
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(request, waiting);
  expect(read).toHaveBeenCalledTimes(2);
  const noClaim = { ...started, creation_planning_ready: null };
  expect(await completeStandaloneCreationAction(async () => noClaim, dispatch, userEventId)).toBe(noClaim);
  expect(await completeStandaloneCreationAction(async () => waiting, dispatch, "older-user-event")).toBe(waiting);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

// These cases boot a real host against a fresh root before exercising admission.
const standaloneOwnerDeadlineMs = 90_000;
const standaloneOwnerDrainMs = 30_000;

it.each(["admitted", "missing", "foreign-scope"] as const)(
  "actual standalone task-bound generate admission reads fresh metadata: %s",
  async mode => {
    const evidenceRoot = resolve("test-results/native-evidence");
    await mkdir(evidenceRoot, { recursive: true });
    const home = await mkdtemp(join(evidenceRoot, "standalone-task-admission-" + mode + "-"));
    const journal = new NativeEvidenceJournal(home);
    const nativeErrors: unknown[] = [];
    type Terminal = Awaited<ReturnType<ResolvedNativeFsGuardChild["waitForClose"]>>;
    const observe = (promise: Promise<Terminal>): Promise<PromiseSettledResult<Terminal>> =>
      promise.then(value => ({ status: "fulfilled", value }), reason => ({ status: "rejected", reason }));
    type Original = {
      child: ResolvedNativeFsGuardChild;
      close: Promise<PromiseSettledResult<Terminal>>;
      exit: Promise<PromiseSettledResult<Terminal>>;
      closed: boolean;
      cancellation?: Promise<void>;
    };
    const originals: Original[] = [];
    const launches: Promise<ResolvedNativeFsGuardChild>[] = [];
    let knowledgeLeases = 0;
    let cancelling = false;
    const cancel = (row: Original): Promise<void> => row.cancellation ??= (async () => {
      if (row.closed) return;
      try { row.child.kill("SIGTERM"); } catch (error) { nativeErrors.push(error); }
      const escalation = setTimeout(() => {
        if (!row.closed) {
          try { row.child.kill("SIGKILL"); } catch (error) { nativeErrors.push(error); }
        }
      }, 1000);
      try { await Promise.all([row.exit, row.close]); }
      finally { clearTimeout(escalation); }
    })();
    const joinLaunches = async () => {
      let consumed = 0;
      while (consumed < launches.length) {
        const batch = launches.slice(consumed);
        consumed += batch.length;
        await Promise.allSettled(batch);
      }
    };
    const cancelOwned = async () => {
      cancelling = true;
      // Include launches still verifying their executable when cancellation arrived.
      const current = originals.map(cancel);
      await joinLaunches();
      await Promise.all([...current, ...originals.map(cancel)]);
    };
    const originalLaunch = NativeFsGuardResolver.prototype.launchForClient;
    const launch = vi.spyOn(NativeFsGuardResolver.prototype, "launchForClient")
      .mockImplementation(function (this: NativeFsGuardResolver, ...args) {
        if (args[2].argv.some(value => value.includes("knowledge-index-"))) knowledgeLeases++;
        const pending = (async () => {
          const child = await originalLaunch.apply(this, args);
          // Retain both original terminal promises BEFORE any journal registration await.
          const close = child.waitForClose();
          const exit = child.waitForExit();
          const row: Original = { child, close: observe(close), exit: observe(exit), closed: false };
          originals.push(row);
          void row.close.then(result => { if (result.status === "fulfilled") row.closed = true; });
          try {
            await journal.track({ argv: args[2].argv, cwd: process.cwd() }, child);
            if (cancelling) {
              await cancel(row);
              throw Error("standalone_fixture_owner_cancelled");
            }
            return child;
          } catch (error) {
            // Even failed evidence registration must close the exact launched child.
            nativeErrors.push(error);
            await cancel(row);
            throw error;
          }
        })();
        launches.push(pending);
        void pending.catch(() => undefined);
        return pending;
      });
    let host: Awaited<ReturnType<typeof createStandaloneCreationHost>> | undefined;
    let metadata: FileTaskSessionStore | undefined;
    let attachments: FilePlanningAttachmentStore | undefined;
    let armed = false;
    let detailReads = 0;
    let admitted = 0;
    const task = "task_session_" + "a".repeat(26);
    const trigger = {
      schema_version: 1 as const, task_session_id: task,
      idempotency_key: "task_session_operation_" + "c".repeat(26), expected_revision: 0,
    };
    const admissionStop = Error("controlled_standalone_admission_complete");
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw Error("network_not_authorized_by_admission_fixture");
    });
    const media = vi.spyOn(OwnedTaskCoordinator.prototype, "startWithAcceptance")
      .mockImplementation(() => { throw Error("media_not_authorized_by_admission_fixture"); });
    const plan = vi.spyOn(AgentUtilityService.prototype, "planForTask")
      .mockImplementation(async () => { throw Error("planning_not_authorized_by_admission_fixture"); });
    const generate = vi.spyOn(CreationTaskSessionService.prototype, "generate")
      .mockImplementation(async () => { throw Error("stop_before_creation_generate"); });
    const originalAdmit = AgentDocumentImportService.prototype.admitTaskGenerateRequest;
    const admission = vi.spyOn(AgentDocumentImportService.prototype, "admitTaskGenerateRequest")
      .mockImplementation(async function (this: AgentDocumentImportService, ...args) {
        // Keep the entire original importer: root/task checks, draft, seal and rechecks.
        const selection = await originalAdmit.apply(this, args);
        admitted++;
        expect(mode).toBe("admitted");
        if (!attachments || !metadata) throw Error("actual_stores_missing");
        expect(selection).toMatchObject({
          task_session_id: task, plan_operation_id: trigger.idempotency_key,
          scope: { kind: "global" }, receipts: [],
        });
        expect(selection.host_request).toEqual({
          schema_version: 1, kind: "task_session_generate", generate: trigger,
          workspace: { display_title: "CLI admission", output_policy: "global" },
        });
        expect(await attachments.getSelection(selection.owner_id, trigger.idempotency_key)).toEqual(selection);
        expect(await attachments.getOwner(selection.owner_id)).toMatchObject({
          task_session_id: task, scope: { kind: "global" },
        });
        expect(await metadata.get(task)).toMatchObject({
          task_session_id: task, output_policy: "global", revision: 0, phase: "draft",
        });
        expect(JSON.stringify(selection)).not.toContain("owner_token");
        // Only task-bound admission is in scope; do not dispatch planning or media.
        throw admissionStop;
      });
    const originalGet = CreationTaskSessionService.prototype.get;
    const detail = vi.spyOn(CreationTaskSessionService.prototype, "get")
      .mockImplementation(async function (this: CreationTaskSessionService, ...args) {
        const actual = await originalGet.apply(this, args);
        if (armed && args[0].task_session_id === task) {
          armed = false;
          detailReads++;
          if (!metadata) throw Error("actual_metadata_missing");
          const current = await metadata.get(task);
          if (!current) throw Error("seeded_task_missing");
          // Real metadata changes after the CLI detail read, before importer admission.
          if (mode === "missing") {
            expect(await metadata.remove(task, current.revision)).toBe(true);
          } else if (mode === "foreign-scope") {
            expect(await metadata.save({
              ...current, revision: current.revision + 1, output_policy: "project",
              project_id: "project_" + "f".repeat(26),
            }, current.revision)).toBe(true);
          }
        }
        return actual;
      });
    try {
      await runCleanupOwnerOperation({
        record: value => journal.record(value),
        cancelOwned,
        drain: async () => {
          await joinLaunches();
          // Joined original close is independent of exit-only journal evidence.
          const outcomes = await Promise.all(originals.flatMap(row => [row.exit, row.close]));
          const failures = [...nativeErrors, ...outcomes.flatMap(result =>
            result.status === "rejected" ? [result.reason] : [])];
          try { await journal.drain(); } catch (error) { failures.push(error); }
          if (failures.length) throw new AggregateError(failures, "Original standalone Native cleanup failed");
        },
      }, async signal => {
        try {
          const layout = await prepareOnePixUserDataLayout(home);
          signal.throwIfAborted();
          host = await createStandaloneCreationHost({
            schema_version: 1, onePixRoot: layout.root, resourcesRoot: resolve("resources"),
            nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", nativeFsGuardTarget(process.platform, process.arch)),
            repositoryRoot: resolve("."), documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"),
            executionMode: "development",
          }, { startupSignal: signal });
          signal.throwIfAborted();
          await journal.record({ event: "phase", phase: "standalone_host_ready" });
          expect(knowledgeLeases).toBe(0);
          metadata = new FileTaskSessionStore(layout.agentRoot);
          attachments = new FilePlanningAttachmentStore(layout.agentRoot);
          // Current-protocol metadata only; no create command, aggregate, journal or readiness seed.
          const seeded = taskSessionSchema.parse({
            schema_version: 1, task_session_id: task, kind: "agent", phase: "draft",
            revision: 0, display_title: "CLI admission", output_policy: "global",
            agent_session_ids: [], run_task_ids: [],
            agent_composition: { schema_version: 2, source_selections: { knowledge: [], skills: [], styles: [] } },
            created_at: "2026-10-10T00:00:00Z", updated_at: "2026-10-10T00:00:00Z",
          });
          expect(await metadata.save(seeded, null)).toBe(true);
          signal.throwIfAborted();
          armed = true;
          const original = host.execute({ command: "generate", input: trigger }, signal);
          if (mode === "admitted") {
            await expect(original).rejects.toBe(admissionStop);
            expect(admitted).toBe(1);
            expect(await metadata.get(task)).toEqual(seeded);
          } else {
            await expect(original).rejects.toThrow("planning_attachment_workspace_denied");
            expect(admitted).toBe(0);
            const after = await metadata.get(task);
            if (mode === "missing") expect(after).toBeUndefined();
            else expect(after).toMatchObject({
              revision: 1, project_id: "project_" + "f".repeat(26),
              output_policy: "project", phase: "draft",
            });
            expect(after?.current_planning_operation_id).toBeUndefined();
          }
          expect(detailReads).toBe(1);
          expect(admission).toHaveBeenCalledTimes(1);
          expect(generate).not.toHaveBeenCalled();
          expect(plan).not.toHaveBeenCalled();
          expect(network).not.toHaveBeenCalled();
          expect(media).not.toHaveBeenCalled();
          signal.throwIfAborted();
        } catch (error) {
          await cancelOwned();
          throw error;
        }
      }, {
        deadline_ms: standaloneOwnerDeadlineMs,
        shutdown: async () => { await host?.close(); },
      });
    } finally {
      detail.mockRestore();
      admission.mockRestore();
      generate.mockRestore();
      plan.mockRestore();
      media.mockRestore();
      network.mockRestore();
      launch.mockRestore();
    }
  },
  standaloneOwnerDeadlineMs + standaloneOwnerDrainMs,
);
