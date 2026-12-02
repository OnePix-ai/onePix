import { isAbsolute, join, normalize } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { expect, type ElectronApplication } from "@playwright/test";

const fixtureMain = join(
  import.meta.dirname,
  "..",
  "fixtures",
  "onepix-home-electron-main.cjs",
);

export function onePixElectronArgs(
  storageRoot: string,
  flags: readonly string[],
): string[] {
  if (
    typeof storageRoot !== "string" ||
    storageRoot.length === 0 ||
    storageRoot.includes("\0") ||
    !isAbsolute(storageRoot) ||
    normalize(storageRoot) !== storageRoot ||
    flags.some((flag) => typeof flag !== "string" || flag.includes("\0"))
  ) {
    throw new TypeError("onePix Electron E2E storage root is invalid");
  }
  return [
    // Temporary macOS test profiles use Chromium's in-memory keychain.
    ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
    ...flags,
    fixtureMain,
    join(storageRoot, "home"),
    join(storageRoot, "electron-user-data"),
  ];
}

/** Observe the original kernel start after resource preparation, before timing its business steps. */
export async function waitForInitializedTask(
  app: ElectronApplication,
  storageRoot: string,
  ordinal: number,
  // The first task in a fresh profile may initialize the packaged knowledge index.
  { timeout = ordinal === 1 ? 100_000 : 75_000 }: { timeout?: number } = {},
): Promise<void> {
  let kernelStarts: string[] = [];
  await expect.poll(async () => {
    let journal: string;
    try {
      journal = await readFile(join(storageRoot, "home", ".onepix", "cache", "standard-pipeline-fixture-utility-events.jsonl"), "utf8");
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
      throw error;
    }
    // A final incomplete append is not a published event; invalid complete rows still fail.
    kernelStarts = [...new Set(journal.split("\n").slice(0, -1).flatMap(line => {
      const row = JSON.parse(line) as { type?: string; task_id?: string; event?: { kind?: string; event?: { type?: string } } };
      return row.type === "task.event" && typeof row.task_id === "string" &&
        row.event?.kind === "pipeline" && row.event.event?.type === "pipeline.started" ? [row.task_id] : [];
    }))];
    return kernelStarts.length === ordinal;
  }, { timeout }).toBe(true);
  const starts = await app.evaluate(({ app }) => {
    const hook = (app as typeof app & Record<symbol, unknown>)[Symbol.for("onepix.e2e.desktop-diagnostics.v1")];
    if (!hook || typeof hook !== "object" || !("snapshot" in hook) || typeof hook.snapshot !== "function") throw Error("Desktop diagnostics hook is unavailable");
    return (hook.snapshot() as { taskStarts: readonly { taskId: string }[] }).taskStarts;
  });
  expect(starts).toHaveLength(ordinal);
  expect(starts[ordinal - 1]!.taskId).toBe(kernelStarts[ordinal - 1]);
}

/** Bounded observation only; diagnostic writes never replace the original test outcome. */
export function observeElectronProcess(app: ElectronApplication, storageRoot: string): () => Promise<void> {
  const child = app.process(), chunks: Buffer[] = [];
  let bytes = 0;
  const capture = (chunk: Buffer) => {
    const kept = Buffer.from(chunk.subarray(0, Math.max(0, 65_536 - bytes)));
    bytes += kept.length;
    if (kept.length) chunks.push(kept);
  };
  child.stderr?.on("data", capture);
  return async () => {
    child.stderr?.off("data", capture);
    try {
      await writeFile(join(storageRoot, "electron-process-observation.json"), JSON.stringify({
        exit_code: child.exitCode, signal: child.signalCode, stderr: Buffer.concat(chunks).toString("utf8"),
      }, null, 2));
    } catch { /* Preserve the original close or test failure. */ }
  };
}
