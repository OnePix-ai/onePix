import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import type { TaskSessionGetRequestV1 } from "@onepix/contracts";
import { createStandaloneCreationHost } from "../src/standalone.js";

const { settle, get, getForTask, initialize, close } = vi.hoisted(() => ({
  settle: vi.fn(), get: vi.fn(), getForTask: vi.fn(), initialize: vi.fn(), close: vi.fn(),
}));
vi.mock("../src/host.js", () => ({
  createNodeCreationHost: async () => ({
    providerHost: { applyStartupSnapshot: vi.fn(), dispose: vi.fn() },
    runtimeOptions: { agentService: { initialize, getForTask } },
    taskSessionService: { initialize: vi.fn(), get },
    taskResources: { dispose: vi.fn() }, close, settleOwnedWork: settle,
  }),
}));

it("inspects the requested page once and projects the retained planning status", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-inspect-"));
  const task = "task_session_" + "a".repeat(26);
  const input = { schema_version: 1 as const, task_session_id: task, conversation_page_size: 2, conversation_after_sequence: 49 };
  get.mockImplementation(async (request: TaskSessionGetRequestV1) => {
    const first = (request.conversation_after_sequence ?? -1) + 1;
    return { task_session_id: task, phase: "conversing", agent_attempt_ids: ["attempt"],
      conversation: Array.from({ length: request.conversation_page_size ?? 50 }, (_, i) => ({ sequence: first + i })),
    };
  });
  getForTask.mockResolvedValue({ status: "failed" });
  let host: Awaited<ReturnType<typeof createStandaloneCreationHost>> | undefined;
  try {
    host = await createStandaloneCreationHost({
      schema_version: 1, onePixRoot: join(home, ".onepix"), repositoryRoot: resolve("."),
      resourcesRoot: resolve("resources"), nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard"),
      documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"), executionMode: "development",
    });
    const result = await host.execute({ command: "inspect", input });
    expect(result).toMatchObject({ status: "failed", value: { conversation: [{ sequence: 50 }, { sequence: 51 }] } });
    expect(get).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
    expect(getForTask).toHaveBeenCalledExactlyOnceWith("attempt");
    expect(settle).not.toHaveBeenCalled();
  } finally {
    await host?.close();
    await rm(home, { recursive: true, force: true });
  }
});

it("closes an assembled host when cancellation arrives while loading retained Agent sessions", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-startup-cancel-"));
  const controller = new AbortController();
  const reason = Error("startup_cancelled");
  initialize.mockImplementationOnce(async () => { controller.abort(reason); });
  close.mockClear();
  try {
    await expect(createStandaloneCreationHost({
      schema_version: 1, onePixRoot: join(home, ".onepix"), repositoryRoot: resolve("."),
      resourcesRoot: resolve("resources"), nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard"),
      documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"), executionMode: "development",
    }, { startupSignal: controller.signal })).rejects.toBe(reason);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
