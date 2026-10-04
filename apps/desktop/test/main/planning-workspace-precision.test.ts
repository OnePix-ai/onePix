import { expect, test, vi } from "vitest";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePlanningWorkspace } from "../../src/main/planning-workspace-resolution.js";

const identity = vi.hoisted(() => ({ root: "", ino: 18_014_398_509_481_984n }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const stat = await actual.lstat(...args);
      if (args[0] !== identity.root) return stat;
      const exact = args[1]?.bigint === true;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
        dev: exact ? 1n : 1,
        ino: exact ? identity.ino : Number(identity.ino),
      });
    },
  };
});

test("host workspace identity preserves 64-bit inode differences before and after actual task awaits", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-planning-precision-")));
  identity.root = join(root, "workspace");
  await mkdir(identity.root);
  console.info("Retained planning precision fixture:", root);
  const dependencies = {
    globalWorkspaceRoot: identity.root,
    projects: { get: async () => undefined },
    tasks: { get: async (request: { task_session_id: string }) => ({ task_session_id: request.task_session_id }) },
  };
  const request = { workspace: { display_title: "Original", output_policy: "global" as const } };
  const first = await resolvePlanningWorkspace(dependencies, request, new AbortController().signal);
  identity.ino += 1n;
  const second = await resolvePlanningWorkspace(dependencies, request, new AbortController().signal);
  expect(Number(identity.ino)).toBe(Number(identity.ino - 1n));
  expect(second.workspace_digest).not.toBe(first.workspace_digest);
  expect(await resolvePlanningWorkspace(dependencies, {
    workspace: { ...request.workspace, display_title: "Edited title" },
  }, new AbortController().signal)).toEqual(second);
  const taskId = `task_session_${"a".repeat(26)}`;
  const originalGet = dependencies.tasks.get;
  dependencies.tasks.get = async request => {
    identity.ino += 1n;
    return originalGet(request);
  };
  await expect(resolvePlanningWorkspace(dependencies, {
    ...request, task_session_id: taskId,
  }, new AbortController().signal)).rejects.toThrow("planning_attachment_workspace_changed");
});
