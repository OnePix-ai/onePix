import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { runM9PackageEvidence } from "../../scripts/m9/package-evidence.mjs";
import { runM9SupplyChainEvidence } from "../../scripts/m9/supply-chain-evidence.mjs";

const candidate = "a".repeat(40);

describe("M9 command evidence wrappers", () => {
  it("rechecks the package candidate after verification", async () => {
    let inspections = 0;
    let verifierCandidate = "";
    const stdout = await runM9PackageEvidence({
      inspectCandidate: async () => {
        inspections += 1;
        return { candidate, clean: true };
      },
      repositoryRoot: "/tmp/onepix-m9-package-wrapper",
      runVerifier: async (value) => {
        verifierCandidate = value;
        return "Verified 1 app.asar\n";
      },
    });
    expect(stdout).toBe("Verified 1 app.asar\n");
    expect(verifierCandidate).toBe(candidate);
    expect(inspections).toBe(2);

    inspections = 0;
    await expect(runM9PackageEvidence({
      inspectCandidate: async () => ({
        candidate,
        clean: inspections++ === 0,
      }),
      repositoryRoot: "/tmp/onepix-m9-package-wrapper",
      runVerifier: async () => "Verified 1 app.asar\n",
    })).rejects.toThrow(/candidate|clean/iu);
    expect(inspections).toBe(2);
  });

  it("rechecks supply-chain generation before writing evidence", async () => {
    let inspections = 0;
    let written: unknown;
    const result = await runM9SupplyChainEvidence({
      inspectCandidate: async () => {
        inspections += 1;
        return { candidate, clean: true };
      },
      repositoryRoot: "/tmp/onepix-m9-supply-wrapper",
      runSupplyChain: async () => ({
        components: [{ name: "onepix" }],
        notices_bytes: "notices\n",
        sbom_bytes: "sbom\n",
      }),
      writeEvidence: async (_path, value) => {
        written = value;
      },
    });
    expect(result).toEqual({
      candidate_sha: candidate,
      component_count: 1,
      local_status: "LOCAL_PASS",
      notices_sha256: createHash("sha256").update("notices\n").digest("hex"),
      sbom_sha256: createHash("sha256").update("sbom\n").digest("hex"),
      schema_version: 1,
    });
    expect(written).toEqual(result);
    expect(inspections).toBe(2);

    inspections = 0;
    let writes = 0;
    await expect(runM9SupplyChainEvidence({
      inspectCandidate: async () => ({
        candidate,
        clean: inspections++ === 0,
      }),
      repositoryRoot: "/tmp/onepix-m9-supply-wrapper",
      runSupplyChain: async () => ({
        components: [{ name: "onepix" }],
        notices_bytes: "notices\n",
        sbom_bytes: "sbom\n",
      }),
      writeEvidence: async () => {
        writes += 1;
      },
    })).rejects.toThrow(/candidate|clean/iu);
    expect(inspections).toBe(2);
    expect(writes).toBe(0);
  });
});
