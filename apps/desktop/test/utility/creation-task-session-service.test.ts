import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { schemaPlanningSelectionFixture } from "../../../../tests/support/configuration-cleanup-planning-fixtures.js";
import { taskSessionGenerateRequestSchema, type TaskSessionGenerateRequestV1 } from "@onepix/contracts";
import { creationDocumentSchema, artifactRefSchema, previewRefSchema } from "@onepix/domain";
import { sourcePage } from "../../../../packages/agent-contracts/test/creation-source-fixture.js";
import { creationAppliedResourceProof } from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it as originalIt, vi } from "vitest";
import { deleteAgentRecord } from "../../../../packages/persistence/src/agent-record-file.js";
import { FileTaskSessionStore, FileCreationIntentStore } from "@onepix/persistence";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import * as adapter from "../../src/utility/task-session/creation-service.js";
const roots: string[] = [];
let activeFixtureRoot: string;
const it = originalIt.extend<{ ownedEvidence: Awaited<ReturnType<typeof installCleanupNativeEvidence>> }>({
  ownedEvidence: [async ({}, use) => {
    const evidence = await installCleanupNativeEvidence("creation-quality-service", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/creation-quality/service-fixtures" });
    activeFixtureRoot = evidence.path;
    await runCleanupOwnerOperation(evidence, async () => { await use(evidence); }, { deadline_ms: 180_000 });
  }, { auto: true }],
});
afterEach(async () => {
  for (const root of roots.splice(0)) console.log(`Retained creation quality fixture: ${root}`);
});

/** Main-less service fixture: complete neutral input only, not a claim of host attachment authority. */
async function generateInFixture(service: adapter.CreationTaskSessionService, metadata: FileTaskSessionStore, raw: TaskSessionGenerateRequestV1) {
  const generate = taskSessionGenerateRequestSchema.parse(raw);
  const task = await metadata.get(generate.task_session_id);
  if (!task) throw Error("Fixture task missing");
  const workspace = {
    display_title: task.display_title,
    output_policy: task.output_policy,
    ...(task.project_id ? { project_id: task.project_id } : {}),
  };
  const selection = schemaPlanningSelectionFixture({ kind: "task_session_generate", schema_version: 1, workspace, generate });
  return service.generate({ ...generate, host_selection: selection });
}
it("projects create/send from the durable shared journal and preserves exact initialization replay", async () => {
  const root = await mkdtemp(join(activeFixtureRoot, "creation-service-"));
  roots.push(root);
  const metadata = new FileTaskSessionStore(root);
  const clock = {
    now: () => new Date("2026-09-07T00:00:00Z")
  };
  const entry = new DesktopCreationEntry({
    root,
    clock,
    metadata,
    resources: { resolve: async (_task, boundary) => { expect(boundary?.initializing).toBe(true); return { pages: [sourcePage("Initial method")], stylePins:[sourcePage('{"description":"Exact style"}',"style").ref], diagnostics: [] }; } },
    workspaces: {
      async load() {
        return undefined;
      }
    },
    tasks: {
      async loadRun() {
        return undefined;
      },
      async loadMetadata() {
        return undefined;
      }
    },
    artifacts: {
      async list() {
        return [];
      },
      async get() {
        return undefined;
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance() {
        throw Error("unexpected media");
      }
    },
    snapshots: {
      async retainForTasks() {
        throw Error("unexpected media pin");
      }
    }
  });
  const service = new adapter.CreationTaskSessionService({
    entry,
    metadata,
    clock,
    planner: {
      async recoverGenerate() { throw Error("Unexpected planning recovery in non-planning fixture"); },
      async approve() {
        throw Error("unexpected approval");
      },
      async cancel() {
        throw Error("unexpected plan cancel");
      },
      async reject() {
        throw Error("unexpected reject");
      },
      async get() {
        return undefined;
      },
      async plan() {
        throw Error("unexpected plan");
      }
    }
  });
  const request = {
    schema_version: 1 as const,
    task_session_id: `task_session_${"a".repeat(26)}`,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`,
    display_title: "Film",
    output_policy: "global" as const,
    initial_message: "Make a film",
    agent_composition:{schema_version:2 as const,source_selections:{knowledge:[],skills:[],styles:[{...sourcePage('{"description":"Exact style"}',"style").ref,kind:"style" as const}]}}
  };
  const created = await service.createAgent(request);
  expect((await entry.initializations.get(request.task_session_id))?.resources).toEqual([creationAppliedResourceProof(sourcePage("Initial method"))]);
  expect((await entry.sessions.get(request.task_session_id))?.document.resource_bindings).toEqual([{ref:sourcePage('{"description":"Exact style"}',"style").ref}]);
  expect(created.creation?.task_session_id).toBe(request.task_session_id);
  expect(created.conversation).toHaveLength(2);
  expect(created.conversation[1]?.payload).toEqual({
    type: "system.notice",
    notice: "process_unavailable",
    code: "creator_model_unavailable"
  });
  expect(created.conversation[0]?.payload).toMatchObject({
    type: "user.message",
    message: "Make a film"
  });
  await service.createAgent(request);
  expect((await entry.journal.page(request.task_session_id)).items.filter(event => event.payload.type === "user.message")).toHaveLength(1);
  await expect(service.createAgent({
    ...request,
    initial_message: "changed"
  })).rejects.toThrow("initialization_identity_conflict");
});
async function desktopFixture() {
  const {
    createProviderConfigSnapshot
  } = await import("@onepix/provider-adapters");
  const root = await mkdtemp(join(activeFixtureRoot, "creation-service-fix-"));
  roots.push(root);
  const metadata = new FileTaskSessionStore(root);
  const now = "2026-09-07T00:00:00Z";
  const clock = {
    now: () => new Date(now)
  };
  const snapshot = createProviderConfigSnapshot({
    schema_version: 6,
    revision: 1,
    profiles: [],
    defaults: {},
    agent_defaults: {}
  });
  const runs = new Map<string, import("@onepix/domain").TaskRunV1>();
  const starts: string[] = [];
  const dependencies: import("../../src/utility/task-session/creation-entry.js").DesktopCreationEntryDependencies = {
    root,
    metadata,
    clock,
    workspaces: {
      async load(task_id) {
        return {
          schema_version: 1,
          task_id,
          display_title: task_id,
          output_policy: "global",
          created_at: now,
          updated_at: now
        };
      }
    },
    tasks: {
      async loadRun(id) {
        return runs.get(id);
      },
      async loadMetadata() {
        return undefined;
      }
    },
    artifacts: {
      async list() {
        return [];
      },
      async get() {
        return undefined;
      }
    },
    savedSnapshots: {
      async loadForTask() {
        return snapshot;
      }
    },
    snapshots: {
      async retainForTasks() {
        return {
          snapshot,
          async activate() {},
          async release() {}
        };
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance(id) {
        starts.push(id);
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  const entry = new DesktopCreationEntry(dependencies);
  const planner: import("../../src/utility/task-session/creation-service.js").CreationTaskSessionPlannerPort = {
    async recoverGenerate(trigger, _signal, origin) {
      await origin?.check();
      const original = await entry.planning.getResult(trigger.idempotency_key);
      if (!original) throw Error("creation_plan_result_unknown");
      const result = await planner.get(original.agent_session_id);
      if (!result) throw Error("creation_plan_result_unknown");
      await origin?.check();
      return result;
    },
    async approve() {
      throw Error("unexpected approval");
    },
    async cancel() {
      throw Error("unexpected cancellation");
    },
    async reject() {
      throw Error("unexpected rejection");
    },
    async get() {
      return undefined;
    },
    async plan() {
      throw Error("unexpected planning");
    }
  };
  const service = () => new adapter.CreationTaskSessionService({
    entry: new DesktopCreationEntry(dependencies),
    metadata,
    clock,
    planner
  });
  return {
    root,
    metadata,
    now,
    clock,
    runs,
    starts,
    dependencies,
    entry,
    planner,
    service
  };
}
it("isolates stale recovery while restoring unpublished work and reconciling unrelated receipts", async () => {
  const f = await desktopFixture();
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "Film"
    }
  };
  const save = f.entry.sessions.store.save.bind(f.entry.sessions.store);
  let crash = true;
  f.entry.sessions.store.save = async (state, revision) => {
    if (crash && state.operations.some(op => op.status === "dispatched")) {
      crash = false;
      throw Error("crash_before_dispatch");
    }
    return save(state, revision);
  };
  await expect(f.entry.start("task_stale", request)).rejects.toThrow("crash_before_dispatch");
  const stale = (await f.metadata.list({
    limit: 10
  })).items[0]!;
  await f.entry.controller.send({
    task_session_id: stale.task_session_id,
    event_id: "newer_feedback",
    text: "Change the direction"
  });
  const before = (await f.entry.sessions.get(stale.task_session_id))!;
  const admissionSave = f.entry.admissions.save.bind(f.entry.admissions);
  f.entry.admissions.save = async value => {
    await admissionSave(value);
    throw Error("crash_after_admission");
  };
  await expect(f.entry.start("task_unpublished", request)).rejects.toThrow("crash_after_admission");
  f.entry.admissions.save = admissionSave;
  await f.entry.start("task_unrelated", request);
  const unrelatedAdmission=(await f.entry.originalAdmission("task_unrelated"))!;
  f.runs.set("task_unrelated", {
    origin:{kind:"creation",operation_id:unrelatedAdmission.operation_id,task_session_id:unrelatedAdmission.task_session_id},
    schema_version: 1,
    task_id: "task_unrelated",
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    status: "failed",
    created_at: f.now,
    updated_at: f.now
  });
  const originalRun=f.runs.get("task_unrelated")!;
  f.runs.set("task_unrelated",{...originalRun,origin:undefined});
  await expect(f.entry.lookup(unrelatedAdmission)).rejects.toThrow("creation_original_origin_mismatch");
  f.runs.set("task_unrelated",originalRun);
  await expect(f.service().initialize()).resolves.toBeUndefined();
  const after = (await f.entry.sessions.get(stale.task_session_id))!;
  expect(after.operations[0]).toEqual(before.operations[0]);
  expect(f.starts.filter(id => id === "task_stale")).toHaveLength(0);
  const all = (await f.metadata.list({
    limit: 10
  })).items;
  const unrelated = all.find(item => item.run_task_ids.includes("task_unrelated"))!;
  expect((await f.entry.sessions.get(unrelated.task_session_id))?.operations[0]?.status).toBe("failed");
  const restored = all.find(item => item.run_task_ids.includes("task_unpublished"))!;
  expect((await f.entry.sessions.get(restored.task_session_id))?.operations).toHaveLength(1);
  expect(f.starts.filter(id => id === "task_unpublished")).toHaveLength(1);
});
it("filters and paginates authoritative phases for completed failed cancelled and non-video work", async () => {
  const f = await desktopFixture();
  const video = (await import("@onepix/domain")).artifactRefSchema.parse({
    schema_version: 1,
    task_id: "task_video",
    id: `art_${"a".repeat(26)}`,
    kind: "video",
    digest: "b".repeat(64)
  });
  const cases = [{
    id: "task_video",
    status: "completed" as const
  }, {
    id: "task_failed",
    status: "failed" as const
  }, {
    id: "task_cancelled",
    status: "cancelled" as const
  }, {
    id: "task_transcript",
    status: "completed" as const
  }, {
    id: "task_active",
    status: "running" as const
  }];
  f.entry.controller.dependencies.kernel.lookup = async admission => ({
    status: cases.find(item => item.id === admission.task_id)!.status === "completed" ? "succeeded" : cases.find(item => item.id === admission.task_id)!.status,
    provider_receipt: admission.task_id,
    ...(cases.find(item => item.id === admission.task_id)!.status === "completed" ? {
      artifacts: admission.task_id === "task_video" ? [video] : []
    } : {})
  });
  f.entry.controller.dependencies.adoption = {
    async resolve(admission) {
      return admission.task_id === "task_video" ? {
        ...admission.document,
        revision: admission.document.revision + 1,
        artifacts: [{
          id: "final_video",
          revision: 0,
          kind: "video",
          digest: video.digest,
          content: video,
          dependencies: []
        }]
      } : undefined;
    }
  };
  for (const item of cases) {
    await f.entry.start(item.id, {
      schema_version: 1,
      pipeline_id: item.id === "task_transcript" ? "audio-transcription" : "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: item.id
      }
    });
    f.runs.set(item.id, {
      schema_version: 1,
      task_id: item.id,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct",
      status: item.status,
      created_at: f.now,
      updated_at: f.now
    });
  }
  const service = f.service();
  const owners = (await f.metadata.list({
    limit: 10
  })).items;
  const terminalIds = owners.filter(owner => !owner.run_task_ids.includes("task_active")).map(owner => owner.task_session_id);
  for (const id of terminalIds) expect((await service.get({
    schema_version: 1,
    task_session_id: id
  })).phase).toBe("idle");
  const collected: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await service.list({
      schema_version: 1,
      phase: "idle",
      page_size: 2,
      ...(cursor ? {
        cursor
      } : {})
    });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every(item => item.phase === "idle")).toBe(true);
    collected.push(...page.items.map(item => item.task_session_id));
    cursor = page.next_cursor;
  } while (cursor);
  expect(collected).toEqual(terminalIds);
  expect(new Set(collected).size).toBe(4);
  const running = await service.list({
    schema_version: 1,
    phase: "running",
    page_size: 2
  });
  expect(running.items).toHaveLength(1);
  expect(running.items[0]?.latest_run?.task_id).toBe("task_active");
  expect(running.next_cursor).toBeUndefined();
});
function summary(digit: string) {
  return {
    approval_points: [],
    budget: {
      max_approval_points: 3,
      max_cost_microunits: 5000000,
      max_time_ms: 300000,
      max_tool_calls: 3
    },
    bundle_digest: digit.repeat(64),
    context_digest: "c".repeat(64),
    plan_id: `pln_${digit.repeat(32)}`,
    capability_selections: [],
    capability_requirements: [],
    citations: [],
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 1,
      tool_calls: 1
    },
    output_kinds: ["video"],
    pipeline: {
      id: "standard",
      version: "1.0.0"
    },
    skill: {
      id: "script-to-video",
      version: "1.0.0"
    },
    steps: [{
      description: "Create film",
      id: "generate",
      stage: "generate_content" as const,
      tools: [{
        id: "content.generate",
        version: "1.0.0"
      }]
    }],
    warnings: []
  };
}
it("creates a new plan for corrected intent and keeps the old bundle as history", async () => {
  const f = await desktopFixture();
  let calls = 0;
  const planned = new Map<string, import("../../src/utility/task-session/service.js").TaskSessionPlanningResult>();
  f.planner.plan = async () => {
    calls++;
    const digit = String(calls);
    const result = {
      agent_session_id: `agt_${digit.repeat(32)}`,
      status: "awaiting_approval",
      plan: summary(digit)
    };
    planned.set(result.agent_session_id, result);
    return result;
  };
  f.planner.get = async id => planned.get(id);
  const service = f.service();
  const id = `task_session_${"q".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const first = await generateInFixture(service, f.metadata, {
    schema_version: 1,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  });
  expect(first.plan?.bundle_digest).toBe("1".repeat(64));
  const corrected = await service.send({
    schema_version: 1,
    task_session_id: id,
    expected_revision: first.revision,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`,
    message: "Change to a documentary"
  });
  expect(corrected.plan).toBeUndefined();
  const second = await generateInFixture(service, f.metadata, {
    schema_version: 1,
    task_session_id: id,
    expected_revision: corrected.revision,
    idempotency_key: `task_session_operation_${"d".repeat(26)}`
  });
  expect(second.plan?.bundle_digest).toBe("2".repeat(64));
  expect(calls).toBe(2);
  expect((await f.metadata.get(id))?.agent_session_ids).toEqual([`agt_${"1".repeat(32)}`, `agt_${"2".repeat(32)}`]);
  await service.send({
    schema_version: 1,
    task_session_id: id,
    expected_revision: first.revision,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`,
    message: "Change to a documentary"
  });
  expect((await service.get({
    schema_version: 1,
    task_session_id: id
  })).plan?.bundle_digest).toBe("2".repeat(64));
});
it("retains an unknown planning call across feedback without redispatching its generation identity", async () => {
  const f = await desktopFixture();
  let calls = 0;
  f.planner.plan = async () => {
    calls++;
    if (calls === 1) throw Error("accepted_result_unavailable");
    return {
      agent_session_id: `agt_${"2".repeat(32)}`,
      status: "awaiting_approval",
      plan: summary("2")
    };
  };
  f.planner.get = async () => ({
    agent_session_id: `agt_${"2".repeat(32)}`,
    status: "awaiting_approval",
    plan: summary("2")
  });
  const service = f.service();
  const id = `task_session_${"r".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const original = {
    schema_version: 1 as const,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  };
  await expect(generateInFixture(service, f.metadata, original)).rejects.toThrow("accepted_result_unavailable");
  const current = await service.get({
    schema_version: 1,
    task_session_id: id
  });
  const retainedAttempt = await f.entry.planning.getAttempt(original.idempotency_key);
  expect(retainedAttempt).toBeDefined();
  await expect(generateInFixture(f.service(), f.metadata, {
    ...original,
    expected_revision: current.revision
  })).rejects.toThrow("creation_plan_result_unknown");
  expect(calls).toBe(1);
  expect(await f.entry.planning.getAttempt(original.idempotency_key)).toEqual(retainedAttempt);
  expect(await f.entry.planning.getResult(original.idempotency_key)).toBeUndefined();
  expect((await f.metadata.get(id))?.current_planning_operation_id).toBe(original.idempotency_key);
  const corrected = await service.send({
    schema_version: 1,
    task_session_id: id,
    expected_revision: current.revision,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`,
    message: "Make a corrected film"
  });
  await expect(generateInFixture(f.service(), f.metadata, {
    ...original,
    expected_revision: corrected.revision
  })).rejects.toThrow("creation_plan_intent_changed");
  expect(calls).toBe(1);
  const revised = await generateInFixture(f.service(), f.metadata, {
    ...original,
    expected_revision: corrected.revision,
    idempotency_key: `task_session_operation_${"d".repeat(26)}`
  });
  expect(revised.plan?.bundle_digest).toBe("2".repeat(64));
  expect(calls).toBe(2);
});
it.each(["document", "policy"])("retains pre-call origin when %s changes while the planner awaits", async change => {
  const f = await desktopFixture();
  let enter!: () => void;
  const entered = new Promise<void>(resolve => {
    enter = resolve;
  });
  let finish!: (value: import("../../src/utility/task-session/service.js").TaskSessionPlanningResult) => void;
  const reply = new Promise<import("../../src/utility/task-session/service.js").TaskSessionPlanningResult>(resolve => {
    finish = resolve;
  });
  const result = {
    agent_session_id: `agt_${"3".repeat(32)}`,
    status: "awaiting_approval",
    plan: summary("3")
  };
  f.planner.plan = async () => {
    enter();
    return reply;
  };
  f.planner.get = async () => result;
  const service = f.service();
  const id = `task_session_${"s".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const before = (await f.entry.sessions.get(id))!;
  const running = generateInFixture(service, f.metadata, {
    schema_version: 1,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  });
  await entered;
  if (change === "document") await f.entry.sessions.reviseDocument({
    task_session_id: id,
    operation_id: "edit_while_planning",
    expected_revision: before.revision,
    document: {
      ...before.document,
      revision: before.document.revision + 1,
      brief: {
        ...before.document.brief,
        objective: "Changed work"
      }
    }
  });else await f.entry.sessions.setPolicy({
    task_session_id: id,
    operation_id: "policy_while_planning",
    expected_revision: before.revision,
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    }
  });
  finish(result);
  await expect(running).rejects.toThrow("creation_plan_intent_changed");
  expect(await f.entry.planning.getBinding(result.agent_session_id)).toBeUndefined();
  const original = await f.entry.planning.getAttempt(`task_session_operation_${"b".repeat(26)}`);
  expect(original?.document).toEqual(before.document);
  expect(original?.input_revision).toBe(0);
  expect((await f.metadata.get(id))?.current_planning_operation_id).toBe(original?.operation_id);
  expect((await f.entry.sessions.get(id))?.document.revision).toBe(change === "document" ? 1 : 0);
});
it.each(["metadata", "result", "agent"])("repairs %s publication from the original known result without another planner call", async missing => {
  const f = await desktopFixture();
  let calls = 0;
  const result = {
    agent_session_id: `agt_${"4".repeat(32)}`,
    status: "awaiting_approval",
    plan: summary("4")
  };
  f.planner.plan = async () => {
    calls++;
    return result;
  };
  f.planner.get = async () => result;
  const service = f.service();
  const id = `task_session_${"t".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const save = f.metadata.save.bind(f.metadata);
  let crash = true;
  f.metadata.save = async (value, revision) => {
    if (crash && value.current_agent_session_id === result.agent_session_id) {
      crash = false;
      throw Error("crash_before_plan_publication");
    }
    return save(value, revision);
  };
  const request = {
    schema_version: 1 as const,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  };
  await expect(generateInFixture(service, f.metadata, request)).rejects.toThrow("crash_before_plan_publication");
  const original = await f.entry.planning.getResult(request.idempotency_key);
  if (missing !== "metadata") await deleteAgentRecord(f.root, "creation-planning-v1", `${missing}_${createHash("sha256").update(missing === "result" ? request.idempotency_key : result.agent_session_id).digest("hex")}`);
  const recovered = await generateInFixture(f.service(), f.metadata, request);
  expect(await f.entry.planning.getResult(request.idempotency_key)).toEqual(original);
  expect(await f.entry.planning.getBinding(result.agent_session_id)).toEqual(original);
  expect(recovered.plan?.bundle_digest).toBe("4".repeat(64));
  expect(calls).toBe(1);
  expect(recovered.agent_attempt_ids).toEqual([result.agent_session_id]);
});
it("retains a succeeded receipt with unavailable adoption output without failing startup", async () => {
  const f = await desktopFixture();
  const {
    artifactRefSchema
  } = await import("@onepix/domain");
  const ref = artifactRefSchema.parse({
    schema_version: 1,
    task_id: "task_missing_output",
    id: `art_${"a".repeat(26)}`,
    kind: "video",
    digest: "b".repeat(64)
  });
  f.entry.controller.dependencies.kernel.lookup = async admission => admission.task_id === ref.task_id ? {
    status: "succeeded",
    provider_receipt: ref.task_id,
    artifacts: [ref]
  } : {
    status: "failed",
    provider_receipt: admission.task_id
  };
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "Film"
    }
  };
  await expect(f.entry.start(ref.task_id, request)).rejects.toThrow("creation_final_output_unavailable");
  await f.entry.start("task_other_receipt", request);
  const owners = (await f.metadata.list({
    limit: 10
  })).items;
  const missing = owners.find(item => item.run_task_ids.includes(ref.task_id))!;
  const before = (await f.entry.sessions.get(missing.task_session_id))!;
  await expect(f.service().initialize()).resolves.toBeUndefined();
  expect((await f.entry.sessions.get(missing.task_session_id))?.operations[0]).toEqual(before.operations[0]);
  expect(f.starts).toEqual([ref.task_id, "task_other_receipt"]);
});

it("does not plan or mutate existing unresolved legacy selections",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"x".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Legacy",output_policy:"global",initial_message:"Film"});
 const current=(await f.metadata.get(id))!;
 const selected={...current,revision:current.revision+1,agent_composition:{context_documents:[{document_id:"old.document",display_label:"Old"}],selected_skills:[]}};
 await f.metadata.save(selected,current.revision);
 await expect(generateInFixture(service, f.metadata, {schema_version:1,task_session_id:id,expected_revision:selected.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`})).rejects.toThrow("creation_resource_selection_unresolved");
 expect(await f.metadata.get(id)).toEqual(selected);
});

it("sends current exact guidance and its real task binding to the live planner without legacy Skill adoption",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"z".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Typed",output_policy:"global",initial_message:"Film"});
 const current=(await f.metadata.get(id))!;
 const source_selections={knowledge:[],skills:[{kind:"skill" as const,id:"typed.method",scope:{kind:"global" as const},revision:2,digest:"a".repeat(64)}]};
 const selected={...current,revision:current.revision+1,agent_composition:{schema_version:2 as const,source_selections}};
 await f.metadata.save(selected,current.revision);
 let captured:Parameters<typeof f.planner.plan>[0]|undefined;
 const planned={agent_session_id:`agt_${"1".repeat(32)}`,status:"awaiting_approval",plan:summary("1")};
 f.planner.plan=async request=>{captured=request;return planned;};f.planner.get=async()=>planned;
 await generateInFixture(service, f.metadata, {schema_version:1,task_session_id:id,expected_revision:selected.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 expect(captured).toMatchObject({task_session_id:id,request:{source_guidance:source_selections}});
 expect(captured!.request.selected_skills).toBeUndefined();
});

it.each([
 {mode:"plan_review",approved_plan_revision:7},
 {mode:"direct",submitted_input_revision:7},
])("rejects renderer-supplied trusted execution evidence: $mode",async execution_policy=>{
 const f=await desktopFixture();
 const input={schema_version:1,task_session_id:`task_session_${"z".repeat(26)}`,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Requested policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy,capabilities:["standard"],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}};
 await expect(f.service().createAgent(input as Parameters<adapter.CreationTaskSessionService["createAgent"]>[0])).rejects.toThrow();
 expect(await f.entry.initializations.get(input.task_session_id)).toBeUndefined();
 expect(f.starts).toEqual([]);
});
it.each(["direct","plan_review","interactive"] as const)("derives trusted %s policy from one submitted request",async mode=>{
 const f=await desktopFixture();const id=`task_session_${"z".repeat(26)}`;
 await f.service().createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Requested policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode},capabilities:["standard"],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}});
 const state=(await f.entry.sessions.get(id))!;
 expect(state.session.execution_policy).toEqual({schema_version:1,mode,...(mode==="direct"?{submitted_input_revision:state.document.revision}:mode==="plan_review"?{approved_plan_revision:null}:{})});
 expect((await f.entry.initializations.get(id))!.budget).toMatchObject({max_calls:2,cost_policy:{kind:"unknown_allowed"}});
 expect(await f.service().get({schema_version:1,task_session_id:id})).toMatchObject({creation_budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}});
 expect(f.starts).toEqual([]);
});

it("routes exact creation policy/review and rejects a stale displayed document", async () => {
  const f = await desktopFixture(); const service = f.service();
  const id = `task_session_${"u".repeat(26)}`;
  await service.createAgent({schema_version:1, task_session_id:id, idempotency_key:`task_session_operation_${"u".repeat(26)}`, display_title:"Stage", output_policy:"global"});
  let state = (await f.entry.sessions.get(id))!;
  const changed = await service.creationPolicy({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"v".repeat(26)}`, expected_revision:state.revision, requested_policy:{mode:"interactive"}});
  expect(changed.creation?.current_mode).toBe("interactive");
  state = (await f.entry.sessions.get(id))!;
  await f.entry.sessions.submitReview({task_session_id:id, operation_id:"review_ui_1", expected_revision:state.revision, document_revision:state.document.revision, stage:state.session.current_stage, artifacts:[], summary:"Inspect current work"});
  state = (await f.entry.sessions.get(id))!;
  const request = {schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"w".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,stage:state.session.current_stage,review_id:state.session.pending_review!.id};
  await expect(service.creationConfirmReview({...request,document_revision:request.document_revision+1})).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  const approved = await service.creationConfirmReview(request);
  expect(approved.creation?.confirmations.total_count).toBe(1);
  await service.creationConfirmReview(request);
  expect((await f.entry.sessions.get(id))?.session.confirmations).toHaveLength(1);
  expect((await f.service().get({schema_version:1,task_session_id:id})).creation?.current_mode).toBe("interactive");
});

it("passes revision-bound artifact and confirmation cursors through the real get request", async () => {
 const f = await desktopFixture(); const service = f.service(); const id = `task_session_${"p".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Pages",output_policy:"global"});
 const state=(await f.entry.sessions.get(id))!;
 const cursor={schema_version:1 as const,task_session_id:id,aggregate_revision:state.revision,document_revision:state.document.revision,next_index:0};
 const page=await service.get({schema_version:1,task_session_id:id,artifact_preview_cursor:cursor,confirmation_cursor:cursor});
 expect(page.creation?.artifact_previews.offset).toBe(0);
 await expect(service.get({schema_version:1,task_session_id:id,artifact_preview_cursor:{...cursor,document_revision:99}})).rejects.toThrow("cursor revision mismatch");
});

it("persists a separately scoped explicit continuation grant without rewriting initialization", async () => {
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"n".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"n".repeat(26)}`,display_title:"New intent",output_policy:"global"});
 const original=await f.entry.initializations.get(id),state=(await f.entry.sessions.get(id))!;
 const result=await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"o".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"继续修改",agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});
 expect(await f.entry.initializations.get(id)).toEqual(original);
 expect(result.creation_budget?.max_calls).toBe(3);
 expect(result.creation?.current_mode).toBe("interactive");
 expect((await f.service().get({schema_version:1,task_session_id:id})).creation_budget?.max_calls).toBe(3);
});
it("opens a completed work revision under a new explicit intent and replays that grant once",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"k".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"k".repeat(26)}`,display_title:"Completed",output_policy:"global"});
 const old=(await f.entry.sessions.get(id))!;
 await f.entry.sessions.store.save({...old,revision:old.revision+1,session:{...old.session,phase:"completed",current_stage:"final"}},old.revision);
 const state=(await f.entry.sessions.get(id))!;
 const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"l".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"修改完成作品",agent_composition:{schema_version:2 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["creation.compose" as const],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed" as const}}}};
 const next=await service.creationNewIntent(request);
 expect(next.creation?.phase).toBe("working");
 expect(next.creation_document?.revision).toBe(old.document.revision+1);
 const replay=await service.creationNewIntent(request);
 expect(replay.creation_document).toEqual(next.creation_document);
 expect((await f.entry.journal.page(id)).items.filter(event=>event.payload.type==="user.message")).toHaveLength(1);
});

it("rejects metadata drift after grant persistence and on exact request recovery", async () => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"j".repeat(26)}`;
  await service.createAgent({ schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"j".repeat(26)}`, display_title: "Original", output_policy: "global" });
  const state = (await f.entry.sessions.get(id))!;
  const request = { schema_version: 1 as const, task_session_id: id, operation_id: `task_session_operation_${"i".repeat(26)}`, expected_revision: state.revision, document_revision: state.document.revision, expected_metadata_revision: 0, message: "Continue", agent_composition: { schema_version: 2 as const, source_selections: { knowledge: [], skills: [] } }, creation_authorization: { schema_version: 1 as const, execution_policy: { mode: "interactive" as const }, capabilities: ["creation.compose" as const], budget: { max_calls: 3, cost_policy: { kind: "unknown_allowed" as const } } } };
  const save = FileCreationIntentStore.prototype.save;
  const interception = vi.spyOn(FileCreationIntentStore.prototype, "save").mockImplementationOnce(async function(this: FileCreationIntentStore, grant) {
    const result = await save.call(this, grant);
    const original = (await f.metadata.get(id))!;
    expect(await f.metadata.save({ ...original, display_title: "Concurrent user change", revision: original.revision + 1 }, original.revision)).toBe(true);
    return result;
  });
  try { await expect(service.creationNewIntent(request)).rejects.toThrow(); }
  finally { interception.mockRestore(); }
  await expect(service.creationNewIntent(request)).rejects.toThrow();
  expect((await f.entry.journal.page(id)).items.filter(event => event.payload.type === "user.message")).toHaveLength(0);
});

it("resolves historical preview membership at its immutable producing document revision", async () => {
  const f=await desktopFixture(), service=f.service(), id=`task_session_${"h".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"h".repeat(26)}`,display_title:"History",output_policy:"global"});
  const original=(await f.entry.sessions.get(id))!;
  const ref=artifactRefSchema.parse({schema_version:1,id:`art_${"h".repeat(26)}`,task_id:`task_${"h".repeat(26)}`,kind:"image",digest:"a".repeat(64)});
  const artifact={id:"historical_visual",revision:0,kind:"image",digest:ref.digest,content:ref,dependencies:[]};
  await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"first_visual",expected_revision:original.revision,document:creationDocumentSchema.parse({...original.document,revision:1,artifacts:[artifact]})});
  const first=(await f.entry.sessions.get(id))!;
  await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"new_work",expected_revision:first.revision,document:creationDocumentSchema.parse({...first.document,revision:2,brief:{...first.document.brief,title:"New current title"}})});
  service.dependencies.preview=async(_id,_ref,revision)=>{expect(revision).toBe(1);return previewRefSchema.parse({schema_version:1,id:`preview_${"h".repeat(26)}`,task_id:ref.task_id,digest:ref.digest,media_type:"image/png",expires_at:"2099-01-01T00:00:00Z"});};
  const current=await service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:1,artifact:ref}});
  expect(current.creation_document!.revision).toBe(2);
  expect(current.creation_preview!.digest).toBe(ref.digest);
  await expect(service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:0,artifact:ref}})).rejects.toThrow();
  await expect(service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:1,artifact:{...ref,task_id:`task_${"i".repeat(26)}`}}})).rejects.toThrow();
});


async function workingIntentFixture(unchangedComposition = false) {
  const { creationFixture } = await import("../../../../packages/domain/test/creation-fixture.js");
  const f = await desktopFixture(), service = f.service();
  const id = `task_session_${"x".repeat(26)}`;
  await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"x".repeat(26)}`,
    display_title: "Working authored work", output_policy: "global",
    ...(unchangedComposition ? { agent_composition: { schema_version: 2 as const,
      source_selections: { knowledge: [], skills: [] }, model_overrides: { schema_version: 2 as const, planning: null } } } : {}),
  });
  const initial = (await f.entry.sessions.get(id))!;
  const authored = creationDocumentSchema.parse({ ...creationFixture(), id: initial.document.id, revision: initial.document.revision + 1 });
  await f.entry.sessions.reviseDocument({ task_session_id: id, operation_id: "authored_work",
    expected_revision: initial.revision, document: authored });
  const state = (await f.entry.sessions.get(id))!;
  expect(state.session.phase).toBe("working");
  const original = await f.entry.initializations.get(id);
  const request = { schema_version: 1 as const, task_session_id: id,
    operation_id: `task_session_operation_${"y".repeat(26)}`,
    expected_revision: state.revision, document_revision: state.document.revision,
    expected_metadata_revision: 0, message: "Continue with explicit settings",
    agent_composition: { schema_version: 2 as const, source_selections: { knowledge: [], skills: [] },
      model_overrides: { schema_version: 2 as const, planning: null } },
    creation_authorization: { schema_version: 1 as const, execution_policy: { mode: "interactive" as const },
      capabilities: ["creation.compose" as const], budget: { max_calls: 3, cost_policy: { kind: "unknown_allowed" as const } } } };
  return { f, service, id, authored, original, request };
}

it("recovers the original grant after working-work metadata commits before its activation notice", async () => {
  const { f, service, id, authored, original, request } = await workingIntentFixture();
  const interruption = vi.spyOn(service.dependencies.entry.controller, "recordIntent").mockRejectedValueOnce(Error("crash_after_metadata_commit"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("crash_after_metadata_commit");
  interruption.mockRestore();
  expect((await f.metadata.get(id))!.revision).toBe(1);
  const grant = await new FileCreationIntentStore(f.entry.dependencies.root).get(request.operation_id);
  expect((await f.entry.sessions.get(id))!.receipts.some(item => item.operation_id.startsWith("intent_work_"))).toBe(false);
  const result = await f.service().creationNewIntent(request);
  expect(result.creation_document).toEqual(authored);
  await f.service().creationNewIntent(request);
  expect((await f.metadata.get(id))!.revision).toBe(1);
  expect(await new FileCreationIntentStore(f.entry.dependencies.root).get(request.operation_id)).toEqual(grant);
  expect(await f.entry.initializations.get(id)).toEqual(original);
  const events = (await f.entry.journal.page(id)).items;
  expect(events.filter(event => event.payload.type === "user.message")).toHaveLength(1);
  expect(events.filter(event => event.payload.type === "control.notice" && event.payload.text.includes(grant!.identity_digest))).toHaveLength(1);
  await expect(f.service().creationNewIntent({ ...request, message: "Changed payload" })).rejects.toThrow();
});


it("rejects a same-shape foreign metadata CAS without the original grant marker", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  const save = f.metadata.save.bind(f.metadata);
  const interception = vi.spyOn(f.metadata, "save").mockImplementationOnce(async (next, expected) => {
    const { creation_intent_activation: _marker, ...foreign } = next;
    expect(await save(foreign, expected)).toBe(true);
    return false; // Another metadata writer won the original CAS.
  });
  await expect(service.creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  interception.mockRestore();
  expect((await f.metadata.get(id))!.agent_composition).toEqual(request.agent_composition);
  await expect(f.service().creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  const events = (await f.entry.journal.page(id)).items;
  expect(events.filter(event => event.payload.type === "control.notice" && event.payload.text.includes("grant"))).toHaveLength(0);
});

it("does not accept renderer activation proof or reactivate a cancelled original grant", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  await expect(service.creationNewIntent({ ...request,
    creation_intent_activation: { operation_id: request.operation_id, grant_digest: "a".repeat(64) },
  } as typeof request)).rejects.toThrow();
  expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toBeUndefined();
  await service.creationNewIntent(request);
  const grant = await new FileCreationIntentStore(f.root).get(request.operation_id);
  await service.cancel({ schema_version: 1, task_session_id: id,
    expected_revision: (await f.metadata.get(id))!.revision,
    idempotency_key: `task_session_operation_${"z".repeat(26)}` });
  const state = await f.entry.sessions.get(id), events = await f.entry.journal.page(id);
  await f.service().creationNewIntent(request);
  expect(await f.entry.sessions.get(id)).toEqual(state);
  expect(await f.entry.journal.page(id)).toEqual(events);
  expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toEqual(grant);
});


it("rejects a foreign revision after the original activation metadata commit", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  const interruption = vi.spyOn(service.dependencies.entry.controller, "recordIntent")
    .mockRejectedValueOnce(Error("crash_after_metadata_commit"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("crash_after_metadata_commit");
  interruption.mockRestore();
  const original = (await f.metadata.get(id))!;
  expect(await f.metadata.save({ ...original, display_title: "Foreign metadata", revision: original.revision + 1 }, original.revision)).toBe(true);
  await expect(f.service().creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  expect((await f.metadata.get(id))!.display_title).toBe("Foreign metadata");
});


it("recovers an unchanged-composition grant without a metadata write or work reopen", async () => {
  const { f, service, id, request, authored } = await workingIntentFixture(true);
  const metadata = await f.metadata.get(id);
  const interruption = vi.spyOn(service.dependencies.entry.controller, "recordIntent")
    .mockRejectedValueOnce(Error("crash_before_activation_notice"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("crash_before_activation_notice");
  interruption.mockRestore();
  const result = await f.service().creationNewIntent(request);
  expect(await f.metadata.get(id)).toEqual(metadata);
  expect(result.creation_document).toEqual(authored);
  expect(f.starts).toEqual([]);
});
it("retains explicit research authority separately from media authorization across service restart", async () => {
  const fixture = await desktopFixture();
  const research_authorization = {
    schema_version: 1 as const,
    allowed_actions: ["browser.open", "browser.read", "browser.find", "browser.follow", "browser.click", "browser.fill", "browser.select", "browser.scroll", "browser.back", "browser.screenshot", "browser.wait", "browser.download", "browser.close"] as import("@onepix/domain").CreationResearchAuthorizationV1["allowed_actions"],
    connectors: [],
    network_policy: "public_only" as const,
    budget: { max_operations: 32, max_network_requests: 128, max_bytes: 16777216, max_time_ms: 300000, cost_policy: { kind: "bounded" as const, max_cost_microunits: 0 } },
  };
  const request = {schema_version:1 as const, task_session_id:`task_session_${"e".repeat(26)}`,idempotency_key:`task_session_operation_${"f".repeat(26)}`,display_title:"Research",output_policy:"global" as const,research_authorization};
  await fixture.service().createAgent(request);
  const original=await fixture.entry.initializations.get(request.task_session_id);
  expect(original).toMatchObject({research_authorization});
  expect(original?.creation_authorization).toBeUndefined();
  await fixture.service().createAgent(request);
  expect(await fixture.entry.initializations.get(request.task_session_id)).toEqual(original);
  await expect(fixture.service().createAgent({...request,research_authorization:{...research_authorization,budget:{...research_authorization.budget,max_operations:64}}})).rejects.toThrow("initialization_identity_conflict");
});
it("gives an old task a current user research grant without filling historical initialization",async()=>{
 const f=await workingIntentFixture();
 const research_authorization:import("@onepix/domain").CreationResearchAuthorizationV1={schema_version:1,allowed_actions:["web.search","browser.open","browser.read"],connectors:["exa"],network_policy:"public_only",budget:{max_operations:16,max_network_requests:64,max_bytes:1048576,max_time_ms:60000,cost_policy:{kind:"unknown_allowed"}}};
 await f.service.creationNewIntent({...f.request,research_authorization});
 expect((await new FileCreationIntentStore(f.f.root).get(f.request.operation_id))?.research_authorization).toEqual(research_authorization);
 expect((await f.f.entry.initializations.get(f.id))?.research_authorization).toBeUndefined();
});
it("publishes original immutable resource intent before demanded readiness and retains it after lost completion",async()=>{
 const f=await desktopFixture(),ref={...sourcePage("Style","style").ref,kind:"style" as const};
 const intent={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref},observation:{selection:{ref,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null};
 let observations=0,preparations=0;let lose=true;
 f.dependencies.resources={observe:async()=>{observations++;return intent;},resolve:async (task:import("@onepix/domain").TaskSessionV1)=>{
  const original=await f.entry.initializations.get(task.task_session_id);
  expect(original?.resource_selection_intent).toEqual(intent);expect(await f.metadata.get(task.task_session_id)).toBeDefined();
  preparations++;if(lose){lose=false;throw Error("original_readiness_reply_lost");}
  return {pages:[],diagnostics:[],stylePins:[ref]};
 }} as any;
 const service=f.service(),request={schema_version:1 as const,task_session_id:`task_session_${"r".repeat(26)}`,idempotency_key:`task_session_operation_${"s".repeat(26)}`,display_title:"Immutable selection",output_policy:"global" as const,initial_message:"Create"};
 await expect(service.createAgent(request)).rejects.toThrow("original_readiness_reply_lost");
 const first=await f.entry.initializations.get(request.task_session_id);
 await service.createAgent(request);
 expect(await f.entry.initializations.get(request.task_session_id)).toEqual(first);expect(observations).toBe(1);expect(preparations).toBe(2);
 expect((await f.entry.sessions.get(request.task_session_id))?.document.resource_bindings).toEqual([{ref}]);
});

it("authenticates the actual persisted creator owner before readiness and refuses changed identities",async()=>{
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 const f=await desktopFixture();
 const request={schema_version:1 as const,task_session_id:`task_session_${"v".repeat(26)}`,idempotency_key:`task_session_operation_${"u".repeat(26)}`,display_title:"Authentic owner",output_policy:"global" as const,initial_message:"Create"};
 await f.service().createAgent(request);
 const task=(await f.metadata.get(request.task_session_id))!,original=(await f.entry.initializations.get(request.task_session_id))!;
 const admitted=await authenticateCreationPreparationOwner(f.entry,f.metadata,task,new AbortController().signal);
 expect(admitted.owner).toEqual({kind:"initialization",operation_id:original.operation_id,identity_digest:original.identity_digest});
 await admitted.check();
 const get=vi.spyOn(f.entry.initializations,"get").mockResolvedValue({...original,identity_digest:"f".repeat(64)});
 await expect(authenticateCreationPreparationOwner(f.entry,f.metadata,task,new AbortController().signal)).rejects.toThrow("identity");get.mockRestore();
 const getMetadata=vi.spyOn(f.metadata,"get").mockResolvedValue({...task,revision:task.revision+1});
 await expect(admitted.check()).rejects.toThrow("changed");getMetadata.mockRestore();
});

it("publishes the original new intent before readiness and pins its prepared style without changing the grant",async()=>{
 const {f,service,id,request}=await workingIntentFixture();
 const ref={...sourcePage("Intent Style","style").ref,kind:"style" as const};
 const selected={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref},observation:{selection:{ref,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null};
 const before=(await f.entry.sessions.get(id))!;
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"seed_same_style",expected_revision:before.revision,document:{...before.document,revision:before.document.revision+1,resource_bindings:[{ref}]}});
 const seeded=(await f.entry.sessions.get(id))!;request.expected_revision=seeded.revision;request.document_revision=seeded.document.revision;
 f.dependencies.resources={observe:async()=>selected,resolve:async task=>{
  const grant=await new FileCreationIntentStore(f.root).get(request.operation_id);
  expect(grant?.resource_selection_intent).toEqual(selected);
  const {currentCreationIntent}=await import("../../src/utility/task-session/creation-intent.js");
  expect((await currentCreationIntent(f.entry,id))?.grant.identity_digest).toBe(grant?.identity_digest);
  expect(task.agent_composition).toEqual(request.agent_composition);
  return {pages:[],stylePins:[ref],diagnostics:[]};
 }};
 await service.creationNewIntent(request);
 const grant=await new FileCreationIntentStore(f.root).get(request.operation_id);
 expect((await f.entry.sessions.get(id))!.document.resource_bindings).toContainEqual({ref});
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 expect((await authenticateCreationPreparationOwner(f.entry,f.metadata,(await f.metadata.get(id))!,new AbortController().signal)).adopted).toBe(true);
 await f.service().creationNewIntent(request);
 expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toEqual(grant);
});

it("prepares selected packaged resources through the actual creation Access callback after original initialization",async()=>{
 const {createDesktopCreationResourceAccess}=await import("../../src/utility/resources/creation-access.js");
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 const {DesktopSystemStylePreparation}=await import("../../src/utility/resources/system-style-preparation.js");
 const {DesktopSystemKnowledgePreparation}=await import("../../src/utility/resources/system-knowledge-preparation.js");
 const {FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FsArtifactStore,TaskResourceStore,FileSystemStylePreparationStore}=await import("@onepix/persistence");
 const {FfmpegRuntimeResolver}=await import("@onepix/media/node");
 const {renderTextMeasurementsSchema}=await import("@onepix/media");
 const f=await desktopFixture(),tasksRoot=join(f.root,"tasks");
 const signal=new AbortController();const deadline=setTimeout(()=>signal.abort(Error("creator_original_test_deadline")),55000);
 let style:InstanceType<typeof DesktopSystemStylePreparation>|undefined,knowledge:InstanceType<typeof DesktopSystemKnowledgePreparation>|undefined;
 let renders=0,previews=0,checks=0;
 const access=createDesktopCreationResourceAccess({root:f.root,resourcesRoot:resolve("resources"),metadata:f.metadata,sessions:f.entry.sessions,now:()=>f.now,preparation:{
  owner:async(task,readSignal)=>{checks++;return authenticateCreationPreparationOwner(f.entry,f.metadata,task,readSignal);},
  verify:async(trigger,context,readSignal,check)=>{if(trigger.ref.kind==="style")await style!.verifyCreator(trigger,context,readSignal,check);else await knowledge!.verifyCreator(trigger,context,readSignal,check);},
  prepare:async(trigger,context,readSignal,check)=>{
    const original=await f.entry.initializations.get(trigger.task_session_id);
    expect(original?.resource_selection_intent).toBeDefined();expect(await f.metadata.get(trigger.task_session_id)).toBeDefined();
    if(trigger.ref.kind==="style")await style!.prepareCreator(trigger,context,readSignal,check);else await knowledge!.prepareCreator(trigger,context,readSignal,check);
  },
 }});
 try{
  const sources=await access.sources(),runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});
  const planes=join(f.root,"planes");await mkdir(planes);
  style=new DesktopSystemStylePreparation({root:f.root,tasksRoot,sources,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),projects:{get:async()=>undefined},tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),runtime,utilityRoot:f.root,clock:f.clock,
   ids:{nextTaskId:()=>`task_${String(++previews).padStart(26,"r")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"r")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"r")}`},bridge:{render:async payload=>{
    const fixture=resolve("packages/media/test/fixtures/composition-style"),captures=JSON.parse(await readFile(join(fixture,"representative-captures.json"),"utf8"));
    const capture=captures.captures.find((item:any)=>item.file===`representative-${payload.request.measure_text?.[0]}.png`),png=new Uint8Array(await readFile(join(fixture,capture.file)));
    return {schema_version:1,task_id:payload.request.task_id,correlation_id:payload.request.correlation_id,width:1080,height:1920,has_alpha:true,png:png.buffer,png_sha256:capture.original_capture.host.png_sha256,text_measurements:renderTextMeasurementsSchema.parse(capture.original_capture.text_measurements),diagnostics:[],render_duration_ms:30};
   }}});
  knowledge=new DesktopSystemKnowledgePreparation({root:f.root,sources,clock:f.clock});
  f.dependencies.resources={observe:access.observe,resolve:access.resolve};
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  const request={schema_version:1 as const,task_session_id:`task_session_${"c".repeat(26)}`,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"Actual Access",output_policy:"global" as const,initial_message:"Create",agent_composition:{schema_version:2 as const,source_selections:{knowledge:[{...ref,kind:"knowledge" as const}],skills:[]}}};
  await f.service().createAgent(request,signal.signal);
  const original=await f.entry.initializations.get(request.task_session_id),state=await f.entry.sessions.get(request.task_session_id);
  expect(original!.document.resource_bindings).toEqual([]);expect(state!.document.resource_bindings[0]!.ref.id).toBe("onepix-neutral");
  expect((await sources.inventory.read(ref))!.state.status.projection.state).toBe("ready");expect(renders).toBeGreaterThan(0);expect(checks).toBeGreaterThan(0);
  const count=renders;
  const {createDesktopStyleResourceOwner}=await import("../../src/utility/resources/host.js"),{unwrapResource}=await import("@onepix/application");
  const defaults=createDesktopStyleResourceOwner({...style.options,resolveStyleExecution:async()=>{throw Error("default_must_not_prepare");}});
  unwrapResource(await defaults.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_post_adoption_default",timestamp:f.now},{schema_version:1,action:"set_default",change:{slot:{scope:{kind:"global"},kind:"style",purpose:"creation"},expected_revision:null,target:null},reason:"Close automatic Style context for future work"}));
  const frozen=await access.resolve((await f.metadata.get(request.task_session_id))!,{purpose:"selection",original:state!.session,signal:signal.signal});
  expect(frozen.stylePins).toEqual(state!.document.resource_bindings.map(binding=>binding.ref));expect(renders).toBe(count);
  await f.service().createAgent(request,signal.signal);expect(renders).toBe(count);expect(await f.entry.initializations.get(request.task_session_id)).toEqual(original);
  const {compositionDigest}=await import("../../src/utility/media/creation-composition-authority.js");
  const control=await new FileSystemStylePreparationStore(f.root).get(`resource_operation_${compositionDigest({ref,policy_key:sources.policies.knowledge})}`);
  expect(control?.first_trigger).toMatchObject({kind:"creator",task_session_id:request.task_session_id,owner:{kind:"initialization",operation_id:request.idempotency_key,identity_digest:original!.identity_digest}});
 }finally{clearTimeout(deadline);signal.abort(Error("creator_test_drain"));await style?.close();await knowledge?.close();}
},60000);

it("projects neutral rendering fallback separately from a present-null automatic Style choice",async()=>{
 const f=await desktopFixture(),ref={...sourcePage("Neutral","style").ref,id:"onepix-neutral",kind:"style" as const};
 const observation={schema_version:1 as const,choices:[{request:{kind:"default" as const,resource_kind:"style" as const,purpose:"creation"},observation:{observations:[],automatic_context_suppressed:true}}],rendering_fallback:ref};
 f.dependencies.resources={observe:async()=>observation,resolve:async()=>({pages:[],stylePins:[ref],diagnostics:[]})};
 const result=await f.service().createAgent({schema_version:1,task_session_id:`task_session_${"n".repeat(26)}`,idempotency_key:`task_session_operation_${"n".repeat(26)}`,display_title:"Neutral fallback",output_policy:"global"});
 expect((result as any).creation_style_provenance).toEqual({ref,source:"product_fallback",automatic_context_suppressed:true});
});


it("recovered known provider refusal clears only its original planning marker and permits an explicit new attempt", async () => {
  const f = await desktopFixture();
  const service = f.service();
  const id = `task_session_${"u".repeat(26)}`;
  const created = await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`, display_title: "Refused film",
    output_policy: "global", initial_message: "Original film" });
  let calls = 0;
  const original = { schema_version: 1 as const, task_session_id: id,
    expected_revision: created.revision, idempotency_key: `task_session_operation_${"b".repeat(26)}` };
  f.planner.plan = async () => { calls++; throw Error("Interrupted after known refusal before marker settlement"); };
  await expect(generateInFixture(service, f.metadata, original)).rejects.toThrow("Interrupted after known refusal");
  const attempt = await f.entry.planning.getAttempt(original.idempotency_key);
  f.planner.recoverGenerate = async (_trigger, _signal, origin) => {
    await origin.check();
    return { agent_session_id: `agt_${"2".repeat(32)}`, status: "failed", failure_code: "agent_unavailable" };
  };
  const recovered = await generateInFixture(f.service(), f.metadata, {
    ...original, expected_revision: (await f.metadata.get(id))!.revision,
  });
  expect(recovered.phase).toBe("conversing");
  expect((await f.metadata.get(id))?.current_planning_operation_id).toBeUndefined();
  expect(await f.entry.planning.getAttempt(original.idempotency_key)).toEqual(attempt);
  expect(calls).toBe(1);
  f.planner.plan = async () => { calls++; return { agent_session_id: `agt_${"3".repeat(32)}`,
    status: "awaiting_approval", plan: summary("3") }; };
  f.planner.get = async () => ({ agent_session_id: `agt_${"3".repeat(32)}`, status: "awaiting_approval", plan: summary("3") });
  expect((await generateInFixture(f.service(), f.metadata, { ...original,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`, expected_revision: recovered.revision,
  })).plan?.bundle_digest).toBe("3".repeat(64));
  expect(calls).toBe(2);
  const latest = (await f.metadata.get(id))!;
  const newer = { ...latest, revision: latest.revision + 1, phase: "planning" as const,
    current_planning_operation_id: `task_session_operation_${"d".repeat(26)}` };
  expect(await f.metadata.save(newer, latest.revision)).toBe(true);
  await generateInFixture(f.service(), f.metadata, { ...original, expected_revision: newer.revision });
  expect(await f.metadata.get(id)).toEqual(newer);
  expect(calls).toBe(2);
});
