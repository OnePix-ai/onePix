import { execFile } from "node:child_process";
import {
  lstat,
  mkdir,
  realpath,
} from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { releaseCandidateManifestV1Schema } from "@onepix/release/identity";

import { writeCanonicalJsonAtomic } from "./canonical-json.mjs";
import {
  inspectReleaseWorktree,
  readCurrentReleaseVersionState,
} from "./version.mjs";

const execFileAsync = promisify(execFile);
const candidatePattern = /^[a-f0-9]{40}$/u;

async function git(repositoryRoot, args) {
  const { stdout } = await execFileAsync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

function pathInside(root, path) {
  const candidate = relative(root, path);
  return candidate !== "" &&
    candidate !== ".." &&
    !candidate.startsWith(`..${sep}`);
}

async function prepareOutputPath(repositoryRoot, realRepositoryRoot, outputPath) {
  const root = resolve(repositoryRoot);
  const output = resolve(outputPath);
  if (!pathInside(root, output)) {
    throw new TypeError("Release candidate output must be inside the repository");
  }
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  const realParent = await realpath(parent);
  if (
    !pathInside(realRepositoryRoot, realParent) &&
    realParent !== realRepositoryRoot
  ) {
    throw new TypeError("Release candidate output parent escapes the repository");
  }
  const existing = await lstat(output).catch((error) => {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing?.isSymbolicLink()) {
    throw new TypeError("Release candidate output cannot replace a symbolic link");
  }
  return resolve(realParent, output.slice(parent.length + 1));
}

async function verifyTag(repositoryRoot, version, candidate) {
  const tag = `v${version}`;
  let resolved;
  try {
    resolved = await git(repositoryRoot, [
      "rev-parse",
      "--verify",
      `refs/tags/${tag}^{commit}`,
    ]);
  } catch {
    throw new TypeError(`Release candidate requires tag ${tag}`);
  }
  if (resolved !== candidate) {
    throw new TypeError(`Release tag ${tag} does not resolve to candidate ${candidate}`);
  }
}

export async function writeReleaseCandidate(input) {
  const requestedRepositoryRoot = resolve(input.repositoryRoot);
  const repositoryRoot = await realpath(requestedRepositoryRoot);
  if (!await inspectReleaseWorktree(repositoryRoot)) {
    throw new TypeError("Release candidate requires a clean committed HEAD");
  }
  const candidate = await git(repositoryRoot, ["rev-parse", "--verify", "HEAD^{commit}"]);
  if (!candidatePattern.test(candidate)) {
    throw new TypeError("Release candidate HEAD is not a lowercase 40-character SHA");
  }
  const state = await readCurrentReleaseVersionState({
    channel: input.channel,
    repositoryRoot,
  });
  if (input.requireTag === true) {
    await verifyTag(repositoryRoot, state.version, candidate);
  }
  const outputPath = await prepareOutputPath(
    requestedRepositoryRoot,
    repositoryRoot,
    input.outputPath,
  );
  const now = input.now?.() ?? new Date();
  const manifest = releaseCandidateManifestV1Schema.parse({
    candidate_sha: candidate,
    channel: state.channel,
    created_at: now.toISOString(),
    schema_version: 1,
    version: state.version,
  });
  await writeCanonicalJsonAtomic(outputPath, manifest, {
    prefix: ".onepix-release-candidate-",
  });
  return Object.freeze(manifest);
}

export function parseCandidateArgs(args) {
  const values = args[0] === "--" ? args.slice(1) : args;
  let channel;
  let outputPath;
  for (let index = 0; index < values.length; index += 2) {
    const flag = values[index];
    const value = values[index + 1];
    if (value === undefined) {
      throw new TypeError("Release candidate arguments must be flag/value pairs");
    }
    if (flag === "--channel" && channel === undefined) {
      channel = value;
    } else if (flag === "--output" && outputPath === undefined) {
      outputPath = value;
    } else {
      throw new TypeError(`Unknown or duplicate release candidate argument: ${flag}`);
    }
  }
  if (channel === undefined || outputPath === undefined) {
    throw new TypeError(
      "Usage: pnpm release:candidate -- --channel <rc|stable> --output <path>",
    );
  }
  return { channel, outputPath };
}

export async function runCandidateCli(args, options = {}) {
  const parsed = parseCandidateArgs(args);
  return writeReleaseCandidate({
    channel: parsed.channel,
    outputPath: parsed.outputPath,
    repositoryRoot: options.repositoryRoot ?? process.cwd(),
    requireTag: options.requireTag ?? process.env.RELEASE_REQUIRE_TAG === "1",
  });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCandidateCli(process.argv.slice(2)).then((manifest) => {
    process.stdout.write(
      `RELEASE_CANDIDATE_OK candidate=${manifest.candidate_sha} version=${manifest.version} channel=${manifest.channel}\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
