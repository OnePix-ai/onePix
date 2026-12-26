import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { packagedRunnerSource, voiceHostFiles } from "../packaging.mjs";

it("keeps the compiled DSH runner without its source-only TypeScript bootstrap in sealed builds", async () => {
  const dir = dirname(createRequire(import.meta.url).resolve("@deepseek-ai/dsh-subprocess-local"));
  const files = (await readdir(dir)).filter(name => name.endsWith(".js"));
  let inspected = false;
  for (const file of files) {
    const id = join(dir, file);
    const code = await readFile(id, "utf8");
    const shipped = packagedRunnerSource(id, code) ?? code;
    expect(shipped).not.toMatch(/tsconfig\.base\.json|\.\/bin\.ts|tsx\/esm|TSX_TSCONFIG_PATH/u);
    if (code.includes("@deepseek-ai/dsh-subprocess-local/runner")) {
      inspected = true;
      expect(shipped).toContain("@deepseek-ai/dsh-subprocess-local/runner");
      expect(shipped).toContain("RUNNER_CONTROL_ENV_PREFIXES");
      expect(packagedRunnerSource(join(tmpdir(), file), code)).toBeUndefined();
    }
  }
  expect(inspected).toBe(true);
});

const provider = "@deepseek-ai/dsh-experimental-speech-to-text-sensevoice";
const sherpa = "sherpa-onnx-node";

// Exercise Node's actual package resolution without installing foreign binaries.
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-voice-packaging-")));
  const owner = join(root, "packages/dsh-integration");
  const modules = join(owner, "node_modules");
  async function install(name: string, version: string, extra: object = {}) {
    const path = join(modules, name);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "package.json"), JSON.stringify({ name, version, ...extra }));
    await writeFile(join(path, "index.js"), "");
    return path;
  }
  await install(provider, "0.3.0-rc.4", { dependencies: { [sherpa]: "1.13.8" } });
  await writeFile(join(owner, "package.json"), JSON.stringify({ dependencies: { [provider]: "0.3.0-rc.4" } }));
  await install(sherpa, "1.13.8");
  return { root, install };
}

it("resolves the shipped Sherpa addon for each desktop target", async ({ onTestFinished }) => {
  const { root, install } = await fixture();
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const [platform, arch, native] of [
    ["win32", "x64", "sherpa-onnx-win-x64"],
    ["darwin", "x64", "sherpa-onnx-darwin-x64"],
    ["darwin", "arm64", "sherpa-onnx-darwin-arm64"],
    ["linux", "x64", "sherpa-onnx-linux-x64"],
  ] as const) {
    const path = await install(native, "1.13.8", { os: [platform], cpu: [arch] });
    await writeFile(join(path, "sherpa-onnx.node"), "");
    expect(voiceHostFiles(root, { platform, arch })).toMatchObject({
      native, binding: join(path, "sherpa-onnx.node"),
    });
  }
});

it.for([
  { version: "1.13.8", addon: false, error: /sherpa-onnx\.node/u },
  { version: "1.13.7", addon: true, error: /voice_dependency_version_mismatch/u },
])("rejects incomplete or stale native packages ($version)", async ({ version, addon, error }, { onTestFinished }) => {
  const { root, install } = await fixture();
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = await install("sherpa-onnx-win-x64", version, { os: ["win32"], cpu: ["x64"] });
  if (addon) await writeFile(join(path, "sherpa-onnx.node"), "");
  expect(() => voiceHostFiles(root, { platform: "win32", arch: "x64" })).toThrow(error);
});
