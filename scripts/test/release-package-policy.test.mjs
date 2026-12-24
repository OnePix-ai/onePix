import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";

import "../register-typescript-relative-loader.mjs";

const {
  assertPackageEnvironment,
  releasePackageTargets,
} = await import("../release/package-policy.mjs");
const { assertSupplyChainComponents } = await import("../release/supply-chain-policy.mjs");
const { releasePackageSizeBudgets } = await import("@onepix/release/budgets");

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("protected packaging has exactly four native release targets", () => {
  assert.deepEqual(releasePackageTargets, [
    "darwin-x64",
    "darwin-arm64",
    "win32-x64",
    "linux-x64",
  ]);
  assert.deepEqual(assertPackageEnvironment({
    env: {
      RELEASE_CANDIDATE_MANIFEST: "candidate.json",
      RELEASE_PROTECTED: "1",
    },
    mode: "release",
    target: "linux-x64",
  }), { mode: "release", target: "linux-x64" });
  assert.throws(() => assertPackageEnvironment({
    env: { RELEASE_CANDIDATE_MANIFEST: "candidate.json", RELEASE_PROTECTED: "1" },
    mode: "release",
    target: "linux-arm64",
  }), /invalid/iu);
});

test("desktop configs place one target helper and manifest outside ASAR", async () => {
  const [development, release] = await Promise.all([
    readFile(join(root, "electron-builder.yml"), "utf8").then(parseYaml),
    readFile(join(root, "electron-builder.release.yml"), "utf8").then(parseYaml),
  ]);
  const expected = {
    linux: {
      from: "../../.cache/native-fs-guard/linux-${arch}",
      to: "native/onepix-fs-guard",
      filter: ["onepix-fs-guard", "manifest.json"],
    },
    mac: {
      from: "../../.cache/native-fs-guard/darwin-${arch}",
      to: "native/onepix-fs-guard",
      filter: ["onepix-fs-guard", "manifest.json"],
    },
    win: {
      from: "../../.cache/native-fs-guard/win32-${arch}",
      to: "native/onepix-fs-guard",
      filter: ["onepix-fs-guard.exe", "manifest.json"],
    },
  };
  for (const platform of ["mac", "win", "linux"]) {
    const resources = development[platform].extraResources;
    assert.equal(resources.filter((entry) => entry.to === "native/onepix-fs-guard").length, 1);
    assert.deepEqual(resources.find((entry) => entry.to === "native/onepix-fs-guard"), expected[platform]);
  }
  assert.equal(development.asar, true);
  assert.equal(development.beforeBuild, "build/before-build.mjs");
  assert.equal(
    await readFile(join(root, "apps/desktop/build/before-build.mjs"), "utf8"),
    "export default async function beforeBuild() {\n  return false;\n}\n",
  );
  assert.equal(development.afterPack, "build/after-pack.mjs");
  assert.equal(
    await readFile(join(root, "apps/desktop/build/after-pack.mjs"), "utf8"),
    'export { default } from "../../../scripts/native-fs-guard/after-pack.mjs";\n',
  );
  assert.ok(!development.asarUnpack?.some((path) => path.includes("onepix-fs-guard")));
  assert.equal(release.mac.notarize, true);
  assert.equal(release.mac.hardenedRuntime, true);
  assert.deepEqual(release.mac.signIgnore, [
    "[/\\\\]native[/\\\\]onepix-fs-guard[/\\\\]onepix-fs-guard$",
  ]);
  assert.equal(release.win.signAndEditExecutable, true);
  assert.ok(release.win.signExts.includes(".exe"));
  assert.equal(release.linux.target[0].target, "AppImage");
});

test("macOS RC packages use an ad-hoc app seal and preserve reviewed Mach-O resources", async () => {
  const rc = parseYaml(await readFile(join(root, "electron-builder.rc-test.yml"), "utf8"));
  assert.equal(rc.mac.identity, "-");
  assert.equal(rc.mac.hardenedRuntime, false);
  assert.equal(rc.mac.notarize, false);
  assert.equal(rc.mac.timestamp, "none");
  const ignored = rc.mac.signIgnore.map(pattern => new RegExp(pattern, "u"));
  const resources = "/tmp/onePix.app/Contents/Resources";
  for (const path of [
    "ffmpeg/ffmpeg",
    "ffmpeg/ffprobe",
    "document-runtime/canvas.node",
    ...["darwin-arm64", "darwin-x64"].flatMap(target =>
      ["sherpa-onnx.node", "libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib", "libsherpa-onnx-cxx-api.dylib"]
        .map(file => `voice-runtime/node_modules/sherpa-onnx-${target}/${file}`)),
    "native/onepix-fs-guard/onepix-fs-guard",
  ]) {
    assert.ok(ignored.some(pattern => pattern.test(`${resources}/${path}`)), path);
  }
  for (const path of [
    "/tmp/onePix.app/Contents/MacOS/onePix",
    "/tmp/onePix.app/Contents/Frameworks/Electron Framework.framework",
    `${resources}/ffmpeg/other-helper`,
    `${resources}/document-runtime/other.node`,
    `${resources}/voice-runtime/node_modules/sherpa-onnx-darwin-x64/other.node`,
    `${resources}/voice-runtime/node_modules/sherpa-onnx-darwin-arm64/other.dylib`,
    `${resources}/voice-runtime/node_modules/other/sherpa-onnx.node`,
    `${resources}/voice-runtime/node_modules/sherpa-onnx-darwin-x64/sherpa-onnx.node.bak`,
  ]) {
    assert.ok(!ignored.some(pattern => pattern.test(path)), path);
  }
});

test("installed builder lifecycle signs Windows extra resources before afterPack and outer app signing", async () => {
  const require = createRequire(join(root, "apps/desktop/package.json"));
  const electronBuilderEntry = require.resolve("electron-builder");
  const builderRequire = createRequire(electronBuilderEntry);
  const [platformPackager, winPackager] = await Promise.all([
    readFile(builderRequire.resolve("app-builder-lib/out/platformPackager.js"), "utf8"),
    readFile(builderRequire.resolve("app-builder-lib/out/winPackager.js"), "utf8"),
  ]);
  const copy = platformPackager.indexOf("copyFiles)(extraResourceMatchers, transformerForExtraFiles)");
  const afterPack = platformPackager.indexOf("emitAfterPack(packContext)");
  const outerSign = platformPackager.indexOf("doSignAfterPack(outDir, appOutDir");
  assert.ok(copy >= 0 && copy < afterPack && afterPack < outerSign);
  assert.match(winPackager, /createTransformerForExtraFiles[\s\S]*CopyFileTransformer\(file => this\.signIf\(file\)\)/u);
});

test("afterPack binds manifests to final signed helper bytes before outer sealing", async () => {
  const { finalizePackagedNativeFsGuard } = await import("../native-fs-guard/after-pack.mjs");
  const rootDirectory = await mkdtemp(join(tmpdir(), "onepix-native-after-pack-"));
  try {
    const appOutDir = join(rootDirectory, "mac");
    const resourceDirectory = join(
      appOutDir,
      "onePix.app/Contents/Resources/native/onepix-fs-guard",
    );
    const helperPath = join(resourceDirectory, "onepix-fs-guard");
    await mkdir(dirname(helperPath), { recursive: true });
    await writeFile(helperPath, "unsigned", { mode: 0o500 });
    await writeFile(join(resourceDirectory, "manifest.json"), "stale\n");
    let signs = 0;
    await finalizePackagedNativeFsGuard({
      appOutDir,
      arch: 1,
      electronPlatformName: "darwin",
      packager: { appInfo: { productFilename: "onePix" } },
    }, {
      signMacHelper: async (path) => {
        signs += 1;
        assert.equal(path, helperPath);
        await writeFile(path, "signed-final", { mode: 0o500 });
      },
    });
    const helperBytes = await readFile(helperPath);
    const manifest = JSON.parse(await readFile(join(resourceDirectory, "manifest.json"), "utf8"));
    assert.equal(signs, 1);
    assert.equal(manifest.targets[0].sha256, sha256(helperBytes));
    assert.equal(manifest.targets[0].byte_size, helperBytes.byteLength);
    assert.equal(manifest.targets[0].target, "darwin-x64");
  } finally {
    await rm(rootDirectory, { force: true, recursive: true });
  }
});

test("afterPack preserves an unchanged canonical read-only Windows manifest", async () => {
  const { finalizePackagedNativeFsGuard } = await import("../native-fs-guard/after-pack.mjs");
  const { canonicalNativeFsGuardManifest, createNativeFsGuardTargetManifest, loadNativeFsGuardPolicy } =
    await import("../native-fs-guard/manifest.mjs");
  const rootDirectory = await mkdtemp(join(tmpdir(), "onepix-native-after-pack-unchanged-"));
  try {
    const appOutDir = join(rootDirectory, "win-unpacked");
    const directory = join(appOutDir, "resources/native/onepix-fs-guard");
    const helperPath = join(directory, "onepix-fs-guard.exe");
    const manifestPath = join(directory, "manifest.json");
    const helperBytes = Buffer.from("unchanged unsigned Windows helper");
    const policy = await loadNativeFsGuardPolicy(root);
    const manifestBytes = Buffer.from(canonicalNativeFsGuardManifest(
      createNativeFsGuardTargetManifest(policy, "win32-x64", helperBytes),
    ));
    await mkdir(directory, { recursive: true });
    await writeFile(helperPath, helperBytes, { mode: 0o500 });
    await writeFile(manifestPath, manifestBytes, { mode: 0o400 });
    const before = await lstat(manifestPath, { bigint: true });

    const result = await finalizePackagedNativeFsGuard({ appOutDir, arch: 1, electronPlatformName: "win32" });

    const after = await lstat(manifestPath, { bigint: true });
    assert.equal(result.manifestPath, manifestPath);
    assert.equal(result.target, "win32-x64");
    assert.deepEqual(await readFile(manifestPath), manifestBytes);
    for (const field of ["dev", "ino", "size", "mode", "nlink", "mtimeNs", "ctimeNs"]) {
      assert.equal(after[field], before[field], `unchanged manifest ${field} must be preserved`);
    }
    assert.deepEqual(await readFile(helperPath), helperBytes);
  } finally {
    await rm(rootDirectory, { force: true, recursive: true });
  }
});

test("afterPack rejects a linked canonical manifest before no-op comparison", async () => {
  const { finalizePackagedNativeFsGuard } = await import("../native-fs-guard/after-pack.mjs");
  const { canonicalNativeFsGuardManifest, createNativeFsGuardTargetManifest, loadNativeFsGuardPolicy } =
    await import("../native-fs-guard/manifest.mjs");
  const rootDirectory = await mkdtemp(join(tmpdir(), "onepix-native-after-pack-linked-manifest-"));
  try {
    const appOutDir = join(rootDirectory, "win-unpacked");
    const directory = join(appOutDir, "resources/native/onepix-fs-guard");
    const helperBytes = Buffer.from("unsigned Windows helper");
    const manifestBytes = Buffer.from(canonicalNativeFsGuardManifest(
      createNativeFsGuardTargetManifest(await loadNativeFsGuardPolicy(root), "win32-x64", helperBytes),
    ));
    const originalPath = join(rootDirectory, "original-manifest.json");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "onepix-fs-guard.exe"), helperBytes, { mode: 0o500 });
    await writeFile(originalPath, manifestBytes, { mode: 0o400 });
    await link(originalPath, join(directory, "manifest.json"));

    await assert.rejects(finalizePackagedNativeFsGuard({
      appOutDir, arch: 1, electronPlatformName: "win32",
    }), /copied manifest.*single-link regular file/iu);
    assert.deepEqual(await readFile(originalPath), manifestBytes);
  } finally {
    await rm(rootDirectory, { force: true, recursive: true });
  }
});

test("afterPack rejects linked helper paths before signing mutates them", async (t) => {
  const { finalizePackagedNativeFsGuard } = await import("../native-fs-guard/after-pack.mjs");
  for (const attack of ["symlink helper", "hardlink helper", "symlink ancestor"]) {
    await t.test(attack, async () => {
      const rootDirectory = await mkdtemp(join(tmpdir(), "onepix-native-after-pack-link-"));
      try {
        const appOutDir = join(rootDirectory, "mac");
        const resourceBase = join(appOutDir, "onePix.app/Contents/Resources");
        const directory = join(resourceBase, "native/onepix-fs-guard");
        const external = join(rootDirectory, "external-helper");
        if (attack === "symlink ancestor") {
          const realNative = join(rootDirectory, "real-native/onepix-fs-guard");
          await Promise.all([
            mkdir(realNative, { recursive: true }),
            mkdir(resourceBase, { recursive: true }),
          ]);
          await Promise.all([
            writeFile(join(realNative, "onepix-fs-guard"), "helper", { mode: 0o500 }),
            writeFile(join(realNative, "manifest.json"), "stale\n"),
          ]);
          await symlink(join(rootDirectory, "real-native"), join(resourceBase, "native"));
        } else {
          await mkdir(directory, { recursive: true });
          await writeFile(external, "helper", { mode: 0o500 });
          if (attack === "symlink helper") {
            await symlink(external, join(directory, "onepix-fs-guard"));
          } else {
            await link(external, join(directory, "onepix-fs-guard"));
          }
          await writeFile(join(directory, "manifest.json"), "stale\n");
        }
        let signs = 0;
        await assert.rejects(finalizePackagedNativeFsGuard({
          appOutDir,
          arch: 1,
          electronPlatformName: "darwin",
          packager: { appInfo: { productFilename: "onePix" } },
        }, {
          signMacHelper: async () => { signs += 1; },
        }), /afterPack|link|helper|resource/iu);
        assert.equal(signs, 0);
      } finally {
        await rm(rootDirectory, { force: true, recursive: true });
      }
    });
  }
});

test("scripts expose native build/verify/smoke and Linux release packaging", async () => {
  const [rootManifest, desktopManifest] = await Promise.all([
    readFile(join(root, "package.json"), "utf8").then(JSON.parse),
    readFile(join(root, "apps/desktop/package.json"), "utf8").then(JSON.parse),
  ]);
  assert.equal(rootManifest.scripts["native-fs-guard:build"], "node scripts/native-fs-guard/build.mjs");
  assert.equal(rootManifest.scripts["native-fs-guard:verify"], "node scripts/native-fs-guard/verify.mjs");
  assert.equal(rootManifest.scripts["native-fs-guard:smoke"], "node scripts/native-fs-guard/smoke.mjs");
  assert.equal(desktopManifest.packageManager, rootManifest.packageManager);
  assert.equal(
    rootManifest.scripts["package:release:linux:x64"],
    "pnpm --filter @onepix/desktop package:release:linux:x64",
  );
  assert.equal(
    desktopManifest.scripts["package:release:linux:x64"],
    "node ../../scripts/release/package-policy.mjs --package linux-x64",
  );
});

test("native helper has a separate bounded budget and reviewed SBOM kind", () => {
  assert.equal(releasePackageSizeBudgets.native_fs_guard, 16 * 1024 * 1024);
  assert.doesNotThrow(() => assertSupplyChainComponents([{
    bom_ref: "native:onepix-fs-guard@0.1.0?target=linux-x64",
    hashes: [{ algorithm: "SHA-256", value: "a".repeat(64) }],
    integrity: null,
    kind: "native-fs-guard",
    license: "Apache-2.0",
    name: "onepix-fs-guard",
    reviewed: true,
    source: "https://github.com/OnePix-ai/onePix/tree/88743fa0b35e6be874236d0266ec461e3676fe5d/native/onepix-fs-guard",
    version: "0.1.0",
  }]));
});

test("protected workflow pins Rust and native gates on every target, with Linux media gates excluded", async () => {
  const source = await readFile(join(root, ".github/workflows/desktop-build.yml"), "utf8");
  const workflow = parseYaml(source);
  assert.deepEqual(workflow.jobs["package-target"].strategy.matrix.include.map((entry) => entry.runtime_target), [
    "darwin-x64",
    "darwin-arm64",
    "win32-x64",
    "linux-x64",
  ]);
  const linux = workflow.jobs["package-target"].strategy.matrix.include.at(-1);
  assert.deepEqual(linux, {
    package_script: "linux:x64",
    runner: "ubuntu-24.04",
    runtime_target: "linux-x64",
    rust_target: "x86_64-unknown-linux-gnu",
  });
  for (const entry of workflow.jobs["package-target"].strategy.matrix.include) {
    assert.match(entry.rust_target, /^(?:aarch64-apple-darwin|x86_64-(?:apple-darwin|pc-windows-msvc|unknown-linux-gnu))$/u);
  }
  const steps = workflow.jobs["package-target"].steps;
  assert.equal(
    steps.find((step) => step.name === "Install pinned Rust toolchain")?.run,
    "rustup toolchain install 1.85.1 --profile minimal --target ${{ matrix.rust_target }}",
  );
  for (const name of ["Test native filesystem guard", "Build native filesystem guard", "Verify native filesystem guard", "Smoke native filesystem guard"]) {
    assert.ok(steps.some((step) => step.name === name), `${name} missing`);
  }
  for (const name of ["Provision target FFmpeg", "Verify target media runtime", "Verify target and collect lifecycle evidence"]) {
    const step = steps.find((candidate) => candidate.name === name);
    assert.equal(step.if, "matrix.runtime_target != 'linux-x64'");
  }
});
