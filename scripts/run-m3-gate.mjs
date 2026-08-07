import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { M3_AUDIT_GATES } from "./m3-audit.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepositoryRoot = resolve(dirname(scriptPath), "..");
const execFileAsync = promisify(execFile);
const candidatePattern = /^[a-f0-9]{40}$/u;
const maxOutputBytes = 30 * 1_024 * 1_024;
const githubEvidenceGates = new Set([
  "package-darwin-arm64",
  "package-win32-x64",
  "visual-windows",
]);

function isSourceRefForEvent(eventName, sourceRef) {
  if (typeof sourceRef !== "string") return false;
  if (eventName === "pull_request") {
    return /^refs\/pull\/[1-9][0-9]*\/merge$/u.test(sourceRef);
  }
  return ["push", "workflow_dispatch"].includes(eventName) &&
    /^refs\/(?:heads|tags)\/.+/u.test(sourceRef);
}

export async function runM3Gate(id, options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const gate = M3_AUDIT_GATES.find((candidate) => candidate.id === id);
  if (gate === undefined) {
    throw new Error(`Unknown M3 evidence gate: ${id}`);
  }
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  assertNativeTarget(gate, platform, arch);
  const git = options.git ?? ((args) => runGit(repositoryRoot, args));
  const candidate = (await git(["rev-parse", "HEAD"])).trim();
  if (!candidatePattern.test(candidate)) {
    throw new Error("Unable to resolve the M3 candidate commit");
  }
  if ((await git(["status", "--porcelain", "--untracked-files=all"])).trim() !== "") {
    throw new Error("M3 evidence requires a clean candidate worktree");
  }
  const env = options.env ?? process.env;
  const provenance = await createProvenance(
    env,
    candidate,
    gate,
    githubEvidenceGates.has(gate.id),
    git,
  );
  const executions = executionsForGate(gate.id, platform, env);
  const clock = options.clock ?? { now: () => new Date() };
  const execute = options.execute ?? executeCommand;
  const startedAt = clock.now().toISOString();
  let exitCode = 0;
  let outputText = "";
  for (const execution of executions) {
    outputText += `$ ${execution.display}\n`;
    const result = await execute(
      execution.executable,
      execution.args,
      repositoryRoot,
    );
    outputText += result.output;
    if (!result.output.endsWith("\n")) outputText += "\n";
    if (Buffer.byteLength(outputText, "utf8") > maxOutputBytes) {
      throw new Error("M3 evidence output exceeds the bounded log size");
    }
    if (result.exitCode !== 0) {
      exitCode = result.exitCode;
      break;
    }
  }
  const [completedCandidate, completedStatus] = await Promise.all([
    git(["rev-parse", "HEAD"]),
    git(["status", "--porcelain", "--untracked-files=all"]),
  ]);
  if (
    completedCandidate.trim() !== candidate ||
    completedStatus.trim() !== ""
  ) {
    throw new Error("Candidate changed while M3 gate was running");
  }
  const completedAt = clock.now().toISOString();
  const log = {
    candidate,
    command: gate.command,
    completedAt,
    exitCode,
    id: gate.id,
    outputSha256: sha256(outputText),
    outputText,
    provenance,
    schemaVersion: 1,
    startedAt,
    target: gate.target,
  };
  const evidenceDirectory = resolve(repositoryRoot, "test-results", "m3");
  const logPath = resolve(evidenceDirectory, `${gate.id}.json`);
  const logBytes = Buffer.from(`${JSON.stringify(log, null, 2)}\n`, "utf8");
  await mkdir(evidenceDirectory, { recursive: true });
  await writeAtomic(logPath, logBytes);
  return exitCode;
}

function executionsForGate(id, platform, env) {
  if (id.startsWith("package-")) {
    return [
      {
        args: ["scripts/verify-package.mjs", "release"],
        display: "node scripts/verify-package.mjs release",
        executable: process.execPath,
      },
      {
        args: ["scripts/verify-package.mjs", "--smoke", "release"],
        display: "node scripts/verify-package.mjs --smoke release",
        executable: process.execPath,
      },
    ];
  }
  const executions = {
    build: ["pnpm", ["build"]],
    check: ["pnpm", ["check"]],
    "electron-e2e": ["pnpm", ["test:e2e"]],
    "python-characterization": [
      "uv",
      [
        "run",
        "--project",
        "../Pixelle-Video",
        "pytest",
        "-c",
        "reference/python/pytest.ini",
        "reference/python/tests/characterization",
        "-q",
      ],
    ],
    "python-ruff": [
      "uv",
      [
        "run",
        "--project",
        "../Pixelle-Video",
        "ruff",
        "check",
        "reference/python/tests",
        "reference/python/scripts/characterization",
      ],
    ],
    "renderer-layout": ["pnpm", ["test:renderer-layout"]],
    "test-m2": ["pnpm", ["test:m2"]],
    "test-m2-coverage": ["pnpm", ["test:m2:coverage"]],
    "test-m3": ["pnpm", ["test:m3"]],
    "visual-macos": ["pnpm", ["test:m3:visual"]],
    "visual-windows": ["pnpm", ["test:m3:visual"]],
  }[id];
  if (executions === undefined) {
    throw new Error(`M3 evidence gate has no execution plan: ${id}`);
  }
  const [executable, args] = executions;
  if (executable === "pnpm" && platform === "win32") {
    return [{
      args: ["/d", "/s", "/c", "pnpm.cmd", ...args],
      display: `pnpm ${args.join(" ")}`,
      executable: env.ComSpec ?? env.COMSPEC ?? "cmd.exe",
    }];
  }
  return [{ args, display: `${executable} ${args.join(" ")}`, executable }];
}

function assertNativeTarget(gate, platform, arch) {
  if (gate.target === "local") return;
  const current = `${platform}-${arch}`;
  if (current !== gate.target) {
    throw new Error(`M3 evidence gate ${gate.id} requires native target ${gate.target}`);
  }
}

async function createProvenance(env, candidate, gate, requiresGitHub, git) {
  if (env.GITHUB_ACTIONS === "true") {
    const workflowPaths = gate.id === "visual-windows"
      ? [
        ".github/workflows/desktop-build.yml",
        ".github/workflows/m3-visual-windows.yml",
      ]
      : [".github/workflows/desktop-build.yml"];
    const provenance = {
      eventName: env.GITHUB_EVENT_NAME,
      job: env.GITHUB_JOB,
      jobName: env.ONEPIX_EVIDENCE_JOB_NAME,
      kind: "github-actions-oidc",
      repository: env.GITHUB_REPOSITORY,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
      runId: env.GITHUB_RUN_ID,
      runnerEnvironment: env.RUNNER_ENVIRONMENT,
      sourceRef: env.GITHUB_REF,
      sourceSha: env.GITHUB_SHA,
      workflowRef: env.GITHUB_WORKFLOW_REF,
      workflowSha: env.GITHUB_WORKFLOW_SHA,
    };
    if (
      env.ONEPIX_EVIDENCE_CANDIDATE !== candidate ||
      !["pull_request", "push", "workflow_dispatch"].includes(
        provenance.eventName,
      ) ||
      provenance.repository !== "OnePix-ai/onePix" ||
      !/^[A-Za-z0-9_.-]{1,128}$/u.test(provenance.job ?? "") ||
      typeof provenance.jobName !== "string" ||
      provenance.jobName.length < 1 ||
      provenance.jobName.length > 128 ||
      !isSourceRefForEvent(provenance.eventName, provenance.sourceRef) ||
      !candidatePattern.test(provenance.sourceSha ?? "") ||
      provenance.sourceSha !== candidate ||
      !/^[1-9][0-9]*$/u.test(provenance.runAttempt ?? "") ||
      !/^[1-9][0-9]*$/u.test(provenance.runId ?? "") ||
      provenance.runnerEnvironment !== "github-hosted" ||
      !workflowPaths.some((workflowPath) =>
        provenance.workflowRef?.startsWith(
          `${env.GITHUB_REPOSITORY}/${workflowPath}@refs/`,
        ) &&
        provenance.job === (
          workflowPath === ".github/workflows/m3-visual-windows.yml"
            ? "visual"
            : gate.id === "visual-windows"
              ? "m3-visual-windows"
              : "package"
        )
      ) ||
      !candidatePattern.test(provenance.workflowSha ?? "")
    ) {
      throw new Error(
        "M3 GitHub Actions OIDC provenance is incomplete or mismatched",
      );
    }
    return Object.freeze(provenance);
  }
  if (requiresGitHub) {
    throw new Error("M3 gate requires GitHub Actions provenance");
  }
  const remote = (await git(["remote", "get-url", "origin"])).trim();
  if (!/^(?:git@github\.com:|https:\/\/github\.com\/)OnePix-ai\/onePix(?:\.git)?$/u.test(remote)) {
    throw new Error("M3 local evidence requires the reviewed OnePix-ai/onePix remote");
  }
  return Object.freeze({ kind: "local", repository: "OnePix-ai/onePix" });
}

async function executeCommand(executable, args, cwd) {
  return new Promise((resolvePromise, reject) => {
    const output = [];
    let outputBytes = 0;
    const child = spawn(executable, [...args], {
      cwd,
      env: process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const capture = (stream, chunk) => {
      const bytes = Buffer.from(chunk);
      outputBytes += bytes.byteLength;
      if (outputBytes > maxOutputBytes) {
        child.kill("SIGTERM");
        return;
      }
      output.push(bytes);
      stream.write(bytes);
    };
    child.stdout.on("data", (chunk) => capture(process.stdout, chunk));
    child.stderr.on("data", (chunk) => capture(process.stderr, chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      if (outputBytes > maxOutputBytes) {
        reject(new Error("M3 evidence output exceeds the bounded log size"));
        return;
      }
      resolvePromise({
        exitCode: Number.isSafeInteger(code) && code >= 0 ? code : 1,
        output: Buffer.concat(output).toString("utf8"),
      });
    });
  });
}

async function runGit(repositoryRoot, args) {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return stdout;
}

async function writeAtomic(path, bytes) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function main() {
  const values = process.argv.slice(2);
  if (values[0] === "--") values.shift();
  if (values.length !== 1) {
    throw new Error("Usage: node scripts/run-m3-gate.mjs <gate-id>");
  }
  process.exitCode = await runM3Gate(values[0]);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
