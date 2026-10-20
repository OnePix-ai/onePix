import { fork, type ChildProcess } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readAgentRecord, withAgentRecordLease } from "../src/agent-record-file.js";
import { freshOutputRoot } from "../../../tests/support/invocation-output.js";

class WriterExitFailure {
  constructor(readonly code: number | null, readonly stderr: () => string) {}
  reportAfterClose(): Error { return Error(`writer ${this.code}: ${this.stderr()}`); }
}

async function finishWriters(root: string, writers: readonly ChildProcess[], closed: readonly Promise<void>[], failed: boolean) {
  for (const writer of writers) if (writer.exitCode === null && writer.signalCode === null) writer.kill("SIGKILL");
  await Promise.all(closed);
  if (failed) await cp(root, join(freshOutputRoot("agent-record-lease-process-failed"), root.split("/").pop()!), { recursive: true });
  await rm(root, { recursive: true, force: true });
}

it("releases the actual record writer's held lease after parent death without deleting its record", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-record-lease-death-"));
  const writer = fork(new URL("./fixtures/record-lease-writer.mts", import.meta.url), [root], {
    execArgv: ["--import", join(process.cwd(), "scripts/register-typescript-relative-loader.mjs")],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  const closed = new Promise<void>(resolve => writer.once("close", () => resolve()));
  let failed = false, failure: unknown;
  let stderr = "";
  writer.stderr?.on("data", bytes => { stderr = (stderr + String(bytes)).slice(-32768); });
  try {
    await new Promise<void>((resolve, reject) => {
      writer.once("message", () => resolve());
      writer.once("error", reject);
      writer.once("exit", code => reject(new WriterExitFailure(code, () => stderr)));
    });
    const exited = new Promise<void>(resolve => writer.once("exit", () => resolve()));
    writer.kill("SIGKILL");
    await exited;
    await withAgentRecordLease(root, "creation-journals-v2", "crash-owner", async () => {
      const record = await readAgentRecord(root, "creation-journals-v2", "crash-owner", value => value as { id: string; value: string }, record => record.id);
      expect(record).toEqual({ id: "crash-owner", value: "preserved" });
    });
  } catch (error) { failed = true; failure = error; }
  finally {
    try { await finishWriters(root, [writer], [closed], failed); }
    catch (error) { if (!failed) throw error; console.error("Failed to retain the original writer fixture", error); }
  }
  if (failed) throw failure instanceof WriterExitFailure ? failure.reportAfterClose() : failure;
}, 15000);

it.each([
  { label: "serializes real competing record writers without a lost update", initialized: false },
  { label: "serializes real competing record writers after original namespace initialization", initialized: true },
])("$label", async ({ initialized }) => {
  const root = await mkdtemp(join(tmpdir(), "onepix-record-lease-race-"));
  let writers: ChildProcess[] = [];
  let closed: Promise<void>[] = [];
  let failed = false, failure: unknown;
  try {
    if (initialized) await withAgentRecordLease(root, "creation-journals-v2", "counter", async () => {
      const record = await readAgentRecord(root, "creation-journals-v2", "counter", value => value as { id: string; value: number }, value => value.id);
      expect(record).toBeUndefined();
    });
    writers = [0, 1].map(() => fork(new URL("./fixtures/record-lease-writer.mts", import.meta.url), [root, "increment"], {
      execArgv: ["--import", join(process.cwd(), "scripts/register-typescript-relative-loader.mjs")],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    }));
    closed = writers.map(writer => new Promise<void>(resolve => writer.once("close", () => resolve())));
    await Promise.all(writers.map(writer => new Promise<void>((resolve, reject) => {
      let stderr = "";
      writer.stderr?.on("data", bytes => { stderr = (stderr + String(bytes)).slice(-32768); });
      writer.once("error", reject);
      writer.once("exit", code => code === 0 ? resolve() : reject(new WriterExitFailure(code, () => stderr)));
    })));
    const record = await readAgentRecord(root, "creation-journals-v2", "counter", value => value as { id: string; value: number }, value => value.id);
    expect(record?.value).toBe(6);
  } catch (error) { failed = true; failure = error; }
  finally {
    try { await finishWriters(root, writers, closed, failed); }
    catch (error) { if (!failed) throw error; console.error("Failed to retain the original writer fixture", error); }
  }
  if (failed) throw failure instanceof WriterExitFailure ? failure.reportAfterClose() : failure;
}, 15000);
