import { runtimeDecoders, runtimeEncoders, runtimeFilters, runtimeVerifiedFormats } from "../src/node/runtime-capabilities.js";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import * as browserMedia from "@onepix/media";
import {
  FfmpegRuntimeError,
  FfmpegRuntimeResolver,
  loadFfmpegRuntimeManifest,
  verifyFfmpegRuntime,
  type FfmpegRuntimeManifestRecord,
  type RuntimeProcessRequest,
  type RuntimeTarget,
  type RuntimeVerificationProbes,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import { createVerifyRuntimeContext, parseVerifyArguments } from "../../../scripts/verify-ffmpeg-runtime.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const execFileAsync = promisify(execFile);
const manifestPath = join(
  repositoryRoot,
  "resources",
  "runtime",
  "ffmpeg",
  "manifest.json",
);
const configuration = "--enable-gpl --enable-libx264 --enable-static";
const ffmpegDigest = "a".repeat(64);
const ffprobeDigest = "b".repeat(64);

function manifestRecord(
  target: RuntimeTarget = "darwin-x64",
): FfmpegRuntimeManifestRecord {
  const suffix = target === "win32-x64" ? ".exe" : "";
  return {
    capabilities: {
      decoders: runtimeDecoders,
      encoders: runtimeEncoders,
      ffprobeJson: true,
      filters: runtimeFilters,
      inputs: ["image2", "f32le", "jpeg_pipe", "webp_pipe"],
    },
    configuration,
    configurationSha256: "c".repeat(64),
    executables: {
      ffmpeg: { name: `ffmpeg${suffix}`, sha256: ffmpegDigest },
      ffprobe: { name: `ffprobe${suffix}`, sha256: ffprobeDigest },
    },
    ffmpegVersion: "8.0.1",
    ffprobeVersion: "8.0.1",
  };
}

function architectureBytes(target: RuntimeTarget): Buffer {
  if (target.startsWith("darwin-")) {
    const bytes = Buffer.alloc(64);
    bytes.writeUInt32LE(0xfeedfacf, 0);
    bytes.writeUInt32LE(target === "darwin-x64" ? 0x01000007 : 0x0100000c, 4);
    return bytes;
  }
  const bytes = Buffer.alloc(128);
  bytes.write("MZ", 0, "ascii");
  bytes.writeUInt32LE(64, 0x3c);
  bytes.write("PE\0\0", 64, "ascii");
  bytes.writeUInt16LE(0x8664, 68);
  return bytes;
}

const encoderOutput = `
Encoders:
 V..... libx264              H.264
 A..... aac                  AAC
 A..... pcm_f32le            PCM
 V..... png                  PNG
 V..... rawvideo             raw video
`;
const decoderOutput = `
Decoders:
 V..... h264                 H.264
 A..... aac                  AAC
 V..... png                  PNG
 V..... mjpeg                JPEG
 V..... webp                 WebP
 A..... pcm_f32le            PCM
 A..... pcm_s16le            PCM
`;
const filterOutput = `Filters:\n${runtimeFilters.map(name => ` ... ${name} V->V`).join("\n")}\n`;
const formatOutput = `
File formats:
 DE  mov,mp4,m4a,3gp,3g2,mj2 QuickTime / MOV
 D   image2                  image2 sequence
 DE  f32le                   PCM
  E  rawvideo                raw video
 D   jpeg_pipe               JPEG
 D   webp_pipe               WebP
`;
const probeOutput = JSON.stringify({
  format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [
    {
      codec_name: "h264",
      codec_type: "video",
      height: 16,
      nb_frames: "1",
      width: 16,
    },
  ],
});

interface ProbeHarness {
  calls: RuntimeProcessRequest[];
  probes: RuntimeVerificationProbes;
  removed: string[];
}

function probeHarness(
  target: RuntimeTarget = "darwin-x64",
  overrides: Partial<RuntimeVerificationProbes> = {},
): ProbeHarness {
  const calls: RuntimeProcessRequest[] = [];
  const removed: string[] = [];
  const ffmpegName = manifestRecord(target).executables.ffmpeg.name;
  const ffprobeName = manifestRecord(target).executables.ffprobe.name;
  const probes: RuntimeVerificationProbes = {
    digest: async (path) =>
      basename(path) === ffmpegName ? ffmpegDigest : ffprobeDigest,
    queryExtendedAttributes: async () => "",
    listDirectory: async () => [
      { isFile: true, name: ffmpegName },
      { isFile: true, name: ffprobeName },
      { isFile: true, name: "manifest.json" },
    ],
    makeTemporaryDirectory: async () => "/private/tmp/onepix-runtime-secret",
    readArchitecture: async () => architectureBytes(target),
    removeTemporaryDirectory: async (path) => {
      removed.push(path);
    },
    run: async (request) => {
      calls.push(request);
      const selector = request.argv.find((argument) =>
        ["-version", "-encoders", "-decoders", "-filters", "-formats"].includes(argument),
      );
      if (selector === "-version") {
        const executableName = basename(request.executable).replace(/\.exe$/u, "");
        return {
          stderr: "",
          stdout: `${executableName} version 8.0.1\nconfiguration: ${configuration}\n`,
        };
      }
      if (selector === "-encoders") {
        return { stderr: "", stdout: encoderOutput };
      }
      if (selector === "-decoders") {
        return { stderr: "", stdout: decoderOutput };
      }
      if (selector === "-filters") {
        return { stderr: "", stdout: filterOutput };
      }
      if (selector === "-formats") {
        return { stderr: "", stdout: formatOutput };
      }
      if (basename(request.executable) === ffprobeName) {
        return { stderr: "", stdout: probeOutput };
      }
      return { stderr: "", stdout: "" };
    },
    stat: async (path) =>
      path === "/runtime"
        ? {
            isDirectory: true,
            isFile: false,
            isSymbolicLink: false,
            mode: 0o040755,
          }
        : {
            isDirectory: false,
            isFile: true,
            isSymbolicLink: false,
            mode: 0o100755,
          },
    ...overrides,
  };
  return { calls, probes, removed };
}

function verificationInput(target: RuntimeTarget = "darwin-x64") {
  const suffix = target === "win32-x64" ? ".exe" : "";
  return {
    ffmpegPath: `/runtime/ffmpeg${suffix}`,
    ffprobePath: `/runtime/ffprobe${suffix}`,
    manifest: manifestRecord(target),
    provider: "development-cache" as const,
    runtimeRoot: "/runtime",
    target,
  };
}

function verifiedFixture(): VerifiedFfmpegRuntime {
  return Object.freeze({
    ffmpegPath: "/verified/ffmpeg",
    ffprobePath: "/verified/ffprobe",
    metadata: Object.freeze({
      capabilities: Object.freeze({
        decoders: runtimeDecoders, encoders: runtimeEncoders, ffprobeJson: true,
        filters: runtimeFilters, formats: runtimeVerifiedFormats,
      }),
      ffmpegVersion: "8.0.1",
      ffprobeVersion: "8.0.1",
      provider: "development-cache",
      target: "darwin-x64",
    }),
  });
}

describe("FfmpegRuntimeResolver", () => {
  it("resolves a packaged runtime exclusively below process.resourcesPath", async () => {
    const resourcesPath = "/Applications/onePix.app/Contents/Resources";
    const runtimeRoot = join(resourcesPath, "ffmpeg");
    const verify = vi.fn(async () => verifiedFixture());
    const resolver = new FfmpegRuntimeResolver({
      loadManifestRecord: async () => manifestRecord(),
      verify,
    });

    await resolver.resolve({
      env: { PATH: "/malicious/path" },
      isPackaged: true,
      resourcesPath,
      target: "darwin-x64",
    });

    expect(verify).toHaveBeenCalledWith(
      {
        ffmpegPath: join(runtimeRoot, "ffmpeg"),
        ffprobePath: join(runtimeRoot, "ffprobe"),
        manifest: manifestRecord(),
        provider: "packaged",
        runtimeRoot,
        target: "darwin-x64",
      },
      undefined,
    );
  });

  it("resolves development to the repository provisioned cache", async () => {
    const developmentRoot = "/work/onePix";
    const runtimeRoot = join(developmentRoot, ".cache", "ffmpeg", "darwin-x64");
    const verify = vi.fn(async () => verifiedFixture());
    const resolver = new FfmpegRuntimeResolver({
      loadManifestRecord: async () => manifestRecord(),
      verify,
    });

    await resolver.resolve({
      env: {},
      isPackaged: false,
      repositoryRoot: developmentRoot,
      target: "darwin-x64",
    });

    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        ffmpegPath: join(runtimeRoot, "ffmpeg"),
        ffprobePath: join(runtimeRoot, "ffprobe"),
        provider: "development-cache",
        runtimeRoot,
      }),
      undefined,
    );
  });

  it("requires an explicit repository root for development resolution", async () => {
    const loadManifestRecord = vi.fn(async () => manifestRecord());
    const verify = vi.fn(async () => verifiedFixture());
    const resolver = new FfmpegRuntimeResolver({ loadManifestRecord, verify });
    const invalidContext = {
      env: {},
      isPackaged: false,
      target: "darwin-x64",
    } as unknown as Parameters<FfmpegRuntimeResolver["resolve"]>[0];

    await expect(resolver.resolve(invalidContext)).rejects.toMatchObject({
      code: "FFMPEG_RUNTIME_CONTEXT_INVALID",
    });
    expect(loadManifestRecord).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it("accepts development overrides only when both paths are absolute", async () => {
    const verify = vi.fn(async () => verifiedFixture());
    const resolver = new FfmpegRuntimeResolver({
      loadManifestRecord: async () => manifestRecord(),
      verify,
    });

    await resolver.resolve({
      env: {
        ONEPIX_DEV_FFMPEG: "/opt/reviewed/ffmpeg",
        ONEPIX_DEV_FFPROBE: "/opt/reviewed/ffprobe",
      },
      isPackaged: false,
      repositoryRoot: "/work/onePix",
      target: "darwin-x64",
    });

    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        ffmpegPath: "/opt/reviewed/ffmpeg",
        ffprobePath: "/opt/reviewed/ffprobe",
        provider: "development-override",
        runtimeRoot: null,
      }),
      undefined,
    );
  });

  it.each([
    [{ ONEPIX_DEV_FFMPEG: "/opt/ffmpeg" }],
    [{ ONEPIX_DEV_FFPROBE: "/opt/ffprobe" }],
    [{ ONEPIX_DEV_FFMPEG: "ffmpeg", ONEPIX_DEV_FFPROBE: "/opt/ffprobe" }],
    [{ ONEPIX_DEV_FFMPEG: "/opt/ffmpeg", ONEPIX_DEV_FFPROBE: "ffprobe" }],
  ])("rejects incomplete or relative development overrides", async (env) => {
    const verify = vi.fn(async () => verifiedFixture());
    const resolver = new FfmpegRuntimeResolver({
      loadManifestRecord: async () => manifestRecord(),
      verify,
    });

    await expect(
      resolver.resolve({
        env,
        isPackaged: false,
        repositoryRoot: "/work/onePix",
        target: "darwin-x64",
      }),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_OVERRIDE_INVALID" });
    expect(verify).not.toHaveBeenCalled();
  });

  it.each(["linux-x64", "darwin-ia32", "win32-arm64"])(
    "rejects unsupported target %s",
    async (target) => {
      const resolver = new FfmpegRuntimeResolver({
        loadManifestRecord: async () => manifestRecord(),
      });
      await expect(
        resolver.resolve({
          env: {},
          isPackaged: false,
          repositoryRoot: "/work/onePix",
          target,
        }),
      ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_UNSUPPORTED_TARGET" });
    },
  );

  it("does not search PATH when a packaged executable is missing", async () => {
    const resourcesPath = "/packaged";
    const runtimeRoot = join(resourcesPath, "ffmpeg");
    const harness = probeHarness("darwin-x64", {
      stat: async (path) => {
        if (path === runtimeRoot) {
          return {
            isDirectory: true,
            isFile: false,
            isSymbolicLink: false,
            mode: 0o040755,
          };
        }
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    });
    const resolver = new FfmpegRuntimeResolver({
      loadManifestRecord: async () => manifestRecord(),
      verificationProbes: harness.probes,
    });

    await expect(
      resolver.resolve({
        env: { PATH: "/tmp/fake-system-binary" },
        isPackaged: true,
        resourcesPath,
        target: "darwin-x64",
      }),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_FILE_INVALID" });
    expect(harness.calls).toHaveLength(0);
  });

  it("cannot mask a corrupt packaged manifest with a valid external override", async () => {
    const resourcesPath = "/Applications/onePix.app/Contents/Resources";
    const packagedManifest = join(resourcesPath, "ffmpeg", "manifest.json");
    const externalManifest = "/opt/reviewed/manifest.json";
    const loadManifestRecord = vi.fn(
      async (path: string): Promise<FfmpegRuntimeManifestRecord> => {
        if (path === packagedManifest) {
          throw new FfmpegRuntimeError(
            "FFMPEG_RUNTIME_MANIFEST_INVALID",
            "The reviewed media runtime manifest is invalid",
          );
        }
        if (path === externalManifest) {
          return manifestRecord();
        }
        throw new Error("unexpected manifest path");
      },
    );
    const verify = vi.fn(async () => verifiedFixture());
    const resolver = new FfmpegRuntimeResolver({ loadManifestRecord, verify });

    await expect(
      resolver.resolve({
        isPackaged: true,
        manifestPath: externalManifest,
        resourcesPath,
        target: "darwin-x64",
      }),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_MANIFEST_INVALID" });
    expect(loadManifestRecord).toHaveBeenCalledTimes(1);
    expect(loadManifestRecord).toHaveBeenCalledWith(
      packagedManifest,
      "darwin-x64",
    );
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("runtime manifest", () => {
  it("loads the exact reviewed Task 6 digests and deeply freezes the record", async () => {
    const manifest = await loadFfmpegRuntimeManifest(manifestPath, "darwin-x64");

    expect(manifest.executables).toEqual({
      ffmpeg: {
        name: "ffmpeg",
        sha256: "0d9a45766a11804a598731e95b9bf1bc4306850150073e394bb63be8bed50add",
      },
      ffprobe: {
        name: "ffprobe",
        sha256: "a947a809f107721a61c643b24e5253e246f946057f4cde51fdbe48af232311d3",
      },
    });
    expect(manifest.configurationSha256).toBe(
      "326546e279467fab9cae63b0e0e7c998d86524900b21f6b797da3982b9ad10f4",
    );
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.executables)).toBe(true);
    expect(Object.isFrozen(manifest.capabilities.filters)).toBe(true);
  });

  it("loads the strict single-target manifest subset packaged with FFmpeg", async () => {
    const source = JSON.parse(await readFile(manifestPath, "utf8")) as {
      ffmpegVersion: string;
      schemaVersion: number;
      targets: Record<string, unknown>;
    };
    const subset = {
      ffmpegVersion: source.ffmpegVersion,
      record: source.targets["darwin-x64"],
      schemaVersion: source.schemaVersion,
      target: "darwin-x64",
    };

    const manifest = await loadFfmpegRuntimeManifest(
      "/Applications/onePix.app/Contents/Resources/ffmpeg/manifest.json",
      "darwin-x64",
      async () => JSON.stringify(subset),
    );

    expect(manifest.executables.ffmpeg.sha256).toBe(
      "0d9a45766a11804a598731e95b9bf1bc4306850150073e394bb63be8bed50add",
    );
    expect(Object.isFrozen(manifest)).toBe(true);
  });

  it("rejects malformed, mixed, and wrong-target packaged manifest subsets", async () => {
    const source = JSON.parse(await readFile(manifestPath, "utf8")) as {
      ffmpegVersion: string;
      schemaVersion: number;
      targets: Record<string, unknown>;
    };
    const validSubset = {
      ffmpegVersion: source.ffmpegVersion,
      record: source.targets["darwin-x64"],
      schemaVersion: source.schemaVersion,
      target: "darwin-x64",
    };
    const invalidSubsets: unknown[] = [
      { ...validSubset, target: "darwin-arm64" },
      { ...validSubset, targets: source.targets },
      { ...validSubset, unexpected: true },
      {
        ffmpegVersion: source.ffmpegVersion,
        schemaVersion: source.schemaVersion,
        target: "darwin-x64",
      },
    ];

    for (const subset of invalidSubsets) {
      await expect(
        loadFfmpegRuntimeManifest(
          "/Applications/onePix.app/Contents/Resources/ffmpeg/manifest.json",
          "darwin-x64",
          async () => JSON.stringify(subset),
        ),
      ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_MANIFEST_INVALID" });
    }
  });

  it.each(["executable digest", "configuration"])(
    "rejects a manifest that changes the reviewed Task 6 %s",
    async (tamper) => {
      const value = JSON.parse(await readFile(manifestPath, "utf8")) as {
        targets: Record<
          string,
          {
            configuration: string;
            configurationSha256: string;
            executables: { ffmpeg: { sha256: string } };
          }
        >;
      };
      const record = value.targets["darwin-x64"]!;
      if (tamper === "executable digest") {
        record.executables.ffmpeg.sha256 = "d".repeat(64);
      } else {
        record.configuration = "--enable-gpl --enable-libx264 --tampered";
        record.configurationSha256 = (
          await import("node:crypto")
        ).createHash("sha256").update(record.configuration).digest("hex");
      }

      await expect(
        loadFfmpegRuntimeManifest(
          "/redacted/manifest.json",
          "darwin-x64",
          async () => JSON.stringify(value),
        ),
      ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_MANIFEST_INVALID" });
    },
  );

  it("redacts manifest read and parse failures", async () => {
    const secret = "/Users/private/customer/runtime/manifest.json";
    await expect(
      loadFfmpegRuntimeManifest(secret, "darwin-x64", async () => {
        throw new Error(`cannot read ${secret}?token=secret`);
      }),
    ).rejects.not.toThrow(secret);
  });
});

describe("verifyFfmpegRuntime", () => {
  it.each(["inspection", "capability"])("joins pending %s probes before rejecting verification", async stage => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const defaults = probeHarness("darwin-x64");
    const harness = probeHarness("darwin-x64", stage === "inspection" ? {
      digest: async () => { throw Error("digest probe failed"); },
      readArchitecture: async path => {
        started.resolve();
        await gate.promise;
        return defaults.probes.readArchitecture(path);
      },
    } : {
      run: async request => {
        if (request.argv.includes("-encoders")) throw Error("encoder probe failed");
        if (request.argv.includes("-filters")) {
          started.resolve();
          await gate.promise;
        }
        return defaults.probes.run(request);
      },
    });
    let settled = false;
    const result = verifyFfmpegRuntime(verificationInput(), harness.probes)
      .catch((error: unknown) => error).finally(() => { settled = true; });
    try {
      await Promise.race([started.promise, result]);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
    } finally {
      gate.resolve();
      await result;
    }
    expect(await result).toMatchObject({
      code: stage === "inspection" ? "FFMPEG_RUNTIME_FILE_INVALID" : "FFMPEG_RUNTIME_PROCESS_FAILED",
    });
    expect(harness.removed).toEqual([]);
  });

  it.each<RuntimeTarget>(["darwin-x64", "darwin-arm64", "win32-x64"])(
    "verifies target architecture and all runtime capabilities for %s",
    async (target) => {
      const harness = probeHarness(target);
      const verified = await verifyFfmpegRuntime(
        verificationInput(target),
        harness.probes,
      );

      expect(verified).toEqual({
        ffmpegPath: verificationInput(target).ffmpegPath,
        ffprobePath: verificationInput(target).ffprobePath,
        metadata: {
          capabilities: {
            decoders: runtimeDecoders,
            encoders: runtimeEncoders,
            ffprobeJson: true,
            filters: runtimeFilters,
            formats: runtimeVerifiedFormats,
          },
          ffmpegVersion: "8.0.1",
          ffprobeVersion: "8.0.1",
          provider: "development-cache",
          target,
        },
      });
      expect(Object.keys(verified.metadata).sort()).toEqual([
        "capabilities",
        "ffmpegVersion",
        "ffprobeVersion",
        "provider",
        "target",
      ]);
      expect(Object.isFrozen(verified)).toBe(true);
      expect(Object.isFrozen(verified.metadata)).toBe(true);
      expect(Object.isFrozen(verified.metadata.capabilities)).toBe(true);
      expect(Object.isFrozen(verified.metadata.capabilities.filters)).toBe(true);
      expect(harness.removed).toEqual(["/private/tmp/onepix-runtime-secret"]);

      for (const call of harness.calls) {
        expect(Array.isArray(call.argv)).toBe(true);
        expect(call.shell).toBe(false);
        expect(call.timeoutMs).toBeGreaterThan(0);
        expect(call.maxOutputBytes).toBeGreaterThan(0);
        expect(call.env.PATH).toBeUndefined();
      }
      expect(harness.calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ argv: expect.arrayContaining(["-version"]) }),
          expect.objectContaining({ argv: expect.arrayContaining(["-encoders"]) }),
          expect.objectContaining({ argv: expect.arrayContaining(["-decoders"]) }),
          expect.objectContaining({ argv: expect.arrayContaining(["-filters"]) }),
          expect.objectContaining({ argv: expect.arrayContaining(["-formats"]) }),
          expect.objectContaining({
            argv: expect.arrayContaining(["-frames:v", "1", "-c:v", "libx264"]),
          }),
          expect.objectContaining({
            argv: expect.arrayContaining(["-of", "json", "-show_streams"]),
          }),
        ]),
      );
    },
  );

  it("rejects an unexpected executable inventory", async () => {
    const harness = probeHarness("darwin-x64", {
      listDirectory: async () => [
        { isFile: true, name: "ffmpeg" },
        { isFile: true, name: "ffplay" },
        { isFile: true, name: "ffprobe" },
        { isFile: true, name: "manifest.json" },
      ],
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_INVENTORY_INVALID" });
  });

  it("lstats a real owned runtime directory before inventory enumeration", async () => {
    const events: string[] = [];
    const harness = probeHarness("darwin-x64", {
      listDirectory: async (path) => {
        events.push(`list:${path}`);
        return [
          { isFile: true, name: "ffmpeg" },
          { isFile: true, name: "ffprobe" },
          { isFile: true, name: "manifest.json" },
        ];
      },
      stat: async (path) => {
        events.push(`stat:${path}`);
        return path === "/runtime"
          ? {
              isDirectory: true,
              isFile: false,
              isSymbolicLink: false,
              mode: 0o040755,
            }
          : {
              isDirectory: false,
              isFile: true,
              isSymbolicLink: false,
              mode: 0o100755,
            };
      },
    });

    await verifyFfmpegRuntime(verificationInput(), harness.probes);

    expect(events.slice(0, 2)).toEqual(["stat:/runtime", "list:/runtime"]);
  });

  it("rejects an owned runtime root that is a symlink before listing it", async () => {
    const listDirectory = vi.fn(async () => [
      { isFile: true, name: "ffmpeg" },
      { isFile: true, name: "ffprobe" },
      { isFile: true, name: "manifest.json" },
    ]);
    const harness = probeHarness("darwin-x64", {
      listDirectory,
      stat: async (path) =>
        path === "/runtime"
          ? {
              isDirectory: true,
              isFile: false,
              isSymbolicLink: true,
              mode: 0o120755,
            }
          : {
              isDirectory: false,
              isFile: true,
              isSymbolicLink: false,
              mode: 0o100755,
            },
    });

    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_INVENTORY_INVALID" });
    expect(listDirectory).not.toHaveBeenCalled();
  });

  it("rejects a non-regular executable", async () => {
    const harness = probeHarness("darwin-x64", {
      stat: async (path) =>
        path === "/runtime"
          ? {
              isDirectory: true,
              isFile: false,
              isSymbolicLink: false,
              mode: 0o040755,
            }
          : {
              isDirectory: false,
              isFile: basename(path) !== "ffprobe",
              isSymbolicLink: false,
              mode: 0o100755,
            },
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_FILE_INVALID" });
  });

  it("keeps child executable symlinks rejected", async () => {
    const harness = probeHarness("darwin-x64", {
      stat: async (path) =>
        path === "/runtime"
          ? {
              isDirectory: true,
              isFile: false,
              isSymbolicLink: false,
              mode: 0o040755,
            }
          : {
              isDirectory: false,
              isFile: basename(path) === "ffmpeg",
              isSymbolicLink: basename(path) === "ffprobe",
              mode: 0o120755,
            },
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_FILE_INVALID" });
  });

  it("rejects a mismatched executable digest", async () => {
    const harness = probeHarness("darwin-x64", {
      digest: async () => "d".repeat(64),
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_DIGEST_MISMATCH" });
  });

  it("rejects a non-executable macOS file", async () => {
    const harness = probeHarness("darwin-x64", {
      stat: async (path) =>
        path === "/runtime"
          ? {
              isDirectory: true,
              isFile: false,
              isSymbolicLink: false,
              mode: 0o040755,
            }
          : {
              isDirectory: false,
              isFile: true,
              isSymbolicLink: false,
              mode: 0o100644,
            },
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_NOT_EXECUTABLE" });
  });

  it("treats unrelated exact xattr names as clean", async () => {
    const harness = probeHarness("darwin-x64", {
      queryExtendedAttributes: async () =>
        "com.apple.provenance\ncom.apple.quarantine.backup\n",
    });

    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).resolves.toMatchObject({
      metadata: { target: "darwin-x64" },
    });
  });

  it("verifies downloaded macOS binaries bundled with the application", async () => {
    const harness = probeHarness("darwin-x64", {
      queryExtendedAttributes: async () => "com.apple.quarantine\n",
    });

    await expect(
      verifyFfmpegRuntime(
        { ...verificationInput(), provider: "packaged" },
        harness.probes,
      ),
    ).resolves.toMatchObject({
      metadata: { provider: "packaged", target: "darwin-x64" },
    });
  });

  it("rejects a downloaded bundled binary with a mismatched digest before running it", async () => {
    const harness = probeHarness("darwin-x64", {
      digest: async () => "d".repeat(64),
      queryExtendedAttributes: async () => "com.apple.quarantine\n",
    });

    await expect(
      verifyFfmpegRuntime(
        { ...verificationInput(), provider: "packaged" },
        harness.probes,
      ),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_DIGEST_MISMATCH" });
    expect(harness.calls).toHaveLength(0);
  });

  it("rejects a quarantined macOS development binary", async () => {
    const harness = probeHarness("darwin-x64", {
      queryExtendedAttributes: async () =>
        "com.apple.provenance\ncom.apple.quarantine\n",
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_QUARANTINED" });
  });

  it("fails closed when the xattr name query exits with an error", async () => {
    const harness = probeHarness("darwin-x64", {
      queryExtendedAttributes: async () => {
        throw Object.assign(new Error("xattr query failed"), { code: 1 });
      },
    });
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_FILE_INVALID" });
  });

  it.each<RuntimeTarget>(["darwin-x64", "darwin-arm64", "win32-x64"])(
    "rejects the wrong executable architecture for %s",
    async (target) => {
      const wrongTarget: RuntimeTarget =
        target === "darwin-x64" ? "darwin-arm64" : "darwin-x64";
      const harness = probeHarness(target, {
        readArchitecture: async () => architectureBytes(wrongTarget),
      });
      await expect(
        verifyFfmpegRuntime(verificationInput(target), harness.probes),
      ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_ARCHITECTURE_MISMATCH" });
    },
  );

  it("requires exact FFmpeg and ffprobe 8.0.1 versions", async () => {
    const harness = probeHarness("darwin-x64");
    const originalRun = harness.probes.run;
    harness.probes.run = async (request) => {
      const result = await originalRun(request);
      return request.argv.includes("-version")
        ? { stderr: "", stdout: result.stdout.replace("8.0.1", "8.0.2") }
        : result;
    };
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_VERSION_MISMATCH" });
  });

  it("requires the exact reviewed FFmpeg and ffprobe configuration", async () => {
    const harness = probeHarness("darwin-x64");
    const originalRun = harness.probes.run;
    harness.probes.run = async (request) => {
      const result = await originalRun(request);
      return request.argv.includes("-version")
        ? { stderr: "", stdout: result.stdout.replace(configuration, "--enable-gpl") }
        : result;
    };
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_CONFIGURATION_MISMATCH" });
  });

  it.each([
    ["libx264 encoder", "-encoders", encoderOutput.replace("libx264", "libx265")],
    ["AAC encoder", "-encoders", encoderOutput.replace(" aac ", " mp3 ")],
    ["H.264 decoder", "-decoders", decoderOutput.replace(" h264 ", " hevc ")],
    ["AAC decoder", "-decoders", decoderOutput.replace(" aac ", " mp3 ")],
    ["composition blend filter", "-filters", filterOutput.replace(" blend ", " xblend ")],
    ...["scale", "pad", "overlay", "amix", "aloop", "atrim", "apad"].map(
      (filter) => [`${filter} filter`, "-filters", filterOutput.replace(filter, `x${filter}`)],
    ),
    ["MP4 format", "-formats", formatOutput.replace("mov,mp4,m4a,3gp,3g2,mj2", "mov")],
    ["image2 format", "-formats", formatOutput.replace("image2", "image3")],
  ])("rejects a runtime missing %s", async (_label, selector, replacement) => {
    const harness = probeHarness("darwin-x64");
    const originalRun = harness.probes.run;
    harness.probes.run = async (request) =>
      request.argv.includes(selector)
        ? { stderr: "", stdout: replacement }
        : originalRun(request);
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_CAPABILITY_MISSING" });
  });

  it.each([
    ["E-only image2", formatOutput.replace("D   image2", " E  image2")],
    ["D-only MP4", formatOutput.replace("DE  mov,mp4", "D   mov,mp4")],
  ])(
    "rejects a runtime with the wrong direction for %s",
    async (_label, stdout) => {
      const harness = probeHarness("darwin-x64");
      const originalRun = harness.probes.run;
      harness.probes.run = async (request) =>
        request.argv.includes("-formats")
          ? { stderr: "", stdout }
          : originalRun(request);

      await expect(
        verifyFfmpegRuntime(verificationInput(), harness.probes),
      ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_CAPABILITY_MISSING" });
    },
  );

  it.each([
    ["malformed JSON", "not-json"],
    [
      "non-video output",
      JSON.stringify({
        format: { format_name: "mov,mp4" },
        streams: [{ codec_name: "aac", codec_type: "audio" }],
      }),
    ],
    [
      "more than one frame",
      JSON.stringify({
        format: { format_name: "mov,mp4" },
        streams: [
          {
            codec_name: "h264",
            codec_type: "video",
            height: 16,
            nb_frames: "2",
            width: 16,
          },
        ],
      }),
    ],
  ])("rejects invalid ffprobe fixture evidence: %s", async (_label, stdout) => {
    const harness = probeHarness("darwin-x64");
    const originalRun = harness.probes.run;
    harness.probes.run = async (request) =>
      basename(request.executable) === "ffprobe" &&
      request.argv.includes("-show_streams")
        ? { stderr: "", stdout }
        : originalRun(request);
    await expect(
      verifyFfmpegRuntime(verificationInput(), harness.probes),
    ).rejects.toMatchObject({ code: "FFMPEG_RUNTIME_PROBE_INVALID" });
    expect(harness.removed).toEqual(["/private/tmp/onepix-runtime-secret"]);
  });

  it("redacts executable paths, process output, and nested native errors", async () => {
    const secretPath = "/Users/customer/private/ffmpeg";
    const harness = probeHarness("darwin-x64", {
      run: async () => {
        throw new Error(`${secretPath}?token=very-secret`);
      },
    });
    const rejection = verifyFfmpegRuntime(
      {
        ...verificationInput(),
        ffmpegPath: secretPath,
        ffprobePath: "/Users/customer/private/ffprobe",
      },
      harness.probes,
    );

    await expect(rejection).rejects.toBeInstanceOf(FfmpegRuntimeError);
    await expect(rejection).rejects.not.toThrow(secretPath);
    await expect(rejection).rejects.not.toThrow("very-secret");
    await rejection.catch((error: unknown) => {
      expect(error).toMatchObject({
        code: "FFMPEG_RUNTIME_PROCESS_FAILED",
        metadata: {
          provider: "development-cache",
          target: "darwin-x64",
        },
      });
      expect(Object.isFrozen((error as FfmpegRuntimeError).metadata)).toBe(true);
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    });
  });

  it("never derives public error metadata from a hostile executable basename", async () => {
    const secretPath = "/opt/Bearer-secret";
    const harness = probeHarness("darwin-x64", {
      digest: async (path) =>
        path === secretPath ? ffmpegDigest : ffprobeDigest,
      run: async (request) => {
        if (request.executable === secretPath) {
          throw new Error("process failed");
        }
        return probeHarness().probes.run(request);
      },
    });
    const error = await verifyFfmpegRuntime(
      {
        ...verificationInput(),
        ffmpegPath: secretPath,
        provider: "development-override",
        runtimeRoot: null,
      },
      harness.probes,
    ).catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(FfmpegRuntimeError);
    expect(error).toMatchObject({
      code: "FFMPEG_RUNTIME_PROCESS_FAILED",
      metadata: {
        check: "ffmpeg",
        provider: "development-override",
        target: "darwin-x64",
      },
    });
    const publicSerialization = JSON.stringify({
      cause: (error as Error & { cause?: unknown }).cause,
      json: JSON.stringify(error),
      message: (error as Error).message,
      metadata: (error as FfmpegRuntimeError).metadata,
      stack: (error as Error).stack,
    });
    expect(publicSerialization).not.toContain(secretPath);
    expect(publicSerialization).not.toContain("Bearer-secret");
    expect(publicSerialization).not.toContain("secret");
  });
});

describe("Node entrypoint and CLI boundary", () => {
  it("keeps executable paths and Node runtime contracts out of the browser root", async () => {
    expect(Object.keys(browserMedia)).not.toEqual(
      expect.arrayContaining([
        "FfmpegRuntimeResolver",
        "verifyFfmpegRuntime",
        "VerifiedFfmpegRuntime",
      ]),
    );
    const rootSource = await readFile(
      join(repositoryRoot, "packages", "media", "src", "index.ts"),
      "utf8",
    );
    expect(rootSource).not.toMatch(/runtime-resolver|runtime-verifier|ffmpegPath|ffprobePath/u);
  });

  it("parses --packaged-root and target without accepting extra CLI arguments", () => {
    expect(
      parseVerifyArguments([
        "--target",
        "darwin-x64",
        "--packaged-root",
        "/package/resources",
      ]),
    ).toEqual({
      packagedRoot: "/package/resources",
      target: "darwin-x64",
    });
    expect(() => parseVerifyArguments(["--target", "darwin-x64", "--extra"])).toThrow(
      /usage/iu,
    );
    expect(() => parseVerifyArguments([
      "--target",
      "darwin-x64",
      "--repository-root",
      "/tmp/untrusted",
    ])).toThrow(/usage/iu);
  });

  it("binds only nonpackaged CLI verification to the physical repository root", () => {
    expect(createVerifyRuntimeContext([
      "--target",
      "darwin-x64",
    ])).toEqual({
      isPackaged: false,
      repositoryRoot,
      target: "darwin-x64",
    });
    expect(createVerifyRuntimeContext([
      "--target",
      "darwin-x64",
      "--packaged-root",
      "/package/resources",
    ])).toEqual({
      isPackaged: true,
      resourcesPath: "/package/resources",
      target: "darwin-x64",
    });
  });

  it("delegates CLI verification through the FFmpeg runtime subpath", async () => {
    const source = await readFile(
      join(repositoryRoot, "scripts", "verify-ffmpeg-runtime.mjs"),
      "utf8",
    );
    expect(source).toContain('import("@onepix/media/node/ffmpeg-runtime")');
    expect(source).toContain("FfmpegRuntimeResolver");
    expect(source).toContain("packagedRoot");
  });

  it("loads the media Node subpath under plain Node before parsing CLI errors", async () => {
    const script = join(repositoryRoot, "scripts", "verify-ffmpeg-runtime.mjs");
    const error = await execFileAsync(process.execPath, [script, "--invalid"], {
      encoding: "utf8",
      env: { LANG: "C", LC_ALL: "C" },
      maxBuffer: 64 * 1024,
      timeout: 10_000,
    }).catch((failure: unknown) => failure);

    expect(error).toMatchObject({ code: 1 });
    expect((error as { stderr: string }).stderr).toMatch(/usage/iu);
    expect((error as { stderr: string }).stderr).not.toContain("ERR_MODULE_NOT_FOUND");
  });
});
