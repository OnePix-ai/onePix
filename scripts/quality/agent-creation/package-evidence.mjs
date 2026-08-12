import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  requireCleanAgentCreationCandidate,
  requireSameCleanAgentCreationCandidate,
} from "./evidence.mjs";

const execFileAsync = promisify(execFile);

const repositoryRoot = resolve(import.meta.dirname, "../../..");

async function runVerifier(candidate, root) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "scripts/verify-package.mjs",
      "release",
      "--evidence",
      "test-results/package/verify-package.json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, ONEPIX_EVIDENCE_CANDIDATE: candidate },
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  return stdout;
}

export async function runAgentCreationPackageEvidence(options = {}) {
  const root = resolve(options.repositoryRoot ?? repositoryRoot);
  const candidate = await requireCleanAgentCreationCandidate(
    root,
    options.inspectCandidate,
  );
  const stdout = await (options.runVerifier ?? runVerifier)(candidate, root);
  await requireSameCleanAgentCreationCandidate(
    root,
    candidate,
    options.inspectCandidate,
  );
  return stdout;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  runAgentCreationPackageEvidence().then((stdout) => {
    process.stdout.write(stdout);
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
