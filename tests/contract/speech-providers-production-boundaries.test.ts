import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable source inventories intentionally have no declarations.
import { PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/quality/provider-core/sensitive-source-policy.mjs";
// @ts-expect-error Executable source inventories intentionally have no declarations.
import { WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/workflow-providers/provider-source-paths.mjs";
// @ts-expect-error Executable source inventories intentionally have no declarations.
import { DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/direct-media-providers/provider-source-paths.mjs";
// @ts-expect-error Executable process policy intentionally has no declaration file.
import { isProviderCoreMediaRuntimeInvocationAllowed, isProviderCoreOwnedDirectoryScanInvocationAllowed, isProviderCoreQuickCreateElectronInvocationAllowed } from "../../scripts/quality/provider-core/network-policy.mjs";

// @ts-expect-error Executable audit runtime intentionally has no declaration file.
import { scanSpeechProvidersProductionSources } from "../../scripts/quality/speech-providers/audit.runtime.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const packagePolicyPath = join(repositoryRoot, "scripts", "quality", "speech-providers", "package-policy.mjs");
const sourcePathsModule = join(repositoryRoot, "scripts", "quality", "speech-providers", "provider-source-paths.mjs");
const legacyProjectName = ["Pixelle", "Video"].join("-");

interface SpeechProvidersPackagePolicy {
  readonly assertNoSpeechProvidersProductionMaterial: (path: string, bytes: Uint8Array) => void;
}

async function loadPackagePolicy(): Promise<SpeechProvidersPackagePolicy | undefined> {
  expect(existsSync(packagePolicyPath)).toBe(true);
  if (!existsSync(packagePolicyPath)) return undefined;
  return import(pathToFileURL(packagePolicyPath).href) as Promise<SpeechProvidersPackagePolicy>;
}

async function loadSpeechProvidersSourcePaths(): Promise<readonly string[]> {
  expect(existsSync(sourcePathsModule)).toBe(true);
  if (!existsSync(sourcePathsModule)) return [];
  const module = await import(pathToFileURL(sourcePathsModule).href) as {
    readonly SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS: readonly string[];
  };
  return module.SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS;
}

async function speechProductionFixture(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-speech-source-scan-")));
  try {
    for (const path of [
      "apps/desktop/src",
      "packages/provider-adapters/src",
      "packages/node-engine/src/internal/utility/speech",
      "packages/node-engine/src/internal/utility/standard",
    ]) {
      await mkdir(join(root, path), { recursive: true });
    }
    return root;
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}

describe("Speech providers production boundaries", () => {
  it.each([
    ["speech/edge-runtime.ts", "const EDGE_ORIGIN = 'https://speech.invalid';", /Edge Speech origin/iu],
    ["speech/edge-runtime.ts", "const selected = process.env.ONEPIX_SPEECH_ADAPTER;", /legacy Speech selector/iu],
    ["speech/edge-runtime.ts", "fetch('/api/prompt');", /raw ComfyUI Speech bypass/iu],
    ["speech/edge-runtime.ts", "import OpenAI from 'openai';", /vendor SDK/iu],
    ["speech/edge-runtime.ts", "const url = 'https://speech.invalid/audio?X-Amz-Signature=0123456789abcdef';", /signed URL/iu],
    ["assembly.ts", "createUtilityDeterministicSpeechAdapter();", /deterministic production Speech registration/iu],
  ])("rejects forbidden current node-engine source during the actual scan: %s / %s", async (path, source, message) => {
    const root = await speechProductionFixture();
    try {
      const target = join(root, "packages/node-engine/src/internal/utility", path);
      await writeFile(target, "export const currentSource = true;\n");
      await expect(scanSpeechProvidersProductionSources(root)).resolves.toBe("pass");
      await writeFile(target, source);
      await expect(scanSpeechProvidersProductionSources(root)).rejects.toThrow(message);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("scans the current closed Edge origin and fixture-only engine composition without rejecting them", async () => {
    const root = await speechProductionFixture();
    try {
      await writeFile(
        join(root, "packages/node-engine/src/internal/utility/speech/edge-runtime.ts"),
        'const EDGE_ORIGIN = "https://speech.platform.bing.com";\n',
      );
      await writeFile(
        join(root, "packages/node-engine/src/internal/utility/standard/services.ts"),
        "if (fixtureCapabilities?.speech) createUtilityDeterministicSpeechAdapter();\n",
      );
      await expect(scanSpeechProvidersProductionSources(root)).resolves.toBe("pass");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("bounded-scans current Speech production trees including node-engine", async () => {
    await expect(scanSpeechProvidersProductionSources(repositoryRoot)).resolves.toBe("pass");
  });

  it.each([
    ["apps/desktop/src/utility/index.ts", "const selected = process.env.ONEPIX_SPEECH_ADAPTER", /selector/iu],
    ["apps/desktop/src/utility/index.ts", "createUtilityDeterministicSpeechAdapter()", /deterministic/iu],
    ["apps/desktop/src/utility/speech/comfyui-adapter.ts", "fetch('/api/prompt')", /ComfyUI|bypass/iu],
    ["apps/desktop/src/utility/speech/edge-runtime.ts", "const EDGE_ORIGIN = 'https://speech.invalid'", /Edge Speech origin/iu],
    ["apps/desktop/src/utility/speech/edge-runtime.ts", "const credential = 'sk-proj-123456789012345678901234'", /key|secret/iu],
    ["apps/desktop/src/utility/speech/bridge.py", "print('production')", /Python/iu],
    [
      "out/main/runtime.js",
      [
        'import { readFile } from "node:fs/promises";',
        `readFile("../${legacyProjectName}/reference");`,
      ].join("\n"),
      /parent-directory/iu,
    ],
    ["apps/desktop/src/utility/speech/runtime.ts", "createTestOnlyProviderHttpGrant()", /test material/iu],
  ])("rejects forbidden Speech production material in %s", async (path, source, message) => {
    const policy = await loadPackagePolicy();
    if (policy === undefined) return;
    expect(() => policy.assertNoSpeechProvidersProductionMaterial(path, Buffer.from(source)))
      .toThrow(message);
  });

  it("allows the explicit fixture-only deterministic composition seam", async () => {
    const policy = await loadPackagePolicy();
    if (policy === undefined) return;
    expect(() => policy.assertNoSpeechProvidersProductionMaterial(
      "apps/desktop/src/utility/standard/services.ts",
      Buffer.from("if (fixtureCapabilities?.speech) createUtilityDeterministicSpeechAdapter();"),
    )).not.toThrow();
  });

  it("covers every executable provider-adapter source with one governed milestone", async () => {
    const sourceRoot = join(repositoryRoot, "packages", "provider-adapters", "src");
    const files = (await readdir(sourceRoot, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:mjs|ts)$/u.test(entry.name) && !/\.d\.(?:mts|ts)$/u.test(entry.name))
      .map((entry) => {
        const parent = entry.parentPath.slice(sourceRoot.length + 1).replaceAll("\\", "/");
        return `packages/provider-adapters/src/${parent === "" ? "" : `${parent}/`}${entry.name}`;
      })
      .sort();
    const governed = new Set([
      ...PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST,
      ...WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS,
      ...DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS,
      ...await loadSpeechProvidersSourcePaths(),
    ]);

    expect(files.filter((path) => !governed.has(path))).toEqual([]);
  });

  it("keeps every Speech providers gate entrypoint local-only", async () => {
    const paths = [
      "scripts/quality/speech-providers/audit.mjs",
      "scripts/quality/speech-providers/audit.runtime.mjs",
      "scripts/run-speech-providers-tests.mjs",
      "scripts/run-speech-providers-tests.runtime.mjs",
      "scripts/run-speech-providers-coverage.mjs",
      "scripts/run-speech-providers-repeat.mjs",
      "scripts/run-speech-providers-gate.mjs",
      "scripts/run-speech-providers-check.runtime.mjs",
    ];
    const source = (await Promise.all(paths.map((path) =>
      readFile(join(repositoryRoot, path), "utf8")
    ))).join("\n");

    expect(source).not.toMatch(/\bgh\b|git\s+push|workflow[_ -]?dispatch/iu);
    expect(source).not.toContain(`../${legacyProjectName}`);
  });

  it("allows only the closed Speech FFmpeg and ffprobe command shapes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-speech-providers-media-policy-"));
    try {
      const wav = join(root, "output.wav");
      const conversion = [
        "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
        "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", wav,
      ];
      const duration = [
        "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0", "-map", "0:a:0", "-f", "null", "-",
        "-progress", "pipe:1", "-nostats",
      ];
      const probe = [
        "-v", "error", "-show_entries",
        "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration",
        "-of", "json", "pipe:0",
      ];

      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", conversion)).toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", duration)).toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffprobe", probe)).toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...conversion.slice(0, 5),
        "https://speech.invalid/audio.wav",
        ...conversion.slice(6),
      ])).toBe(false);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [...conversion, "-y"]))
        .toBe(false);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffprobe", [
        ...probe.slice(0, -1),
        "https://speech.invalid/audio.wav",
      ])).toBe(false);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("allows only bounded segment encoding inside the owned onePix cache workspace", async () => {
    const playwrightRoot = join(repositoryRoot, "test-results", "playwright");
    await mkdir(playwrightRoot, { recursive: true });
    const outputRoot = await mkdtemp(join(playwrightRoot, "speech-providers-media-policy-"));
    try {
      const workspace = join(
        outputRoot,
        "quick-create-profile",
        "home",
        ".onepix",
        "cache",
        "media",
        "media-task-00000000-0000-4000-8000-000000000001",
      );
      const inputs = join(workspace, "inputs");
      const candidate = join(
        workspace,
        "candidate-00000000-0000-4000-8000-000000000002",
      );
      await mkdir(inputs, { recursive: true });
      await mkdir(candidate, { recursive: true });
      const visual = join(inputs, "000-visual.png");
      const speech = join(inputs, "001-speech.audio");
      const output = join(candidate, "output.mp4");
      await writeFile(visual, "visual");
      await writeFile(speech, "speech");
      const segment = [
        "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-i", visual,
        "-i", speech, "-t", "1.083", "-map", "0:v:0", "-map", "1:a:0",
        "-vf", "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
        "-af", "aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,apad",
        "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-pix_fmt", "yuv420p",
        "-r", "30", "-c:a", "aac", "-ar", "48000", "-ac", "1",
        "-movflags", "+faststart", output,
      ];
      const context = { phase: "e2e", repositoryRoot };

      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", segment, context)).toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...segment.slice(0, 11), "7200.001", ...segment.slice(12),
      ], context)).toBe(false);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...segment.slice(0, 11), "1e3", ...segment.slice(12),
      ], context)).toBe(false);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...segment.slice(0, -1), join(workspace, "output.mp4"),
      ], context)).toBe(false);

      const video = join(inputs, "002-video.mp4");
      const music = join(inputs, "003-music.media");
      await writeFile(video, "video");
      await writeFile(music, "music");
      const mixFilter = "[0:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=1.083,asetpts=PTS-STARTPTS[base];[1:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,volume=0.2[music];[base][music]amix=inputs=2:duration=first:dropout_transition=0,atrim=duration=1.083[a]";
      const bgm = [
        "-hide_banner", "-loglevel", "error", "-y", "-i", video,
        "-stream_loop", "-1", "-i", music,
        "-filter_complex", mixFilter,
        "-map", "0:v:0", "-map", "[a]", "-t", "1.083",
        "-c:v", "copy", "-c:a", "aac", "-ar", "48000", "-ac", "2",
        "-movflags", "+faststart", output,
      ];
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", bgm, context)).toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...bgm.slice(0, 11), mixFilter.replace("volume=0.2", "volume=1"), ...bgm.slice(12),
      ], context)).toBe(false);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...bgm.slice(0, 17), "1.084", ...bgm.slice(18),
      ], context)).toBe(false);

      await writeFile(output, "candidate video");
      const candidateProbe = [
        "-v", "error", "-show_entries",
        "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration",
        "-of", "json", output,
      ];
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffprobe", candidateProbe, context))
        .toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffprobe", [
        ...candidateProbe.slice(0, -1), join(candidate, "other.mp4"),
      ], context)).toBe(false);
    } finally {
      await rm(outputRoot, { force: true, recursive: true });
    }
  });

  it("allows media only inside the home-isolated onePix cache workspace", async () => {
    const playwrightRoot = join(repositoryRoot, "test-results", "playwright");
    await mkdir(playwrightRoot, { recursive: true });
    const outputRoot = await mkdtemp(join(
      playwrightRoot,
      "speech-providers-home-media-policy-",
    ));
    try {
      const workspace = join(
        outputRoot,
        "quick-create-named-llm",
        "home",
        ".onepix",
        "cache",
        "media",
        "media-task-00000000-0000-4000-8000-000000000001",
      );
      const inputs = join(workspace, "inputs");
      const candidate = join(
        workspace,
        "candidate-00000000-0000-4000-8000-000000000002",
      );
      await mkdir(inputs, { recursive: true });
      await mkdir(candidate, { recursive: true });
      const visual = join(inputs, "000-visual.png");
      const speech = join(inputs, "001-speech.audio");
      const output = join(candidate, "output.mp4");
      await writeFile(visual, "visual");
      await writeFile(speech, "speech");
      const segment = [
        "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-i", visual,
        "-i", speech, "-t", "1.083", "-map", "0:v:0", "-map", "1:a:0",
        "-vf", "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
        "-af", "aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,apad",
        "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-pix_fmt", "yuv420p",
        "-r", "30", "-c:a", "aac", "-ar", "48000", "-ac", "1",
        "-movflags", "+faststart", output,
      ];
      const context = { phase: "e2e", repositoryRoot };

      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", segment, context))
        .toBe(true);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", segment.map((value) =>
        value.replace(join(".onepix", "cache"), join(".onepix", "data"))
      ), context)).toBe(false);
      expect(isProviderCoreMediaRuntimeInvocationAllowed("ffmpeg", [
        ...segment.slice(0, -1),
        output.replace("quick-create-named-llm", "quick-create-unapproved"),
      ], context)).toBe(false);
    } finally {
      await rm(outputRoot, { force: true, recursive: true });
    }
  });

  it("allows only the exact bounded directory scan inside an owned onePix workspace", async () => {
    const playwrightRoot = join(repositoryRoot, "test-results", "playwright");
    await mkdir(playwrightRoot, { recursive: true });
    const outputRoot = await mkdtemp(join(
      playwrightRoot,
      "e2e-quick-create.electron-directory-scan-",
    ));
    const outside = await mkdtemp(join(tmpdir(), "onepix-directory-scan-outside-"));
    try {
      const workspace = join(
        outputRoot,
        "quick-create-profile",
        "home",
        ".onepix",
        "data",
        "workspace",
      );
      const nested = join(workspace, "nested");
      const linked = join(workspace, "linked");
      await mkdir(nested, { recursive: true });
      await symlink(outside, linked);
      const script = [
        "const fs=require('node:fs');",
        "const first=fs.statSync('.');",
        "fs.writeSync(1,JSON.stringify({dev:String(first.dev),ino:String(first.ino)})+'\\n');",
        "const directory=fs.opendirSync('.');let count=0;let entry;",
        "while((entry=directory.readSync())!==null){",
        "if(++count>5000){directory.closeSync();process.exit(76);}",
        "fs.writeSync(1,JSON.stringify(entry.name)+'\\n');}",
        "directory.closeSync();",
        "const second=fs.statSync('.');",
        "if(first.dev!==second.dev||first.ino!==second.ino)process.exit(75);",
      ].join("");
      const environment = Object.freeze({
        ONEPIX_PROVIDER_CORE_NETWORK_SESSION: "directory-scan-session",
        PATH: process.env.PATH ?? "",
      });
      const context = Object.freeze({
        environment,
        phase: "e2e",
        repositoryRoot,
      });
      const options = Object.freeze({
        cwd: nested,
        encoding: "utf8",
        env: Object.freeze({ ...environment, ELECTRON_RUN_AS_NODE: "1" }),
        maxBuffer: 2 * 1_024 * 1_024,
        timeout: 30_000,
      });

      expect(isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        ["-e", script],
        options,
      )).toBe(true);
      expect(isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        ["-e", `${script} `],
        options,
      )).toBe(false);
      expect(isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        ["-e", script],
        { ...options, cwd: outside },
      )).toBe(false);
      expect(isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        ["-e", script],
        { ...options, cwd: linked },
      )).toBe(false);
      expect(isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        ["-e", script],
        { ...options, maxBuffer: options.maxBuffer + 1 },
      )).toBe(false);
      expect(isProviderCoreOwnedDirectoryScanInvocationAllowed(
        context,
        ["-e", script],
        { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: "0" } },
      )).toBe(false);
    } finally {
      await rm(outputRoot, { force: true, recursive: true });
      await rm(outside, { force: true, recursive: true });
    }
  });

  it("allows only the owned Quick Create Electron E2E profile", async () => {
    const playwrightRoot = join(repositoryRoot, "test-results", "playwright");
    await mkdir(playwrightRoot, { recursive: true });
    const profile = await mkdtemp(join(playwrightRoot, "speech-providers-electron-policy-"));
    const ownedProfileParent = await mkdtemp(join(playwrightRoot, "speech-providers-electron-owned-target-"));
    const ownedProfile = join(ownedProfileParent, "profile");
    const profileParentAlias = `${ownedProfileParent}-alias-parent`;
    const aliasRoot = await mkdtemp(join(tmpdir(), "onepix-speech-providers-electron-alias-"));
    const appAlias = join(aliasRoot, "desktop");
    const cwdAlias = join(aliasRoot, "repository");
    await mkdir(ownedProfile);
    await symlink(
      ownedProfileParent,
      profileParentAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    await symlink(
      join(repositoryRoot, "apps", "desktop"),
      appAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    await symlink(
      repositoryRoot,
      cwdAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    try {
      const args = [
        "--inspect=0",
        "--remote-debugging-port=0",
        "--force-color-profile=srgb",
        "--lang=en-US",
        join(repositoryRoot, "apps", "desktop"),
        `--user-data-dir=${profile}`,
      ];
      const context = { phase: "e2e", repositoryRoot };
      const options = {
        cwd: repositoryRoot,
        env: {
          ONEPIX_E2E_TEST_MODE: "1",
          ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
        },
      };

      expect(isProviderCoreQuickCreateElectronInvocationAllowed(context, args, options)).toBe(true);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 3), ...args.slice(4)],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 3), "--lang=zh-CN", ...args.slice(4)],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 2), args[3], args[2], ...args.slice(4)],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 5), "--disable-gpu", args[5]],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 4), join(repositoryRoot, "apps"), ...args.slice(5)],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 5), `--user-data-dir=${tmpdir()}`],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 5), `--user-data-dir=${join(profileParentAlias, "profile")}`],
        options,
      )).toBe(false);
      expect.soft(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 4), appAlias, ...args.slice(5)],
        options,
      )).toBe(false);
      expect.soft(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        args,
        { ...options, cwd: cwdAlias },
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        { ...context, phase: "desktop-build" },
        args,
        options,
      )).toBe(false);
    } finally {
      await rm(profile, { force: true, recursive: true });
      await rm(profileParentAlias, { force: true, recursive: true });
      await rm(ownedProfileParent, { force: true, recursive: true });
      await rm(aliasRoot, { force: true, recursive: true });
    }
  });

  it("allows only the home-isolated Quick Create Electron fixture roots", async () => {
    const playwrightRoot = join(repositoryRoot, "test-results", "playwright");
    await mkdir(playwrightRoot, { recursive: true });
    const storageRoot = await mkdtemp(join(
      playwrightRoot,
      "speech-providers-home-isolated-electron-",
    ));
    const fixture = join(
      repositoryRoot,
      "tests",
      "e2e",
      "fixtures",
      "onepix-home-electron-main.cjs",
    );
    const externalRoot = await mkdtemp(join(
      tmpdir(),
      "onepix-speech-providers-home-isolated-external-",
    ));
    const home = join(storageRoot, "home");
    const userData = join(storageRoot, "electron-user-data");
    try {
      const args = [
        "--inspect=0",
        "--remote-debugging-port=0",
        "--force-color-profile=srgb",
        "--lang=en-US",
        fixture,
        home,
        userData,
      ];
      const context = { phase: "e2e", repositoryRoot };
      const options = {
        cwd: repositoryRoot,
        env: {
          ONEPIX_E2E_TEST_MODE: "1",
          ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
        },
      };

      expect(isProviderCoreQuickCreateElectronInvocationAllowed(context, args, options))
        .toBe(true);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 5), args[6], args[5]],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 5), join(tmpdir(), "home"), join(tmpdir(), "electron-user-data")],
        options,
      )).toBe(false);
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(
        context,
        [...args.slice(0, 4), join(repositoryRoot, "package.json"), ...args.slice(5)],
        options,
      )).toBe(false);
      await symlink(externalRoot, home, process.platform === "win32" ? "junction" : "dir");
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(context, args, options))
        .toBe(false);
      await rm(home, { force: true });
      await symlink(externalRoot, userData, process.platform === "win32" ? "junction" : "dir");
      expect(isProviderCoreQuickCreateElectronInvocationAllowed(context, args, options))
        .toBe(false);
    } finally {
      await rm(storageRoot, { force: true, recursive: true });
      await rm(externalRoot, { force: true, recursive: true });
    }
  });
});
