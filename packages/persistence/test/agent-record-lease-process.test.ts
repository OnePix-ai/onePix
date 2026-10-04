import { fork } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readAgentRecord, withAgentRecordLease } from "../src/agent-record-file.js";

it("releases the actual record writer's held lease after parent death without deleting its record", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-record-lease-death-"));
  const writer = fork(new URL("./fixtures/record-lease-writer.mts", import.meta.url), [root], {
    execArgv: ["--import", join(process.cwd(), "scripts/register-typescript-relative-loader.mjs")],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  writer.stderr?.on("data", bytes => { stderr += String(bytes); });
  try {
    await new Promise<void>((resolve, reject) => {
      writer.once("message", () => resolve());
      writer.once("error", reject);
      writer.once("exit", code => reject(Error(`writer exited ${code}: ${stderr}`)));
    });
    const exited = new Promise<void>(resolve => writer.once("exit", () => resolve()));
    writer.kill("SIGKILL");
    await exited;
    await withAgentRecordLease(root, "creation-journals-v1", "crash-owner", async () => {
      const record = await readAgentRecord(root, "creation-journals-v1", "crash-owner", value => value as { id: string; value: string }, record => record.id);
      expect(record).toEqual({ id: "crash-owner", value: "preserved" });
    });
  } finally {
    if (writer.exitCode === null && writer.signalCode === null) writer.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

it("serializes real competing record writers without a lost update", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-record-lease-race-"));
  const writers = [0, 1].map(() => fork(new URL("./fixtures/record-lease-writer.mts", import.meta.url), [root, "increment"], {
    execArgv: ["--import", join(process.cwd(), "scripts/register-typescript-relative-loader.mjs")],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  }));
  try {
    await Promise.all(writers.map(writer => new Promise<void>((resolve, reject) => {
      let stderr = "";
      writer.stderr?.on("data", bytes => { stderr += String(bytes); });
      writer.once("error", reject);
      writer.once("exit", code => code === 0 ? resolve() : reject(Error(`writer ${code}: ${stderr}`)));
    })));
    const record = await readAgentRecord(root, "creation-journals-v1", "counter", value => value as { id: string; value: number }, value => value.id);
    expect(record?.value).toBe(6);
  } finally {
    for (const writer of writers) if (writer.exitCode === null && writer.signalCode === null) writer.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
}, 15000);
