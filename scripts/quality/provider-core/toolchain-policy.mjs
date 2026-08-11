import { fileURLToPath } from "node:url";

import { runPROVIDER_COREToolchainPolicyCli } from "./candidate-toolchain.mjs";

export {
  readPROVIDER_CORECandidatePolicySource,
  readPROVIDER_CORECandidateToolchainPolicy,
  readPROVIDER_COREToolchainPolicy,
} from "./candidate-toolchain.mjs";
export {
  derivePROVIDER_COREToolchainPolicy,
  derivePROVIDER_COREToolchainPolicy as derivePROVIDER_COREToolchainPolicyFromSource,
  POLICY_ROOTS,
} from "./toolchain-policy-runtime.mjs";
export { resolveInstalledToolingIdentity } from "./installed-tooling.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runPROVIDER_COREToolchainPolicyCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
