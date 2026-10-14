import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const { observerConfigFor } = createRequire(import.meta.url)("../e2e/fixtures/product-entry-observer.cjs");
const roots: string[] = [];
const names = ["ONEPIX_PRODUCT_ENTRY_OBSERVER", "ONEPIX_QUALITY_OBSERVER_CONFIG"] as const;
const environment = Object.fromEntries(names.map(name => [name, process.env[name]]));
afterEach(async () => {
  for (const name of names) {
    if (environment[name] === undefined) delete process.env[name];
    else process.env[name] = environment[name];
  }
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function logPath(caseName = "e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video", prefix = "fresh-mixed") {
  const base = resolve("test-results/playwright");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "invocation-"));
  roots.push(root);
  const directory = join(root, caseName, `${prefix}-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  return join(directory, "model.jsonl");
}
function clock() {
  const start = Date.now();
  return { scenario_started_at: start, deadline_at: start + 1_330_000 };
}

it("uses the declared mixed-media clock in a fresh owned invocation without changing quotas", async () => {
  const declared = clock();
  const result = observerConfigFor(await logPath(), declared);
  const config = JSON.parse(await readFile(result.config, "utf8"));
  expect(config.deadline_at).toBe(declared.deadline_at);
  expect(config.original_scenario_clock).toEqual(declared);
  expect(config.limits).toEqual({ native: 10000, render: 128, controlled: 256, bytes: 128 * 1024 * 1024 });
});

it("refuses another test case borrowing the mixed-media clock", async () => {
  expect(() => observerConfigFor("not-an-absolute-log", clock())).toThrow();
  const log = await logPath("e2e-unrelated-test");
  expect(() => observerConfigFor(log, clock())).toThrow("exact_mixed03_observation_output_required");
});

it.each(["future", "expired", "wrong-duration"])("refuses an invalid mixed-media clock: %s", async kind => {
  const declared = clock();
  if (kind === "future") { declared.scenario_started_at += 10_000; declared.deadline_at += 10_000; }
  if (kind === "expired") { declared.scenario_started_at -= 1_340_000; declared.deadline_at -= 1_340_000; }
  if (kind === "wrong-duration") declared.deadline_at += 1;
  const log = await logPath();
  expect(() => observerConfigFor(log, declared)).toThrow("original_mixed03_observation_clock_invalid");
});

it("uses the declared complete file/research clock only for its exact fresh case", async () => {
  const declared = clock();
  const result = observerConfigFor(await logPath("e2e-product-entry-resource-c80dc-esearch-across-cold-restart", "original"), declared);
  const config = JSON.parse(await readFile(result.config, "utf8"));
  expect(config.original_scenario_clock).toEqual(declared);
  expect(config.deadline_at).toBe(declared.deadline_at);
  expect(config.limits).toEqual({ native: 10000, render: 128, controlled: 256, bytes: 128 * 1024 * 1024 });
});
it("refuses another resource scenario borrowing the complete file/research clock", async () => {
  const log = await logPath("e2e-product-entry-resource-75478-fecycle-across-cold-restart", "original");
  expect(() => observerConfigFor(log, clock())).toThrow("exact_mixed03_observation_output_required");
});
