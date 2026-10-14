import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { collectDevelopmentChangeSet } from "./quality/development-verification/change-set.mjs";
import { planDevelopmentVerification } from "./quality/development-verification/planner.mjs";
import { runDevelopmentVerification } from "./quality/development-verification/runner.mjs";

const defaultRepositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const LOCAL_SUCCESS_STATUSES = new Set(["LOCAL_PASS", "NO_RUNTIME_CHANGE"]);

function fail(message) {
  throw new TypeError(`Development verification CLI ${message}`);
}

function escapeControlCharacters(value) {
  return value.replace(/[\0-\x1f\x7f-\x9f]/gu, (character) => {
    switch (character) {
      case "\0": return "\\0";
      case "\n": return "\\n";
      case "\r": return "\\r";
      case "\t": return "\\t";
      default: return `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`;
    }
  });
}

function spaceSeparated(values) {
  return values.map(escapeControlCharacters).join(" ");
}

function commaSeparated(values) {
  return values.length === 0 ? "none" : values.map(escapeControlCharacters).join(",");
}

export function parseDevelopmentVerificationArgs(argv) {
  if (!Array.isArray(argv) || argv.some((value) => typeof value !== "string")) {
    fail("arguments are invalid");
  }
  const [mode, ...options] = argv;
  if (!mode || !["changed", "task", "full"].includes(mode)) {
    fail("Unknown development verification mode");
  }

  let base;
  let reportPath;
  let explain = false;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === "--" && index === 0) continue;
    if (option === "--base") {
      if (mode === "full") fail("verify:full does not accept --base");
      if (base !== undefined) fail("Duplicate development verification option --base");
      const value = options[index + 1];
      if (!value || value.startsWith("--")) fail("Development verification base is required");
      base = value;
      index += 1;
      continue;
    }
    if (option === "--explain") {
      if (explain) fail("Duplicate development verification option --explain");
      explain = true;
      continue;
    }
    if (option === "--report-path") {
      if (reportPath !== undefined) fail("Duplicate development verification option --report-path");
      const value = options[index + 1];
      if (!value || value.startsWith("--") || value.includes("\0")) fail("Development verification report path is required");
      reportPath = value;
      index += 1;
      continue;
    }
    if (option.startsWith("--")) fail(`Unknown development verification option ${option}`);
    fail(`Unexpected development verification argument ${option}`);
  }
  return Object.freeze({ ...(base === undefined ? {} : { base }), ...(reportPath === undefined ? {} : { reportPath }), explain, mode });
}

export function renderDevelopmentVerificationPlan(plan) {
  if (plan === null || typeof plan !== "object") fail("plan is invalid");
  const { base, candidate_requirements: candidateRequirements, commands, dirty, escalation, head, mode, paths, scopes } = plan;
  if (
    typeof base !== "string" || typeof head !== "string" || typeof dirty !== "boolean" ||
    typeof escalation !== "string" || typeof mode !== "string" ||
    !Array.isArray(candidateRequirements) || !Array.isArray(commands) || !Array.isArray(paths) || !Array.isArray(scopes)
  ) fail("plan is invalid");

  const lines = [
    `DEVELOPMENT_VERIFICATION_PLAN mode=${escapeControlCharacters(mode)} escalation=${escapeControlCharacters(escalation)}`,
    `base=${escapeControlCharacters(base)} head=${escapeControlCharacters(head)} dirty=${dirty}`,
    `paths=${paths.length} scopes=${commaSeparated(scopes)}`,
    ...paths.map((path, index) => `path[${index + 1}]=${escapeControlCharacters(path)}`),
    `candidate_requirements=${commaSeparated(candidateRequirements)}`,
  ];
  let reasonIndex = 0;
  for (const [commandIndex, command] of commands.entries()) {
    if (
      command === null || typeof command !== "object" ||
      typeof command.executable !== "string" || !Array.isArray(command.args) || !Array.isArray(command.reasons)
    ) fail("plan command is invalid");
    lines.push(`command[${commandIndex + 1}]=${spaceSeparated([command.executable, ...command.args])}`);
    for (const reason of command.reasons) {
      reasonIndex += 1;
      lines.push(`reason[${reasonIndex}]=${escapeControlCharacters(reason)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function runDevelopmentVerificationCli(argv, options = {}) {
  const parsed = parseDevelopmentVerificationArgs(argv);
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const collector = options.collector ?? collectDevelopmentChangeSet;
  const planner = options.planner ?? planDevelopmentVerification;
  const runner = options.runner ?? runDevelopmentVerification;
  const outputWriter = options.outputWriter ?? ((text) => process.stdout.write(text));
  if (typeof collector !== "function" || typeof planner !== "function" || typeof runner !== "function" || typeof outputWriter !== "function") {
    fail("dependencies are invalid");
  }

  const changeSet = await collector({ base: parsed.base, repositoryRoot });
  const plan = await planner({ changeSet, mode: parsed.mode });
  outputWriter(renderDevelopmentVerificationPlan(plan));
  if (parsed.explain) return 0;

  const reportPath = resolve(options.reportPath ?? (parsed.reportPath === undefined ? resolve(
    repositoryRoot,
    "test-results/development-verification/latest.json",
  ) : resolve(repositoryRoot, parsed.reportPath)));
  const report = await runner(plan, { reportPath, repositoryRoot });
  return LOCAL_SUCCESS_STATUSES.has(report?.local_status) ? 0 : 1;
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runDevelopmentVerificationCli(process.argv.slice(2)).then(
    (exitCode) => { process.exitCode = exitCode; },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
