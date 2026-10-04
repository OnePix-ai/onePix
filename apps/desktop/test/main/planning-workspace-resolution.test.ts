import { expect, test } from "vitest";
import { mkdir, mkdtemp, rename, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePlanningWorkspace } from "../../src/main/planning-workspace-resolution.js";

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
    tasks: { get: async (request: { task_session_id: string }) => {
      if (replace) {
        replace = false;
        await rename(workspaceRoot, join(root, "retained-original"));
        await mkdir(workspaceRoot);
      }
      return { task_session_id: request.task_session_id, project_id: foreign ? projectId : undefined };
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
