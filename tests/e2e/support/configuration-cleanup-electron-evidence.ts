import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect } from "@playwright/test";
import { onePixElectronArgs } from "./onepix-electron-launch.js";

/** Test-only original Main/Utility/native process evidence. Every launch uses its own journal root. */
export async function launchCleanupElectron(profile: string, options: { observeRequests?: boolean } = {}) {
  await mkdir(profile, { recursive: true });
  const journalRoot = join(profile, `process-journals-${randomUUID()}`);
  await mkdir(journalRoot);
  const parentJournal = join(journalRoot, "parent.jsonl");
  const executablePath = createRequire(import.meta.url)("electron") as string;
  const args = onePixElectronArgs(profile, ["--force-color-profile=srgb"]);
  if (options.observeRequests) args[args.length - 3] = resolve("tests/e2e/fixtures/asset-understanding-electron-main.cjs");
  const record = (value: object) => appendFile(parentJournal, JSON.stringify({ ...value, observed_at: new Date().toISOString() }) + "\n");
  await record({ event: "launch_requested", args, cwd: resolve("."), executablePath });
  const application = await _electron.launch({
    args, chromiumSandbox: true, cwd: resolve("."), executablePath,
    env: { ...process.env, ONEPIX_E2E_TEST_MODE: "1", ONEPIX_CLEANUP_EVIDENCE_ROOT: journalRoot },
    timeout: 20_000,
  });
  const originalChild = application.process();
  const originalExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, fail) => {
    originalChild.once("error", fail);
    originalChild.once("exit", (code, signal) => {
      void record({ event: "original_exit", pid: originalChild.pid, code, signal }).then(() => done({ code, signal }), fail);
    });
  });
  await record({ event: "original_handle", pid: originalChild.pid });
  let cancelled = false;
  const cancel = (signal: NodeJS.Signals) => {
    if (originalChild.exitCode !== null || originalChild.signalCode !== null) return;
    cancelled = true;
    void record({ event: "original_cancel", signal });
    originalChild.kill(signal);
  };
  // Main/Utility original observer deadline is 150s. Leave actual graceful close/drain room.
  const deadline = setTimeout(() => cancel("SIGTERM"), 160_000);
  const fallback = setTimeout(() => cancel("SIGKILL"), 165_000);
  return {
    application, journalRoot,
    async close() {
      let closeError: unknown;
      try {
        if (options.observeRequests) {
          await application.evaluate(async () => {
            const observer = (globalThis as typeof globalThis & { __onepixAssetRequestObserver?: { drain(): Promise<void> } }).__onepixAssetRequestObserver;
            if (!observer) throw Error("Original request observer unavailable");
            await observer.drain();
          }).catch(error => { closeError = error; });
        }
        await application.close().catch(error => { closeError ??= error; });
        const terminal = await originalExit;
        await record({ event: "original_wait_consumed", ...terminal });
        const journals = await readdir(journalRoot);
        expect(journals).toContain("main.jsonl");
        const parsed = new Map<string, Record<string, any>[]>();
        for (const name of journals.filter(name => name.endsWith(".jsonl") && name !== "parent.jsonl" && name !== "requests.jsonl")) {
          const rows = (await readFile(join(journalRoot, name), "utf8")).trim().split("\n").map(row => JSON.parse(row));
          parsed.set(name, rows);
          expect(rows.some(row => row.event === "observer_installed"), name).toBe(true);
          for (const launch of rows.filter(row => row.event === "spawn" || row.event === "utility_fork")) {
            expect(rows.filter(row => row.child_id === launch.child_id && (row.event === "exit" || row.event === "pre_spawn_failure")), `${name}:${launch.child_id}`).toHaveLength(1);
            if (launch.event === "utility_fork") {
              expect(launch.argv).toHaveLength(4);
              expect(journals).toContain(`${launch.child_role}.jsonl`);
            }
          }
          const ownExit = rows.find(row => row.event === "process_exit");
          if (ownExit) expect(ownExit.live_child_ids, name).toEqual([]);
        }
        for (const [name] of parsed) {
          if (name === "main.jsonl") continue;
          const role = name.slice(0, -6);
          const mainRows = parsed.get("main.jsonl")!;
          const fork = mainRows.find(row => row.event === "utility_fork" && row.child_role === role);
          expect(fork, `${name}: original Utility handle`).toBeDefined();
          expect(mainRows.some(row => row.event === "exit" && row.child_id === fork!.child_id), `${name}: original Utility exit`).toBe(true);
        }
        if (options.observeRequests) {
          const responses = (await readFile(join(journalRoot, "requests.jsonl"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
          expect(responses.filter(row => row.event === "utility_response_failed")).toEqual([]);
          for (const command of responses.filter(row => row.event === "utility_command_observed")) {
            expect(responses.filter(row => row.event === "utility_response_observed" && row.role === command.role && row.request_id === command.request_id)).toHaveLength(1);
          }
          expect(responses.filter(row => row.event === "utility_responses_consumed")).toHaveLength(1);
        }
        expect(cancelled, "Owned process cancellation is failure, not graceful shutdown proof").toBe(false);
        expect(terminal).toEqual({ code: 0, signal: null });
        if (closeError) throw closeError;
      } finally {
        clearTimeout(deadline);
        clearTimeout(fallback);
      }
    },
  };
}
