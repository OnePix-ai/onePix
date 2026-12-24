import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  assertPackageEnvironment,
  readExpectedDesktopPackageMetadata,
} from "../../scripts/release/package-policy.mjs";
import { reviewedBuildScripts } from "../support/workspace-builds.js";

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const protectedEnvironment = {
  APPLE_API_ISSUER: "public-issuer-id",
  APPLE_API_KEY: "/protected/AuthKey.p8",
  APPLE_API_KEY_ID: "PUBLICKEYID",
  APPLE_TEAM_ID: "PUBLICTEAM",
  CSC_KEY_PASSWORD: "synthetic-password",
  CSC_LINK: "/protected/developer-id.p12",
  MAC_CODE_SIGN_IDENTITY: "Developer ID Application: onePix Test (PUBLICTEAM)",
  RELEASE_CANDIDATE_MANIFEST: "test-results/release-hardening/candidate.json",
  RELEASE_PROTECTED: "1",
  WINDOWS_CERTIFICATE_SHA1: "a".repeat(40),
  WINDOWS_CERTIFICATE_SUBJECT: "CN=onePix Test",
};

describe("ReleaseHardening package configuration split", () => {
  it("keeps local packaging unsigned and release concerns out of local config", async () => {
    const local = parseYaml(await readFile(
      join(repositoryRoot, "electron-builder.yml"),
      "utf8",
    ));

    expect(local.mac.identity).toBeNull();
    expect(local.mac.hardenedRuntime).toBeUndefined();
    expect(local.publish).toBeUndefined();
    expect(JSON.stringify(local)).not.toContain("OnePix-ai");
  });

  it("extends local config with exactly three protected release targets", async () => {
    const local = parseYaml(await readFile(
      join(repositoryRoot, "electron-builder.yml"),
      "utf8",
    ));
    const release = parseYaml(await readFile(
      join(repositoryRoot, "electron-builder.release.yml"),
      "utf8",
    ));

    expect(release.extends).toBe("../../electron-builder.yml");
    expect(release.publish).toEqual({
      owner: "OnePix-ai",
      provider: "github",
      repo: "onePix",
    });
    expect(release.mac.target).toEqual([
      { target: "dmg" },
      { target: "zip" },
    ]);
    expect(release.win.target).toEqual([{ target: "nsis" }]);
    expect(local.nsis).toEqual({
      allowToChangeInstallationDirectory: false,
      deleteAppDataOnUninstall: false,
      oneClick: false,
      perMachine: false,
    });
    expect(release.nsis).toBeUndefined();
    expect(release.win.signExts).toEqual([".exe"]);
    expect(release.mac).toMatchObject({
      entitlements: "../../build/entitlements.mac.plist",
      entitlementsInherit: "../../build/entitlements.mac.plist",
      hardenedRuntime: true,
      notarize: true,
    });
  });

  it("uses minimal reviewed macOS entitlements", async () => {
    const entitlements = await readFile(
      join(repositoryRoot, "build", "entitlements.mac.plist"),
      "utf8",
    );
    expect(entitlements).toContain("com.apple.security.cs.allow-jit");
    expect(entitlements).toContain("com.apple.security.cs.allow-unsigned-executable-memory");
    expect(entitlements).toContain("com.apple.security.network.client");
    expect(entitlements).not.toContain("get-task-allow");
    expect(entitlements).not.toContain("disable-library-validation");
  });

  it("rejects release credentials in local mode without exposing values", () => {
    expect(() => assertPackageEnvironment({
      env: { APPLE_API_KEY: "/private/sensitive-key.p8" },
      mode: "local",
    })).toThrow("release credentials");
    try {
      assertPackageEnvironment({
        env: { APPLE_API_KEY: "/private/sensitive-key.p8" },
        mode: "local",
      });
    } catch (error) {
      expect(String(error)).not.toContain("sensitive-key.p8");
    }
  });

  it.each(["darwin-x64", "darwin-arm64", "win32-x64"] as const)(
    "requires protected credentials before packaging %s",
    (target) => {
      expect(() => assertPackageEnvironment({
        env: {},
        mode: "release",
        target,
      })).toThrow("protected release environment");
      expect(assertPackageEnvironment({
        env: protectedEnvironment,
        mode: "release",
        target,
      })).toEqual({ mode: "release", target });
    },
  );

  it("binds package scripts to policy preflight and preserves the build allowlist", async () => {
    const rootPackage = JSON.parse(await readFile(
      join(repositoryRoot, "package.json"),
      "utf8",
    ));
    const desktopPackage = JSON.parse(await readFile(
      join(repositoryRoot, "apps", "desktop", "package.json"),
      "utf8",
    ));
    const workspace = parseYaml(await readFile(
      join(repositoryRoot, "pnpm-workspace.yaml"),
      "utf8",
    ));

    expect(desktopPackage.scripts.prepackage).toBe(
      "node ../../scripts/release/package-policy.mjs --mode local",
    );
    expect(rootPackage.scripts).toMatchObject({
      "package:release:mac:arm64": "pnpm --filter @onepix/desktop package:release:mac:arm64",
      "package:release:mac:x64": "pnpm --filter @onepix/desktop package:release:mac:x64",
      "package:release:win:x64": "pnpm --filter @onepix/desktop package:release:win:x64",
      "release:environment": "node scripts/release/release-environment.mjs",
    });
    expect(workspace.allowBuilds).toEqual(reviewedBuildScripts);
  });

  it("reads the expected package identity from the sealed desktop manifest", async () => {
    const rootPackage = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
    await expect(readExpectedDesktopPackageMetadata(repositoryRoot)).resolves.toEqual({
      main: "out/main/index.js",
      name: "@onepix/desktop",
      version: rootPackage.version,
    });
    const verifier = await readFile(
      join(repositoryRoot, "scripts", "verify-package.runtime.mjs"),
      "utf8",
    );
    expect(verifier).not.toMatch(/version:\s*"0\.1\.0"/u);
    expect(verifier).toContain("readExpectedDesktopPackageMetadata");
    expect(verifier).toMatch(
      /!isReleaseInventoryDocument\(label\)[\s\S]*assertNoProviderTestMaterial\(label, bytes\)/u,
    );
  });
});
