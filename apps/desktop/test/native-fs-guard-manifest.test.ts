import { createHash } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH,
  parseNativeFsGuardManifest,
  type NativeFsGuardRuntimeTarget,
} from "../src/native-fs-guard/manifest.js";
import {
  NativeFsGuardResolver,
  runWindowsNativeFsGuardSelfVerification,
  type WindowsNativeFsGuardFileInspection,
} from "../src/native-fs-guard/resolver.js";
import { NativeFsGuardClient } from "../src/native-fs-guard/client.js";

const target = "darwin-x64" as const;
const helperBytes = Buffer.from("native-helper-fixture");
const helperSha256 = createHash("sha256").update(helperBytes).digest("hex");
const roots: string[] = [];

function entry(runtimeTarget: NativeFsGuardRuntimeTarget = target) {
  return {
    binary_version: "0.1.0",
    byte_size: helperBytes.byteLength,
    path: "native/onepix-fs-guard/onepix-fs-guard",
    protocol_version: "2.0",
    sha256: helperSha256,
    target: runtimeTarget,
  };
}

function manifest(entries: readonly unknown[] = [entry()]) {
  return { schema_version: 1, targets: entries };
}

async function resourceHarness(options: {
  readonly helperMode?: number;
  readonly manifestValue?: unknown;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "onepix-native-resolver-"));
  roots.push(root);
  const manifestPath = join(root, NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH);
  const helperPath = join(root, entry().path);
  await mkdir(join(manifestPath, ".."), { recursive: true });
  await mkdir(join(helperPath, ".."), { recursive: true });
  await writeFile(manifestPath, JSON.stringify(options.manifestValue ?? manifest()));
  await writeFile(helperPath, helperBytes, { mode: options.helperMode ?? 0o500 });
  const canonicalRoot = await realpath(root);
  return {
    helperPath: join(canonicalRoot, entry().path),
    manifestPath: join(canonicalRoot, NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH),
    root: canonicalRoot,
  };
}

async function developmentResourceHarness() {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-native-development-"));
  roots.push(repositoryRoot);
  const resourcesRoot = join(repositoryRoot, "resources");
  const runtimeRoot = join(
    repositoryRoot,
    ".cache",
    "native-fs-guard",
    target,
  );
  const helperPath = join(runtimeRoot, "onepix-fs-guard");
  const manifestPath = join(runtimeRoot, "manifest.json");
  await Promise.all([
    mkdir(resourcesRoot, { recursive: true }),
    mkdir(runtimeRoot, { recursive: true }),
  ]);
  await writeFile(manifestPath, JSON.stringify(manifest()));
  await writeFile(helperPath, helperBytes, { mode: 0o500 });
  return {
    helperPath: await realpath(helperPath),
    resourcesRoot: await realpath(resourcesRoot),
    runtimeRoot: await realpath(runtimeRoot),
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { force: true, recursive: true })));
});

describe("native filesystem guard manifest", () => {
  it("accepts the exact versioned target manifest and deeply freezes it", () => {
    const parsed = parseNativeFsGuardManifest(manifest());

    expect(parsed).toEqual(manifest());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.targets)).toBe(true);
    expect(Object.isFrozen(parsed.targets[0])).toBe(true);
  });

  it.each([
    ["unknown top-level member", { ...manifest(), unexpected: true }],
    ["wrong schema", { ...manifest(), schema_version: 2 }],
    ["wrong protocol", manifest([{ ...entry(), protocol_version: "1.1" }])],
    ["unknown target", manifest([{ ...entry(), target: "freebsd-x64" }])],
    ["uppercase digest", manifest([{ ...entry(), sha256: "A".repeat(64) }])],
    ["zero byte size", manifest([{ ...entry(), byte_size: 0 }])],
    ["absolute path", manifest([{ ...entry(), path: "/tmp/helper" }])],
    ["parent path", manifest([{ ...entry(), path: "native/../helper" }])],
    ["backslash path", manifest([{ ...entry(), path: "native\\helper" }])],
    ["unexpected entry member", manifest([{ ...entry(), extra: true }])],
    ["duplicate target", manifest([entry(), { ...entry(), path: "other/helper" }])],
  ])("rejects %s", (_case, value) => {
    expect(() => parseNativeFsGuardManifest(value)).toThrowError("Native filesystem guard unavailable");
  });
});

describe("native filesystem guard resolver", () => {
  it("verifies the exact target, size, digest, type, containment, and POSIX mode", async () => {
    const harness = await resourceHarness();
    const resolver = new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    });

    const authority = await resolver.resolveForClient({});

    expect(Object.keys(authority)).toEqual([]);
    expect(JSON.stringify(authority)).toBe("{}");
    expect(Object.isFrozen(authority)).toBe(true);
  });

  it("resolves the reviewed host helper from the repository development cache", async () => {
    const harness = await developmentResourceHarness();
    const resolver = new NativeFsGuardResolver({
      executionMode: "development",
      platform: "darwin",
      resourcesRoot: harness.runtimeRoot,
      target,
    });

    const authority = await resolver.resolveForClient({});

    expect(Object.keys(authority)).toEqual([]);
    expect(JSON.stringify(authority)).not.toContain(harness.helperPath);
  });

  it.each([
    ["wrong target", "darwin-arm64"],
    ["unexpected target", "linux-x64"],
  ] as const)("rejects a %s manifest", async (_case, requestedTarget) => {
    const harness = await resourceHarness();
    const resolver = new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target: requestedTarget,
    });

    await expect(resolver.resolveForClient({})).rejects.toThrowError(
      "Native filesystem guard unavailable",
    );
  });

  it("binds the exact architecture, not only the platform family", async () => {
    const harness = await resourceHarness({
      manifestValue: manifest([entry("darwin-arm64")]),
    });

    await expect(new NativeFsGuardResolver({
      arch: "x64",
      platform: "darwin",
      resourcesRoot: harness.root,
      target: "darwin-arm64",
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("does not expose an absolute executable path through the authority API", async () => {
    const harness = await resourceHarness();
    const resolver = new NativeFsGuardResolver({
      arch: "x64",
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    });
    const clientIdentity = {};
    const authority = await resolver.resolveForClient(clientIdentity);

    expect(Object.keys(authority)).toEqual([]);
    expect(JSON.stringify(authority)).not.toContain(harness.helperPath);
    expect("executablePath" in authority).toBe(false);
  });

  it("revalidates the executable immediately before launch and rejects replacement", async () => {
    const harness = await resourceHarness();
    const resolver = new NativeFsGuardResolver({
      arch: "x64",
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    });
    const clientIdentity = {};
    const authority = await resolver.resolveForClient(clientIdentity);
    await chmod(harness.helperPath, 0o700);
    await writeFile(harness.helperPath, Buffer.alloc(helperBytes.byteLength, 0x78), { mode: 0o500 });
    await chmod(harness.helperPath, 0o500);

    await expect(resolver.launchForClient(authority, clientIdentity, {
      argv: ["lease", "--lease-root", "/trusted/leases"],
      options: {
        detached: false,
        env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    })).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("binds opaque launch authority to the resolving client identity", async () => {
    const harness = await resourceHarness();
    const resolver = new NativeFsGuardResolver({
      arch: "x64",
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    });
    const authority = await resolver.resolveForClient({});

    await expect(resolver.launchForClient(authority, {}, {
      argv: ["lease", "--lease-root", "/trusted/leases"],
      options: {
        detached: false,
        env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    })).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("rejects an oversized manifest before parsing it", async () => {
    const harness = await resourceHarness();
    await writeFile(harness.manifestPath, " ".repeat(1024 * 1024 + 1));

    await expect(new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it.each([
    ["wrong digest", manifest([{ ...entry(), sha256: "d".repeat(64) }])],
    ["wrong size", manifest([{ ...entry(), byte_size: helperBytes.byteLength + 1 }])],
    ["resource escape", manifest([{ ...entry(), path: "../outside-helper" }])],
  ])("rejects %s", async (_case, manifestValue) => {
    const harness = await resourceHarness({ manifestValue });
    const resolver = new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    });

    await expect(resolver.resolveForClient({})).rejects.toThrowError(
      "Native filesystem guard unavailable",
    );
  });

  it("rejects a symlinked manifest", async () => {
    const harness = await resourceHarness();
    const targetPath = join(harness.root, "real-manifest.json");
    await writeFile(targetPath, JSON.stringify(manifest()));
    await rm(harness.manifestPath);
    await symlink(targetPath, harness.manifestPath);

    await expect(new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("rejects a symlinked helper", async () => {
    const harness = await resourceHarness();
    const targetPath = join(harness.root, "real-helper");
    await writeFile(targetPath, helperBytes, { mode: 0o500 });
    await rm(harness.helperPath);
    await symlink(targetPath, harness.helperPath);

    await expect(new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("rejects a hardlinked helper", async () => {
    const harness = await resourceHarness();
    await link(harness.helperPath, join(harness.root, "hardlinked-helper"));

    await expect(new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("rejects a directory in place of the executable", async () => {
    const harness = await resourceHarness();
    await rm(harness.helperPath);
    await mkdir(harness.helperPath);

    await expect(new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it.each([0o520, 0o502, 0o400])("rejects unsafe or non-executable POSIX mode %s", async (mode) => {
    const harness = await resourceHarness();
    await chmod(harness.helperPath, mode);

    await expect(new NativeFsGuardResolver({
      platform: "darwin",
      resourcesRoot: harness.root,
      target,
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it.each([
    ["reparse point", { aclSafe: true, executableType: true, reparsePoint: true }],
    ["unsafe ACL", { aclSafe: false, executableType: true, reparsePoint: false }],
    ["wrong executable type", { aclSafe: true, executableType: false, reparsePoint: false }],
  ] satisfies ReadonlyArray<readonly [string, WindowsNativeFsGuardFileInspection]>) (
    "rejects a Windows helper with %s",
    async (_case, inspection) => {
      const harness = await resourceHarness({
        manifestValue: manifest([entry("win32-x64")]),
      });
      const inspectWindowsBinary = vi.fn(async () => inspection);

      await expect(new NativeFsGuardResolver({
        inspectWindowsBinary,
        platform: "win32",
        resourcesRoot: harness.root,
        target: "win32-x64",
      }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
      expect(inspectWindowsBinary).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed on Windows without a native ACL/reparse adapter", async () => {
    const harness = await resourceHarness({
      manifestValue: manifest([entry("win32-x64")]),
    });

    await expect(new NativeFsGuardResolver({
      platform: "win32",
      resourcesRoot: harness.root,
      target: "win32-x64",
    }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  });

  it.each([
    ["malformed", "process.stdout.write('{bad}\\n')", 0],
    [
      "trailing output",
      "process.stdout.write('{\"acl_safe\":true,\"executable_type\":true,\"reparse_point\":false,\"schema_version\":1}\\ntrailing\\n')",
      0,
    ],
    [
      "unsafe ACL",
      "process.stdout.write('{\"acl_safe\":false,\"executable_type\":true,\"reparse_point\":false,\"schema_version\":1}\\n')",
      0,
    ],
    [
      "reparse point",
      "process.stdout.write('{\"acl_safe\":true,\"executable_type\":true,\"reparse_point\":true,\"schema_version\":1}\\n')",
      0,
    ],
    [
      "nonzero exit",
      "process.stdout.write('{\"acl_safe\":true,\"executable_type\":true,\"reparse_point\":false,\"schema_version\":1}\\n')",
      2,
    ],
  ] as const)("rejects Windows self-verifier %s", async (_case, body, exitCode) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-windows-self-"));
    roots.push(root);
    const executable = join(root, "self-verifier");
    await writeFile(executable, `#!${process.execPath}\n${body};process.exit(${exitCode});\n`, {
      mode: 0o500,
    });

    await expect(runWindowsNativeFsGuardSelfVerification(executable, 250))
      .rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("bounds a timed-out Windows self-verifier", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-windows-self-"));
    roots.push(root);
    const executable = join(root, "self-verifier");
    await writeFile(executable, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, { mode: 0o500 });

    await expect(runWindowsNativeFsGuardSelfVerification(executable, 25))
      .rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("rejects replacement during Windows self-verification", async () => {
    const harness = await resourceHarness({ manifestValue: manifest([entry("win32-x64")]) });
    const resolver = new NativeFsGuardResolver({
      inspectWindowsBinary: async () => {
        await writeFile(harness.helperPath, Buffer.alloc(helperBytes.byteLength, 0x78), {
          mode: 0o500,
        });
        return { aclSafe: true, executableType: true, reparsePoint: false };
      },
      platform: "win32",
      resourcesRoot: harness.root,
      target: "win32-x64",
    });

    await expect(resolver.resolveForClient({}))
      .rejects.toThrowError("Native filesystem guard unavailable");
  });

  it("rejects production path and dependency injection", () => {
    expect("createForTests" in NativeFsGuardClient).toBe(false);
    expect(() => new NativeFsGuardClient({
      helperPath: "/tmp/untrusted",
      leaseRoot: "/trusted/leases",
      platform: "darwin",
      resourcesRoot: "/trusted/resources",
      target,
    } as never)).toThrowError("Native filesystem guard unavailable");
    expect(NativeFsGuardClient).toHaveLength(1);
  });
});
