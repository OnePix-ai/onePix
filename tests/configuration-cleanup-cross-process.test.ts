import { readFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { expect, it } from "vitest";

it("test-only process observer records actual launch and original exit without changing argv or stdio", async () => {
  const root = resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/failed-fixtures", `cross-process-${randomUUID()}`);
  await mkdir(root);
  const observer = resolve("tests/e2e/fixtures/configuration-cleanup-process-observer.cjs");
  const source = `const observer=require(${JSON.stringify(observer)}).install({journalRoot:${JSON.stringify(root)},role:'selftest',deadlineMs:2000});const child=require('node:child_process').spawn(process.execPath,['-e','process.stdout.write(\"original\\\\n\")'],{stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',x=>output+=x);child.once('exit',async()=>{await observer.waitForChildren();if(output!=='original\\n')process.exitCode=2;});`;
  const child = spawn(process.execPath, ["-e", source], { stdio: ["ignore", "pipe", "pipe"] });
  const errors: Buffer[] = [];
  child.stderr.on("data", data => errors.push(data));
  const originalExit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, fail) => { child.once("error", fail); child.once("exit", (code, signal) => done({ code, signal })); });
  expect(originalExit, Buffer.concat(errors).toString()).toEqual({ code: 0, signal: null });
  const rows = (await readFile(join(root, "selftest.jsonl"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
  expect(rows.some(row => row.event === "observer_installed")).toBe(true);
  const launched = rows.filter(row => row.event === "spawn");
  expect(launched).toHaveLength(1);
  expect(launched[0].argv).toEqual(["-e", 'process.stdout.write("original\\n")']);
  expect(rows.find(row => row.event === "exit")).toMatchObject({ child_id: launched[0].child_id, code: 0, signal: null });
});

it("test-only deadline cancels the held original child and consumes its actual exit", async () => {
  const root = resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/failed-fixtures", `cross-process-deadline-${randomUUID()}`);
  await mkdir(root);
  const observer = resolve("tests/e2e/fixtures/configuration-cleanup-process-observer.cjs");
  const source = `const observer=require(${JSON.stringify(observer)}).install({journalRoot:${JSON.stringify(root)},role:'deadline',deadlineMs:150});require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});void observer.waitForChildren();`;
  const child = spawn(process.execPath, ["-e", source], { stdio: "ignore" });
  const originalExit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  expect(originalExit).toEqual({ code: 0, signal: null });
  const rows = (await readFile(join(root, "deadline.jsonl"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
  const launch = rows.find(row => row.event === "spawn");
  expect(rows.find(row => row.event === "original_cancel")).toMatchObject({ child_id: launch.child_id, signal: "SIGTERM" });
  expect(rows.find(row => row.event === "exit")).toMatchObject({ child_id: launch.child_id, code: null, signal: "SIGTERM" });
  expect(rows.find(row => row.event === "original_waits_consumed")).toMatchObject({ count: 1 });
  expect(rows.find(row => row.event === "process_exit")).toMatchObject({ live_child_ids: [] });
});
