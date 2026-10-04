import { FsTaskWorkspaceStore } from "../../src/task-workspace-store.js";

const [tasksRoot, taskId] = process.argv.slice(2);
if (tasksRoot === undefined || taskId === undefined) process.exit(2);

function waitForMessage(expected: string): Promise<void> {
  return new Promise((resolve) => {
    const listener = (message: unknown) => {
      if (message !== expected) return;
      process.off("message", listener);
      resolve();
    };
    process.on("message", listener);
  });
}

const store = new FsTaskWorkspaceStore(tasksRoot, { deleteHooks: {
  beforeRename: async () => {
    process.send?.({ type: "reserved" });
    await waitForMessage("release");
  },
  beforeSlotReserve: async () => {
    process.send?.({ type: "contending" });
    await waitForMessage("reserve");
  },
} });
const outcome = await store.createOwned({
  created_at: "2026-08-12T09:00:00.000Z",
  display_title: "cap worker",
  output_policy: "global",
  schema_version: 1,
  task_id: taskId,
  updated_at: "2026-08-12T09:00:00.000Z",
});
if (outcome.status !== "created") process.exit(3);
process.send?.({ type: "prepared" });
await waitForMessage("start");
try {
  await store.deleteIfOwned(outcome.ownership);
} catch {
  process.send?.({ type: "failed" });
}
