import { fileURLToPath } from "node:url";

import { runProviderCoreToolchainPolicyCli } from "./candidate-toolchain.mjs";

export {
  readProviderCoreCandidatePolicySource,
  readProviderCoreCandidateToolchainPolicy,
  readProviderCoreToolchainPolicy,
} from "./candidate-toolchain.mjs";
export {
  deriveProviderCoreToolchainPolicy,
  deriveProviderCoreToolchainPolicy as deriveProviderCoreToolchainPolicyFromSource,
  POLICY_ROOTS,
} from "./toolchain-policy-runtime.mjs";
export { resolveInstalledToolingIdentity } from "./installed-tooling.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runProviderCoreToolchainPolicyCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
