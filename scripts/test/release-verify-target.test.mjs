import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, copyFile, link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import "../register-typescript-relative-loader.mjs";

const {
  validateReleaseTargetVerification,
  verifyReleaseTarget,
} = await import("../release/verify-target.mjs");
const { RELEASE_HARDENING_TRUSTED_TARGETS } = await import(
  "../quality/release-hardening/trusted-evidence.mjs"
);

const roots = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function linuxRecord(protocolVersion = "2.0") {
  const releaseRoot = await mkdtemp(join(tmpdir(), "onepix-linux-release-"));
  roots.push(releaseRoot);
  const artifactPath = "onePix-0.1.0-rc.1-linux-x64.AppImage";
  const artifactBytes = Buffer.from("linux desktop artifact");
  await writeFile(join(releaseRoot, artifactPath), artifactBytes);
  const helperPath = "linux-unpacked/resources/native/onepix-fs-guard/onepix-fs-guard";
  const manifestPath = "linux-unpacked/resources/native/onepix-fs-guard/manifest.json";
  const helperBytes = Buffer.from("native linux helper");
  const helperManifest = {
    schema_version: 1,
    targets: [{
      binary_version: "0.1.0",
      byte_size: helperBytes.byteLength,
      path: "native/onepix-fs-guard/onepix-fs-guard",
      protocol_version: protocolVersion,
      sha256: sha256(helperBytes),
      target: "linux-x64",
    }],
  };
  await mkdir(join(releaseRoot, "linux-unpacked/resources/native/onepix-fs-guard"), { recursive: true });
  await writeFile(join(releaseRoot, helperPath), helperBytes, { mode: 0o500 });
  await writeFile(join(releaseRoot, manifestPath), `${JSON.stringify(helperManifest)}\n`);
  const record = {
    artifact_sha256: { [artifactPath]: sha256(artifactBytes) },
    native_fs_guard: {
      byte_size: helperBytes.byteLength,
      helper_file: helperPath,
      manifest_file: manifestPath,
      manifest_sha256: sha256(`${JSON.stringify(helperManifest)}\n`),
      protocol_version: protocolVersion,
      sha256: sha256(helperBytes),
      state: "verified",
      target: "linux-x64",
    },
    native_observation: {
      architecture: "x64",
      artifact_sha256: sha256(artifactBytes),
      checked_at: "2026-08-14T00:00:00.000Z",
      schema_version: 1,
      target: "linux-x64",
    },
    notarization: { schema_version: 1, state: "not_applicable" },
    schema_version: 1,
    signatures: {
      [artifactPath]: {
        authority: "linux_package_digest",
        identity: "sha256",
        schema_version: 1,
        state: "verified",
      },
    },
    target: "linux-x64",
  };
  return { helperPath, manifestPath, record, releaseRoot };
}

test("trusted target allowlist includes protected Linux x64 exactly once", () => {
  assert.deepEqual(RELEASE_HARDENING_TRUSTED_TARGETS, [
    "darwin-x64",
    "darwin-arm64",
    "win32-x64",
    "linux-x64",
  ]);
});

test("Linux target verification binds package, helper, and helper manifest bytes", async () => {
  const fixture = await linuxRecord();
  await assert.doesNotReject(validateReleaseTargetVerification(fixture.record, {
    releaseRoot: fixture.releaseRoot,
  }));

  await chmod(join(fixture.releaseRoot, fixture.helperPath), 0o700);
  await writeFile(join(fixture.releaseRoot, fixture.helperPath), "tampered helper", { mode: 0o500 });
  await assert.rejects(
    validateReleaseTargetVerification(fixture.record, { releaseRoot: fixture.releaseRoot }),
    /native filesystem guard|digest|size/iu,
  );
});

test("rejects previous native protocol 1.1 in release target observation", async () => {
  const fixture = await linuxRecord();
  fixture.record.native_fs_guard.protocol_version = "1.1";
  await assert.rejects(
    validateReleaseTargetVerification(fixture.record, { releaseRoot: fixture.releaseRoot }),
    /native filesystem guard verification observation is invalid/iu,
  );
});

test("native release evidence rejects linked, duplicated, decoy, and oversized helpers", async (t) => {
  await t.test("hardlink", async () => {
    const fixture = await linuxRecord();
    await link(join(fixture.releaseRoot, fixture.helperPath), join(fixture.releaseRoot, "helper-link"));
    await assert.rejects(
      validateReleaseTargetVerification(fixture.record, { releaseRoot: fixture.releaseRoot }),
      /native filesystem guard|link/iu,
    );
  });

  await t.test("symlinked packaged ancestor", async () => {
    const fixture = await linuxRecord();
    const nativeRoot = join(fixture.releaseRoot, "linux-unpacked/resources/native");
    const relocated = join(fixture.releaseRoot, "linux-unpacked/resources/native-real");
    await rename(nativeRoot, relocated);
    await symlink(relocated, nativeRoot);
    await assert.rejects(
      validateReleaseTargetVerification(fixture.record, { releaseRoot: fixture.releaseRoot }),
      /native filesystem guard|link|path/iu,
    );
  });

  await t.test("unexpected sibling", async () => {
    const fixture = await linuxRecord();
    await writeFile(join(dirname(join(fixture.releaseRoot, fixture.helperPath)), "duplicate-helper"), "x");
    await assert.rejects(
      validateReleaseTargetVerification(fixture.record, { releaseRoot: fixture.releaseRoot }),
      /native filesystem guard|inventory|unexpected/iu,
    );
  });

  await t.test("decoy elsewhere under release root", async () => {
    const fixture = await linuxRecord();
    const decoyRoot = join(fixture.releaseRoot, "decoy");
    await mkdir(decoyRoot);
    await Promise.all([
      copyFile(join(fixture.releaseRoot, fixture.helperPath), join(decoyRoot, "onepix-fs-guard")),
      copyFile(join(fixture.releaseRoot, fixture.manifestPath), join(decoyRoot, "manifest.json")),
    ]);
    await chmod(join(decoyRoot, "onepix-fs-guard"), 0o500);
    const decoy = structuredClone(fixture.record);
    decoy.native_fs_guard.helper_file = "decoy/onepix-fs-guard";
    decoy.native_fs_guard.manifest_file = "decoy/manifest.json";
    await assert.rejects(
      validateReleaseTargetVerification(decoy, { releaseRoot: fixture.releaseRoot }),
      /native filesystem guard|location|path/iu,
    );
  });

  await t.test("separate helper budget", async () => {
    const fixture = await linuxRecord();
    const helperBytes = Buffer.alloc(16 * 1024 * 1024 + 1, 0x78);
    const manifest = {
      schema_version: 1,
      targets: [{
        binary_version: "0.1.0",
        byte_size: helperBytes.byteLength,
        path: "native/onepix-fs-guard/onepix-fs-guard",
        protocol_version: "2.0",
        sha256: sha256(helperBytes),
        target: "linux-x64",
      }],
    };
    const manifestSource = `${JSON.stringify(manifest)}\n`;
    await chmod(join(fixture.releaseRoot, fixture.helperPath), 0o700);
    await Promise.all([
      writeFile(join(fixture.releaseRoot, fixture.helperPath), helperBytes, { mode: 0o500 }),
      writeFile(join(fixture.releaseRoot, fixture.manifestPath), manifestSource),
    ]);
    await chmod(join(fixture.releaseRoot, fixture.helperPath), 0o500);
    fixture.record.native_fs_guard.byte_size = helperBytes.byteLength;
    fixture.record.native_fs_guard.sha256 = sha256(helperBytes);
    fixture.record.native_fs_guard.manifest_sha256 = sha256(manifestSource);
    await assert.rejects(
      validateReleaseTargetVerification(fixture.record, { releaseRoot: fixture.releaseRoot }),
      /native filesystem guard|budget|size/iu,
    );
  });
});

test("Linux native observation runs only on an exact Linux host", async () => {
  const input = {
    artifactSha256: "a".repeat(64),
    now: () => new Date("2026-08-14T00:00:00.000Z"),
    target: "linux-x64",
  };
  await assert.doesNotReject(async () => {
    const observed = await verifyReleaseTarget(input, { platform: "linux" });
    assert.deepEqual(observed, {
      architecture: "x64",
      artifact_sha256: "a".repeat(64),
      checked_at: "2026-08-14T00:00:00.000Z",
      schema_version: 1,
      target: "linux-x64",
    });
  });
  assert.deepEqual(await verifyReleaseTarget(input, { platform: "darwin" }), {
    schema_version: 1,
    state: "TRUSTED_DEFERRED",
    target: "linux-x64",
  });
});

test("Linux support does not relax macOS notarization or Windows Authenticode", async () => {
  const fixture = await linuxRecord();
  const mac = structuredClone(fixture.record);
  mac.target = "darwin-x64";
  mac.native_fs_guard.target = "darwin-x64";
  mac.native_fs_guard.helper_file = mac.native_fs_guard.helper_file.replace("linux-unpacked", "onePix.app");
  mac.native_fs_guard.manifest_file = mac.native_fs_guard.manifest_file.replace("linux-unpacked", "onePix.app");
  mac.native_observation.target = "darwin-x64";
  await assert.rejects(validateReleaseTargetVerification(mac, { releaseRoot: fixture.releaseRoot }), /notarization|macOS/iu);

  const windows = structuredClone(fixture.record);
  windows.target = "win32-x64";
  windows.native_fs_guard.target = "win32-x64";
  windows.native_observation.target = "win32-x64";
  await assert.rejects(validateReleaseTargetVerification(windows, { releaseRoot: fixture.releaseRoot }), /Windows|Authenticode|signature/iu);
});
