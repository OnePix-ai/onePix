import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { voiceHostFiles } from "../packaging.mjs";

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
