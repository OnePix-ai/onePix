import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DEVELOPMENT_COMMAND_CATALOG } from "./impact-map.mjs";
import { compareUnicodeCodePoints } from "./order.mjs";
import { writeDevelopmentVerificationReport } from "./report.mjs";

const defaultRepositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function fail(message) {
  throw new TypeError(`Development verification runner ${message}`);
}

function validDate(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) fail("clock returned an invalid date");
  return value;
}

function validPlan(plan) {
  if (plan === null || typeof plan !== "object" || Array.isArray(plan)) fail("plan is invalid");
  if (!Object.isFrozen(plan)) fail("plan must be frozen");
  const required = [
    "base", "candidate_requirements", "commands", "dirty", "escalation", "head", "mode", "paths", "runtime_change", "scopes",
  ];
  if (required.some((key) => !(key in plan))) fail("plan is missing required fields");
  if (
    typeof plan.base !== "string" || plan.base.length === 0 || plan.base.startsWith("-") ||
    Buffer.byteLength(plan.base, "utf8") > 1_024 || /[\0-\x1f\x7f-\x9f]/u.test(plan.base) ||
    typeof plan.dirty !== "boolean" ||
    !/^[a-f0-9]{40}$/u.test(plan.head) ||
    !["changed", "task", "full"].includes(plan.mode) ||
    !["NONE", "INTEGRATION"].includes(plan.escalation) ||
    typeof plan.runtime_change !== "boolean"
  ) fail("plan metadata is invalid");
  for (const [label, values] of [
    ["candidate_requirements", plan.candidate_requirements],
    ["paths", plan.paths],
    ["scopes", plan.scopes],
  ]) {
    if (
      !Array.isArray(values) || !Object.isFrozen(values) ||
      values.some((value) => typeof value !== "string" || value.length === 0) ||
      values.some((value, index) => index > 0 && compareUnicodeCodePoints(values[index - 1], value) >= 0)
    ) fail(`plan ${label} must be sorted unique strings`);
  }
  if (!Array.isArray(plan.commands) || !Object.isFrozen(plan.commands)) fail("plan commands must be a frozen array");
  for (const command of plan.commands) {
    const catalogCommand = DEVELOPMENT_COMMAND_CATALOG[command?.id];
    const catalogArgs = command?.id === "git-diff-check" && catalogCommand
      ? [...catalogCommand.args, "--base", plan.base]
      : catalogCommand?.args;
    if (
      command === null || typeof command !== "object" || Array.isArray(command) || !Object.isFrozen(command) ||
      typeof command.id !== "string" || command.id.length === 0 ||
      typeof command.executable !== "string" || command.executable.length === 0 ||
      !Array.isArray(command.args) || !Object.isFrozen(command.args) || command.args.some((arg) => typeof arg !== "string" || arg.length === 0) ||
      !Array.isArray(command.reasons) || !Object.isFrozen(command.reasons) || command.reasons.length === 0 ||
      command.reasons.some((reason) => typeof reason !== "string" || reason.length === 0 || reason.length > 1024 || /[\0\r\n]/u.test(reason))
    ) fail("plan command is invalid");
    if (
      !catalogCommand ||
      catalogCommand.executable !== command.executable ||
      catalogArgs.length !== command.args.length ||
      catalogArgs.some((arg, index) => arg !== command.args[index])
    ) fail("plan command does not match the reviewed command catalog");
  }
  return plan;
}

function normalizeExitCode(value) {
  return Number.isInteger(value) && value >= 0 && value <= 255 ? value : 1;
}

export function createProductionCommandRunner({ platform = process.platform, spawn: spawnImpl = spawn } = {}) {
  if (typeof platform !== "string" || platform.length === 0 || typeof spawnImpl !== "function") {
    fail("production command adapter configuration is invalid");
  }
  return function runProductionCommand(executable, args, repositoryRoot, signalSource) {
    const command = platform === "win32" && executable === "pnpm" ? "pnpm.cmd" : executable;
    return new Promise((resolveExit) => {
      let child;
      let settled = false;
      let interrupted = false;
      const onError = () => settle(1);
      const onClose = (code) => settle(code);
      const onSigint = () => forwardSignal("SIGINT");
      const onSigterm = () => forwardSignal("SIGTERM");
      const settle = (exitCode) => {
        if (settled) return;
        settled = true;
        signalSource.removeListener("SIGINT", onSigint);
        signalSource.removeListener("SIGTERM", onSigterm);
        child?.removeListener("error", onError);
        child?.removeListener("close", onClose);
        resolveExit(interrupted ? 1 : normalizeExitCode(exitCode));
      };
      const forwardSignal = (signal) => {
        interrupted = true;
        if (!child || child.killed || child.exitCode !== null) return;
        try {
          child.kill(signal);
        } catch {
          settle(1);
        }
      };
      try {
        child = spawnImpl(command, args, {
          cwd: repositoryRoot,
          shell: false,
          stdio: "inherit",
          windowsHide: true,
        });
        signalSource.once("SIGINT", onSigint);
        signalSource.once("SIGTERM", onSigterm);
        child.once("error", onError);
        child.once("close", onClose);
      } catch {
        settle(1);
      }
    });
  };
}

const defaultRunCommand = createProductionCommandRunner();

export async function runDevelopmentVerification(plan, options = {}) {
  const selectedPlan = validPlan(plan);
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const reportPath = resolve(options.reportPath ?? resolve(
    repositoryRoot,
    "test-results/development-verification/latest.json",
  ));
  const now = options.now ?? (() => new Date());
  const signalSource = options.signalSource ?? process;
  if (!signalSource || typeof signalSource.once !== "function" || typeof signalSource.removeListener !== "function") {
    fail("signalSource must support event listeners");
  }
  const runCommand = options.runCommand ?? defaultRunCommand;
  if (typeof runCommand !== "function") fail("runCommand must be a function");

  const commands = [];
  for (const definition of selectedPlan.commands) {
    const started = validDate(now());
    let interrupted = false;
    const recordInterruption = () => {
      interrupted = true;
    };
    signalSource.once("SIGINT", recordInterruption);
    signalSource.once("SIGTERM", recordInterruption);
    let exitCode;
    try {
      exitCode = normalizeExitCode(await runCommand(
        definition.executable,
        definition.args,
        repositoryRoot,
        signalSource,
      ));
    } catch {
      exitCode = 1;
    } finally {
      signalSource.removeListener("SIGINT", recordInterruption);
      signalSource.removeListener("SIGTERM", recordInterruption);
    }
    if (interrupted) exitCode = 1;
    const completed = validDate(now());
    commands.push({
      args: [...definition.args],
      completed_at: completed.toISOString(),
      duration_ms: Math.max(0, completed.getTime() - started.getTime()),
      executable: definition.executable,
      exit_code: exitCode,
      id: definition.id,
      reasons: [...definition.reasons],
      started_at: started.toISOString(),
      status: exitCode === 0 ? "PASS" : "FAIL",
    });
    if (exitCode !== 0) break;
  }

  const report = {
    base: selectedPlan.base,
    candidate_requirements: [...selectedPlan.candidate_requirements],
    changed_paths: [...selectedPlan.paths],
    commands,
    dirty: selectedPlan.dirty,
    escalation: selectedPlan.escalation,
    head: selectedPlan.head,
    local_status: commands.some(({ status }) => status === "FAIL")
      ? "LOCAL_FAIL"
      : selectedPlan.mode !== "full" && selectedPlan.paths.length === 0 && !selectedPlan.runtime_change
        ? "NO_RUNTIME_CHANGE"
        : "LOCAL_PASS",
    mode: selectedPlan.mode,
    schema_version: 1,
    scopes: [...selectedPlan.scopes],
    trust_scope: "development-feedback-v1",
  };
  return writeDevelopmentVerificationReport(reportPath, report);
}
