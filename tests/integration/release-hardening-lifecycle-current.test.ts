import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRetentionPublicApiSimulator,
  resolveLifecycleEvidenceMode,
  resolveLifecyclePackageRoot,
  runCurrentLifecycle,
} from "../../scripts/quality/release-hardening/lifecycle.mjs";

const fixturePath = join(
  import.meta.dirname,
  "../fixtures/release-hardening/retention-v1.json",
);
const lifecyclePlatform = process.platform === "win32" ? "win32" : "darwin";

describe("ReleaseHardening current-host lifecycle", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true })
    ));
  });

  it("confines an injected protected package root to the repository release tree", () => {
    expect(resolveLifecyclePackageRoot({
      ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT: "release/protected",
    })).toMatch(/\/release\/protected$/u);
    expect(() => resolveLifecyclePackageRoot({
      ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT: "../outside",
    })).toThrow(/package root/iu);
  });

  it("marks lifecycle evidence protected only for an explicit protected package run", () => {
    expect(resolveLifecycleEvidenceMode({})).toBe("current_unsigned_simulation");
    expect(resolveLifecycleEvidenceMode({
      ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT: "release/protected",
      RELEASE_PROTECTED: "1",
    })).toBe("protected_candidate_simulation");
    expect(() => resolveLifecycleEvidenceMode({
      ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT: "release/protected",
    })).toThrow(/protected|mode/iu);
    expect(() => resolveLifecycleEvidenceMode({
      RELEASE_PROTECTED: "1",
    })).toThrow(/protected|mode/iu);
  });

  async function harness(options: {
    readonly failSmoke?: boolean;
    readonly mode?: "current_unsigned_simulation" | "protected_candidate_simulation";
    readonly mutateOnUninstall?: boolean;
  } = {}) {
    const owner = await mkdtemp(join(tmpdir(), "onepix-release-hardening-lifecycle-test-"));
    roots.push(owner);
    const packageRoot = join(owner, "package");
    const applicationRoot = lifecyclePlatform === "win32"
      ? join(packageRoot, "win-unpacked")
      : join(packageRoot, "mac-arm64", "onePix.app");
    await mkdir(applicationRoot, { recursive: true });
    await writeFile(
      join(applicationRoot, lifecyclePlatform === "win32" ? "onePix.exe" : "marker"),
      "candidate application",
    );
    if (lifecyclePlatform === "darwin") {
      await mkdir(join(applicationRoot, "Framework.framework", "Versions", "A"), {
        recursive: true,
      });
      await writeFile(
        join(applicationRoot, "Framework.framework", "Versions", "A", "Framework"),
        "framework",
      );
      await symlink("A", join(
        applicationRoot,
        "Framework.framework",
        "Versions",
        "Current",
      ));
      await symlink("Versions/Current/Framework", join(
        applicationRoot,
        "Framework.framework",
        "Framework",
      ));
    }
    const sessionRoot = join(owner, "session");
    const canonicalOwner = await realpath(owner);
    const smokeInstalled = vi.fn(async (
      installedRoot: string,
      _platform: string,
      onePixRoot: string,
    ) => {
      if (options.failSmoke) throw new Error("fixture launch interrupted");
      expect(installedRoot.startsWith(canonicalOwner)).toBe(true);
      expect(onePixRoot).toBe(join(canonicalOwner, "session", "home", ".onepix"));
      if (lifecyclePlatform === "darwin") {
        expect(await readlink(join(
          installedRoot,
          "onePix.app",
          "Framework.framework",
          "Framework",
        ))).toBe("Versions/Current/Framework");
      }
    });
    return {
      owner,
      packageRoot,
      sessionRoot,
      smokeInstalled,
      result: () => runCurrentLifecycle({
        candidateSha: "b".repeat(40),
        channel: "stable",
        copyApplication: async (source, target) => cp(source, target, {
          recursive: true,
          verbatimSymlinks: true,
        }),
        createSessionRoot: async () => {
          await mkdir(sessionRoot, { recursive: true });
          return sessionRoot;
        },
        fixturePath,
        ...(options.mode === undefined ? {} : { mode: options.mode }),
        packageRoot,
        platform: lifecyclePlatform,
        ...(options.mutateOnUninstall === true
          ? {
              removeInstallation: async (installRoot: string) => {
                await rm(installRoot, { force: true, recursive: true });
                await writeFile(join(
                  canonicalOwner,
                  "session",
                  "home",
                  ".onepix",
                  "data",
                  "retention-state.json",
                ), "{}\n");
              },
            }
          : {}),
        smokeInstalled,
        version: "0.1.0",
      }),
    };
  }

  it("simulates bootstrap, upgrade, rollback, retention, uninstall, and cleanup", async () => {
    const fixture = await harness();
    const report = await fixture.result();

    expect(fixture.smokeInstalled).toHaveBeenCalledTimes(1);
    expect(report).toMatchObject({
      candidate_sha: "b".repeat(40),
      local_status: "PASS",
      mode: "current_unsigned_simulation",
      retention: {
        credential_reference: true,
        history: true,
        imported_resource: true,
        provider_metadata: true,
        settings: true,
        task: true,
        template: true,
      },
      trusted_status: "TRUSTED_DEFERRED",
      version: "0.1.0",
    });
    expect(report.phases.map(({ phase }) => phase)).toEqual([
      "isolated-roots",
      "bootstrap",
      "retention",
      "install",
      "launch",
      "upgrade",
      "rollback",
      "reinstall",
      "uninstall-retains-data",
      "cleanup",
    ]);
    expect(report.phases.map(({ protected_user_data }) =>
      protected_user_data
    )).toEqual([
      "BASELINE",
      "UNCHANGED",
      "UNCHANGED",
      "UNCHANGED",
      "UNCHANGED",
      "UNCHANGED",
      "UNCHANGED",
      "UNCHANGED",
      "UNCHANGED",
      "DESTROYED_TEST_FIXTURE",
    ]);
    await expect(stat(fixture.sessionRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("records protected package lifecycle mode without elevating trusted status", async () => {
    const fixture = await harness({ mode: "protected_candidate_simulation" });
    const report = await fixture.result();

    expect(report.mode).toBe("protected_candidate_simulation");
    expect(report.trusted_status).toBe("TRUSTED_DEFERRED");
  });

  it("cleans the whole isolated session after an interrupted launch", async () => {
    const fixture = await harness({ failSmoke: true });

    await expect(fixture.result()).rejects.toThrow("fixture launch interrupted");
    await expect(stat(fixture.sessionRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("detects uninstall mutation before any simulator write can repair it", async () => {
    const fixture = await harness({ mutateOnUninstall: true });

    await expect(fixture.result()).rejects.toThrow(/protected user data changed/iu);
    await expect(stat(fixture.sessionRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("persists only public retention observations and never credential bytes", async () => {
    const owner = await mkdtemp(join(tmpdir(), "onepix-release-hardening-retention-api-"));
    roots.push(owner);
    const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
    const onePixRoot = join(owner, ".onepix");
    const api = await createRetentionPublicApiSimulator({
      onePixRoot,
      retentionFixture: fixture,
    });
    const credential = "synthetic-lifecycle-credential";

    await api.providers.upsert(fixture.provider);
    await api.providers.setCredential(fixture.provider.profile_id, credential);
    expect(await api.providers.list()).toEqual([
      expect.objectContaining({
        credential_configured: true,
        profile_id: fixture.provider.profile_id,
      }),
    ]);
    const serialized = await readFile(join(
      onePixRoot,
      "data",
      "retention-state.json",
    ), "utf8");
    expect(serialized).not.toContain(credential);
    expect(serialized).toContain(fixture.credential_reference_id);
  });
});
