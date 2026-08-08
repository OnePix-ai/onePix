import { describe, expect, it } from "vitest";

// @ts-expect-error Added by this task.
import { scanTrackedFiles } from "../../scripts/migration/self-contained-policy.mjs";

const sourceName = ["Pixelle", "Video"].join("-");
const referenceVariable = ["PIXELLE", "REFERENCE", "ROOT"].join("_");

describe("migration self-contained policy", () => {
  it("allows one README history statement and rejects operational references", () => {
    const violations = scanTrackedFiles([
      { path: "README.md", bytes: Buffer.from(`Migrated from ${sourceName}.\n`) },
      { path: "scripts/gate.mjs", bytes: Buffer.from(`const root = \"../${sourceName}\";`) },
      { path: ".github/workflows/build.yml", bytes: Buffer.from(`${referenceVariable}: legacy`) },
    ]);
    expect(violations.map(({ code, path }: { code: string; path: string }) => [code, path]))
      .toEqual([
        ["legacy-name", "scripts/gate.mjs"],
        ["sibling-path", "scripts/gate.mjs"],
        ["legacy-environment", ".github/workflows/build.yml"],
      ]);
  });

  it("rejects executable Python and committed process artifacts", () => {
    expect(scanTrackedFiles([
      { path: "scripts/check.py", bytes: Buffer.from("print('x')\n") },
      { path: ".superpowers/sdd/report.md", bytes: Buffer.from("report\n") },
      { path: "scripts/check.mjs", bytes: Buffer.from("spawn('python', [])\n") },
    ]).map(({ code }: { code: string }) => code)).toEqual([
      "python-source",
      "process-artifact",
      "python-execution",
    ]);
  });
});
