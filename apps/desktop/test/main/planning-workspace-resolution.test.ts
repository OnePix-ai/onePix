import { expect, test } from "vitest";
import { mkdir, mkdtemp, rename, realpath, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePlanningWorkspace } from "../../src/main/planning-workspace-resolution.js";
import { taskSessionSchema } from "@onepix/domain";
import { FileTaskSessionStore } from "@onepix/persistence";
import { recordFileName, writeAgentRecord } from "../../../../packages/persistence/src/agent-record-file.js";
import { installCleanupNativeEvidence } from "../../../../tests/support/configuration-cleanup-native-evidence.js";

test("host resolution authenticates real workspace/task domains and rejects scope change across await", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-planning-resolution-")));
  console.info("Retained planning workspace fixture:", root);
  const workspaceRoot = join(root, "workspace");
  await mkdir(workspaceRoot);
  const taskId = `task_session_${"a".repeat(26)}`;
  const otherTaskId = `task_session_${"b".repeat(26)}`;
  const projectId = `project_${"c".repeat(26)}`;
  let foreign = false;
  let replace = false;
  const dependencies = {
    globalWorkspaceRoot: workspaceRoot,
    projects: { get: async () => undefined },
    tasks: { get: async (taskSessionId: string) => {
      if (replace) {
        replace = false;
        await rename(workspaceRoot, join(root, "retained-original"));
        await mkdir(workspaceRoot);
      }
      return { task_session_id: taskSessionId, project_id: foreign ? projectId : undefined };
    } },
  };
  const standalone = await resolvePlanningWorkspace(dependencies, {
    workspace: { display_title: "Original", output_policy: "global" },
  }, new AbortController().signal);
  const task = await resolvePlanningWorkspace(dependencies, {
    workspace: { display_title: "Original", output_policy: "global" }, task_session_id: taskId,
  }, new AbortController().signal);
  const other = await resolvePlanningWorkspace(dependencies, {
    workspace: { display_title: "Original", output_policy: "global" }, task_session_id: otherTaskId,
  }, new AbortController().signal);
  expect(new Set([standalone.workspace_digest, task.workspace_digest, other.workspace_digest]).size).toBe(3);
  expect(await resolvePlanningWorkspace(dependencies, {
    ...task, owner_id: "original", owner_token: "a".repeat(64), schema_version: 1,
    created_at: "2026-09-30T00:00:00Z",
  }, new AbortController().signal)).toEqual(task);
  foreign = true;
  await expect(resolvePlanningWorkspace(dependencies, {
    workspace: { display_title: "Original", output_policy: "global" }, task_session_id: taskId,
  }, new AbortController().signal)).rejects.toThrow("planning_attachment_workspace_denied");
  foreign = false;
  replace = true;
  await expect(resolvePlanningWorkspace(dependencies, {
    workspace: { display_title: "Original", output_policy: "global" }, task_session_id: taskId,
  }, new AbortController().signal)).rejects.toThrow("planning_attachment_workspace_changed");
});

async function metadataFixture(name: string) {
  const h = await installCleanupNativeEvidence("planning-owner-" + name);
  try {
    const root = join(h.path, "store"), metadata = new FileTaskSessionStore(root);
    const original = taskSessionSchema.parse({
      schema_version: 1, task_session_id: "task_session_" + "a".repeat(26),
      kind: "agent", phase: "draft", display_title: "Original", output_policy: "global",
      revision: 0, agent_session_ids: [], run_task_ids: [],
      agent_composition: { schema_version: 2, source_selections: { knowledge: [], skills: [], styles: [] } },
      created_at: "2026-09-30T00:00:00Z", updated_at: "2026-09-30T00:00:00Z",
    });
    expect(await metadata.save(original, null)).toBe(true);
    const request = {
      workspace: { display_title: "Original", output_policy: "global" as const },
      task_session_id: original.task_session_id,
    };
    return {
      h, root, metadata, original, request,
      dependencies: { globalWorkspaceRoot: h.path, projects: { get: async () => undefined }, tasks: metadata },
      path: join(root, "task-sessions", recordFileName(original.task_session_id)),
    };
  } catch (error) { await h.drain(); throw error; }
}

test("workspace ownership reads actual metadata twice per call without requiring a creation conversation", async () => {
  const f = await metadataFixture("fresh");
  try {
    const get = f.metadata.get.bind(f.metadata), ids: string[] = [];
    f.metadata.get = async id => { ids.push(id); return get(id); };
    const first = await resolvePlanningWorkspace(f.dependencies, f.request, new AbortController().signal);
    expect(ids).toEqual([f.original.task_session_id, f.original.task_session_id]);
    expect(first).toMatchObject({ scope: { kind: "global" }, task_session_id: f.original.task_session_id });
    // No aggregate/journal is seeded: ownership is established by the canonical metadata record.
    expect(await readdir(f.root)).not.toContain("creation-journals-v2");
    expect(await resolvePlanningWorkspace(f.dependencies, f.request, new AbortController().signal)).toEqual(first);
    expect(ids).toEqual(Array(4).fill(f.original.task_session_id));

    let changed = false;
    f.metadata.get = async id => {
      const current = await get(id);
      if (!changed) {
        changed = true;
        // The first read returns its actual old record; the second must observe this real CAS.
        expect(await f.metadata.save(taskSessionSchema.parse({
          ...f.original, revision: 1, project_id: "project_" + "b".repeat(26), output_policy: "project",
        }), 0)).toBe(true);
      }
      return current;
    };
    await expect(resolvePlanningWorkspace(f.dependencies, f.request, new AbortController().signal))
      .rejects.toThrow("planning_attachment_workspace_denied");
    // A later invocation must not reuse the earlier accepted global owner.
    f.metadata.get = get;
    await expect(resolvePlanningWorkspace(f.dependencies, f.request, new AbortController().signal))
      .rejects.toThrow("planning_attachment_workspace_denied");
  } finally { await f.h.drain(); }
});

test("workspace ownership rejects a missing task, disappearance between reads, and cancellation around actual reads", async () => {
  const f = await metadataFixture("missing-cancel");
  try {
    await expect(resolvePlanningWorkspace(f.dependencies, {
      ...f.request, task_session_id: "task_session_" + "z".repeat(26),
    }, new AbortController().signal)).rejects.toThrow("planning_attachment_workspace_denied");
    const get = f.metadata.get.bind(f.metadata);
    let calls = 0;
    const before = new AbortController(), after = new AbortController();
    const beforeReason = Error("original_before_read"), afterReason = Error("original_after_read");
    f.metadata.get = async id => { calls++; return get(id); };
    before.abort(beforeReason);
    await expect(resolvePlanningWorkspace(f.dependencies, f.request, before.signal)).rejects.toBe(beforeReason);
    expect(calls).toBe(0);
    f.metadata.get = async id => {
      calls++;
      const current = await get(id);
      after.abort(afterReason);
      return current;
    };
    await expect(resolvePlanningWorkspace(f.dependencies, f.request, after.signal)).rejects.toBe(afterReason);
    expect(calls).toBe(1);

    let moved = false;
    const bytes = await readFile(f.path);
    f.metadata.get = async id => {
      const current = await get(id);
      if (!moved) { moved = true; await rename(f.path, f.path + ".retained"); }
      return current;
    };
    await expect(resolvePlanningWorkspace(f.dependencies, f.request, new AbortController().signal))
      .rejects.toThrow("planning_attachment_workspace_denied");
    expect(await readFile(f.path + ".retained")).toEqual(bytes);
  } finally { await f.h.drain(); }
});

test.each(["digest", "schema", "record-key", "duplicate-key", "utf8"] as const)(
  "workspace metadata projection preserves actual %s validation and non-destructive isolation",
  async defect => {
    const f = await metadataFixture(defect);
    try {
      if (defect === "schema") {
        await writeAgentRecord(f.root, "task-sessions", f.original.task_session_id, { ...f.original, phase: "not-a-phase" });
      } else if (defect === "record-key") {
        await writeAgentRecord(f.root, "task-sessions", f.original.task_session_id, {
          ...f.original, task_session_id: "task_session_" + "b".repeat(26),
        });
      } else if (defect === "utf8") {
        await writeFile(f.path, Buffer.from([0xff]));
      } else {
        const bytes = await readFile(f.path, "utf8");
        if (defect === "digest") {
          const envelope = JSON.parse(bytes);
          envelope.digest = "0".repeat(64);
          await writeFile(f.path, JSON.stringify(envelope));
        } else {
          await writeFile(f.path, bytes.replace('"schema_version":1', '"schema_version":1,"schema_version":1'));
        }
      }
      const retained = await readFile(f.path);
      await expect(resolvePlanningWorkspace(f.dependencies, f.request, new AbortController().signal))
        .rejects.toThrow("record_quarantined");
      const bad = (await readdir(join(f.root, "task-sessions"))).filter(name =>
        name.startsWith(recordFileName(f.original.task_session_id) + ".") && name.endsWith(".bad"));
      expect(bad).toHaveLength(1);
      expect(await readFile(join(f.root, "task-sessions", bad[0]!))).toEqual(retained);
      await expect(readFile(f.path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await f.h.drain(); }
  },
);
