import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

import {
  canonicalJson,
} from "../../release/canonical-json.mjs";
import { runProviderCoreBoundedProcess } from "../provider-core/bounded-process.mjs";
import {
  assertProviderCoreNetworkAudit,
  createProviderCoreNetworkEnvironment,
  readProviderCoreNetworkAudit,
} from "../provider-core/network-policy.mjs";
import { terminateProviderCoreProcessTree } from "../provider-core/process-tree.mjs";
import {
  createPerformanceReport,
  legacyPerformanceBaseline,
  RELEASE_HARDENING_PERFORMANCE_PROTOCOL,
  writePerformanceReport,
} from "./performance-report.mjs";

export const RELEASE_HARDENING_PERFORMANCE_SUBJECT_DEFINITIONS = Object.freeze([
  Object.freeze({ id: "offline_pipeline", max_p95_ratio: 1.15 }),
  Object.freeze({ id: "ffmpeg_path", max_p95_ratio: 1.10 }),
]);

function fail(message) {
  throw new TypeError(`ReleaseHardening paired performance ${message}`);
}

function timingFromResult(value, label) {
  if (value === undefined || value === null || typeof value !== "object") {
    fail(`${label} sample is missing`);
  }
  for (const field of ["completed_ns", "started_ns"]) {
    if (typeof value[field] !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/u.test(value[field])) {
      fail(`${label} timing is invalid`);
    }
  }
  const started = BigInt(value.started_ns);
  const completed = BigInt(value.completed_ns);
  if (completed <= started) fail(`${label} timing is not monotonic`);
  if (
    typeof value.output_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.output_sha256)
  ) {
    fail(`${label} output digest is invalid`);
  }
  if (
    !Number.isSafeInteger(value.external_request_count) ||
    value.external_request_count < 0 ||
    !Number.isSafeInteger(value.paid_operation_count) ||
    value.paid_operation_count < 0
  ) {
    fail(`${label} safety counters are invalid`);
  }
  return Object.freeze({
    external_request_count: value.external_request_count,
    output_sha256: value.output_sha256,
    paid_operation_count: value.paid_operation_count,
    timing: Object.freeze({
      completed_ns: completed.toString(),
      duration_ns: (completed - started).toString(),
      started_ns: started.toString(),
    }),
  });
}

async function runTypescriptSample(options, definition, phase, sampleIndex, baseline) {
  const raw = await options.runSample(Object.freeze({
    implementation: "typescript",
    phase,
    sampleIndex,
    subject: definition,
  }));
  const typescript = timingFromResult(raw, `${definition.id} ${phase} TypeScript`);
  if (typescript.output_sha256 !== baseline.output_sha256) {
    fail(`${definition.id} output differs from legacy baseline`);
  }
  return Object.freeze({
    external_request_count: typescript.external_request_count,
    paid_operation_count: typescript.paid_operation_count,
    sample: Object.freeze({
      output_sha256: typescript.output_sha256,
      sample_index: sampleIndex,
      typescript: typescript.timing,
    }),
  });
}

function subjectIdentity(identity, definition) {
  const subject = identity?.subjects?.find?.(({ id }) => id === definition.id);
  if (subject === undefined) fail(`${definition.id} identity is missing`);
  return subject;
}

export async function runPairedPerformanceProtocol(options) {
  if (
    options === null ||
    typeof options !== "object" ||
    typeof options.inspectIdentities !== "function" ||
    typeof options.runSample !== "function"
  ) {
    fail("options are invalid");
  }
  const legacyBaseline = legacyPerformanceBaseline;
  const identitiesBefore = await options.inspectIdentities();
  const subjects = [];
  for (const [subjectIndex, definition] of RELEASE_HARDENING_PERFORMANCE_SUBJECT_DEFINITIONS.entries()) {
    let externalRequestCount = 0;
    let paidOperationCount = 0;
    const warmups = [];
    const samples = [];
    for (const [phase, count, target] of [
      ["warmup", RELEASE_HARDENING_PERFORMANCE_PROTOCOL.warmup_runs, warmups],
      ["measured", RELEASE_HARDENING_PERFORMANCE_PROTOCOL.measured_runs, samples],
    ]) {
      for (let sampleIndex = 0; sampleIndex < count; sampleIndex += 1) {
        const result = await runTypescriptSample(
          options,
          definition,
          phase,
          sampleIndex,
          legacyBaseline.subjects[subjectIndex],
        );
        target.push(result.sample);
        externalRequestCount += result.external_request_count;
        paidOperationCount += result.paid_operation_count;
      }
    }
    const identity = subjectIdentity(identitiesBefore, definition);
    subjects.push(Object.freeze({
      external_request_count: externalRequestCount,
      fixture_sha256: identity.fixture_sha256,
      id: definition.id,
      paid_operation_count: paidOperationCount,
      samples: Object.freeze(samples),
      shared_runtime: identity.shared_runtime,
      typescript_runtime: identity.typescript_runtime,
      warmups: Object.freeze(warmups),
    }));
  }
  const identitiesAfter = await options.inspectIdentities();
  if (canonicalJson(identitiesAfter) !== canonicalJson(identitiesBefore)) {
    fail("fixture or runtime identity drifted during the protocol");
  }
  const report = createPerformanceReport({
    candidate_sha: options.candidateSha,
    host: identitiesBefore.host,
    subjects,
  });
  if (options.outputPath !== undefined) {
    await writePerformanceReport(options.outputPath, report);
  }
  return report;
}

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const maximumWorkerOutputBytes = 16 * 1024 * 1024;
function cleanEnvironment(environment) {
  const result = { ...environment };
  for (const name of Object.keys(result)) {
    if (/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PROXY|SECRET|TOKEN)$/iu.test(name)) {
      delete result[name];
    }
  }
  result.NO_PROXY = "127.0.0.1,localhost,::1";
  result.no_proxy = result.NO_PROXY;
  return result;
}

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function checkedTarget() {
  const value = `${platform()}-${arch()}`;
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(value)) {
    fail("current host target is unsupported");
  }
  return value;
}

async function gitOutput(repository, args, options = {}) {
  const result = await runProviderCoreBoundedProcess("git", ["-C", repository, ...args], {
    maxStderrBytes: 1024 * 1024,
    maxStdoutBytes: options.maxStdoutBytes ?? 16 * 1024 * 1024,
    maxTotalBytes: options.maxTotalBytes ?? 17 * 1024 * 1024,
    timeoutMs: 30_000,
  });
  if (result.code !== 0 || result.signal !== null) {
    throw new Error("ReleaseHardening performance Git identity check failed");
  }
  return result.stdout;
}

async function resolveFfmpegRuntime(target) {
  const runtimeRoot = join(repositoryRoot, ".cache", "ffmpeg", target);
  const executable = target === "win32-x64" ? "ffmpeg.exe" : "ffmpeg";
  const probeExecutable = target === "win32-x64" ? "ffprobe.exe" : "ffprobe";
  const ffmpegPath = await realpath(join(runtimeRoot, executable));
  const ffprobePath = await realpath(join(runtimeRoot, probeExecutable));
  const verification = await runProviderCoreBoundedProcess(
    process.execPath,
    [
      join(repositoryRoot, "scripts", "verify-ffmpeg-runtime.mjs"),
      "--target",
      target,
    ],
    {
      cwd: repositoryRoot,
      env: cleanEnvironment(process.env),
      maxStderrBytes: 2 * 1024 * 1024,
      maxStdoutBytes: 2 * 1024 * 1024,
      maxTotalBytes: 4 * 1024 * 1024,
      timeoutMs: 60_000,
    },
  );
  if (verification.code !== 0 || verification.signal !== null) {
    throw new Error("ReleaseHardening performance FFmpeg runtime verification failed");
  }
  const manifest = JSON.parse(await readFile(
    join(repositoryRoot, "resources", "runtime", "ffmpeg", "manifest.json"),
    "utf8",
  ));
  const record = manifest.targets?.[target];
  if (
    manifest.ffmpegVersion !== "8.0.1" ||
    record?.ffmpegVersion !== "8.0.1"
  ) {
    fail("FFmpeg runtime manifest identity is invalid");
  }
  return Object.freeze({
    ffmpegPath,
    ffprobePath,
    identity: Object.freeze({
      configuration_sha256: record.configurationSha256,
      ffmpeg_sha256: await sha256File(ffmpegPath),
      ffprobe_sha256: await sha256File(ffprobePath),
      target,
      version: "8.0.1",
    }),
  });
}

async function createFfmpegInputFixture(ffmpegPath, sessionRoot) {
  const sourceVideo = join(repositoryRoot, "tests", "fixtures", "media", "input.mp4");
  const sourceAudio = join(repositoryRoot, "tests", "fixtures", "media", "bgm.wav");
  const audio = join(sessionRoot, "ffmpeg-audio.wav");
  const image = join(sessionRoot, "ffmpeg-input.png");
  await copyFile(sourceAudio, audio);
  const result = await runProviderCoreBoundedProcess(ffmpegPath, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    sourceVideo,
    "-frames:v",
    "1",
    image,
  ], {
    cwd: repositoryRoot,
    maxStderrBytes: 1024 * 1024,
    maxStdoutBytes: 1024 * 1024,
    maxTotalBytes: 2 * 1024 * 1024,
    timeoutMs: 30_000,
  });
  if (result.code !== 0 || result.signal !== null) {
    throw new Error("ReleaseHardening performance FFmpeg fixture preparation failed");
  }
  return Object.freeze({
    audio,
    digest: createHash("sha256").update(canonicalJson({
      audio_sha256: await sha256File(audio),
      image_sha256: await sha256File(image),
      source_video_sha256: await sha256File(sourceVideo),
    })).digest("hex"),
    image,
  });
}

async function prepareTypescriptPerformanceModules(sessionRoot) {
  const { build } = await import("esbuild");
  const pipelinePath = join(sessionRoot, "typescript-pipeline.mjs");
  const mediaPath = join(sessionRoot, "typescript-media.mjs");
  const common = {
    bundle: true,
    legalComments: "none",
    logLevel: "silent",
    platform: "node",
    sourcemap: false,
    target: "node22",
  };
  await Promise.all([
    build({
      ...common,
      entryPoints: [join(repositoryRoot, "scripts", "quality", "asset-pipeline", "run-asset-typescript.mjs")],
      format: "esm",
      outfile: pipelinePath,
    }),
    build({
      ...common,
      banner: {
        js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      },
      entryPoints: [join(repositoryRoot, "packages", "media", "src", "node", "index.ts")],
      format: "esm",
      outfile: mediaPath,
    }),
  ]);
  return Object.freeze({ mediaPath, pipelinePath });
}

class JsonLineWorker {
  #buffer = "";
  #child;
  #closed;
  #pending = new Map();
  #sequence = 0;
  #stderr = [];
  #stderrBytes = 0;

  constructor(executable, args, options) {
    this.#child = spawn(executable, args, {
      cwd: options.cwd,
      detached: platform() !== "win32",
      env: options.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#closed = new Promise((resolveClose, rejectClose) => {
      this.#child.once("error", rejectClose);
      this.#child.once("close", (code, signal) => {
        const stderr = Buffer.concat(this.#stderr)
          .toString("utf8")
          .slice(-1_024)
          .trim();
        const error = code === 0 && signal === null
          ? undefined
          : new Error(
            `${options.name} worker exited unexpectedly${
              stderr.length === 0 ? "" : `: ${stderr}`
            }`,
          );
        for (const pending of this.#pending.values()) {
          clearTimeout(pending.timeout);
          pending.reject(error ?? new Error(`${options.name} worker closed`));
        }
        this.#pending.clear();
        if (error === undefined) resolveClose();
        else rejectClose(error);
      });
    });
    void this.#closed.catch(() => undefined);
    this.#child.stdout.on("data", (chunk) => this.#consume(chunk, options.name));
    this.#child.stderr.on("data", (chunk) => {
      const bytes = Buffer.from(chunk);
      this.#stderrBytes += bytes.length;
      if (this.#stderrBytes <= maximumWorkerOutputBytes) this.#stderr.push(bytes);
      else void this.terminate();
    });
  }

  #consume(chunk, name) {
    this.#buffer += Buffer.from(chunk).toString("utf8");
    if (Buffer.byteLength(this.#buffer) > maximumWorkerOutputBytes) {
      void this.terminate();
      return;
    }
    for (;;) {
      const newline = this.#buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.#buffer.slice(0, newline);
      this.#buffer = this.#buffer.slice(newline + 1);
      let response;
      try {
        response = JSON.parse(line);
      } catch {
        void this.terminate();
        return;
      }
      const pending = this.#pending.get(response?.id);
      if (pending === undefined) {
        void this.terminate();
        return;
      }
      this.#pending.delete(response.id);
      clearTimeout(pending.timeout);
      if (response.error !== undefined || response.result === undefined) {
        const detail = typeof response.error_detail === "string"
          ? `: ${response.error_detail.slice(0, 512)}`
          : "";
        pending.reject(new Error(`${name} worker sample failed${detail}`));
      } else {
        pending.resolve(response.result);
      }
    }
  }

  request(value, timeoutMs = 90_000) {
    const id = `${++this.#sequence}`;
    return new Promise((resolveRequest, rejectRequest) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id);
        rejectRequest(new Error("ReleaseHardening performance worker sample timed out"));
        void this.terminate();
      }, timeoutMs);
      this.#pending.set(id, {
        reject: rejectRequest,
        resolve: resolveRequest,
        timeout,
      });
      this.#child.stdin.write(`${JSON.stringify({ ...value, id })}\n`, (error) => {
        if (error === null || error === undefined) return;
        this.#pending.delete(id);
        clearTimeout(timeout);
        rejectRequest(error);
      });
    });
  }

  async dispose() {
    if (!this.#child.stdin.destroyed) this.#child.stdin.end();
    let shutdownTimeout;
    try {
      await Promise.race([
        this.#closed,
        new Promise((_, rejectTimeout) => {
          shutdownTimeout = setTimeout(
            () => rejectTimeout(new Error("ReleaseHardening performance worker shutdown timed out")),
            10_000,
          );
        }),
      ]);
      await terminateProviderCoreProcessTree(this.#child, {
        forceTerminationMs: 5_000,
        gracefulTerminationMs: 0,
        platform: platform(),
        rootExited: true,
      });
    } catch (error) {
      await this.terminate();
      throw error;
    } finally {
      clearTimeout(shutdownTimeout);
    }
  }

  async terminate() {
    await terminateProviderCoreProcessTree(this.#child, {
      forceTerminationMs: 5_000,
      gracefulTerminationMs: 500,
      immediate: true,
      platform: platform(),
    }).catch(() => undefined);
  }
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`ReleaseHardening performance worker environment ${name} is missing`);
  }
  return value;
}

function ffmpegSegmentArguments(image, audio, output) {
  return Object.freeze([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-loop",
    "1",
    "-i",
    image,
    "-i",
    audio,
    "-t",
    "1.000",
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-vf",
    "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
    "-af",
    "aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,apad",
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-r",
    "30",
    "-c:a",
    "aac",
    "-ar",
    "48000",
    "-ac",
    "1",
    "-movflags",
    "+faststart",
    output,
  ]);
}

async function runTypescriptWorker() {
  const fixturePath = requiredEnvironment("ONEPIX_RELEASE_HARDENING_PIPELINE_FIXTURE");
  const image = requiredEnvironment("ONEPIX_RELEASE_HARDENING_FFMPEG_IMAGE");
  const audio = requiredEnvironment("ONEPIX_RELEASE_HARDENING_FFMPEG_AUDIO");
  const workRoot = requiredEnvironment("ONEPIX_RELEASE_HARDENING_WORK_ROOT");
  const pipelineModulePath = requiredEnvironment("ONEPIX_RELEASE_HARDENING_TYPESCRIPT_PIPELINE");
  const mediaModulePath = requiredEnvironment("ONEPIX_RELEASE_HARDENING_TYPESCRIPT_MEDIA");
  const [fixture, pipelineModule, mediaModule] = await Promise.all([
    readFile(fixturePath, "utf8").then(JSON.parse),
    import(pathToFileURL(pipelineModulePath).href),
    import(pathToFileURL(mediaModulePath).href),
  ]);
  const runtime = await new mediaModule.FfmpegRuntimeResolver().resolve({
    isPackaged: false,
    repositoryRoot,
  });
  await mkdir(join(workRoot, ".tmp"), { mode: 0o700 });
  const semantic = (value) => ({
    input: value.input,
    output: value.output,
    scenario_id: value.scenario_id,
    trace: value.trace,
  });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let request;
    try {
      request = JSON.parse(line);
      let result;
      if (request.subject === "offline_pipeline") {
        const started = process.hrtime.bigint();
        const characterization = await pipelineModule
          .runAssetTypescriptCharacterization(fixture);
        const completed = process.hrtime.bigint();
        result = {
          characterization,
          completed_ns: completed.toString(),
          external_request_count: characterization.safety.network_calls,
          output_sha256: createHash("sha256")
            .update(canonicalJson(semantic(characterization)))
            .digest("hex"),
          paid_operation_count: characterization.safety.paid_provider_calls,
          started_ns: started.toString(),
        };
      } else if (
        request.subject === "ffmpeg_path" &&
        typeof request.sample_id === "string" &&
        /^[a-z0-9-]{8,96}$/u.test(request.sample_id)
      ) {
        const sampleRoot = join(workRoot, request.sample_id);
        await mkdir(sampleRoot, { mode: 0o700 });
        const output = join(sampleRoot, "output.mp4");
        try {
          const supervisor = new mediaModule.MediaProcessSupervisor({
            runtime,
            workspaceRoot: workRoot,
          });
          const started = process.hrtime.bigint();
          const execution = await supervisor.run({
            argv: ffmpegSegmentArguments(image, audio, output),
            correlationId: `correlation_${createHash("sha256")
              .update(request.sample_id)
              .digest("hex")
              .slice(0, 26)}`,
            cwd: sampleRoot,
            executable: "ffmpeg",
            logBudgetBytes: 256 * 1024,
            signal: new AbortController().signal,
            timeoutMs: 60_000,
          });
          const completed = process.hrtime.bigint();
          if (!execution.ok) {
            throw new Error(
              `FFmpeg sample failed (${execution.diagnostic.code})`,
            );
          }
          result = {
            characterization: null,
            completed_ns: completed.toString(),
            external_request_count: 0,
            output_sha256: await sha256File(output),
            paid_operation_count: 0,
            started_ns: started.toString(),
          };
        } finally {
          await rm(sampleRoot, { force: true, recursive: true });
        }
      } else {
        throw new TypeError("ReleaseHardening performance worker request is invalid");
      }
      process.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({
        error: error instanceof Error ? error.name : "Error",
        error_detail: error instanceof Error ? error.message : "unknown failure",
        id: request?.id,
      })}\n`);
    }
  }
}

async function currentCandidateSha() {
  const value = (await gitOutput(repositoryRoot, [
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ])).toString("utf8").trim();
  if (!/^[a-f0-9]{40}$/u.test(value)) fail("candidate SHA is invalid");
  return value;
}

async function startPerformanceWorkers(context) {
  const common = {
    ONEPIX_RELEASE_HARDENING_FFMPEG: context.ffmpeg.ffmpegPath,
    ONEPIX_RELEASE_HARDENING_FFMPEG_AUDIO: context.fixture.audio,
    ONEPIX_RELEASE_HARDENING_FFMPEG_IMAGE: context.fixture.image,
    ONEPIX_RELEASE_HARDENING_PIPELINE_FIXTURE: context.pipelineFixture,
    ONEPIX_RELEASE_HARDENING_TYPESCRIPT_MEDIA: context.typescriptModules.mediaPath,
    ONEPIX_RELEASE_HARDENING_TYPESCRIPT_PIPELINE: context.typescriptModules.pipelinePath,
  };
  const typescriptWorkRoot = join(context.sessionRoot, "typescript-worker");
  await mkdir(typescriptWorkRoot, { mode: 0o700 });
  const auditPath = join(context.sessionRoot, "typescript-network.jsonl");
  const networkSession = `release-hardening-performance-${process.pid}-${randomUUID()}`;
  const scriptPath = resolve(import.meta.dirname, "paired-performance.mjs");
  const typescriptBaseEnv = {
    ...cleanEnvironment(process.env),
    ...common,
    ONEPIX_RELEASE_HARDENING_WORK_ROOT: typescriptWorkRoot,
  };
  const typescriptEnv = createProviderCoreNetworkEnvironment({
    allowedExecutables: [
      context.ffmpeg.ffmpegPath,
      context.ffmpeg.ffprobePath,
    ],
    allowedNodeEntrypoints: [scriptPath],
    auditPath,
    baseEnv: typescriptBaseEnv,
    mediaRuntimeExecutables: {
      [context.ffmpeg.ffmpegPath]: "ffmpeg",
      [context.ffmpeg.ffprobePath]: "ffprobe",
    },
    session: networkSession,
  });
  const typescript = new JsonLineWorker(
    process.execPath,
    [scriptPath, "--worker", "typescript"],
    { cwd: repositoryRoot, env: typescriptEnv, name: "TypeScript" },
  );
  return Object.freeze({
    async dispose() {
      let failure;
      const outcomes = await Promise.allSettled([typescript.dispose()]);
      const workerFailures = outcomes
        .filter((outcome) => outcome.status === "rejected")
        .map((outcome) => outcome.reason);
      if (workerFailures.length === 1) {
        [failure] = workerFailures;
      } else if (workerFailures.length > 1) {
        failure = new AggregateError(
          workerFailures,
          "Performance workers failed to stop",
        );
      }
      try {
        const records = await readProviderCoreNetworkAudit(auditPath);
        assertProviderCoreNetworkAudit(records, networkSession);
      } catch (error) {
        failure = failure === undefined
          ? error
          : new AggregateError([failure, error], "Performance worker cleanup failed");
      }
      if (failure !== undefined) throw failure;
    },
    typescript,
  });
}

async function ffmpegFixtureDigest(fixture) {
  const sourceVideo = join(
    repositoryRoot,
    "tests",
    "fixtures",
    "media",
    "input.mp4",
  );
  return createHash("sha256").update(canonicalJson({
    audio_sha256: await sha256File(fixture.audio),
    image_sha256: await sha256File(fixture.image),
    source_video_sha256: await sha256File(sourceVideo),
  })).digest("hex");
}

async function inspectPerformanceIdentities(context) {
  const manifest = JSON.parse(await readFile(
    join(repositoryRoot, "resources", "runtime", "ffmpeg", "manifest.json"),
    "utf8",
  ));
  const runtimeRecord = manifest.targets?.[context.target];
  if (
    manifest.ffmpegVersion !== "8.0.1" ||
    runtimeRecord?.ffmpegVersion !== "8.0.1"
  ) {
    fail("FFmpeg runtime identity drifted");
  }
  const [
    pipelineFixtureSha256,
    mediaFixtureSha256,
    typescriptExecutableSha256,
    ffmpegSha256,
    ffprobeSha256,
    typescriptMediaSha256,
    typescriptPipelineSha256,
  ] = await Promise.all([
    sha256File(context.pipelineFixture),
    ffmpegFixtureDigest(context.fixture),
    sha256File(process.execPath),
    sha256File(context.ffmpeg.ffmpegPath),
    sha256File(context.ffmpeg.ffprobePath),
    sha256File(context.typescriptModules.mediaPath),
    sha256File(context.typescriptModules.pipelinePath),
  ]);
  const typescriptRuntime = Object.freeze({
    executable_sha256: typescriptExecutableSha256,
    implementation: "typescript",
    version: process.version,
  });
  return Object.freeze({
    host: Object.freeze({
      architecture: arch(),
      cpu: cpus()[0]?.model ?? "unknown",
      os_platform: platform(),
      os_release: release(),
    }),
    typescript_modules: Object.freeze({
      media_sha256: typescriptMediaSha256,
      pipeline_sha256: typescriptPipelineSha256,
    }),
    subjects: Object.freeze([
      Object.freeze({
        fixture_sha256: pipelineFixtureSha256,
        id: "offline_pipeline",
        shared_runtime: null,
        typescript_runtime: typescriptRuntime,
      }),
      Object.freeze({
        fixture_sha256: mediaFixtureSha256,
        id: "ffmpeg_path",
        shared_runtime: Object.freeze({
          configuration_sha256: runtimeRecord.configurationSha256,
          ffmpeg_sha256: ffmpegSha256,
          ffprobe_sha256: ffprobeSha256,
          target: context.target,
          version: "8.0.1",
        }),
        typescript_runtime: typescriptRuntime,
      }),
    ]),
  });
}

function sampleId(request) {
  return [
    request.subject.id === "offline_pipeline" ? "pipeline" : "ffmpeg",
    request.phase,
    String(request.sampleIndex).padStart(2, "0"),
  ].join("-");
}

async function cleanupPerformanceResources(resources) {
  const failures = [];
  if (resources.workers !== undefined) {
    try {
      await resources.workers.dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  if (resources.sessionRoot !== undefined) {
    try {
      await rm(resources.sessionRoot, { force: true, recursive: true });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(failures, "ReleaseHardening performance cleanup failed");
  }
}

export async function runReleaseHardeningPerformanceCli() {
  const resources = {
    sessionRoot: undefined,
    workers: undefined,
  };
  let failure;
  let report;
  let outputPath;
  try {
    const candidateSha = await currentCandidateSha();
    const target = checkedTarget();
    resources.sessionRoot = await mkdtemp(join(tmpdir(), "onepix-release-hardening-performance-"));
    const ffmpeg = await resolveFfmpegRuntime(target);
    const fixture = await createFfmpegInputFixture(
      ffmpeg.ffmpegPath,
      resources.sessionRoot,
    );
    const typescriptModules = await prepareTypescriptPerformanceModules(
      resources.sessionRoot,
    );
    if (fixture.digest !== await ffmpegFixtureDigest(fixture)) {
      fail("prepared FFmpeg fixture identity is invalid");
    }
    const context = Object.freeze({
      ffmpeg,
      fixture,
      pipelineFixture: join(
        repositoryRoot,
        "tests",
        "fixtures",
        "asset-pipeline",
        "asset-mixed.input.json",
      ),
      sessionRoot: resources.sessionRoot,
      target,
      typescriptModules,
    });
    resources.workers = await startPerformanceWorkers(context);
    report = await runPairedPerformanceProtocol({
      candidateSha,
      inspectIdentities: () => inspectPerformanceIdentities(context),
      runSample: async (request) => {
        const result = await resources.workers.typescript.request(Object.freeze({
          sample_id: sampleId(request),
          subject: request.subject.id,
        }));
        if (request.subject.id === "offline_pipeline") {
          result.output_sha256 = createHash("sha256")
            .update(canonicalJson({
              input: result.characterization?.input,
              output: result.characterization?.output,
              scenario_id: result.characterization?.scenario_id,
              trace: result.characterization?.trace,
            }))
            .digest("hex");
        } else if (result.characterization !== null) {
          fail("FFmpeg worker returned unexpected characterization data");
        }
        const {
          characterization: _characterization,
          ...sample
        } = result;
        return sample;
      },
    });
    const workers = resources.workers;
    resources.workers = undefined;
    await workers.dispose();
    const sessionRoot = resources.sessionRoot;
    resources.sessionRoot = undefined;
    await rm(sessionRoot, { force: true, recursive: true });
    outputPath = join(
      repositoryRoot,
      "test-results",
      "release-hardening",
      candidateSha,
      "local",
      "performance.json",
    );
    await writePerformanceReport(outputPath, report);
  } catch (error) {
    failure = error;
  }
  try {
    await cleanupPerformanceResources(resources);
  } catch (cleanupError) {
    failure = failure === undefined
      ? cleanupError
      : new AggregateError(
        [failure, cleanupError],
        "ReleaseHardening performance run and cleanup failed",
      );
  }
  if (failure !== undefined) throw failure;
  const ratios = report.subjects
    .map(({ budget, id }) => `${id}=${budget.p95_ratio.toFixed(4)}`)
    .join(" ");
  process.stdout.write(`RELEASE_HARDENING_PERFORMANCE_PASS ${ratios} ${outputPath}\n`);
  return report;
}

const directInvocation = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (directInvocation) {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.length === 2 &&
    arguments_[0] === "--worker" &&
    arguments_[1] === "typescript"
  ) {
    await runTypescriptWorker();
  } else if (arguments_.length === 0) {
    await runReleaseHardeningPerformanceCli();
  } else {
    fail("arguments are invalid");
  }
}
