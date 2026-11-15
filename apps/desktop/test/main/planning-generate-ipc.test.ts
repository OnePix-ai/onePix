import { expect, test, vi } from "vitest";
import { join } from "node:path";
import { readFile, rename } from "node:fs/promises";
import { createHash } from "node:crypto";
import { recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import { agentAvailabilitySchema, taskSessionIpcChannels } from "@onepix/contracts";
import { AgentPlanningCoordinator } from "@onepix/agent-planning";
import { FileAgentSessionStore, FileDocumentStore, FilePlanningAttachmentStore, FileTaskSessionStore } from "@onepix/persistence";
import { AgentDocumentGrantReader, AgentDocumentImportService } from "../../src/main/agent-document-import-service.js";
import { TaskSessionIpcHandlers, type TaskSessionIpcClient } from "../../src/main/task-session-ipc-handlers.js";
import { resolvePlanningWorkspace } from "../../src/main/planning-workspace-resolution.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { AgentUtilityService } from "../../src/utility/agent/service.js";
import { DesktopPlanningGuidance } from "../../src/utility/resources/planning-guidance.js";
import type { ResolvedFrame } from "../../src/main/sender-policy.js";
import { installCleanupNativeEvidence } from "../../../../tests/support/configuration-cleanup-native-evidence.js";

test("actual Main generate seals the original task trigger and empty receipt selection before Utility forwarding", async () => {
  const h = await installCleanupNativeEvidence("main-generate-ipc");
  let handlers: TaskSessionIpcHandlers | undefined;
  let agent: AgentUtilityService | undefined;
  try {
    const root = join(h.path, "store");
    const metadata = new FileTaskSessionStore(root);
    const attachments = new FilePlanningAttachmentStore(root);
    const documents = new FileDocumentStore(root);
    const sessions = new FileAgentSessionStore(root);
    const unexpected = async (): Promise<never> => { throw Error("Unexpected effect"); };
    const clock = { now: () => new Date("2026-09-30T00:00:00Z") };
    const entry = new DesktopCreationEntry({
      root, metadata, clock,
      resources: { resolve: async () => ({ pages: [], stylePins: [], diagnostics: [] }) },
      workspaces: { load: async () => undefined },
      tasks: { loadRun: async () => undefined, loadMetadata: async () => undefined },
      artifacts: { list: async () => [], get: async () => undefined },
      kernel: { cancel: async () => undefined, startWithAcceptance: () => { throw Error("Unexpected media effect"); } },
      snapshots: { retainForTasks: unexpected },
    });
    const creator = new CreationTaskSessionService({
      entry, metadata, clock,
      planner: {
        approve: unexpected, cancel: unexpected, reject: unexpected,
        get: async id => agent?.getForTask(id),
        plan: async (request, signal, origin) => {
          if (!agent) throw Error("Actual planner unavailable");
          return agent.planForTask(request, signal, origin);
        },
        recoverGenerate: async (request, signal, origin) => {
          if (!agent) throw Error("Actual planner unavailable");
          return agent.recoverForGenerate(request, signal, origin);
        },
      },
    });
    const task = `task_session_${"a".repeat(26)}`;
    const detail = await creator.createAgent({
      schema_version: 1, task_session_id: task,
      idempotency_key: `task_session_operation_${"b".repeat(26)}`,
      display_title: "Film", output_policy: "global", initial_message: "Make a film",
      agent_composition: { schema_version: 3, source_selections: { knowledge: [], skills: [] } },
    });
    const main = new AgentDocumentImportService({
      attachments, documents,
      nextOwner: () => ({ owner_id: "generated", owner_token: "a".repeat(64) }),
      nextDocumentId: () => "unused", now: () => clock.now().toISOString(),
      resolveWorkspace: (request, signal) => resolvePlanningWorkspace({
        globalWorkspaceRoot: h.path, projects: { get: async () => undefined },
        tasks: metadata,
      }, request, signal),
      reader: new AgentDocumentGrantReader({
        dialog: { showOpenDialog: unexpected }, nextGrantId: () => `agent_grant_${"a".repeat(32)}`, now: () => Date.now(),
      }),
    });
    const forwarded: unknown[] = [];
    let dispatchActual = false;
    const client: TaskSessionIpcClient = {
      creationBudgetExpand: async () => { throw Error("Unrelated explicit budget control"); },
      creationNewIntent: unexpected, creationPolicy: unexpected, creationContinue: unexpected,
      creationEdit: unexpected, creationUndo: unexpected, creationRedo: unexpected, creationAssessment:vi.fn(),creationConfirmReview: unexpected,
      creationSeriesAdoption: unexpected,
      approve: unexpected, cancel: unexpected, createAgent: unexpected, createManual: unexpected,
      delete: unexpected, list: unexpected, reject: unexpected, send: unexpected, update: unexpected,
      subscribe: () => () => undefined,
      get: request => creator.get(request),
      generate: async request => {
        const selection = (request as unknown as { host_selection: any }).host_selection;
        expect(selection).toBeDefined();
        expect(await attachments.getSelection(selection.owner_id, request.idempotency_key)).toEqual(selection);
        forwarded.push(request);
        return dispatchActual ? creator.generate(request) : detail;
      },
    };
    const frame: ResolvedFrame = {
      detached: false, frameToken: "original", origin: "onepix://app", parent: null,
      processId: 1, routingId: 2, url: "onepix://app/index.html", isDestroyed: () => false,
      get top() { return frame; },
    };
    handlers = new TaskSessionIpcHandlers({
      appOrigin: "onepix://app", client, documentImport: main,
      frameResolver: { resolveCurrent: candidate => candidate === frame ? frame : undefined },
      senderLifecycle: { isDestroyed: () => false, onDestroyed: () => () => undefined, onNavigated: () => () => undefined },
    });
    handlers.activate();
    const event = { sender: { send: () => undefined }, senderFrame: frame };
    const trigger = { schema_version: 1, task_session_id: task, idempotency_key: `task_session_operation_${"c".repeat(26)}`, expected_revision: detail.revision };
    const route = handlers.routes.get(taskSessionIpcChannels.generate)!;
    expect(await route(event, trigger)).toMatchObject({ ok: true });
    expect(forwarded[0]).toMatchObject({ ...trigger, host_selection: {
      task_session_id: task, plan_operation_id: trigger.idempotency_key, receipts: [],
      host_request: { kind: "task_session_generate", generate: trigger, workspace: { display_title: "Film", output_policy: "global" } },
    } });
    expect(JSON.stringify(forwarded)).not.toContain("owner_token");
    expect(await route(event, trigger)).toMatchObject({ ok: true });
    expect(forwarded[1]).toEqual(forwarded[0]);
    expect(await route(event, { ...trigger, expected_revision: trigger.expected_revision + 1 })).toMatchObject({ ok: false });
    expect(forwarded).toHaveLength(2);

    const effects = { readiness: 0, defaults: 0, prepares: 0, models: 0 };
    let interruptAfterClaim = false;
    const coordinator = new AgentPlanningCoordinator({
      clock: { now: () => clock.now().toISOString() },
      ids: { nextSessionId: () => { throw Error("Must use original session identity"); } },
      sessions,
      preparer: { prepare: async (_goal, id) => {
        effects.prepares++;
        const original = await sessions.get(id);
        const admission = original?.planning_admission;
        expect(admission?.original_request.kind).toBe("task_session_generate");
        expect(admission?.submitted_goal.goal).toBe("Make a film");
        expect(admission?.submitted_goal_digest).not.toBe(admission?.host_selection.original_request_digest);
        const attempt = await entry.planning.getAttempt(trigger.idempotency_key);
        expect(attempt?.task_session_id).toBe(task);
        expect(await entry.planningOriginCurrent(attempt!)).toBe(true);
        throw Error("Controlled real Coordinator preparation stop");
      } },
      runtime: { plan: async () => { effects.models++; throw Error("Unexpected model"); } },
      normalizer: { normalize: unexpected }, validator: { validate: unexpected, revalidateBundle: unexpected },
      validation: { current: unexpected }, start: { start: unexpected, retryPending: unexpected },
      trace: { append: unexpected },
    });
    const guidance = new DesktopPlanningGuidance({
      attachments, documents, sessions, tasks: metadata, projectExists: async () => false,
      sources: () => { throw Error("Controlled preparer requires no catalog effects"); },
      signal: new AbortController().signal,
    });
    agent = new AgentUtilityService({
      sourceGuidance: guidance, coordinator, sessions, clock: { now: () => clock.now().toISOString() },
      documents: { deleteDocument: unexpected }, execution: { dispose: () => undefined },
      nextOwnerToken: () => `agt_owner_${"d".repeat(64)}`, publish: () => undefined,
      workspace: { capturePlan: unexpected },
      runtime: {
        availability: async () => {
          effects.readiness++;
          expect(await sessions.list()).toHaveLength(interruptAfterClaim ? 2 : 1);
          if (interruptAfterClaim) throw Error("Controlled interruption after original session CAS");
          return agentAvailabilitySchema.parse({ available: true, capability_defaults: {},
            capability_catalog: [{ alias: "Fixture", capabilities: ["text"], model_display_name: "Fixture", model_id: "fixture",
              profile_id: `provider_profile_${"0".repeat(26)}`, provider_display_name: "Fixture", provider_id: "deterministic" }],
          });
        },
        managedToolDefaults: async () => { effects.defaults++; expect(await sessions.list()).toHaveLength(1); return undefined; },
      },
    });
    dispatchActual = true;
    expect(await route(event, trigger)).toMatchObject({ ok: true });
    expect(effects).toEqual({ readiness: 1, defaults: 1, prepares: 1, models: 0 });
    expect(await route(event, trigger)).toMatchObject({ ok: true });
    expect(effects).toEqual({ readiness: 1, defaults: 1, prepares: 1, models: 0 });
    expect(await sessions.list()).toHaveLength(1);
    const admittedRequest = forwarded.at(-1) as import("@onepix/contracts").TaskSessionGenerateHostRequestV1;
    await expect(creator.generate({
      ...admittedRequest, task_session_id: `task_session_${"f".repeat(26)}`,
    })).rejects.toThrow();
    expect(await route(event, {
      ...trigger, task_session_id: `task_session_${"f".repeat(26)}`,
    })).toMatchObject({ ok: false });
    expect(effects).toEqual({ readiness: 1, defaults: 1, prepares: 1, models: 0 });

    // A fresh, explicit generate intent may start once. Its interrupted original stays pending.
    const current = await creator.get({ schema_version: 1, task_session_id: task });
    const unknownTrigger = { ...trigger, idempotency_key: `task_session_operation_${"e".repeat(26)}`, expected_revision: current.revision };
    interruptAfterClaim = true;
    // The readiness observer checks that a genuine second original has already been claimed.
    expect(await route(event, unknownTrigger)).toMatchObject({ ok: false });
    const pending = await metadata.get(task);
    expect(pending).toMatchObject({ phase: "planning", current_planning_operation_id: unknownTrigger.idempotency_key });
    const unknownEffects = { ...effects };
    // Recovery returns the claimed pending view without repeating readiness or model effects.
    expect(await route(event, unknownTrigger)).toMatchObject({ ok: true, value: { task_session_id: task, phase: "planning" } });
    expect(effects).toEqual(unknownEffects);
    const recovery = await main.recoverPlanningControls({
      workspace: { display_title: "Film", output_policy: "global" }, task_session_id: task,
    });
    expect(recovery.plans).toContainEqual(expect.objectContaining({ plan_operation_id: unknownTrigger.idempotency_key, status: "admitted" }));
    expect(recovery.imports).toEqual([]);
    expect(await metadata.get(task)).toEqual(pending);

    // Retain the actual original companion bytes as corrupt/absent proof; a new operation cannot erase pending identity.
    const attemptKey = `attempt_${createHash("sha256").update(unknownTrigger.idempotency_key).digest("hex")}`;
    const attemptPath = join(root, "creation-planning-v2", recordFileName(attemptKey));
    const retainedBytes = await readFile(attemptPath);
    await rename(attemptPath, `${attemptPath}.bad`);
    expect(await readFile(`${attemptPath}.bad`)).toEqual(retainedBytes);
    const accidentalNext = { ...unknownTrigger, idempotency_key: `task_session_operation_${"f".repeat(26)}`, expected_revision: pending!.revision };
    expect(await route(event, accidentalNext)).toMatchObject({ ok: false });
    expect(await metadata.get(task)).toEqual(pending);
    expect(effects).toEqual(unknownEffects);
  } finally {
    handlers?.dispose();
    agent?.dispose();
    await h.drain();
  }
});
