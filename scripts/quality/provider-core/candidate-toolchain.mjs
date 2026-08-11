import {
  derivePROVIDER_COREToolchainPolicy,
  readPROVIDER_CORECandidatePolicySource as readPolicySource,
} from "./toolchain-policy-runtime.mjs";
import { runPROVIDER_COREBoundedProcess } from "./bounded-process.mjs";

const candidatePattern = /^[a-f0-9]{40}$/u;
const maximumPolicyInputBytes = 12 * 1024 * 1024;

function invalidSource() {
  throw new TypeError("PROVIDER_CORE candidate policy source is invalid");
}

async function runGitBytes(
  { args, cwd, env, executable },
  dependencies = {},
) {
  const result = await runPROVIDER_COREBoundedProcess(executable, args, {
    cwd,
    env,
    maxStderrBytes: 64 * 1024,
    maxStdoutBytes: 16 * 1024 * 1024,
    maxTotalBytes: 16 * 1024 * 1024 + 64 * 1024,
    spawnProcess: dependencies.spawnProcess,
  });
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(
      result.stderr.toString("utf8") ||
      "PROVIDER_CORE policy Git command failed",
    );
  }
  return result.stdout;
}

function contextFor(options) {
  if (
    options === null ||
    typeof options !== "object" ||
    !candidatePattern.test(options.candidate ?? "") ||
    typeof options.repositoryRoot !== "string" ||
    typeof options.gitExecutable !== "string" ||
    options.gitEnvironment === null ||
    typeof options.gitEnvironment !== "object"
  ) {
    invalidSource();
  }
  return Object.freeze({
    candidate: options.candidate,
    gitEnvironment: options.gitEnvironment,
    gitExecutable: options.gitExecutable,
    repositoryRoot: options.repositoryRoot,
  });
}

export async function readPROVIDER_CORECandidatePolicySource(
  options = {},
  dependencies = {},
) {
  const context = contextFor(options);
  const gitBytes = dependencies.gitBytes ?? options.gitBytes;
  const runGit = dependencies.runGit ?? options.runGit ??
    (gitBytes === undefined
      ? (call) => runGitBytes(call, dependencies)
      : ({ args, env, executable }) => gitBytes(args, env, executable));
  return readPolicySource(context, { ...dependencies, runGit });
}

export async function readPROVIDER_CORECandidateToolchainPolicy(options = {}) {
  const source = options.source ??
    await readPROVIDER_CORECandidatePolicySource(options);
  return Object.freeze({
    policy: await derivePROVIDER_COREToolchainPolicy(source),
    source,
  });
}

export async function readPROVIDER_COREToolchainPolicy(options = {}) {
  return (await readPROVIDER_CORECandidateToolchainPolicy(options)).policy;
}

async function readStdin(input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maximumPolicyInputBytes) {
      throw new RangeError("PROVIDER_CORE candidate policy input exceeds byte limit");
    }
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks, size).toString("utf8");
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) {
    invalidSource();
  }
  try {
    return JSON.parse(text);
  } catch {
    invalidSource();
  }
}

export async function runPROVIDER_COREToolchainPolicyCli(
  args = process.argv.slice(2),
  streams = {},
) {
  if (args.length !== 1 || args[0] !== "--candidate-source-stdin") {
    invalidSource();
  }
  const input = streams.input ?? process.stdin;
  const output = streams.output ?? process.stdout;
  output.write(
    `${JSON.stringify(await derivePROVIDER_COREToolchainPolicy(
      await readStdin(input),
    ))}\n`,
  );
}
