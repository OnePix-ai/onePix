import { describe, expect, it } from "vitest";

import { FileTaskSessionStore } from "@onepix/persistence";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reconcileLegacyTaskSessions } from "../../src/utility/task-session/reconcile.js";

describe("legacy task session reconciliation", () => {
  it("links an unowned history exactly once without changing its run id", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-task-session-reconcile-"));
    try {
      const sessions = new FileTaskSessionStore(root);
      const histories = {
        async list() {
          return [{
            created_at: "2026-09-01T00:00:00.000Z",
            display_title: "旧任务",
            output_policy: "global" as const,
            status: "completed" as const,
            task_id: "task_legacy_video",
            updated_at: "2026-09-01T00:01:00.000Z",
          }];
        },
      };
      await expect(reconcileLegacyTaskSessions({ histories, sessions })).resolves.toEqual({
        created: 1,
      });
      await expect(reconcileLegacyTaskSessions({ histories, sessions })).resolves.toEqual({
        created: 0,
      });
      const page = await sessions.list();
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        kind: "manual",
        run_task_ids: ["task_legacy_video"],
      });
    } finally {
      await chmod(root, 0o700).catch(() => undefined);
      await rm(root, { force: true, recursive: true });
    }
  });
});
