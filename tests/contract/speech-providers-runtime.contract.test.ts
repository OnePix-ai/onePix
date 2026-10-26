import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const sourcePathsModule = join(
  repositoryRoot,
  "scripts",
  "quality",
  "speech-providers",
  "provider-source-paths.mjs",
);
const electronViteConfig = join(
  repositoryRoot,
  "apps",
  "desktop",
  "electron.vite.config.ts",
);
const expectedSpeechProviderSources = Object.freeze([
  "packages/provider-adapters/src/token-plan/asr-adapter.ts",
  "packages/provider-adapters/src/token-plan/asr-codec.ts",
  "packages/provider-adapters/src/token-plan/realtime-adapter.ts",
  "packages/provider-adapters/src/token-plan/realtime-codec.ts",
  "packages/provider-adapters/src/speech/contracts.ts",
  "packages/provider-adapters/src/speech/edge-registration.ts",
  "packages/provider-adapters/src/speech/index.ts",
  "packages/provider-adapters/src/speech/provider-speech-adapter.ts",
  "packages/provider-adapters/src/speech/workflow-speech-adapter.ts",
  "packages/provider-adapters/src/node/speech-http-transport.ts",
  "packages/provider-adapters/src/node/utility-speech-http-boundary.ts",
  "packages/provider-adapters/src/tts/adapter.ts",
  "packages/provider-adapters/src/tts/binding.ts",
  "packages/provider-adapters/src/tts/catalog.ts",
  "packages/provider-adapters/src/tts/http.ts",
  "packages/provider-adapters/src/tts/index.ts",
  "packages/provider-adapters/src/tts/provider-codecs/azure-speech.ts",
  "packages/provider-adapters/src/tts/provider-codecs/elevenlabs.ts",
  "packages/provider-adapters/src/tts/provider-codecs/gemini-tts.ts",
  "packages/provider-adapters/src/tts/provider-codecs/index.ts",
  "packages/provider-adapters/src/tts/provider-codecs/mimo-tts.ts",
  "packages/provider-adapters/src/tts/provider-codecs/minimax-tts.ts",
  "packages/provider-adapters/src/tts/provider-codecs/openai-speech.ts",
  "packages/provider-adapters/src/tts/provider-codecs/dashscope-token-plan.ts",
  "packages/provider-adapters/src/tts/registration.ts",
  "packages/provider-adapters/src/tts/request.ts",
  "packages/provider-adapters/src/tts/response.ts",
  "packages/provider-adapters/src/tts/runtime-snapshot.ts",
  "packages/provider-adapters/src/tts/speech-configuration.ts",
  "packages/provider-adapters/src/tts/voice-catalog.ts",
]);

async function productionSource(): Promise<string> {
  const roots = [
    join(repositoryRoot, "apps", "desktop", "src"),
    join(repositoryRoot, "packages", "provider-adapters", "src"),
    join(repositoryRoot, "packages", "node-engine", "src"),
  ];
  const sources: string[] = [];
  for (const root of roots) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(?:c|m)?(?:j|t)sx?$/u.test(entry.name)) continue;
      sources.push(await readFile(join(entry.parentPath, entry.name), "utf8"));
    }
  }
  return sources.join("\n");
}

describe("Speech providers runtime contract", () => {
  it("governs the exact new Speech provider source inventory", async () => {
    expect(existsSync(sourcePathsModule)).toBe(true);
    if (!existsSync(sourcePathsModule)) return;
    const module = await import(pathToFileURL(sourcePathsModule).href) as {
      readonly SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS: readonly string[];
    };
    expect(module.SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS).toEqual(expectedSpeechProviderSources);
  });

  it("pins the selected ws runtime and exact MIT source evidence", async () => {
    const desktopPackage = JSON.parse(await readFile(
      join(repositoryRoot, "apps", "desktop", "package.json"),
      "utf8",
    )) as {
      readonly dependencies: Record<string, string>;
      readonly devDependencies: Record<string, string>;
    };
    const source = JSON.parse(await readFile(
      join(repositoryRoot, "resources", "third-party", "ws", "SOURCE.json"),
      "utf8",
    ));
    const license = await readFile(
      join(repositoryRoot, "resources", "third-party", "ws", "LICENSE"),
      "utf8",
    );
    const notice = await readFile(
      join(repositoryRoot, "resources", "third-party", "ws", "NOTICE.md"),
      "utf8",
    );

    expect(desktopPackage.dependencies.ws).toBe("8.21.0");
    expect(desktopPackage.devDependencies["@types/ws"]).toBe("8.18.1");
    expect(desktopPackage.dependencies).not.toHaveProperty("msedge-tts");
    expect(source).toEqual({
      integrity: "sha512-Vsp28b7DRcimFQvrqu2Wek3z1iYxDCWqHYB8Qsnk/S4RfaCQzPGPyBNuVjJV3cd6UiKtUtp6sNM77gWvzcCH+g==",
      license: "MIT",
      package: "ws",
      repository: "https://github.com/websockets/ws",
      source: "https://registry.npmjs.org/ws/-/ws-8.21.0.tgz",
      version: "8.21.0",
    });
    expect(license).toContain("Permission is hereby granted, free of charge");
    expect(notice).toContain("Version: 8.21.0");
    expect(notice).toContain("MIT");
  });

  it("keeps build scripts sealed and packages ws evidence on every target", async () => {
    const workspace = parse(await readFile(
      join(repositoryRoot, "pnpm-workspace.yaml"),
      "utf8",
    )) as { readonly allowBuilds: Record<string, boolean> };
    const builder = parse(await readFile(
      join(repositoryRoot, "electron-builder.yml"),
      "utf8",
    )) as {
      readonly extraResources: readonly { readonly from: string; readonly to: string }[];
    };
    const viteConfig = await import(pathToFileURL(electronViteConfig).href) as {
      readonly default: {
        readonly main: {
          readonly build: {
            readonly externalizeDeps: { readonly exclude: readonly string[] };
          };
        };
      };
    };

    expect(workspace.allowBuilds).toEqual({
      electron: true,
      "electron-winstaller": true,
      esbuild: true,
    });
    expect(builder.extraResources).toContainEqual({
      from: "../../resources/third-party/ws",
      to: "third-party/ws",
    });
    expect(viteConfig.default.main.build.externalizeDeps.exclude).toContain("ws");
  });

  it("ships only the reviewed tts-edge graph for direct ComfyUI Speech", async () => {
    const bundle = JSON.parse(await readFile(
      join(repositoryRoot, "resources", "workflows", "compiled", "comfyui", "tts-edge.json"),
      "utf8",
    ));

    expect(bundle.descriptor).toMatchObject({
      capabilities: ["speech"],
      digest: "7428cf5f6376ce915f5de20217a64b3986b372fa2730f7c74edc798b18805f85",
      model_id: "workflow-runtime",
      provider_id: "comfyui.local",
      supports_cancel: true,
      workflow_id: "tts-edge",
    });
    expect(bundle.outputs).toEqual([
      { media_kind: "audio", node_id: "4", output: "output" },
    ]);
    expect(bundle.graph["4"].class_type).toBe("SaveAudioMP3");
  });

  it("contains no legacy selector or raw Speech bypass in production", async () => {
    const source = await productionSource();

    expect(source).not.toContain("ONEPIX_SPEECH_ADAPTER");
    expect(source).not.toContain("comfyui-adapter.ts");
    expect(source).not.toMatch(/speech[\s\S]{0,160}\/api\/prompt/iu);
  });

  it("pins Edge Speech to the one closed origin without configurable credentials", async () => {
    const facade = await readFile(
      join(repositoryRoot, "apps", "desktop", "src", "utility", "speech", "edge-runtime.ts"),
      "utf8",
    );
    const runtime = await readFile(
      join(repositoryRoot, "packages", "node-engine", "src", "internal", "utility", "speech", "edge-runtime.ts"),
      "utf8",
    );
    const registration = await readFile(
      join(repositoryRoot, "packages", "provider-adapters", "src", "speech", "edge-registration.ts"),
      "utf8",
    );

    expect(facade.trim()).toBe(
      'export * from "../../../../../packages/node-engine/src/internal/utility/speech/edge-runtime.js";',
    );
    expect(runtime).toContain('const EDGE_ORIGIN = "https://speech.platform.bing.com";');
    expect(registration).toContain('const ENDPOINT_ORIGIN = "https://speech.platform.bing.com";');
    expect(runtime).not.toMatch(/process\.env|credential_ref|api[_-]?key/iu);
    expect(registration).toContain('parsed.credential_kind !== "none"');
    expect(registration).toContain("parsed.credential_ref !== undefined");
  });
});
