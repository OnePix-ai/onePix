import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  const required = [
    "base", "candidate_requirements", "commands", "dirty", "escalation", "head", "mode", "paths", "runtime_change", "scopes",
  ];
  if (required.some((key) => !(key in plan))) fail("plan is missing required fields");
  if (
    typeof plan.base !== "string" || plan.base.length === 0 ||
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
      !Array.isArray(values) ||
      values.some((value) => typeof value !== "string" || value.length === 0) ||
      values.some((value, index) => index > 0 && values[index - 1] >= value)
    ) fail(`plan ${label} must be sorted unique strings`);
  }
  if (!Array.isArray(plan.commands)) fail("plan commands must be an array");
  for (const command of plan.commands) {
    if (
      command === null || typeof command !== "object" || Array.isArray(command) ||
      typeof command.id !== "string" || command.id.length === 0 ||
      typeof command.executable !== "string" || command.executable.length === 0 ||
      !Array.isArray(command.args) || command.args.some((arg) => typeof arg !== "string" || arg.length === 0) ||
      !Array.isArray(command.reasons) || command.reasons.length === 0 ||
      command.reasons.some((reason) => typeof reason !== "string" || reason.length === 0)
    ) fail("plan command is invalid");
  }
  return plan;
}

function normalizeExitCode(value) {
  return Number.isInteger(value) && value >= 0 && value <= 255 ? value : 1;
}

function defaultRunCommand(executable, args, repositoryRoot) {
  const command = process.platform === "win32" && executable === "pnpm" ? "pnpm.cmd" : executable;
  return new Promise((resolveExit) => {
    let child;
    let settled = false;
    const settle = (exitCode) => {
      if (settled) return;
      settled = true;
      process.removeListener("SIGINT", forwardSignal);
      process.removeListener("SIGTERM", forwardSignal);
      resolveExit(normalizeExitCode(exitCode));
    };
    const forwardSignal = (signal) => {
      if (!child || child.killed || child.exitCode !== null) return;
      try {
        child.kill(signal);
      } catch {
        settle(1);
      }
    };
    try {
      child = spawn(command, args, {
        cwd: repositoryRoot,
        shell: false,
        stdio: "inherit",
        windowsHide: true,
      });
      process.once("SIGINT", forwardSignal);
      process.once("SIGTERM", forwardSignal);
      child.once("error", () => settle(1));
      child.once("close", (code) => settle(code));
    } catch {
      settle(1);
    }
  });
}

export async function runDevelopmentVerification(plan, options = {}) {
  const selectedPlan = validPlan(plan);
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const reportPath = resolve(options.reportPath ?? resolve(
    repositoryRoot,
    "test-results/development-verification/latest.json",
  ));
  const now = options.now ?? (() => new Date());
  const runCommand = options.runCommand ?? defaultRunCommand;
  if (typeof runCommand !== "function") fail("runCommand must be a function");

  const commands = [];
  for (const definition of selectedPlan.commands) {
    const started = validDate(now());
    let exitCode;
    try {
      exitCode = normalizeExitCode(await runCommand(definition.executable, definition.args, repositoryRoot));
    } catch {
      exitCode = 1;
    }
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
      : selectedPlan.paths.length === 0 && !selectedPlan.runtime_change
        ? "NO_RUNTIME_CHANGE"
        : "LOCAL_PASS",
    mode: selectedPlan.mode,
    schema_version: 1,
    scopes: [...selectedPlan.scopes],
    trust_scope: "development-feedback-v1",
  };
  return writeDevelopmentVerificationReport(reportPath, report);
}
