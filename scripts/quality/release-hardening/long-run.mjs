import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { arch, platform } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { _electron as electron } from "@playwright/test";
import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
} from "@onepix/application";
import { pipelineRequestSchema, templateBundleRefSchema } from "@onepix/domain";
import {
  FsArtifactStore,
  FsCheckpointStore,
  FsEventStore,
  FsTaskStore,
} from "@onepix/persistence";

import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../../packages/node-engine/src/internal/shared/onepix-user-data-layout.ts";

import { writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";
import {
  discoverOwnedUtilityPid,
  listOwnedProcessIds,
  readOwnedUtilityProcessMetrics,
} from "./process-metrics.mjs";

const candidatePattern = /^[a-f0-9]{40}$/u;
const mebibyte = 1024 * 1024;
const repositoryRoot = resolve(import.meta.dirname, "../../..");
const desktopMain = join(
  repositoryRoot,
  "tests",
  "e2e",
  "fixtures",
  "onepix-home-electron-main.cjs",
);
const require = createRequire(import.meta.url);
const electronExecutable = require("electron");
const execFileAsync = promisify(execFile);
const utilityMetricSampleCount = 5;
const utilityMetricSampleDelayMs = 100;

export const RELEASE_HARDENING_LONG_RUN_PROTOCOL = Object.freeze({
  cancel_cycles: 10,
  measured_tasks: 30,
  resume_cycles: 10,
  utility_restart_cycles: 3,
  warmup_tasks: 5,
});

export const RELEASE_HARDENING_LONG_RUN_PIPELINES = Object.freeze([
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
]);

function fail(message) {
  throw new TypeError(`ReleaseHardening long-run ${message}`);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function freeze(value) {
  if (Array.isArray(value)) {
    for (const entry of value) freeze(entry);
  } else if (plainRecord(value)) {
    for (const entry of Object.values(value)) freeze(entry);
  }
  return Object.freeze(value);
}

function runtimeTarget(value) {
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(value)) {
    fail("runtime target is invalid");
  }
  return value;
}

function nonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${label} is invalid`);
  return value;
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${label} is invalid`);
  return value;
}

export function createLongRunSchedule() {
  const warmups = RELEASE_HARDENING_LONG_RUN_PIPELINES.map((pipelineId, index) => freeze({
    index,
    lifecycle: "complete",
    phase: "warmup",
    pipeline_id: pipelineId,
    restart_utility: false,
  }));
  const measured = [];
  for (let index = 0; index < RELEASE_HARDENING_LONG_RUN_PROTOCOL.measured_tasks; index += 1) {
    const lifecycle = index < 10 ? "complete" : index < 20 ? "cancel" : "resume";
    measured.push(freeze({
      index,
      lifecycle,
      phase: "measured",
      pipeline_id: index < 20
        ? RELEASE_HARDENING_LONG_RUN_PIPELINES[index % RELEASE_HARDENING_LONG_RUN_PIPELINES.length]
        : "standard",
      restart_utility: [21, 24, 27].includes(index),
    }));
  }
  return freeze({ measured, warmups });
}

function parseMetrics(value, label) {
  if (!plainRecord(value)) fail(`${label} metrics are invalid`);
  return freeze({
    active_handles: nonNegativeInteger(value.active_handles, `${label} handles`),
    pid: positiveInteger(value.pid, `${label} PID`),
    rss_bytes: positiveInteger(value.rss_bytes, `${label} RSS`),
  });
}

export function selectStableUtilityMetrics(samples, label) {
  if (
    !["baseline", "final"].includes(label) ||
    !Array.isArray(samples) ||
    samples.length !== utilityMetricSampleCount
  ) {
    fail("Utility metric sample window is invalid");
  }
  const parsed = samples.map((sample) => parseMetrics(sample, `${label} sample`));
  const pid = parsed[0].pid;
  if (parsed.some((sample) => sample.pid !== pid)) {
    fail(`${label} samples must observe the same Utility process`);
  }
  const median = (field) => [...parsed]
    .sort((left, right) => left[field] - right[field])
    [Math.floor(parsed.length / 2)][field];
  return freeze({
    active_handles: median("active_handles"),
    pid,
    rss_bytes: median("rss_bytes"),
  });
}

function parseStores(value) {
  const names = ["artifacts", "checkpoints", "events", "history"];
  if (
    !plainRecord(value) ||
    Object.keys(value).sort().join("\n") !== names.sort().join("\n") ||
    names.some((name) => value[name] !== true)
  ) {
    fail("store validation failed");
  }
  return freeze({ artifacts: true, checkpoints: true, events: true, history: true });
}

function parseTasks(value) {
  const expected = createLongRunSchedule().measured;
  if (!Array.isArray(value) || value.length !== RELEASE_HARDENING_LONG_RUN_PROTOCOL.measured_tasks) {
    fail("requires exactly thirty measured task observations");
  }
  return freeze(value.map((task, index) => {
    const definition = expected[index];
    if (
      !plainRecord(task) ||
      task.index !== definition.index ||
      task.lifecycle !== definition.lifecycle ||
      task.pipeline_id !== definition.pipeline_id ||
      task.restart_utility !== definition.restart_utility
    ) {
      fail("task observation does not match the deterministic schedule");
    }
    const expectedStatus = definition.lifecycle === "cancel" ? "cancelled" : "completed";
    if (task.status !== expectedStatus) {
      fail(`unexpected task failure at measured index ${index}`);
    }
    return {
      index,
      lifecycle: definition.lifecycle,
      pipeline_id: definition.pipeline_id,
      restart_utility: definition.restart_utility,
      status: expectedStatus,
    };
  }));
}

export function createLongRunReport(value) {
  if (!plainRecord(value) || !candidatePattern.test(value.candidate_sha)) {
    fail("candidate identity is invalid");
  }
  const baseline = parseMetrics(value.baseline_metrics, "baseline");
  const final = parseMetrics(value.final_metrics, "final");
  const handleDelta = final.active_handles - baseline.active_handles;
  const rssGrowth = final.rss_bytes - baseline.rss_bytes;
  const rssFraction = rssGrowth / baseline.rss_bytes;
  if (handleDelta > 16) fail("active handle growth exceeded the limit");
  if (rssGrowth > 128 * mebibyte || rssFraction > 0.25) {
    fail("Utility RSS growth exceeded the limit");
  }
  if (nonNegativeInteger(value.external_request_count, "network count") !== 0) {
    fail("external network operation was observed");
  }
  if (nonNegativeInteger(value.paid_operation_count, "paid count") !== 0) {
    fail("paid operation was observed");
  }
  if (nonNegativeInteger(value.orphan_process_count, "orphan count") !== 0) {
    fail("orphan process was observed");
  }
  return freeze({
    baseline_metrics: baseline,
    candidate_sha: value.candidate_sha,
    external_request_count: 0,
    final_metrics: final,
    metrics: {
      active_handle_delta: handleDelta,
      active_handle_limit: 16,
      rss_growth_bytes: rssGrowth,
      rss_growth_fraction: rssFraction,
      rss_growth_limit_bytes: 128 * mebibyte,
      rss_growth_limit_fraction: 0.25,
    },
    orphan_process_count: 0,
    paid_operation_count: 0,
    pipelines: RELEASE_HARDENING_LONG_RUN_PIPELINES,
    protocol: RELEASE_HARDENING_LONG_RUN_PROTOCOL,
    runtime_target: runtimeTarget(value.runtime_target),
    schema_version: 1,
    status: "PASS",
    store_validation: parseStores(value.store_validation),
    tasks: parseTasks(value.tasks),
  });
}

export async function runLongRunProtocol(options) {
  if (
    !plainRecord(options) ||
    typeof options.runTask !== "function" ||
    typeof options.restartUtility !== "function" ||
    typeof options.measure !== "function" ||
    typeof options.validateStores !== "function" ||
    typeof options.inspectSafety !== "function" ||
    typeof options.cleanup !== "function"
  ) {
    fail("runner options are invalid");
  }
  let cleanupResult;
  let cleanupStarted = false;
  const cleanupOnce = async () => {
    if (!cleanupStarted) {
      cleanupStarted = true;
      cleanupResult = await options.cleanup();
    }
    return cleanupResult;
  };
  try {
    const schedule = createLongRunSchedule();
    const tasks = [];
    for (const entry of schedule.warmups) {
      try {
        await options.runTask(entry);
      } catch (error) {
        throw new Error(
          `ReleaseHardening long-run ${entry.phase} task ${entry.index} ${entry.pipeline_id} ${entry.lifecycle} failed`,
          { cause: error },
        );
      }
    }
    const baseline = await options.measure("baseline");
    let restartCount = 0;
    for (const entry of schedule.measured) {
      let restarted = false;
      const controls = freeze({
        restartUtility: async () => {
          if (!entry.restart_utility || restarted) {
            fail("Utility restart schedule was violated");
          }
          restarted = true;
          restartCount += 1;
          await options.restartUtility(entry);
        },
      });
      try {
        tasks.push(await options.runTask(entry, controls));
      } catch (error) {
        throw new Error(
          `ReleaseHardening long-run ${entry.phase} task ${entry.index} ${entry.pipeline_id} ${entry.lifecycle} failed`,
          { cause: error },
        );
      }
      if (restarted !== entry.restart_utility) {
        fail("Utility restart schedule was not exercised");
      }
    }
    if (restartCount !== RELEASE_HARDENING_LONG_RUN_PROTOCOL.utility_restart_cycles) {
      fail("Utility restart count is invalid");
    }
    const final = await options.measure("final");
    const safety = await options.inspectSafety();
    const stores = await options.validateStores();
    const cleanup = await cleanupOnce();
    const report = createLongRunReport({
      baseline_metrics: baseline,
      candidate_sha: options.candidateSha,
      external_request_count: safety.external_request_count,
      final_metrics: final,
      orphan_process_count: cleanup.orphan_process_count,
      paid_operation_count: safety.paid_operation_count,
      runtime_target: options.runtimeTarget,
      store_validation: stores,
      tasks,
    });
    if (options.outputPath !== undefined) {
      await writeCanonicalJsonAtomic(options.outputPath, report, {
        prefix: ".onepix-release-hardening-stability-",
      });
    }
    return report;
  } catch (error) {
    try {
      await cleanupOnce();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "ReleaseHardening long-run execution and cleanup failed",
      );
    }
    throw error;
  }
}

export async function runReleaseHardeningLongRunCli() {
  const target = runtimeTarget(`${platform()}-${arch()}`);
  const candidate = await currentCandidateSha();
  const fixtureParent = join(repositoryRoot, "test-results", "playwright");
  await mkdir(fixtureParent, { recursive: true });
  const fixtureRoot = await mkdtemp(join(
    fixtureParent,
    ".onepix-release-hardening-stability-",
  ));
  const homePath = join(fixtureRoot, "home");
  const profilePath = join(fixtureRoot, "electron-user-data");
  const onePixRoot = join(homePath, ".onepix");
  await Promise.all([
    mkdir(homePath, { recursive: true }),
    mkdir(profilePath, { recursive: true }),
  ]);
  let application;
  let rootPid;
  let ownedPids = [];
  const taskIds = [];
  try {
    application = await electron.launch({
      args: [
        "--force-color-profile=srgb",
        desktopMain,
        homePath,
        profilePath,
      ],
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: cleanFixtureEnvironment(process.env),
      timeout: 20_000,
    });
    rootPid = application.process().pid;
    if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
      fail("desktop process PID is invalid");
    }
    const page = await application.firstWindow({ timeout: 20_000 });
    await waitForDesktopHealth(page);
    const catalogs = await page.evaluate(async () => ({
      actionTransfer: await window.onePix.providers.actionTransferCatalog(),
      capabilities: await window.onePix.providers.capabilityCatalog(),
      imageToVideo: await window.onePix.providers.i2vCatalog(),
      templates: await window.onePix.templates.list(),
    }));
    const runTask = createDesktopTaskRunner({
      application,
      catalogs,
      onePixRoot,
      page,
      taskIds,
    });
    const report = await runLongRunProtocol({
      candidateSha: candidate,
      cleanup: async () => {
        ownedPids = [rootPid, ...await listOwnedProcessIds({
          parentPid: rootPid,
          platform: platform(),
        })];
        await application.close();
        application = undefined;
        return {
          orphan_process_count: await waitForProcessExit(ownedPids, platform()),
        };
      },
      inspectSafety: async () => inspectFixtureSafety(onePixRoot),
      measure: async (label) => {
        const samples = [];
        for (let index = 0; index < utilityMetricSampleCount; index += 1) {
          const pid = await discoverOwnedUtilityPid({
            parentPid: rootPid,
            platform: platform(),
          });
          samples.push(await readOwnedUtilityProcessMetrics({
            pid,
            platform: platform(),
          }));
          if (index + 1 < utilityMetricSampleCount) {
            await new Promise((resolveDelay) =>
              setTimeout(resolveDelay, utilityMetricSampleDelayMs));
          }
        }
        return selectStableUtilityMetrics(samples, label);
      },
      outputPath: join(
        repositoryRoot,
        "test-results",
        "release-hardening",
        candidate,
        "local",
        "stability.json",
      ),
      restartUtility: async () => {
        const crashed = await application.evaluate(({ app }) => {
          const hook = app[Symbol.for("onepix.e2e.crash-utility.v1")];
          return typeof hook === "function" && hook();
        });
        if (crashed !== true) fail("Utility crash hook rejected the owned child");
      },
      runTask,
      runtimeTarget: target,
      validateStores: async () => validateDesktopStores(onePixRoot, taskIds, page),
    });
    console.log(
      `RELEASE_HARDENING_STABILITY_PASS tasks=${report.tasks.length} rss_growth_bytes=${report.metrics.rss_growth_bytes}`,
    );
    return report;
  } finally {
    await application?.close().catch(() => undefined);
    if (ownedPids.length > 0) await waitForProcessExit(ownedPids, platform()).catch(() => 0);
    await rm(fixtureRoot, { force: true, recursive: true });
  }
}

function cleanFixtureEnvironment(environment) {
  const result = { ...environment };
  for (const name of Object.keys(result)) {
    if (/(?:API_KEY|AUTH_TOKEN|PASSWORD|PROXY|SECRET|TOKEN)$/iu.test(name)) {
      delete result[name];
    }
  }
  result.NO_PROXY = "127.0.0.1,localhost,::1";
  result.no_proxy = result.NO_PROXY;
  result.ONEPIX_E2E_TEST_MODE = "1";
  result.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES = "1";
  return result;
}

async function currentCandidateSha() {
  const result = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  const value = result.stdout.trim();
  if (!candidatePattern.test(value)) fail("Git candidate identity is invalid");
  return value;
}

async function waitForDesktopHealth(page) {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const ready = await page.evaluate(async () => {
        await window.onePix.health.get();
        const templates = await window.onePix.templates.list();
        return {
          mounted: document.querySelector('main[data-onepix-workbench="ready"]') !== null,
          templates: templates.length,
        };
      });
      if (ready.mounted && ready.templates === 31) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error("ReleaseHardening long-run desktop health timed out", { cause: lastError });
}

function templateReference(templates, id) {
  const template = templates.find((candidate) => candidate.id === id);
  if (template === undefined) fail(`template ${id} is unavailable`);
  return templateBundleRefSchema.parse({
    digest: template.digest,
    id: template.id,
    version: template.version,
  });
}

function lifecycleText(entry) {
  const identity = `ReleaseHardening stability ${entry.phase} ${entry.index}`;
  if (entry.lifecycle === "cancel" || entry.restart_utility) {
    return `[onepix-fixture-delay-once] ${identity}`;
  }
  if (entry.lifecycle === "resume") {
    return `[onepix-fixture-fail-until-resume] ${identity}`;
  }
  return identity;
}

function fixtureSelection(entries, pipelineId) {
  const capability = entries.find(({ selection }) =>
    selection.provider_id === "fixture"
  );
  if (capability === undefined) fail(`${pipelineId} fixture capability is unavailable`);
  return capability.selection;
}

function defaultSelection(catalog, capability, pipelineId) {
  const selection = catalog.defaults[capability];
  if (selection === undefined) {
    fail(`${pipelineId} ${capability} default is unavailable`);
  }
  return selection;
}

async function prepareRequest(page, catalogs, entry) {
  const prepared = await page.evaluate(() => window.onePix.task.prepare());
  const taskId = prepared.task_id;
  const text = lifecycleText(entry);
  let input;
  if (entry.pipeline_id === "standard") {
    const template = templateReference(
      catalogs.templates,
      "onepix.1080x1920.image-default",
    );
    input = createStandardInput({
      mode: "generate",
      n_scenes: 1,
      schema_version: 2,
      speech: {
        mode: "direct",
        selection: defaultSelection(catalogs.capabilities, "speech", "Standard"),
      },
      text,
      text_selection: defaultSelection(catalogs.capabilities, "text", "Standard"),
      title: `ReleaseHardening standard ${entry.index}`,
      visual: defaultSelection(catalogs.capabilities, "image", "Standard"),
    }, { defaultTemplate: template });
  } else if (entry.pipeline_id === "asset-based") {
    const selected = await page.evaluate(
      (id) => window.onePix.resource.selectAssets(id),
      taskId,
    );
    if (!("assets" in selected)) fail("asset fixture selection is unavailable");
    const template = templateReference(
      catalogs.templates,
      "onepix.1080x1920.asset-default",
    );
    input = createAssetBasedInput({
      analysis_selection: defaultSelection(
        catalogs.capabilities,
        "vision",
        "Asset-Based",
      ),
      assets: selected.assets,
      intent: text,
      schema_version: 2,
      speech: {
        mode: "direct",
        selection: defaultSelection(catalogs.capabilities, "speech", "Asset-Based"),
      },
      target_duration_seconds: 15,
      template,
      text_selection: defaultSelection(catalogs.capabilities, "text", "Asset-Based"),
      title: `ReleaseHardening assets ${entry.index}`,
    }, {
      defaultTemplate: template,
    });
  } else if (entry.pipeline_id === "digital-human") {
    const selected = await page.evaluate(
      (id) => window.onePix.resource.select(id, "image"),
      taskId,
    );
    if (!("resource" in selected)) fail("Digital Human fixture image is unavailable");
    input = createDigitalHumanInput({
      character: selected.resource,
      mode: "custom",
      schema_version: 2,
      script: text,
      speech: {
        mode: "direct",
        selection: defaultSelection(catalogs.capabilities, "speech", "Digital Human"),
      },
      text_selection: defaultSelection(catalogs.capabilities, "text", "Digital Human"),
      user_direction: "",
      video: {
        selection: defaultSelection(
          catalogs.capabilities,
          "video",
          "Digital Human",
        ),
      },
    });
  } else if (entry.pipeline_id === "image-to-video") {
    const selected = await page.evaluate(
      (id) => window.onePix.resource.selectImages(id),
      taskId,
    );
    if (!("images" in selected)) fail("Image-to-Video fixture images are unavailable");
    input = createImageToVideoInput({
      images: selected.images.map(({ resource }) => resource),
      parameters: {},
      prompt: text,
      schema_version: 2,
      selection: fixtureSelection(catalogs.imageToVideo, "Image-to-Video"),
    });
  } else if (entry.pipeline_id === "action-transfer") {
    const character = await page.evaluate(
      (id) => window.onePix.resource.select(id, "image"),
      taskId,
    );
    const video = await page.evaluate(
      (id) => window.onePix.resource.select(id, "video"),
      taskId,
    );
    if (!("resource" in character) || !("resource" in video)) {
      fail("Action Transfer fixture resources are unavailable");
    }
    input = createActionTransferInput({
      character_image: character.resource,
      parameters: {},
      prompt: text,
      reference_video: video.resource,
      schema_version: 2,
      selection: fixtureSelection(catalogs.actionTransfer, "Action Transfer"),
    });
  } else {
    fail("Pipeline schedule contains an unknown identity");
  }
  return {
    request: pipelineRequestSchema.parse({
      input,
      pipeline_id: entry.pipeline_id,
      pipeline_version: "1.0.0",
      schema_version: 1,
    }),
    taskId,
  };
}

function currentTasksRoot(onePixRoot) {
  return createOnePixUserDataLayoutFromRoot(onePixRoot, onePixPathFlavorForPlatform(process.platform)).tasksRoot;
}

export async function readTaskEventTail(onePixRoot, taskId) {
  try {
    const source = await readFile(
      join(currentTasksRoot(onePixRoot), taskId, "events.ndjson"),
      "utf8",
    );
    return source.trim().split("\n").slice(-8).map((line) => {
      const record = JSON.parse(line);
      if (record.kind === "pipeline") {
        return record.event.stage === undefined
          ? record.event.type
          : `${record.event.type}:${record.event.stage}`;
      }
      return `trace:${record.event.name}`;
    }).join(">");
  } catch {
    return "unavailable";
  }
}

async function waitForTaskStatus(
  page,
  taskId,
  expected,
  timeoutMs = 90_000,
  onePixRoot,
) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus;
  let lastDiagnostic;
  while (Date.now() < deadline) {
    let detail;
    try {
      detail = await page.evaluate(
        (id) => window.onePix.history.get(id),
        taskId,
      );
    } catch {
      // History projection may not exist until the first durable event.
    }
    if (detail !== undefined) {
      lastStatus = detail.summary.status;
      lastDiagnostic = detail.terminal_diagnostic?.code;
      if (expected.includes(lastStatus)) return lastStatus;
      if (["completed", "failed", "cancelled", "interrupted"].includes(lastStatus)) {
        fail(
          `task ${taskId} reached unexpected terminal status ${lastStatus}` +
            (lastDiagnostic === undefined ? "" : ` (${lastDiagnostic})`),
        );
      }
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  const eventTail = onePixRoot === undefined
    ? "unavailable"
    : await readTaskEventTail(onePixRoot, taskId);
  fail(
    `task ${taskId} timed out at ${String(lastStatus)}` +
      (lastDiagnostic === undefined ? "" : ` (${lastDiagnostic})`) +
      ` events=${eventTail}`,
  );
}

async function waitForTaskHistoryUpdate(
  page,
  taskId,
  previousUpdatedAt,
  timeoutMs = 10_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const detail = await page.evaluate(
        (id) => window.onePix.history.get(id),
        taskId,
      );
      if (detail.summary.updated_at !== previousUpdatedAt) return detail;
    } catch {
      // The durable projection remains authoritative once it reappears.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
  fail(`task ${taskId} did not publish a new resume generation`);
}

function createDesktopTaskRunner(options) {
  return async (entry, controls = {}) => {
    console.log(
      `RELEASE_HARDENING_STABILITY_PROGRESS phase=${entry.phase} index=${entry.index} ` +
        `pipeline=${entry.pipeline_id} lifecycle=${entry.lifecycle}`,
    );
    const { request, taskId } = await prepareRequest(
      options.page,
      options.catalogs,
      entry,
    );
    options.taskIds.push(taskId);
    await options.page.evaluate(
      ({ id, value, workspace }) => window.onePix.task.start(id, value, workspace),
      {
        id: taskId,
        value: request,
        workspace: {
          display_title: `ReleaseHardening ${entry.pipeline_id} ${entry.index}`,
          output_policy: "global",
        },
      },
    );
    if (entry.phase === "warmup" || entry.lifecycle === "complete") {
      await waitForTaskStatus(
        options.page,
        taskId,
        ["completed"],
        90_000,
        options.onePixRoot,
      );
      return entry.phase === "warmup" ? undefined : {
        index: entry.index,
        lifecycle: entry.lifecycle,
        pipeline_id: entry.pipeline_id,
        restart_utility: false,
        status: "completed",
      };
    }
    if (entry.lifecycle === "cancel") {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
      await options.page.evaluate((id) => window.onePix.task.cancel(id), taskId);
      await waitForTaskStatus(
        options.page,
        taskId,
        ["cancelled"],
        90_000,
        options.onePixRoot,
      );
      return {
        index: entry.index,
        lifecycle: entry.lifecycle,
        pipeline_id: entry.pipeline_id,
        restart_utility: false,
        status: "cancelled",
      };
    }
    if (entry.restart_utility) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 750));
      await controls.restartUtility();
      await waitForTaskStatus(
        options.page,
        taskId,
        ["interrupted"],
        90_000,
        options.onePixRoot,
      );
      await waitForDesktopHealth(options.page);
    } else {
      await waitForTaskStatus(
        options.page,
        taskId,
        ["failed"],
        90_000,
        options.onePixRoot,
      );
    }
    const previous = await options.page.evaluate(
      (id) => window.onePix.history.get(id),
      taskId,
    );
    await options.page.evaluate((id) => window.onePix.task.resume(id), taskId);
    const resumed = await waitForTaskHistoryUpdate(
      options.page,
      taskId,
      previous.summary.updated_at,
    );
    if (resumed.summary.status !== "completed") {
      if (["failed", "cancelled", "interrupted"].includes(resumed.summary.status)) {
        fail(
          `task ${taskId} reached unexpected resume terminal ${resumed.summary.status}` +
            (resumed.terminal_diagnostic === null
              ? ""
              : ` (${resumed.terminal_diagnostic.code})`),
        );
      }
      await waitForTaskStatus(
        options.page,
        taskId,
        ["completed"],
        90_000,
        options.onePixRoot,
      );
    }
    return {
      index: entry.index,
      lifecycle: entry.lifecycle,
      pipeline_id: entry.pipeline_id,
      restart_utility: entry.restart_utility,
      status: "completed",
    };
  };
}

async function inspectFixtureSafety(onePixRoot) {
  const path = join(
    onePixRoot,
    "cache",
    "standard-pipeline-fixture-capability-audit.jsonl",
  );
  const source = await readFile(path, "utf8");
  const entries = source.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (entries.length === 0) fail("fixture capability audit is empty");
  return {
    external_request_count: entries.filter(({ network }) => network !== false).length,
    paid_operation_count: entries.filter(({ paid }) => paid !== false).length,
  };
}

export async function validateDesktopStores(onePixRoot, taskIds, page) {
  const tasksRoot = currentTasksRoot(onePixRoot);
  const taskStore = new FsTaskStore(tasksRoot);
  const checkpointStore = new FsCheckpointStore(tasksRoot);
  const eventStore = new FsEventStore(tasksRoot);
  const artifactStore = new FsArtifactStore(tasksRoot, { now: () => new Date(0) });
  const history = await page.evaluate(() => window.onePix.history.list({
    page: 1,
    page_size: 100,
    schema_version: 1,
    sort: "created_asc",
  }));
  if (
    history.items.length > history.page_size ||
    history.stats.total !== history.total ||
    history.total_pages !== (history.total === 0
      ? 0
      : Math.ceil(history.total / history.page_size))
  ) {
    fail("history list projection is internally inconsistent");
  }
  for (const taskId of taskIds) {
    const run = await taskStore.loadRun(taskId);
    if (run === undefined || !["completed", "cancelled"].includes(run.status)) {
      fail(`task run store is invalid for ${taskId}`);
    }
    const detail = await page.evaluate(
      (id) => window.onePix.history.get(id),
      taskId,
    );
    if (
      detail.summary.task_id !== taskId ||
      detail.summary.status !== run.status
    ) {
      fail(`history store is invalid for ${taskId}`);
    }
    await checkpointStore.load(taskId);
    const events = await eventStore.read(taskId);
    if (events.length < 2) fail(`event store is incomplete for ${taskId}`);
    const artifacts = await artifactStore.list(taskId);
    if (run.status === "completed" && artifacts.length === 0) {
      fail(`artifact store is incomplete for ${taskId}`);
    }
    for (const artifact of artifacts) {
      const bytes = await artifactStore.get(taskId, artifact.path);
      if (
        bytes === undefined ||
        bytes.byteLength !== artifact.size ||
        createHash("sha256").update(bytes).digest("hex") !== artifact.sha256
      ) {
        fail(`artifact store digest is invalid for ${taskId}`);
      }
    }
  }
  const roots = (await readdir(tasksRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("task_"))
    .map(({ name }) => name)
    .sort();
  const expectedRoots = new Set(taskIds);
  const actualRoots = new Set(roots);
  const missing = [...expectedRoots].filter((name) => !actualRoots.has(name));
  const unexpected = roots.filter((name) => !expectedRoots.has(name));
  if (
    expectedRoots.size !== taskIds.length ||
    missing.length > 0 ||
    unexpected.length > RELEASE_HARDENING_LONG_RUN_PROTOCOL.utility_restart_cycles + 2
  ) {
    fail(
      `task directory inventory differs (missing=${missing.join(",") || "none"}; ` +
        `unexpected=${unexpected.join(",") || "none"})`,
    );
  }
  for (const previewTaskId of unexpected) {
    const [previewRun, previewCheckpoint, previewEvents, previewArtifacts] =
      await Promise.all([
        taskStore.loadRun(previewTaskId),
        checkpointStore.load(previewTaskId),
        eventStore.read(previewTaskId),
        artifactStore.list(previewTaskId),
      ]);
    if (
      previewRun !== undefined ||
      previewCheckpoint !== undefined ||
      previewEvents.length !== 0 ||
      previewArtifacts.length !== 1 ||
      previewArtifacts[0]?.kind !== "preview" ||
      !/^previews\/[a-f0-9]{64}\.png$/u.test(previewArtifacts[0].path)
    ) {
      fail("production template preview store is invalid");
    }
    const preview = previewArtifacts[0];
    const previewBytes = await artifactStore.get(previewTaskId, preview.path);
    if (
      previewBytes === undefined ||
      previewBytes.byteLength !== preview.size ||
      createHash("sha256").update(previewBytes).digest("hex") !== preview.sha256
    ) {
      fail("production template preview artifact is invalid");
    }
  }
  return { artifacts: true, checkpoints: true, events: true, history: true };
}

function processExists(pid, hostPlatform) {
  if (hostPlatform === "win32") {
    return execFileAsync(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`,
      ],
    ).then(() => true, () => false);
  }
  try {
    process.kill(pid, 0);
    return Promise.resolve(true);
  } catch (error) {
    return Promise.resolve(error?.code !== "ESRCH");
  }
}

async function waitForProcessExit(pids, hostPlatform) {
  const deadline = Date.now() + 10_000;
  let remaining = [...new Set(pids)];
  while (Date.now() < deadline) {
    const states = await Promise.all(remaining.map((pid) => processExists(pid, hostPlatform)));
    remaining = remaining.filter((_, index) => states[index]);
    if (remaining.length === 0) return 0;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  return remaining.length;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await runReleaseHardeningLongRunCli();
}
