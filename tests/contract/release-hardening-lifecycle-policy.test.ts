import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertIsolatedLifecycleRoots,
  createLifecycleCommandPlan,
  evaluateBootstrapPolicy,
  lifecyclePhaseOrder,
  parseLifecycleReport,
  parseRetentionFixture,
} from "../../scripts/quality/release-hardening/lifecycle-policy.mjs";

const sessionRoot = process.platform === "win32"
  ? "C:\\onepix-release-hardening-lifecycle\\session"
  : "/tmp/onepix-release-hardening-lifecycle/session";
const installRoot = join(sessionRoot, "install");
const onePixRoot = join(sessionRoot, "home", ".onepix");

const phaseEvidence = lifecyclePhaseOrder.map((phase, index) => ({
  phase,
  protected_user_data: phase === "cleanup"
    ? "DESTROYED_TEST_FIXTURE"
    : index === 0
      ? "BASELINE"
      : "UNCHANGED",
  status: "PASS" as const,
}));

describe("ReleaseHardening lifecycle policy", () => {
  it("requires distinct install and .onepix roots contained by one isolated session", () => {
    expect(assertIsolatedLifecycleRoots({
      installRoot,
      onePixRoot,
      sessionRoot,
    })).toEqual({ installRoot, onePixRoot, sessionRoot });
    expect(() => assertIsolatedLifecycleRoots({
      installRoot: onePixRoot,
      onePixRoot,
      sessionRoot,
    })).toThrow("distinct");
    expect(() => assertIsolatedLifecycleRoots({
      installRoot: join(sessionRoot, "..", "outside"),
      onePixRoot,
      sessionRoot,
    })).toThrow("inside the session root");
    expect(() => assertIsolatedLifecycleRoots({
      installRoot: "relative/install",
      onePixRoot,
      sessionRoot,
    })).toThrow("absolute");
    expect(() => assertIsolatedLifecycleRoots({
      installRoot,
      onePixRoot: join(sessionRoot, "profile"),
      sessionRoot,
    })).toThrow(/\.onepix/iu);
  });

  it("builds shell-free macOS DMG and ZIP argv plans", () => {
    const dmg = createLifecycleCommandPlan({
      artifactKind: "dmg",
      artifactPath: join(sessionRoot, "onePix.dmg"),
      installRoot,
      mountRoot: join(sessionRoot, "mount"),
      platform: "darwin",
      onePixRoot,
      sessionRoot,
    });
    expect(dmg.install).toEqual([
      {
        args: [
          "attach",
          join(sessionRoot, "onePix.dmg"),
          "-mountpoint",
          join(sessionRoot, "mount"),
          "-nobrowse",
          "-readonly",
        ],
        executable: "/usr/bin/hdiutil",
      },
      {
        args: [
          join(sessionRoot, "mount", "onePix.app"),
          join(installRoot, "onePix.app"),
        ],
        executable: "/usr/bin/ditto",
      },
      {
        args: ["detach", join(sessionRoot, "mount")],
        executable: "/usr/bin/hdiutil",
      },
    ]);
    expect(dmg.uninstall).toEqual({
      appPath: join(installRoot, "onePix.app"),
      retainOnePixRoot: onePixRoot,
    });

    const zip = createLifecycleCommandPlan({
      artifactKind: "zip",
      artifactPath: join(sessionRoot, "onePix.zip"),
      installRoot,
      mountRoot: join(sessionRoot, "expanded"),
      platform: "darwin",
      onePixRoot,
      sessionRoot,
    });
    expect(zip.install).toEqual([
      {
        args: [
          "-x",
          "-k",
          join(sessionRoot, "onePix.zip"),
          join(sessionRoot, "expanded"),
        ],
        executable: "/usr/bin/ditto",
      },
      {
        args: [
          join(sessionRoot, "expanded", "onePix.app"),
          join(installRoot, "onePix.app"),
        ],
        executable: "/usr/bin/ditto",
      },
    ]);
  });

  it("builds silent per-user Windows NSIS install and uninstall argv", () => {
    const installerPath = join(sessionRoot, "onePix-Setup.exe");
    const plan = createLifecycleCommandPlan({
      artifactKind: "nsis",
      artifactPath: installerPath,
      installRoot,
      platform: "win32",
      onePixRoot,
      sessionRoot,
    });
    expect(plan.install).toEqual([{
      args: ["/S", `/D=${installRoot}`],
      executable: installerPath,
    }]);
    expect(plan.uninstall).toEqual({
      args: ["/S"],
      executable: join(installRoot, "Uninstall onePix.exe"),
      perUser: true,
      retainOnePixRoot: onePixRoot,
    });
    expect(JSON.stringify(plan)).not.toMatch(/cmd\.exe|powershell|deleteAppData/iu);
  });

  it("allows the non-distributable bootstrap only without a prior signed channel", () => {
    expect(evaluateBootstrapPolicy({
      channel: "stable",
      priorSameChannelSignedRelease: false,
      version: "0.0.0-release-hardening-bootstrap.1",
    })).toEqual({
      artifact_manifest: false,
      attestation: false,
      distributable: false,
      destroy_after_lifecycle: true,
      upload: false,
    });
    expect(() => evaluateBootstrapPolicy({
      channel: "stable",
      priorSameChannelSignedRelease: true,
      version: "0.0.0-release-hardening-bootstrap.1",
    })).toThrow("prior same-channel signed release");
    expect(() => evaluateBootstrapPolicy({
      channel: "stable",
      priorSameChannelSignedRelease: false,
      version: "0.0.1",
    })).toThrow("bootstrap version");
  });

  it("accepts only the reviewed retention fixture without credential bytes", async () => {
    const fixture = parseRetentionFixture(JSON.parse(await readFile(join(
      import.meta.dirname,
      "../fixtures/release-hardening/retention-v1.json",
    ), "utf8")));
    expect(fixture.schema_version).toBe(1);
    expect(fixture.settings.ui_language).toBe("zh-CN");
    expect(fixture.provider.profile_id).toContain("retention");
    expect(JSON.stringify(fixture)).not.toMatch(/secret|token|password|api[_-]?key/iu);
    expect(() => parseRetentionFixture({
      ...fixture,
      raw_secret: "forbidden",
    })).toThrow("Retention fixture");
  });

  it("requires every ordered lifecycle phase and deferred trusted state", () => {
    const report = parseLifecycleReport({
      candidate_sha: "a".repeat(40),
      channel: "stable",
      local_status: "PASS",
      mode: "current_unsigned_simulation",
      phases: phaseEvidence,
      retention: {
        credential_reference: true,
        history: true,
        imported_resource: true,
        provider_metadata: true,
        settings: true,
        task: true,
        template: true,
      },
      schema_version: 1,
      target: process.platform === "win32" ? "win32-x64" : "darwin-arm64",
      trusted_status: "TRUSTED_DEFERRED",
      version: "0.1.0",
    });
    expect(report.phases.map(({ phase }) => phase)).toEqual(lifecyclePhaseOrder);
    expect(() => parseLifecycleReport({
      ...report,
      phases: report.phases.slice(0, -1),
    })).toThrow("Lifecycle report");
    expect(() => parseLifecycleReport({
      ...report,
      trusted_status: "TRUSTED_PASS",
    })).toThrow("Lifecycle report");
  });

  it("distinguishes protected candidate lifecycle evidence without claiming trusted pass", () => {
    const report = parseLifecycleReport({
      candidate_sha: "a".repeat(40),
      channel: "rc",
      local_status: "PASS",
      mode: "protected_candidate_simulation",
      phases: phaseEvidence,
      retention: {
        credential_reference: true,
        history: true,
        imported_resource: true,
        provider_metadata: true,
        settings: true,
        task: true,
        template: true,
      },
      schema_version: 1,
      target: "darwin-x64",
      trusted_status: "TRUSTED_DEFERRED",
      version: "0.1.0-rc.1",
    });

    expect(report.mode).toBe("protected_candidate_simulation");
    expect(report.trusted_status).toBe("TRUSTED_DEFERRED");
  });
});
