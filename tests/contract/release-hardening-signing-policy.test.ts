import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  assertMacArchiveParity,
  runMacSignatureVerification,
} from "../../scripts/release/verify-macos-signature.mjs";
import {
  createReleaseTargetVerificationFromRequest,
  runReleaseTargetVerificationCli,
  runWindowsSignatureVerification,
  validateReleaseTargetVerification,
  verifyReleaseTarget,
} from "../../scripts/release/verify-target.mjs";

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const entitlements = "<plist><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>";

function macRunner(overrides: {
  architecture?: string;
  codesignDetails?: string;
  codesignDetailsByPath?: Readonly<Record<string, string>>;
  staplerExit?: number;
} = {}) {
  return async (command: string, args: readonly string[]) => {
    if (command === "lipo") {
      return { exitCode: 0, stderr: "", stdout: overrides.architecture ?? "x86_64\n" };
    }
    if (command === "codesign" && args.includes("--entitlements")) {
      return { exitCode: 0, stderr: entitlements, stdout: "" };
    }
    if (command === "codesign" && args.includes("-dv")) {
      const subject = args.at(-1);
      return {
        exitCode: 0,
        stderr: (subject === undefined
          ? undefined
          : overrides.codesignDetailsByPath?.[subject]) ?? overrides.codesignDetails ?? [
          "Authority=Developer ID Application: onePix (PUBLICTEAM)",
          "TeamIdentifier=PUBLICTEAM",
          "Runtime Version=15.0.0",
        ].join("\n"),
        stdout: "",
      };
    }
    if (command === "xcrun" && args.includes("stapler")) {
      return { exitCode: overrides.staplerExit ?? 0, stderr: "", stdout: "The validate action worked!" };
    }
    return { exitCode: 0, stderr: "", stdout: "accepted" };
  };
}

const macInput = {
  appPath: "/release/onePix.app",
  artifactSha256: "a".repeat(64),
  certificateIdentity: "Developer ID Application: onePix (PUBLICTEAM)",
  dmgPath: "/release/onePix.dmg",
  entitlementsSha256: createHash("sha256").update(entitlements).digest("hex"),
  executablePaths: [
    "/release/onePix.app/Contents/MacOS/onePix",
    "/release/onePix.app/Contents/Resources/ffmpeg/ffmpeg",
    "/release/onePix.app/Contents/Resources/ffmpeg/ffprobe",
  ],
  now: () => new Date("2026-08-04T08:00:00.000Z"),
  target: "darwin-x64" as const,
  teamId: "PUBLICTEAM",
};

describe("ReleaseHardening macOS signature verification", () => {
  it("executes strict bounded platform verification and returns public facts", async () => {
    const calls: string[][] = [];
    const observation = await runMacSignatureVerification(macInput, {
      run: async (command, args) => {
        calls.push([command, ...args]);
        return macRunner()(command, args);
      },
    });

    expect(calls).toContainEqual([
      "codesign",
      "--verify",
      "--deep",
      "--strict",
      "--verbose=4",
      macInput.appPath,
    ]);
    expect(calls).toContainEqual([
      "spctl",
      "--assess",
      "--type",
      "execute",
      "--verbose=4",
      macInput.appPath,
    ]);
    expect(calls).toContainEqual([
      "xcrun",
      "stapler",
      "validate",
      macInput.dmgPath,
    ]);
    expect(observation).toEqual({
      architecture: "x86_64",
      artifact_sha256: "a".repeat(64),
      certificate_identity: "Developer ID Application: onePix (PUBLICTEAM)",
      checked_at: "2026-08-04T08:00:00.000Z",
      entitlements_sha256: macInput.entitlementsSha256,
      hardened_runtime: true,
      notarized: true,
      schema_version: 1,
      stapled: true,
      target: "darwin-x64",
      team_id: "PUBLICTEAM",
    });
    expect(JSON.stringify(observation)).not.toContain("/release/");
  });

  it("rejects wrong architecture, identity, Team ID, entitlements, and staple", async () => {
    await expect(runMacSignatureVerification(macInput, {
      run: macRunner({ architecture: "arm64" }),
    })).rejects.toThrow("architecture");
    await expect(runMacSignatureVerification(macInput, {
      run: macRunner({
        codesignDetails: "Authority=Developer ID Application: Other (OTHERTEAM)\nTeamIdentifier=OTHERTEAM\nRuntime Version=15.0.0",
      }),
    })).rejects.toThrow("identity");
    await expect(runMacSignatureVerification({
      ...macInput,
      entitlementsSha256: "f".repeat(64),
    }, {
      run: macRunner(),
    })).rejects.toThrow("entitlements");
    await expect(runMacSignatureVerification(macInput, {
      run: macRunner({ staplerExit: 1 }),
    })).rejects.toThrow("stapler");
  });

  it("cross-checks every executable certificate identity", async () => {
    await expect(runMacSignatureVerification(macInput, {
      run: macRunner({
        codesignDetailsByPath: {
          [macInput.executablePaths[1]!]: [
            "Authority=Developer ID Application: Other (OTHERTEAM)",
            "TeamIdentifier=OTHERTEAM",
            "Runtime Version=15.0.0",
          ].join("\n"),
        },
      }),
    })).rejects.toThrow("identity");
  });

  it("does not expose native runner failures", async () => {
    const privateFailure = "/private/signing/developer-id.p12";
    const result = runMacSignatureVerification(macInput, {
      run: async () => {
        throw new Error(privateFailure);
      },
    });

    await expect(result).rejects.toThrow("macOS architecture verification failed");
    await expect(result).rejects.not.toThrow(privateFailure);
  });

  it("requires DMG and ZIP to contain the same app and asar identity", () => {
    expect(assertMacArchiveParity({
      dmg: { app_identity: "ai.onepix.desktop@0.1.0", app_asar_sha256: "a".repeat(64) },
      zip: { app_identity: "ai.onepix.desktop@0.1.0", app_asar_sha256: "a".repeat(64) },
    })).toBe("pass");
    expect(() => assertMacArchiveParity({
      dmg: { app_identity: "ai.onepix.desktop@0.1.0", app_asar_sha256: "a".repeat(64) },
      zip: { app_identity: "ai.onepix.desktop@0.1.0", app_asar_sha256: "b".repeat(64) },
    })).toThrow("DMG and ZIP");
  });
});

describe("ReleaseHardening Windows signature verification", () => {
  it("uses the reviewed PowerShell verifier and accepts only public JSON", async () => {
    const calls: string[][] = [];
    const observation = await runWindowsSignatureVerification({
      applicationPath: "C:\\release\\onePix.exe",
      artifactSha256: "c".repeat(64),
      certificateSubject: "CN=onePix",
      certificateThumbprint: "d".repeat(40),
      ffmpegPath: "C:\\release\\ffmpeg.exe",
      ffprobePath: "C:\\release\\ffprobe.exe",
      installerPath: "C:\\release\\onePix-Setup.exe",
      nativeFsGuardPath: "C:\\release\\native\\onepix-fs-guard.exe",
      now: () => new Date("2026-08-04T08:00:00.000Z"),
      verifierPath: "C:\\repo\\scripts\\release\\verify-windows-signature.ps1",
    }, {
      run: async (command, args) => {
        calls.push([command, ...args]);
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            architecture: "x64",
            certificate_subject: "CN=onePix",
            certificate_thumbprint: "d".repeat(40),
            files: ["installer", "application", "ffmpeg", "ffprobe", "native_fs_guard"],
            schema_version: 1,
          }),
        };
      },
    });

    expect(calls[0]?.slice(0, 6)).toEqual([
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
    ]);
    expect(observation).toMatchObject({
      architecture: "x64",
      artifact_sha256: "c".repeat(64),
      certificate_subject: "CN=onePix",
      certificate_thumbprint: "d".repeat(40),
      target: "win32-x64",
    });
    expect(JSON.stringify(observation)).not.toContain("C:\\release");

    const script = await readFile(
      join(repositoryRoot, "scripts", "release", "verify-windows-signature.ps1"),
      "utf8",
    );
    expect(script).toContain("Get-AuthenticodeSignature");
    expect(script).toContain("0x8664");
    expect(script).not.toContain("Write-Host");
  });

  it("rejects malformed or mismatched PowerShell observations", async () => {
    const input = {
      applicationPath: "C:\\release\\onePix.exe",
      artifactSha256: "c".repeat(64),
      certificateSubject: "CN=onePix",
      certificateThumbprint: "d".repeat(40),
      ffmpegPath: "C:\\release\\ffmpeg.exe",
      ffprobePath: "C:\\release\\ffprobe.exe",
      installerPath: "C:\\release\\onePix-Setup.exe",
      nativeFsGuardPath: "C:\\release\\native\\onepix-fs-guard.exe",
      verifierPath: "C:\\repo\\verify.ps1",
    };
    await expect(runWindowsSignatureVerification(input, {
      run: async () => ({ exitCode: 1, stderr: "private failure", stdout: "" }),
    })).rejects.toThrow("Windows signature verifier failed");
    await expect(runWindowsSignatureVerification(input, {
      run: async () => ({
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          architecture: "x86",
          certificate_subject: "CN=Other",
          certificate_thumbprint: "e".repeat(40),
          files: ["installer"],
          schema_version: 1,
        }),
      }),
    })).rejects.toThrow("Windows signature observation");
  });

  it("does not expose PowerShell runner failures", async () => {
    const privateFailure = "C:\\private\\signing-certificate.pfx";
    const result = runWindowsSignatureVerification({
      applicationPath: "C:\\release\\onePix.exe",
      artifactSha256: "c".repeat(64),
      certificateSubject: "CN=onePix",
      certificateThumbprint: "d".repeat(40),
      ffmpegPath: "C:\\release\\ffmpeg.exe",
      ffprobePath: "C:\\release\\ffprobe.exe",
      installerPath: "C:\\release\\onePix-Setup.exe",
      nativeFsGuardPath: "C:\\release\\native\\onepix-fs-guard.exe",
      verifierPath: "C:\\repo\\verify.ps1",
    }, {
      run: async () => {
        throw new Error(privateFailure);
      },
    });

    await expect(result).rejects.toThrow("Windows signature verifier failed");
    await expect(result).rejects.not.toThrow(privateFailure);
  });
});

describe("ReleaseHardening host verification dispatch", () => {
  it("defers an unsupported target without invoking platform tools", async () => {
    let invoked = false;

    await expect(verifyReleaseTarget({ target: "win32-x64" }, {
      platform: "darwin",
      run: async () => {
        invoked = true;
        throw new Error("must not run");
      },
    })).resolves.toEqual({
      schema_version: 1,
      state: "TRUSTED_DEFERRED",
      target: "win32-x64",
    });
    expect(invoked).toBe(false);
  });

  it("binds macOS verification to every immutable release artifact", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-target-verification-"));
    const releaseRoot = join(root, "release");
    const appPath = join(releaseRoot, "mac", "onePix.app");
    const executablePaths = [
      "mac/onePix.app/Contents/MacOS/onePix",
      "mac/onePix.app/Contents/Resources/ffmpeg/ffmpeg",
      "mac/onePix.app/Contents/Resources/ffmpeg/ffprobe",
    ];
    const outputPath = join(root, "target-verification.json");
    const entitlementsPath = join(root, "entitlements.plist");
    const nativeFsGuardPath = "mac/onePix.app/Contents/Resources/native/onepix-fs-guard/onepix-fs-guard";
    const nativeFsGuardManifestPath = "mac/onePix.app/Contents/Resources/native/onepix-fs-guard/manifest.json";
    const nativeFsGuardBytes = Buffer.from("native-helper");
    const nativeFsGuardManifest = {
      schema_version: 1,
      targets: [{
        binary_version: "0.1.0",
        byte_size: nativeFsGuardBytes.byteLength,
        path: "native/onepix-fs-guard/onepix-fs-guard",
        protocol_version: "2.0",
        sha256: createHash("sha256").update(nativeFsGuardBytes).digest("hex"),
        target: "darwin-x64",
      }],
    };
    await Promise.all([
      mkdir(appPath, { recursive: true }),
      ...executablePaths.map((path) =>
        mkdir(dirname(join(releaseRoot, path)), { recursive: true })
      ),
      mkdir(dirname(join(releaseRoot, nativeFsGuardPath)), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(releaseRoot, "onePix.dmg"), "dmg-bytes"),
      writeFile(join(releaseRoot, "onePix.zip"), "zip-bytes"),
      ...executablePaths.map((path) => writeFile(join(releaseRoot, path), "executable")),
      writeFile(join(releaseRoot, nativeFsGuardPath), nativeFsGuardBytes, { mode: 0o500 }),
      writeFile(
        join(releaseRoot, nativeFsGuardManifestPath),
        `${JSON.stringify(nativeFsGuardManifest)}\n`,
      ),
      writeFile(entitlementsPath, entitlements),
    ]);
    try {
      const request = {
        app_path: "mac/onePix.app",
        artifact_paths: ["onePix.dmg", "onePix.zip"],
        certificate_identity: macInput.certificateIdentity,
        dmg_path: "onePix.dmg",
        executable_paths: executablePaths,
        output_path: outputPath,
        release_root: releaseRoot,
        target: "darwin-x64",
        team_id: macInput.teamId,
      } as const;
      const dependencies = {
        entitlementsPath,
        now: () => new Date("2026-08-04T08:00:00.000Z"),
        platform: "darwin" as const,
        run: macRunner(),
      };
      const record = await createReleaseTargetVerificationFromRequest(
        request,
        dependencies,
      );

      expect(record).toMatchObject({
        artifact_sha256: {
          "onePix.dmg": createHash("sha256").update("dmg-bytes").digest("hex"),
          "onePix.zip": createHash("sha256").update("zip-bytes").digest("hex"),
        },
        notarization: {
          authority: "apple_notary",
          schema_version: 1,
          state: "verified",
        },
        schema_version: 1,
        target: "darwin-x64",
      });
      expect(record.signatures).toEqual({
        "onePix.dmg": {
          authority: "apple_developer_id",
          identity: macInput.certificateIdentity,
          schema_version: 1,
          state: "verified",
        },
        "onePix.zip": {
          authority: "apple_developer_id",
          identity: macInput.certificateIdentity,
          schema_version: 1,
          state: "verified",
        },
      });
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
      expect(await readFile(outputPath, "utf8")).toBe(
        `${JSON.stringify(record)}\n`,
      );

      const requestPath = join(root, "verification-request.json");
      const markers: string[] = [];
      await writeFile(requestPath, `${JSON.stringify(request)}\n`);
      await runReleaseTargetVerificationCli(["verify", requestPath], {
        ...dependencies,
        stdout: (value: string) => markers.push(value),
      });
      expect(markers).toEqual([
        "RELEASE_TARGET_VERIFICATION_PASS target=darwin-x64 artifacts=2\n",
      ]);

      await writeFile(join(releaseRoot, "onePix.zip"), "replacement");
      await expect(validateReleaseTargetVerification(record, {
        releaseRoot,
      })).rejects.toThrow(/artifact|digest|bytes/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("binds Windows verification to the NSIS artifact and signed runtime files", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-windows-verification-"));
    const releaseRoot = join(root, "release");
    const outputPath = join(root, "target-verification.json");
    const paths = {
      application_path: "win-unpacked/onePix.exe",
      ffmpeg_path: "win-unpacked/resources/ffmpeg/ffmpeg.exe",
      ffprobe_path: "win-unpacked/resources/ffmpeg/ffprobe.exe",
      installer_path: "onePix-Setup.exe",
      native_fs_guard_path: "win-unpacked/resources/native/onepix-fs-guard/onepix-fs-guard.exe",
    };
    const nativeFsGuardManifestPath =
      "win-unpacked/resources/native/onepix-fs-guard/manifest.json";
    const nativeFsGuardBytes = Buffer.from("signed-native-runtime");
    const nativeFsGuardManifest = {
      schema_version: 1,
      targets: [{
        binary_version: "0.1.0",
        byte_size: nativeFsGuardBytes.byteLength,
        path: "native/onepix-fs-guard/onepix-fs-guard.exe",
        protocol_version: "2.0",
        sha256: createHash("sha256").update(nativeFsGuardBytes).digest("hex"),
        target: "win32-x64",
      }],
    };
    await Promise.all(Object.values(paths).map((path) =>
      mkdir(dirname(join(releaseRoot, path)), { recursive: true })
    ));
    await Promise.all(Object.values(paths).map((path) =>
      writeFile(join(releaseRoot, path), path === paths.installer_path
        ? "installer-bytes"
        : path === paths.native_fs_guard_path ? nativeFsGuardBytes : "signed-runtime")
    ));
    await writeFile(
      join(releaseRoot, nativeFsGuardManifestPath),
      `${JSON.stringify(nativeFsGuardManifest)}\n`,
    );
    try {
      const record = await createReleaseTargetVerificationFromRequest({
        application_path: paths.application_path,
        artifact_paths: [paths.installer_path],
        certificate_subject: "CN=onePix",
        certificate_thumbprint: "d".repeat(40),
        ffmpeg_path: paths.ffmpeg_path,
        ffprobe_path: paths.ffprobe_path,
        installer_path: paths.installer_path,
        output_path: outputPath,
        release_root: releaseRoot,
        target: "win32-x64",
      }, {
        now: () => new Date("2026-08-04T08:00:00.000Z"),
        platform: "win32",
        run: async () => ({
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            architecture: "x64",
            certificate_subject: "CN=onePix",
            certificate_thumbprint: "d".repeat(40),
            files: ["installer", "application", "ffmpeg", "ffprobe", "native_fs_guard"],
            schema_version: 1,
          }),
        }),
        verifierPath: join(repositoryRoot, "scripts/release/verify-windows-signature.ps1"),
      });

      expect(record).toMatchObject({
        artifact_sha256: {
          "onePix-Setup.exe": createHash("sha256")
            .update("installer-bytes")
            .digest("hex"),
        },
        notarization: { schema_version: 1, state: "not_applicable" },
        signatures: {
          "onePix-Setup.exe": {
            authority: "windows_authenticode",
            identity: "CN=onePix",
            schema_version: 1,
            state: "verified",
          },
        },
        target: "win32-x64",
      });
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);

      await writeFile(join(releaseRoot, paths.installer_path), "replacement");
      await expect(validateReleaseTargetVerification(record, {
        releaseRoot,
      })).rejects.toThrow(/artifact|digest|bytes/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
