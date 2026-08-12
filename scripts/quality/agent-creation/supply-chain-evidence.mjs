import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runSupplyChain as runReviewedSupplyChain } from "../../release/supply-chain.mjs";
import {
  requireCleanAgentCreationCandidate,
  requireSameCleanAgentCreationCandidate,
  sha256Bytes,
  writeAgentCreationEvidence,
} from "./evidence.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

export async function runAgentCreationSupplyChainEvidence(options = {}) {
  const root = resolve(options.repositoryRoot ?? repositoryRoot);
  const candidate = await requireCleanAgentCreationCandidate(
    root,
    options.inspectCandidate,
  );
  const result = await (options.runSupplyChain ?? runReviewedSupplyChain)({
    mode: "check",
    repositoryRoot: root,
  });
  await requireSameCleanAgentCreationCandidate(
    root,
    candidate,
    options.inspectCandidate,
  );
  const record = Object.freeze({
    candidate_sha: candidate,
    component_count: result.components.length,
    local_status: "LOCAL_PASS",
    notices_sha256: sha256Bytes(result.notices_bytes),
    sbom_sha256: sha256Bytes(result.sbom_bytes),
    schema_version: 1,
  });
  await (options.writeEvidence ?? writeAgentCreationEvidence)(
    resolve(root, "test-results/supply-chain/report.json"),
    record,
    root,
  );
  return record;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  runAgentCreationSupplyChainEvidence().then((record) => {
    process.stdout.write(
      `AGENT_CREATION_SUPPLY_CHAIN_EVIDENCE_PASS components=${record.component_count}\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
