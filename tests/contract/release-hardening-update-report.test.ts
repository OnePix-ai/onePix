import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createUpdateFixtureReport,
  RELEASE_HARDENING_UPDATE_FIXTURE_PHASES,
  writeUpdateFixtureReport,
} from "../../scripts/quality/release-hardening/update-report.mjs";

const candidate = "a".repeat(40);

function validInput() {
  return {
    candidate_sha: candidate,
    external_request_count: 0,
    fixture_transport: "loopback_https",
    paid_operation_count: 0,
    phases: RELEASE_HARDENING_UPDATE_FIXTURE_PHASES.map((phase) => ({ phase, status: "PASS" })),
    runtime_target: "darwin-arm64",
  };
}

describe("ReleaseHardening update fixture report", () => {
  it("accepts only a candidate-bound two-phase isolated update pass", () => {
    const report = createUpdateFixtureReport(validInput());

    expect(report).toEqual({
      ...validInput(),
      schema_version: 1,
      status: "PASS",
    });
    expect(Object.isFrozen(report)).toBe(true);

    for (const invalid of [
      { ...validInput(), candidate_sha: "not-a-commit" },
      { ...validInput(), external_request_count: 1 },
      { ...validInput(), paid_operation_count: 1 },
      { ...validInput(), fixture_transport: "public_https" },
      { ...validInput(), runtime_target: "linux-x64" },
      { ...validInput(), phases: validInput().phases.slice(1) },
      {
        ...validInput(),
        phases: validInput().phases.map((phase, index) =>
          index === 0 ? { ...phase, status: "FAIL" } : phase
        ),
      },
    ]) {
      expect(() => createUpdateFixtureReport(invalid)).toThrow();
    }
  });

  it("writes canonical private evidence atomically", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-update-report-"));
    const output = join(root, "local", "update-fixture.json");
    try {
      const report = createUpdateFixtureReport(validInput());
      await writeUpdateFixtureReport(output, report);
      const first = await readFile(output, "utf8");
      await writeUpdateFixtureReport(output, structuredClone(report));

      expect(await readFile(output, "utf8")).toBe(first);
      expect(first).toBe(`${JSON.stringify(report)}\n`);
      expect((await stat(output)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
