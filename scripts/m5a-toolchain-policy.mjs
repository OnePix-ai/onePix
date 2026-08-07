import { fileURLToPath } from "node:url";

import { runM5AToolchainPolicyCli } from "./m5a/candidate-toolchain.mjs";

export {
  readM5ACandidatePolicySource,
  readM5ACandidateToolchainPolicy,
  readM5AToolchainPolicy,
} from "./m5a/candidate-toolchain.mjs";
export {
  deriveM5AToolchainPolicy,
  deriveM5AToolchainPolicy as deriveM5AToolchainPolicyFromSource,
  POLICY_ROOTS,
} from "./m5a/toolchain-policy.mjs";
export { resolveInstalledToolingIdentity } from "./m5a/installed-tooling.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5AToolchainPolicyCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
