import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  createNativeFsGuardTargetManifest,
  loadNativeFsGuardPolicy,
  nativeFsGuardSourceSha256,
} from "../native-fs-guard/manifest.mjs";
import { buildNativeFsGuard, nativeFsGuardBuildInvocation } from "../native-fs-guard/build.mjs";
import * as nativeFsGuardBuild from "../native-fs-guard/build.mjs";
import {
  runOwnedNativeFsGuardProcess,
  verifyNativeFsGuardBundle,
} from "../native-fs-guard/verify.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

test("committed policy pins one reviewed source set and exactly four build targets", async () => {
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);

  assert.deepEqual(Object.keys(policy.targets), [
    "darwin-arm64",
    "darwin-x64",
    "linux-x64",
    "win32-x64",
  ]);
  assert.deepEqual(policy.targets, {
    "darwin-arm64": { binary_name: "onepix-fs-guard", rust_triple: "aarch64-apple-darwin" },
    "darwin-x64": { binary_name: "onepix-fs-guard", rust_triple: "x86_64-apple-darwin" },
    "linux-x64": { binary_name: "onepix-fs-guard", rust_triple: "x86_64-unknown-linux-gnu" },
    "win32-x64": { binary_name: "onepix-fs-guard.exe", rust_triple: "x86_64-pc-windows-msvc" },
  });
  assert.equal(policy.rust_toolchain, "1.85.1");
  assert.equal(policy.protocol_version, "2.0");
  assert.equal(policy.binary_version, "0.1.0");
  assert.match(policy.reviewed_source_sha256, /^[a-f0-9]{64}$/u);
  assert.equal(await nativeFsGuardSourceSha256(repositoryRoot, policy), policy.reviewed_source_sha256);
  assert.ok(policy.maximum_binary_bytes > 0 && policy.maximum_binary_bytes <= 16 * 1024 * 1024);
  assert.equal(JSON.stringify(policy.targets).includes("sha256"), false);
});

test("reviewed source hashing rejects hardlinks and symlinked ancestors", async (t) => {
  await t.test("hardlink", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-native-source-"));
    temporaryRoots.push(root);
    const source = join(root, "native/onepix-fs-guard/Cargo.toml");
    await mkdir(dirname(source), { recursive: true });
    await writeFile(source, "source");
    await link(source, join(root, "source-hardlink"));
    await assert.rejects(nativeFsGuardSourceSha256(root, {
      source_files: ["native/onepix-fs-guard/Cargo.toml"],
    }), /source|link/iu);
  });

  await t.test("symlinked ancestor", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-native-source-"));
    const external = await mkdtemp(join(tmpdir(), "onepix-native-source-external-"));
    temporaryRoots.push(root, external);
    await mkdir(join(root, "native"));
    await mkdir(join(external, "onepix-fs-guard"));
    await writeFile(join(external, "onepix-fs-guard/Cargo.toml"), "source");
    await symlink(join(external, "onepix-fs-guard"), join(root, "native/onepix-fs-guard"));
    await assert.rejects(nativeFsGuardSourceSha256(root, {
      source_files: ["native/onepix-fs-guard/Cargo.toml"],
    }), /source|link/iu);
  });
});

test("build invocation is pinned, locked, target-explicit, shell-free, and bounded", async () => {
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);
  const invocation = nativeFsGuardBuildInvocation(policy, "darwin-x64", {
    cargoPath: "/toolchain/bin/cargo",
    rustcPath: "/toolchain/bin/rustc",
  });

  assert.equal(invocation.command, "/toolchain/bin/cargo");
  assert.deepEqual(invocation.args, [
    "build",
    "--locked",
    "--release",
    "--target",
    "x86_64-apple-darwin",
  ]);
  assert.equal(invocation.options.cwd, join(repositoryRoot, "native/onepix-fs-guard"));
  assert.equal(invocation.options.shell, false);
  assert.deepEqual(invocation.options.stdio, ["ignore", "pipe", "pipe"]);
  assert.equal(invocation.maximumOutputBytes, 1024 * 1024);
  assert.equal(invocation.options.env.RUSTC, "/toolchain/bin/rustc");
  assert.equal(Object.hasOwn(invocation.options.env, "NODE_OPTIONS"), false);
  assert.equal(Object.hasOwn(invocation.options.env, "CARGO_TARGET_DIR"), false);
});

test("development build selects only an explicitly supported host target", () => {
  const parseNativeFsGuardBuildCli = nativeFsGuardBuild.parseNativeFsGuardBuildCli;
  assert.equal(typeof parseNativeFsGuardBuildCli, "function");
  assert.equal(
    parseNativeFsGuardBuildCli(["--host"], { arch: "arm64", platform: "darwin" }),
    "darwin-arm64",
  );
  assert.equal(
    parseNativeFsGuardBuildCli(["--host"], { arch: "x64", platform: "darwin" }),
    "darwin-x64",
  );
  assert.equal(
    parseNativeFsGuardBuildCli(["--host"], { arch: "x64", platform: "linux" }),
    "linux-x64",
  );
  assert.equal(
    parseNativeFsGuardBuildCli(["--host"], { arch: "x64", platform: "win32" }),
    "win32-x64",
  );
  assert.equal(
    parseNativeFsGuardBuildCli(["--target", "darwin-x64"], {
      arch: "arm64",
      platform: "darwin",
    }),
    "darwin-x64",
  );
  assert.throws(
    () => parseNativeFsGuardBuildCli(["--host"], { arch: "arm64", platform: "linux" }),
    /unsupported|target/iu,
  );
  assert.throws(
    () => parseNativeFsGuardBuildCli(["--target", "freebsd-x64"], {
      arch: "x64",
      platform: "freebsd",
    }),
    /unsupported|target/iu,
  );
});

test("Windows build preserves only reviewed linker environment with a target delimiter", async () => {
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);
  const invocation = nativeFsGuardBuildInvocation(policy, "win32-x64", {
    cargoPath: "/rust/bin/cargo.exe",
    environment: {
      INCLUDE: "C:\\msvc\\include",
      LIB: "C:\\msvc\\lib",
      PATH: "C:\\msvc\\bin;C:\\Windows\\System32",
      SECRET_TOKEN: "must-not-cross",
      SystemRoot: "C:\\Windows",
    },
    rustcPath: "/rust/bin/rustc.exe",
  });

  assert.equal(invocation.command, "/rust/bin/cargo.exe");
  assert.equal(invocation.options.env.SystemRoot, "C:\\Windows");
  assert.equal(invocation.options.env.INCLUDE, "C:\\msvc\\include");
  assert.equal(invocation.options.env.LIB, "C:\\msvc\\lib");
  assert.equal(invocation.options.env.RUSTC, "/rust/bin/rustc.exe");
  assert.equal(invocation.options.env.PATH, `/rust/bin${delimiter}C:\\msvc\\bin;C:\\Windows\\System32`);
  assert.equal(Object.hasOwn(invocation.options.env, "SECRET_TOKEN"), false);
});

test("build cache directories accept synthetic NTFS modes only on Windows", () => {
  const isSafeDirectory = nativeFsGuardBuild.isSafeNativeFsGuardCacheDirectory;
  assert.equal(typeof isSafeDirectory, "function");
  const metadata = {
    isDirectory: () => true,
    isSymbolicLink: () => false,
    mode: 0o40777,
  };

  assert.equal(isSafeDirectory(metadata, "win32"), true);
  assert.equal(isSafeDirectory(metadata, "darwin"), false);
  assert.equal(isSafeDirectory(metadata, "linux"), false);
  assert.equal(isSafeDirectory(metadata), process.platform === "win32");
});

test("build cache directory policy preserves POSIX permission and all-host link guards", () => {
  const isSafeDirectory = nativeFsGuardBuild.isSafeNativeFsGuardCacheDirectory;
  assert.equal(typeof isSafeDirectory, "function");
  const directory = {
    isDirectory: () => true,
    isSymbolicLink: () => false,
    mode: 0o40700,
  };

  for (const platform of ["darwin", "linux", "win32"]) {
    assert.equal(isSafeDirectory(directory, platform), true);
    assert.equal(isSafeDirectory({ ...directory, isSymbolicLink: () => true }, platform), false);
    assert.equal(isSafeDirectory({ ...directory, isDirectory: () => false }, platform), false);
  }
  for (const platform of ["darwin", "linux"]) {
    assert.equal(isSafeDirectory({ ...directory, mode: 0o40720 }, platform), false);
    assert.equal(isSafeDirectory({ ...directory, mode: 0o40702 }, platform), false);
    assert.equal(isSafeDirectory({ ...directory, mode: 0o40755 }, platform), true);
  }
});

async function fakeBuildRepository() {
  const root = await mkdtemp(join(tmpdir(), "onepix-native-build-"));
  temporaryRoots.push(root);
  const nativeRoot = join(root, "native/onepix-fs-guard");
  const policyRoot = join(root, "resources/native/onepix-fs-guard");
  const toolRoot = join(root, "tools");
  await Promise.all([
    mkdir(nativeRoot, { recursive: true }),
    mkdir(policyRoot, { recursive: true }),
    mkdir(toolRoot, { recursive: true }),
  ]);
  await writeFile(join(nativeRoot, "Cargo.toml"), "[package]\nname='fixture'\n");
  const policy = {
    binary_version: "0.1.0",
    maximum_binary_bytes: 16 * 1024 * 1024,
    posix_executable_mode: 320,
    protocol_version: "2.0",
    reviewed_source_sha256: "0".repeat(64),
    rust_toolchain: "1.85.1",
    schema_version: 1,
    source_files: ["native/onepix-fs-guard/Cargo.toml"],
    target_manifest_schema_version: 1,
    targets: {
      "darwin-arm64": { binary_name: "onepix-fs-guard", rust_triple: "aarch64-apple-darwin" },
      "darwin-x64": { binary_name: "onepix-fs-guard", rust_triple: "x86_64-apple-darwin" },
      "linux-x64": { binary_name: "onepix-fs-guard", rust_triple: "x86_64-unknown-linux-gnu" },
      "win32-x64": { binary_name: "onepix-fs-guard.exe", rust_triple: "x86_64-pc-windows-msvc" },
    },
  };
  policy.reviewed_source_sha256 = await nativeFsGuardSourceSha256(root, policy);
  await writeFile(join(policyRoot, "policy.json"), `${JSON.stringify(policy)}\n`);
  const cargoPath = join(toolRoot, "cargo");
  const rustcPath = join(toolRoot, "rustc");
  await Promise.all([
    writeFile(cargoPath, `#!${process.execPath}\n` +
      "const fs=require('node:fs');const path=require('node:path');" +
      "const target=process.argv.at(-1);const name=target.includes('windows')?'onepix-fs-guard.exe':'onepix-fs-guard';" +
      "const output=path.join(process.cwd(),'target',target,'release',name);" +
      "fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,'built-helper');\n", { mode: 0o500 }),
    writeFile(rustcPath, "fixture", { mode: 0o500 }),
  ]);
  return { root, toolchain: { cargoPath, rustcPath } };
}

test("hardlinked Cargo output becomes an independent single-link cache binary", async () => {
  const fixture = await fakeBuildRepository();
  const release = join(fixture.root, "native/onepix-fs-guard/target/x86_64-apple-darwin/release");
  const cargoOutput = join(release, "onepix-fs-guard");
  const dependencyOutput = join(release, "deps/onepix-fs-guard-fixture");
  await mkdir(dirname(dependencyOutput), { recursive: true });
  await writeFile(dependencyOutput, "built-helper");
  await link(dependencyOutput, cargoOutput);
  assert.equal((await lstat(cargoOutput)).nlink, 2);

  const result = await buildNativeFsGuard({
    repositoryRoot: fixture.root,
    target: "darwin-x64",
    toolchain: fixture.toolchain,
  });

  assert.equal((await lstat(cargoOutput)).nlink, 2);
  assert.equal((await lstat(result.binaryPath)).nlink, 1);
  assert.equal((await lstat(result.manifestPath)).nlink, 1);
  assert.equal(await readFile(result.binaryPath, "utf8"), "built-helper");
  assert.equal(result.manifest.targets[0].sha256, createHash("sha256").update("built-helper").digest("hex"));
  await writeFile(dependencyOutput, "changed Cargo dependency artifact");
  assert.equal(await readFile(result.binaryPath, "utf8"), "built-helper");
});

test("Cargo output still rejects symlinks with a file-type diagnostic", async () => {
  const fixture = await fakeBuildRepository();
  const cargoOutput = join(fixture.root, "native/onepix-fs-guard/target/x86_64-apple-darwin/release/onepix-fs-guard");
  const external = join(fixture.root, "external-helper");
  await mkdir(dirname(cargoOutput), { recursive: true });
  await writeFile(external, "external");
  await symlink(external, cargoOutput);

  await assert.rejects(buildNativeFsGuard({
    repositoryRoot: fixture.root,
    target: "darwin-x64",
    toolchain: fixture.toolchain,
  }), /cargo output.*regular file/iu);
  assert.deepEqual(await readdir(join(fixture.root, ".cache/native-fs-guard/darwin-x64")), []);
});

test("build cache publication rejects linked ancestors and leaves", async (t) => {
  await t.test("symlinked cache ancestor", async () => {
    const fixture = await fakeBuildRepository();
    const external = await mkdtemp(join(tmpdir(), "onepix-native-build-external-"));
    temporaryRoots.push(external);
    await symlink(external, join(fixture.root, ".cache"));
    await assert.rejects(buildNativeFsGuard({
      repositoryRoot: fixture.root,
      target: "darwin-x64",
      toolchain: fixture.toolchain,
    }), /cache|link/iu);
  });

  for (const leaf of ["symlink", "hardlink"]) {
    await t.test(`${leaf} helper leaf`, async () => {
      const fixture = await fakeBuildRepository();
      const cache = join(fixture.root, ".cache/native-fs-guard/darwin-x64");
      const external = join(fixture.root, "external-helper");
      await mkdir(cache, { recursive: true });
      await writeFile(external, "external");
      if (leaf === "symlink") await symlink(external, join(cache, "onepix-fs-guard"));
      else await link(external, join(cache, "onepix-fs-guard"));
      await writeFile(join(cache, "manifest.json"), "stale\n");
      await assert.rejects(buildNativeFsGuard({
        repositoryRoot: fixture.root,
        target: "darwin-x64",
        toolchain: fixture.toolchain,
      }), /cache|link/iu);
    });
  }
});

test("Windows CLI verification uses the digest-pinned helper self-inspector", async () => {
  const source = await readFile(join(repositoryRoot, "scripts/native-fs-guard/verify.mjs"), "utf8");
  assert.doesNotMatch(source, /inspectWindowsBinary/u);
  assert.match(source, /\["verify-self"\]/u);
  assert.match(source, /shell: false/u);
  assert.match(source, /maximumWindowsSelfVerificationBytes/u);
});

function controlledChild(kill) {
  const child = new EventEmitter();
  child.stdin = { end() {} };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = kill;
  return child;
}

test("owned native process waits for actual close after error, timeout, and overflow", async (t) => {
  for (const failure of ["post-spawn error", "timeout", "overflow"]) {
    await t.test(failure, async () => {
      let kills = 0;
      const child = controlledChild(() => {
        kills += 1;
        if (failure === "post-spawn error") throw new Error("kill failed");
        return false;
      });
      let settled = false;
      const run = runOwnedNativeFsGuardProcess({
        args: [],
        command: "/fixed/helper",
        input: "",
        maximumOutputBytes: 4,
        options: { shell: false, stdio: ["pipe", "pipe", "pipe"] },
        spawnProcess: () => child,
        timeoutMs: failure === "timeout" ? 5 : 1_000,
      });
      run.catch(() => { settled = true; });
      child.emit("spawn");
      if (failure === "post-spawn error") child.emit("error", new Error("late"));
      if (failure === "overflow") child.stdout.write("12345");
      await delay(failure === "timeout" ? 15 : 0);
      assert.equal(kills > 0, true);
      assert.equal(settled, false);
      child.emit("close", null, "SIGKILL");
      await assert.rejects(run, /lifecycle|process/iu);
    });
  }
});

test("target manifest is canonical, single-target, and binds exact helper bytes", async () => {
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);
  const bytes = Buffer.from("native helper fixture");
  const manifest = createNativeFsGuardTargetManifest(policy, "linux-x64", bytes);

  assert.deepEqual(manifest, {
    schema_version: 1,
    targets: [{
      binary_version: "0.1.0",
      byte_size: bytes.byteLength,
      path: "native/onepix-fs-guard/onepix-fs-guard",
      protocol_version: "2.0",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      target: "linux-x64",
    }],
  });
});

async function fixtureBundle() {
  const root = await mkdtemp(join(tmpdir(), "onepix-native-bundle-"));
  temporaryRoots.push(root);
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);
  const target = "darwin-x64";
  const directory = join(root, ".cache/native-fs-guard", target);
  const binaryPath = join(directory, "onepix-fs-guard");
  const policyDirectory = join(root, "resources/native/onepix-fs-guard");
  const bytes = Buffer.from("verified native fixture");
  await Promise.all([
    mkdir(directory, { recursive: true }),
    mkdir(policyDirectory, { recursive: true }),
  ]);
  await copyFile(
    join(repositoryRoot, "resources/native/onepix-fs-guard/policy.json"),
    join(policyDirectory, "policy.json"),
  );
  await writeFile(binaryPath, bytes, { mode: 0o500 });
  await writeFile(
    join(directory, "manifest.json"),
    `${JSON.stringify(createNativeFsGuardTargetManifest(policy, target, bytes))}\n`,
    { mode: 0o400 },
  );
  return { binaryPath, directory, policy, root, target };
}

test("bundle verification accepts only exact safe files and host execution", async () => {
  const fixture = await fixtureBundle();
  let selfTests = 0;
  await verifyNativeFsGuardBundle({
    hostTarget: fixture.target,
    protocolSelfTest: async () => { selfTests += 1; },
    repositoryRoot: fixture.root,
    target: fixture.target,
  });
  assert.equal(selfTests, 1);

  await writeFile(join(fixture.directory, "unexpected"), "x");
  await assert.rejects(
    verifyNativeFsGuardBundle({
      hostTarget: fixture.target,
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }),
    /unexpected|inventory/iu,
  );
});

test("bundle verification rejects digest, writable, symlink, hardlink, and foreign execution", async (t) => {
  await t.test("symlinked cache ancestor", async () => {
    const fixture = await fixtureBundle();
    const external = await mkdtemp(join(tmpdir(), "onepix-native-external-cache-"));
    temporaryRoots.push(external);
    await rename(join(fixture.root, ".cache"), join(external, "cache"));
    await symlink(join(external, "cache"), join(fixture.root, ".cache"));
    await assert.rejects(verifyNativeFsGuardBundle({
      hostTarget: fixture.target,
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }), /cache|symbolic|link/iu);
  });

  await t.test("digest", async () => {
    const fixture = await fixtureBundle();
    await chmod(fixture.binaryPath, 0o700);
    await writeFile(fixture.binaryPath, "tampered", { mode: 0o500 });
    await assert.rejects(verifyNativeFsGuardBundle({
      hostTarget: fixture.target,
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }), /digest|size/iu);
  });

  await t.test("writable", async () => {
    const fixture = await fixtureBundle();
    await chmod(fixture.binaryPath, 0o522);
    await assert.rejects(verifyNativeFsGuardBundle({
      hostTarget: fixture.target,
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }), /permission|writable/iu);
  });

  await t.test("symlink", async () => {
    const fixture = await fixtureBundle();
    const real = `${fixture.binaryPath}.real`;
    await writeFile(real, "verified native fixture", { mode: 0o500 });
    await rm(fixture.binaryPath);
    await symlink(real, fixture.binaryPath);
    await assert.rejects(verifyNativeFsGuardBundle({
      hostTarget: fixture.target,
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }), /symbolic|regular|inventory/iu);
  });

  await t.test("hardlink", async () => {
    const fixture = await fixtureBundle();
    await link(fixture.binaryPath, join(fixture.root, "linked-helper"));
    await assert.rejects(verifyNativeFsGuardBundle({
      hostTarget: fixture.target,
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }), /hardlink|link count|unlinked/iu);
  });

  await t.test("foreign host", async () => {
    const fixture = await fixtureBundle();
    await assert.rejects(verifyNativeFsGuardBundle({
      hostTarget: "linux-x64",
      protocolSelfTest: async () => undefined,
      repositoryRoot: fixture.root,
      target: fixture.target,
    }), /host|execute/iu);
  });
});
