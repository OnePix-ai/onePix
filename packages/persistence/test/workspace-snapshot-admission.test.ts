import { mkdtemp, realpath, rm, open, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { expect, it } from "vitest";

it("reads the original workspace inside owned resource admission without waiting on its own task lock", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-admission-lock-")));
  const taskId = "task_snapshot_owner", tasks = join(root, "tasks"), workspaces = new FsTaskWorkspaceStore(tasks);
  const record = { schema_version: 1 as const, task_id: taskId, created_at: "2026-09-12T09:00:00.000Z", updated_at: "2026-09-12T09:00:00.000Z", display_title: "Owner", output_policy: "global" as const };
  await workspaces.create(record);
  const path = join(root, "voice.wav"); await writeFile(path, Buffer.from("RIFF\u0010\u0000\u0000\u0000WAVEfmt ", "binary"));
  const handle = await open(path, "r"); let entered = 0;
  try {
    const reference = await new TaskResourceStore(tasks).import(taskId, { handle, displayName: "voice.wav", mediaType: "audio/wav", assertIdentity: async () => { expect((await handle.stat()).isFile()).toBe(true); },
      admit: async () => {
        entered++;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([workspaces.loadSnapshot(taskId), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(Error("workspace read reentered held task lock")), 2000); })]);
          expect(result).toEqual(record);
        } finally { clearTimeout(timer); }
      },
    });
    expect(reference.task_id).toBe(taskId); expect(entered).toBe(4);
  } finally { expect(entered).toBeGreaterThan(0); await handle.close(); await rm(root, { recursive: true, force: true }); }
});


it("rejects substituted workspace identity and preserves missing workspace state during snapshot reads", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-snapshot-identity-")));
  const taskId = "task_snapshot_identity", workspaces = new FsTaskWorkspaceStore(root);
  const record = { schema_version: 1 as const, task_id: taskId, created_at: "2026-09-12T09:00:00.000Z", updated_at: "2026-09-12T09:00:00.000Z", display_title: "Owner", output_policy: "global" as const };
  try {
    await workspaces.create(record);
    const path = join(root, taskId, "workspace.json");
    await rename(path, `${path}.saved`);
    expect(await workspaces.loadSnapshot(taskId)).toBeUndefined();
    await writeFile(path, JSON.stringify({ ...record, task_id: "task_substituted" }));
    await expect(workspaces.loadSnapshot(taskId)).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await rm(path); await rename(`${path}.saved`, path);
    expect(await workspaces.loadSnapshot(taskId)).toEqual(record);
  } finally { await rm(root, { recursive: true, force: true }); }
});
