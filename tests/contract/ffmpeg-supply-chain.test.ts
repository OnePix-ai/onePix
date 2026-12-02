import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

// @ts-expect-error The executable Node script intentionally has no declaration file.
import { ffmpegSources } from "../../scripts/ffmpeg-sources.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import * as adoptionScript from "../../scripts/adopt-ffmpeg-runtime.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import * as provisioningScript from "../../scripts/provision-ffmpeg.mjs";
import {
  maliciousZipCases,
  writeZipFixture,
} from "./fixtures/ffmpeg/malicious-archives.mjs";

const { adoptRuntime } = adoptionScript;
const {
  MAX_DOWNLOAD_BYTES,
  downloadBounded,
  extractAuditedZip,
  ffmpegRuntimeManifestSchema,
  provisionRuntime,
} = provisioningScript;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const manifestPath = join(repositoryRoot, "resources", "runtime", "ffmpeg", "manifest.json");
const sourceManifestPath = join(
  repositoryRoot,
  "resources",
  "third-party",
  "ffmpeg",
  "source-manifest.json",
);
const gplPath = join(
  repositoryRoot,
  "resources",
  "third-party",
  "ffmpeg",
  "GPL-3.0.txt",
);
const sourcePath = join(
  repositoryRoot,
  "resources",
  "third-party",
  "ffmpeg",
  "SOURCE.md",
);
const windowsBuildEvidencePath = join(
  repositoryRoot,
  "resources",
  "third-party",
  "ffmpeg",
  "build",
  "windows-gyan-8.0.1.json",
);
const windowsProviderInventoryFixturePath = join(
  repositoryRoot,
  "tests",
  "contract",
  "fixtures",
  "ffmpeg",
  "gyan-8.0.1-library-inventory.txt",
);
const packagePath = join(repositoryRoot, "package.json");
const workspacePath = join(repositoryRoot, "pnpm-workspace.yaml");
const fixedTargets = ["darwin-arm64", "darwin-x64", "win32-x64"];
const sha256Pattern = /^[a-f0-9]{64}$/u;

async function readJson(path: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, any>;
}

function sha256(contents: Buffer | string): string {
  return createHash("sha256").update(contents).digest("hex");
}

function providerSection(contents: string, start: string, end: string): string[] {
  const startIndex = contents.indexOf(start);
  const endIndex = contents.indexOf(end, startIndex + start.length);
  expect(startIndex, `${start} fixture section`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `${end} fixture section`).toBeGreaterThan(startIndex);
  return contents
    .slice(startIndex + start.length, endIndex)
    .trim()
    .split(/\s+/u)
    .sort();
}

describe("media-resources FFmpeg audited supply chain", () => {
  it("pins the exact immutable reviewed sources from the approved plan", () => {
    expect(ffmpegSources).toEqual({
      "darwin-x64": {
        archives: [
          {
            name: "ffmpeg.zip",
            sha256: "a6c41c69e829697e408308f1ecd6acdfd0d0a84973ff3a6bf782beba83885ed6",
            url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffmpeg.zip",
          },
          {
            name: "ffprobe.zip",
            sha256: "a09b01e8f54ccdbeb661d48952f412edb858860b38ec7fd1c3901a645e3a3b04",
            url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffprobe.zip",
          },
        ],
        executables: {
          ffmpeg: "0d9a45766a11804a598731e95b9bf1bc4306850150073e394bb63be8bed50add",
          ffprobe: "a947a809f107721a61c643b24e5253e246f946057f4cde51fdbe48af232311d3",
        },
      },
      "darwin-arm64": {
        archives: [
          {
            name: "ffmpeg.zip",
            sha256: "c56f4e2b2ce26a61becf890d8da3415347a1d7d4418cb514915f21612358b790",
            url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffmpeg.zip",
          },
          {
            name: "ffprobe.zip",
            sha256: "ad74fb26500f9a67864611856a655636d910b47a21c9ee2f2f7bc7cbaa45bbb2",
            url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffprobe.zip",
          },
        ],
        executables: {
          ffmpeg: "3b586ff896c0339e8fd574c143aaccac23c80789341e22d4202f8013a133d3a4",
          ffprobe: "67f9128cf2a8c1731a75f63fef1011aeb0222f2562b1402654bcbc6147d58063",
        },
      },
      "win32-x64": {
        archives: [
          {
            name: "ffmpeg-8.0.1-essentials_build.zip",
            redirectOrigins: [
              "https://release-assets.githubusercontent.com",
            ],
            sha256: "e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673",
            url: "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip",
          },
        ],
      },
      source: {
        signatureSha256: "54ab4020bb4eb280444da74d7aabc282acf6e8500cf6feaefd9821373fa9e72c",
        sha256: "05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41",
        signatureUrl: "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz.asc",
        url: "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz",
      },
      macBuild: {
        commit: "405af6cf55738b46e02139883d04830f8dd3132b",
        canonicalArchiveSha256: "cef98ded7e58f7d5edbbe4aebdd7f2ba9a03cca6faad0cb41004884ce46a2aee",
        tree: "65bb3efddd96d289dfb2f0870cd511e2522eee95",
        url: "https://git.martin-riedl.de/ffmpeg/build-script",
      },
    });
    expect(Object.isFrozen(ffmpegSources)).toBe(true);
    expect(Object.isFrozen(ffmpegSources["darwin-x64"].archives)).toBe(true);
  });

  it("validates one exact 8.0.1 record for each fixed target", async () => {
    const manifest = ffmpegRuntimeManifestSchema.parse(await readJson(manifestPath));
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.ffmpegVersion).toBe("8.0.1");
    expect(Object.keys(manifest.targets).sort()).toEqual(fixedTargets);

    for (const target of fixedTargets) {
      const record = manifest.targets[target];
      expect(record.ffmpegVersion).toBe("8.0.1");
      expect(record.ffprobeVersion).toBe("8.0.1");
      expect(record.effectiveLicense).toBe("GPL-3.0-or-later");
      expect(record.configuration).toContain("--enable-gpl");
      expect(record.configuration).toMatch(/^--/u);
      expect(record.configuration).not.toMatch(/--enable-nonfree(?:\s|$)/u);
      expect(record.configurationSha256).toBe(sha256(record.configuration));
      expect(record.source).toEqual(ffmpegSources.source);
      expect(record.executables.ffmpeg.sha256).toMatch(sha256Pattern);
      expect(record.executables.ffprobe.sha256).toMatch(sha256Pattern);
      expect(record.capabilities.encoders).toEqual(expect.arrayContaining(["aac", "libx264"]));
      expect(record.capabilities.decoders).toEqual(expect.arrayContaining(["aac", "h264"]));
      expect(record.capabilities.filters).toEqual(
        expect.arrayContaining([
          "amix",
          "apad",
          "atrim",
          "concat",
          "overlay",
          "pad",
          "scale",
          "trim",
        ]),
      );
      expect(record.capabilities.inputs).toContain("image2");
      expect(record.capabilities.ffprobeJson).toBe(true);
      expect(record.buildEvidence).toMatch(/^resources\/third-party\/ffmpeg\/build\//u);
      expect(record.sourceManifest).toBe(
        "resources/third-party/ffmpeg/source-manifest.json",
      );
      expect(record.notices).toEqual([
        "resources/third-party/ffmpeg/NOTICE.md",
        "resources/third-party/ffmpeg/GPL-3.0.txt",
        "resources/third-party/ffmpeg/SOURCE.md",
      ]);
    }

    expect(manifest.targets["darwin-x64"].executables).toEqual({
      ffmpeg: {
        name: "ffmpeg",
        sha256: ffmpegSources["darwin-x64"].executables.ffmpeg,
      },
      ffprobe: {
        name: "ffprobe",
        sha256: ffmpegSources["darwin-x64"].executables.ffprobe,
      },
    });
    expect(manifest.targets["darwin-arm64"].executables).toEqual({
      ffmpeg: {
        name: "ffmpeg",
        sha256: ffmpegSources["darwin-arm64"].executables.ffmpeg,
      },
      ffprobe: {
        name: "ffprobe",
        sha256: ffmpegSources["darwin-arm64"].executables.ffprobe,
      },
    });
    expect(manifest.targets["win32-x64"].executables.ffmpeg.name).toBe("ffmpeg.exe");
    expect(manifest.targets["win32-x64"].executables.ffprobe.name).toBe("ffprobe.exe");
    expect(manifest.targets["win32-x64"].archiveExecutables).toEqual([
      {
        archiveName: "ffmpeg-8.0.1-essentials_build.zip",
        installAs: "ffmpeg.exe",
        path: "ffmpeg-8.0.1-essentials_build/bin/ffmpeg.exe",
        sha256: manifest.targets["win32-x64"].executables.ffmpeg.sha256,
      },
      {
        archiveName: "ffmpeg-8.0.1-essentials_build.zip",
        installAs: null,
        path: "ffmpeg-8.0.1-essentials_build/bin/ffplay.exe",
        sha256: "a8e01921b808d9a6893ebaaf3b461bd7620424fc870ceb9d8768794fb72be613",
      },
      {
        archiveName: "ffmpeg-8.0.1-essentials_build.zip",
        installAs: "ffprobe.exe",
        path: "ffmpeg-8.0.1-essentials_build/bin/ffprobe.exe",
        sha256: manifest.targets["win32-x64"].executables.ffprobe.sha256,
      },
    ]);
    expect(manifest.targets["win32-x64"].archives).toEqual(
      ffmpegSources["win32-x64"].archives,
    );
  });

  it("rejects mutable URLs and manifest evidence gaps", async () => {
    const valid = await readJson(manifestPath);
    const mutations: Array<[string, (candidate: Record<string, any>) => void]> = [
      ["mutable URL", (candidate) => {
        candidate.targets["darwin-x64"].archives[0].url =
          "https://ffmpeg.martin-riedl.de/download/macos/amd64/latest/ffmpeg.zip";
      }],
      ["archive digest", (candidate) => {
        delete candidate.targets["darwin-x64"].archives[0].sha256;
      }],
      ["configuration", (candidate) => {
        delete candidate.targets["darwin-x64"].configuration;
      }],
      ["effective license", (candidate) => {
        delete candidate.targets["darwin-x64"].effectiveLicense;
      }],
      ["capabilities", (candidate) => {
        candidate.targets["darwin-x64"].capabilities.filters = [];
      }],
      ["nonfree", (candidate) => {
        candidate.targets["darwin-x64"].configuration += " --enable-nonfree";
      }],
      ["unknown target", (candidate) => {
        candidate.targets["linux-x64"] = candidate.targets["darwin-x64"];
      }],
    ];

    for (const [label, mutate] of mutations) {
      const candidate = structuredClone(valid);
      mutate(candidate);
      expect(() => ffmpegRuntimeManifestSchema.parse(candidate), label).toThrow();
    }
  });

  it("records native probes only for executables this host can run", async () => {
    const manifest = ffmpegRuntimeManifestSchema.parse(await readJson(manifestPath));
    expect(manifest.targets["darwin-x64"].probe).toMatchObject({
      executed: true,
      mode: "native",
    });
    expect(manifest.targets["darwin-x64"].probe.versionOutput).toContain("ffmpeg version 8.0.1");
    for (const target of ["darwin-arm64", "win32-x64"]) {
      expect(manifest.targets[target].probe).toEqual({
        evidence: expect.any(String),
        executed: false,
        mode: "provider-evidence",
      });
    }
  });

  it("covers every provider-named static component with corresponding source", async () => {
    const manifest = ffmpegRuntimeManifestSchema.parse(await readJson(manifestPath));
    const sourceManifest = await readJson(sourceManifestPath);
    expect(sourceManifest).toMatchObject({ ffmpegVersion: "8.0.1", schemaVersion: 1 });
    const components = new Map(
      sourceManifest.components.map((component: Record<string, unknown>) => [
        component.id,
        component,
      ]),
    );
    expect([...components.keys()]).toEqual([...components.keys()].sort());

    for (const target of fixedTargets) {
      const evidencePath = join(repositoryRoot, manifest.targets[target].buildEvidence);
      const evidence = await readJson(evidencePath);
      const targetEvidence = evidence.targets?.[target] ?? evidence;
      expect(evidence.ffmpegVersion).toBe("8.0.1");
      expect(targetEvidence.configuration).toBe(manifest.targets[target].configuration);
      expect(targetEvidence.configurationSha256).toBe(sha256(targetEvidence.configuration));
      expect(targetEvidence.configuration).toContain("--enable-gpl");
      expect(targetEvidence.configuration).toMatch(/^--/u);
      expect(targetEvidence.configuration).not.toMatch(/--enable-nonfree(?:\s|$)/u);
      const sourceComponents = target === "win32-x64"
        ? [
            ...evidence.externalLibraries.map(
              (component: Record<string, unknown>) => component.sourceComponent,
            ),
            ...evidence.additionalSourceComponents,
          ].sort()
        : evidence.staticComponents;
      expect(sourceComponents.length).toBeGreaterThan(0);
      expect(sourceComponents).toEqual([...sourceComponents].sort());

      for (const componentName of sourceComponents) {
        const component = components.get(componentName) as Record<string, unknown> | undefined;
        expect(component, `${target}:${componentName}`).toMatchObject({
          id: componentName,
          license: expect.any(String),
          name: expect.any(String),
          sourceSha256: expect.stringMatching(sha256Pattern),
          sourceUrl: expect.stringMatching(/^https:\/\//u),
          version: expect.any(String),
        });
        if (target === "win32-x64") {
          expect(component?.buildScript).toMatchObject({
            archiveSha256: component?.sourceSha256,
            archiveUrl: component?.sourceUrl,
            path: expect.any(String),
            sha256: expect.stringMatching(sha256Pattern),
          });
        } else {
          expect(component?.buildScript).toEqual(expect.any(String));
        }
        expect(JSON.stringify(component)).not.toMatch(/\b(?:TODO|TBD|placeholder|unknown)\b/iu);
      }
    }
  });

  it("pins embedded Windows libraries and fails closed on oneVPL source evidence", async () => {
    const sourceManifest = await readJson(sourceManifestPath);
    const windowsEvidence = await readJson(windowsBuildEvidencePath);
    const providerInventory = await readFile(windowsProviderInventoryFixturePath, "utf8");
    const components = new Map(
      sourceManifest.components.map((component: Record<string, unknown>) => [
        component.id,
        component,
      ]),
    );

    expect(components.get("openjpeg-windows")).toMatchObject({
      id: "openjpeg-windows",
      license: "BSD-2-Clause",
      name: "OpenJPEG",
      sourceSha256: "a695fbe19c0165f295a8531b1e4e855cd94d0875d2f88ec4b61080677e27188a",
      sourceUrl: "https://github.com/uclouvain/openjpeg/archive/refs/tags/v2.5.4.tar.gz",
      targets: ["win32-x64"],
      version: "2.5.4",
    });
    expect(windowsEvidence.configuration).toContain("--enable-libopenjpeg");
    expect(windowsEvidence.executableVersionEvidence).toContainEqual({
      component: "openjpeg-windows",
      name: "OpenJPEG JPEG 2000",
      version: "2.5.4",
    });
    expect(components.get("onevpl-windows")).toEqual({
      buildScript: {
        archiveSha256: "fe67de2395886910b7d0d752a4d6ea24914fff4ed39a1ddd7265eaea80498183",
        archiveUrl:
          "https://github.com/intel/libvpl/archive/c45b5d786bf7cdabbe49ff1bab78693ad78feb78.tar.gz",
        path:
          "libvpl-c45b5d786bf7cdabbe49ff1bab78693ad78feb78/CMakeLists.txt",
        sha256: "5e02e4e0c3fa2ae9b82baddd5227e15d3fbec8769d170ad8c5890f25fa1b90e6",
      },
      id: "onevpl-windows",
      license: "MIT",
      name: "Intel oneVPL Dispatcher",
      sourceSha256: "fe67de2395886910b7d0d752a4d6ea24914fff4ed39a1ddd7265eaea80498183",
      sourceUrl:
        "https://github.com/intel/libvpl/archive/c45b5d786bf7cdabbe49ff1bab78693ad78feb78.tar.gz",
      targets: ["win32-x64"],
      version: "2.15.0",
    });
    expect(windowsEvidence.embeddedSourceEvidence).toEqual([
      {
        component: "onevpl-windows",
        providerName: "libvpl",
        providerVersion: "VPL 2.15",
        sourceVersion: "2.15.0",
        symbols: [
          "MFXCreateConfig",
          "MFXEnumImplementations",
          "ONEVPL_DISPATCHER_LOG",
        ],
      },
    ]);

    const externalNames = providerSection(
      providerInventory,
      "External libraries:",
      "External libraries providing hardware acceleration:",
    );
    const hardwareNames = providerSection(
      providerInventory,
      "External libraries providing hardware acceleration:",
      "Libraries:",
    );
    expect([
      ...windowsEvidence.externalLibraries.map(
        (component: Record<string, string>) => component.providerName,
      ).filter((name: string) => !hardwareNames.includes(name)),
      ...windowsEvidence.excludedExternalLibraries.map(
        (component: Record<string, unknown>) => component.providerName,
      ),
    ].sort()).toEqual(externalNames);
    expect(windowsEvidence.excludedHardwareInterfaces.map(
      (component: Record<string, unknown>) => component.providerName,
    ).sort()).toEqual(hardwareNames.filter((name) => name !== "libvpl"));
    expect(windowsEvidence.externalLibraries).toContainEqual(
      expect.objectContaining({
        configurationFlags: ["--enable-libopenjpeg"],
        providerName: "libopenjpeg",
        sourceComponent: "openjpeg-windows",
      }),
    );
    expect(windowsEvidence.externalLibraries).toContainEqual({
      configurationFlags: ["--enable-libvpl"],
      providerName: "libvpl",
      sourceComponent: "onevpl-windows",
    });

    const validateSourceCoverage = (
      adoptionScript as Record<string, unknown>
    ).validateSourceCoverage;
    expect(validateSourceCoverage).toBeTypeOf("function");
    if (typeof validateSourceCoverage !== "function") {
      return;
    }
    const providerFiles = [{
      contents: providerInventory,
      path: "ffmpeg-8.0.1-essentials_build/README.txt",
    }];
    const coverage = validateSourceCoverage(
      sourceManifest,
      windowsEvidence,
      "win32-x64",
      providerFiles,
    ) as Record<string, any>;
    expect(coverage.sourceComponents).toContain("openjpeg-windows");
    expect(coverage.sourceComponents).toContain("onevpl-windows");

    const missingSource = structuredClone(sourceManifest);
    missingSource.components = missingSource.components.filter(
      (component: Record<string, unknown>) => component.id !== "openjpeg-windows",
    );
    expect(() => validateSourceCoverage(
      missingSource,
      windowsEvidence,
      "win32-x64",
      providerFiles,
    )).toThrow(/openjpeg-windows/iu);

    const missingProviderMapping = structuredClone(windowsEvidence);
    missingProviderMapping.externalLibraries =
      missingProviderMapping.externalLibraries.filter(
        (component: Record<string, unknown>) =>
          component.providerName !== "libopenjpeg",
      );
    expect(() => validateSourceCoverage(
      sourceManifest,
      missingProviderMapping,
      "win32-x64",
      providerFiles,
    )).toThrow(/provider.*inventory|libopenjpeg/iu);

    const missingOneVplSource = structuredClone(sourceManifest);
    missingOneVplSource.components = missingOneVplSource.components.filter(
      (component: Record<string, unknown>) => component.id !== "onevpl-windows",
    );
    expect(() => validateSourceCoverage(
      missingOneVplSource,
      windowsEvidence,
      "win32-x64",
      providerFiles,
    )).toThrow(/onevpl-windows/iu);

    const missingOneVplMapping = structuredClone(windowsEvidence);
    missingOneVplMapping.externalLibraries =
      missingOneVplMapping.externalLibraries.filter(
        (component: Record<string, unknown>) =>
          component.providerName !== "libvpl",
      );
    expect(() => validateSourceCoverage(
      sourceManifest,
      missingOneVplMapping,
      "win32-x64",
      providerFiles,
    )).toThrow(/provider.*inventory|libvpl/iu);

    const missingOneVplBuildControl = structuredClone(sourceManifest);
    const oneVplComponent = missingOneVplBuildControl.components.find(
      (component: Record<string, unknown>) => component.id === "onevpl-windows",
    );
    if (oneVplComponent === undefined) {
      throw new Error("onevpl-windows fixture component is missing");
    }
    delete oneVplComponent.buildScript;
    expect(() => validateSourceCoverage(
      missingOneVplBuildControl,
      windowsEvidence,
      "win32-x64",
      providerFiles,
    )).toThrow(/build control.*onevpl-windows/iu);

    const mismatchedOneVplVersion = structuredClone(sourceManifest);
    const mismatchedOneVplComponent = mismatchedOneVplVersion.components.find(
      (component: Record<string, unknown>) => component.id === "onevpl-windows",
    );
    if (mismatchedOneVplComponent === undefined) {
      throw new Error("onevpl-windows fixture component is missing");
    }
    mismatchedOneVplComponent.version = "2.14.0";
    expect(() => validateSourceCoverage(
      mismatchedOneVplVersion,
      windowsEvidence,
      "win32-x64",
      providerFiles,
    )).toThrow(/onevpl-windows.*version|version.*onevpl-windows/iu);

    const nonStaticProvider = providerInventory.replace(
      /static\s+yes/u,
      "static                    no",
    );
    expect(() => validateSourceCoverage(
      sourceManifest,
      windowsEvidence,
      "win32-x64",
      [{
        contents: nonStaticProvider,
        path: "ffmpeg-8.0.1-essentials_build/README.txt",
      }],
    )).toThrow(/static|shared/iu);
  });

  it("rejects release landing pages as Windows component build controls", async () => {
    const sourceManifest = await readJson(sourceManifestPath);
    const windowsEvidence = await readJson(windowsBuildEvidencePath);
    const providerInventory = await readFile(windowsProviderInventoryFixturePath, "utf8");
    const windowsComponents = sourceManifest.components.filter(
      (component: Record<string, any>) => component.targets.includes("win32-x64"),
    );

    for (const component of windowsComponents) {
      expect(component.buildScript, component.id).toEqual({
        archiveSha256: component.sourceSha256,
        archiveUrl: component.sourceUrl,
        path: expect.any(String),
        sha256: expect.stringMatching(sha256Pattern),
      });
      expect(component.buildScript.path, component.id).not.toMatch(/(?:^|\/)releases?(?:\/|$)/iu);
    }

    const validateSourceCoverage = (
      adoptionScript as Record<string, unknown>
    ).validateSourceCoverage;
    expect(validateSourceCoverage).toBeTypeOf("function");
    if (typeof validateSourceCoverage !== "function") {
      return;
    }
    const fakeBuildControl = structuredClone(sourceManifest);
    const firstWindowsComponent = fakeBuildControl.components.find(
      (component: Record<string, any>) => component.targets.includes("win32-x64"),
    );
    firstWindowsComponent.buildScript =
      "https://github.com/GyanD/codexffmpeg/releases/tag/8.0.1";
    expect(() => validateSourceCoverage(
      fakeBuildControl,
      windowsEvidence,
      "win32-x64",
      [{
        contents: providerInventory,
        path: "ffmpeg-8.0.1-essentials_build/README.txt",
      }],
    )).toThrow(/build control|buildScript/iu);
  });

  it("keeps Windows exclusions and the limited Gyan provider record explicit", async () => {
    const windowsEvidence = await readJson(windowsBuildEvidencePath);
    expect(windowsEvidence.excludedExternalLibraries).toEqual([
      {
        category: "operating-system-interface",
        configurationFlags: ["--enable-mediafoundation"],
        providerName: "mediafoundation",
        reason: expect.stringMatching(/Windows|operating system/iu),
      },
    ]);
    expect(windowsEvidence.excludedHardwareInterfaces).toHaveLength(12);
    expect(windowsEvidence.excludedHardwareInterfaces).not.toContainEqual(
      expect.objectContaining({ providerName: "libvpl" }),
    );
    for (const excluded of windowsEvidence.excludedHardwareInterfaces) {
      expect(excluded).toMatchObject({
        category: "hardware-interface",
        configurationFlags: expect.any(Array),
        providerName: expect.any(String),
        reason: expect.stringMatching(/interface|driver|SDK/iu),
      });
    }
    expect(windowsEvidence.providerBuildRecord).toEqual({
      asset: {
        apiUrl:
          "https://api.github.com/repos/GyanD/codexffmpeg/releases/assets/318696612",
        digest:
          "sha256:e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673",
        id: 318696612,
        name: "ffmpeg-8.0.1-essentials_build.zip",
        size: 106_259_850,
      },
      limitation: expect.stringMatching(/no public provider orchestration scripts/iu),
      release: {
        apiUrl: "https://api.github.com/repos/GyanD/codexffmpeg/releases/263880071",
        id: 263880071,
        name: "ffmpeg 8.0.1 builds",
        publishedAt: "2025-11-20T07:15:48Z",
        tag: "8.0.1",
      },
    });
  });

  it("commits exact GPLv3 text and the public-distribution legal block", async () => {
    const gpl = await readFile(gplPath);
    expect(gpl.length).toBe(35_149);
    expect(sha256(gpl)).toBe(
      "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986",
    );
    const source = await readFile(sourcePath, "utf8");
    expect(source).toContain(ffmpegSources.source.url);
    expect(source).toContain(ffmpegSources.source.sha256);
    expect(source).toContain(ffmpegSources.source.signatureUrl);
    expect(source).toContain(ffmpegSources.source.signatureSha256);
    expect(source).toContain(ffmpegSources.macBuild.commit);
    expect(source).toContain(ffmpegSources.macBuild.tree);
    expect(source).toContain(ffmpegSources.macBuild.canonicalArchiveSha256);
    expect(source).toContain("Public distribution");
    expect(source).toContain("blocked until a qualified legal review");
    expect(source).not.toMatch(/\b(?:TODO|TBD|placeholder)\b/iu);
  });

  it("publishes audited ZIP contents with private local permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-zip-"));
    const destination = join(root, "destination");
    const expectedExecutables = ["bin/ffmpeg", "bin/ffprobe"];
    try {
      const archive = await writeZipFixture(root, "reviewed build", [
        { name: "bin/", data: "", externalAttributes: 0o040755 << 16 },
        { name: "bin/ffmpeg", data: "ffmpeg bytes", externalAttributes: 0o100755 << 16 },
        { name: "bin/ffprobe", data: "ffprobe bytes", externalAttributes: 0o100755 << 16 },
        { name: "NOTICE.txt", data: "reviewed notice" },
      ]);
      const result = await extractAuditedZip(archive, destination, {
        expectedExecutables,
      });
      expect(result.executablePaths).toEqual(expectedExecutables);
      expect(await readFile(join(destination, "bin", "ffmpeg"), "utf8")).toBe("ffmpeg bytes");
      expect(await readFile(join(destination, "bin", "ffprobe"), "utf8")).toBe("ffprobe bytes");
      expect(await readFile(join(destination, "NOTICE.txt"), "utf8")).toBe("reviewed notice");
      expect((await readdir(root)).sort()).toEqual(["destination", "reviewed-build.zip"]);
      if (process.platform !== "win32") {
        expect((await stat(join(destination, "bin"))).mode & 0o777).toBe(0o700);
        expect((await stat(join(destination, "bin", "ffmpeg"))).mode & 0o777).toBe(0o700);
        expect((await stat(join(destination, "NOTICE.txt"))).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects every malicious ZIP before publishing extracted files", async () => {
    for (const fixture of maliciousZipCases) {
      const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-zip-"));
      const destination = join(root, "destination");
      try {
        const archive = await writeZipFixture(root, fixture.name, fixture.entries);
        await expect(
          extractAuditedZip(archive, destination, {
            expectedExecutables: ["bin/ffmpeg", "bin/ffprobe"],
          }),
          fixture.name,
        ).rejects.toThrow(fixture.error);
        expect(existsSync(destination)).toBe(false);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    }
  });

  it("bounds streamed downloads and rejects redirects to unapproved origins", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-download-"));
    const destination = join(root, "archive.zip");
    const sourceUrl = ffmpegSources["darwin-x64"].archives[0].url;
    try {
      await expect(
        downloadBounded(sourceUrl, destination, {
          expectedSha256: "0".repeat(64),
          fetchImpl: async () => new Response("12345"),
          maxBytes: 4,
        }),
      ).rejects.toThrow(/4 bytes/iu);

      await expect(
        downloadBounded(sourceUrl, destination, {
          expectedSha256: "0".repeat(64),
          fetchImpl: async () =>
            new Response(null, {
              headers: { location: "https://unapproved.invalid/archive.zip" },
              status: 302,
            }),
        }),
      ).rejects.toThrow(/unapproved redirect origin/iu);

      let sameOriginRequests = 0;
      await expect(
        downloadBounded(sourceUrl, destination, {
          expectedSha256: "0".repeat(64),
          fetchImpl: async () => {
            sameOriginRequests += 1;
            return new Response(null, {
              headers: { location: new URL("redirected.zip", sourceUrl).href },
              status: 302,
            });
          },
        }),
      ).rejects.toThrow(/redirect.*forbidden/iu);
      expect(sameOriginRequests).toBe(1);
      expect(MAX_DOWNLOAD_BYTES).toBe(512 * 1024 * 1024);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("retries bounded transient archive failures before validating the download", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-retry-"));
    const destination = join(root, "archive.zip");
    const sourceUrl = ffmpegSources["darwin-x64"].archives[0].url;
    const contents = Buffer.from("reviewed archive fixture");
    const delays: number[] = [];
    let requests = 0;
    try {
      const result = await downloadBounded(sourceUrl, destination, {
        expectedSha256: sha256(contents),
        fetchImpl: async () => {
          requests += 1;
          if (requests === 1) {
            throw new TypeError("transient socket failure");
          }
          return requests === 2
            ? new Response(null, { status: 503 })
            : new Response(Uint8Array.from(contents));
        },
        maxAttempts: 3,
        retryDelayMs: 25,
        sleepImpl: async (milliseconds: number) => {
          delays.push(milliseconds);
        },
      });

      expect(requests).toBe(3);
      expect(delays).toEqual([25, 50]);
      expect(result).toMatchObject({
        bytes: contents.length,
        sha256: sha256(contents),
      });
      await expect(readFile(destination)).resolves.toEqual(contents);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("follows only explicitly reviewed release asset redirects", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-redirect-"));
    const destination = join(root, "archive.zip");
    const sourceUrl = ffmpegSources["win32-x64"].archives[0].url;
    const contents = Buffer.from("reviewed release asset");
    const redirectedResponse = (url: string): Response => {
      const response = new Response(Uint8Array.from(contents));
      Object.defineProperties(response, {
        redirected: { value: true },
        url: { value: url },
      });
      return response;
    };
    try {
      await expect(
        downloadBounded(sourceUrl, destination, {
          allowedRedirectOrigins: [
            "https://release-assets.githubusercontent.com",
          ],
          expectedSha256: sha256(contents),
          fetchImpl: async () =>
            redirectedResponse("https://unapproved.invalid/archive.zip"),
        }),
      ).rejects.toThrow(/unapproved redirect origin/iu);

      let redirectMode: string | undefined;
      const result = await downloadBounded(sourceUrl, destination, {
        allowedRedirectOrigins: [
          "https://release-assets.githubusercontent.com",
        ],
        expectedSha256: sha256(contents),
        fetchImpl: async (_url: URL, options: RequestInit) => {
          redirectMode = options.redirect;
          return redirectedResponse(
            "https://release-assets.githubusercontent.com/github-production-release-asset.zip?signature=fixed-by-github",
          );
        },
      });

      expect(redirectMode).toBe("follow");
      expect(result).toMatchObject({
        bytes: contents.length,
        sha256: sha256(contents),
      });
      await expect(readFile(destination)).resolves.toEqual(contents);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("uses the documented no-directory-fsync strategy for native Windows", async () => {
    const syncDirectory = (
      provisioningScript as Record<string, unknown>
    ).syncDirectory;
    expect(syncDirectory).toBeTypeOf("function");
    if (typeof syncDirectory !== "function") {
      return;
    }
    let directoryOpenCalls = 0;
    const strategy = await syncDirectory("must-not-open", {
      openDirectory: async () => {
        directoryOpenCalls += 1;
        throw new Error("Windows directory handle must not be opened");
      },
      platform: "win32",
    });
    expect(strategy).toBe("file-fsync-atomic-rename-no-directory-fsync");
    expect(directoryOpenCalls).toBe(0);
  });

  it("fsyncs copied executables through a writable file handle before publication", async () => {
    const copySyncedFile = (
      provisioningScript as Record<string, unknown>
    ).copySyncedFile;
    expect(copySyncedFile).toBeTypeOf("function");
    if (typeof copySyncedFile !== "function") {
      return;
    }
    const calls: string[] = [];
    await copySyncedFile("source", "destination", {
      chmodFile: async (path: string, mode: number) => {
        calls.push(`chmod:${path}:${mode.toString(8)}`);
      },
      copyFileBytes: async (source: string, destination: string) => {
        calls.push(`copy:${source}:${destination}`);
      },
      mode: 0o755,
      openFile: async (path: string, flags: string) => {
        calls.push(`open:${path}:${flags}`);
        return {
          close: async () => {
            calls.push("close");
          },
          sync: async () => {
            calls.push("sync");
          },
        };
      },
    });
    expect(calls).toEqual([
      "copy:source:destination",
      "chmod:destination:755",
      "open:destination:r+",
      "sync",
      "close",
    ]);
  });

  it("gates adoption and rejects unknown targets before fetching", async () => {
    let fetched = false;
    await expect(
      adoptRuntime("darwin-x64", {
        env: {},
        fetchImpl: async () => {
          fetched = true;
          return new Response();
        },
      }),
    ).rejects.toThrow(/ONEPIX_ADOPT_FFMPEG=1/u);
    await expect(provisionRuntime("linux-x64")).rejects.toThrow(/unknown target/iu);
    expect(fetched).toBe(false);
  });

  it("accepts the pnpm argument separator before the target option", () => {
    const result = spawnSync(
      process.execPath,
      [join(repositoryRoot, "scripts", "provision-ffmpeg.mjs"), "--", "--target", "linux-x64"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/unknown target/iu);
    expect(result.stderr).not.toMatch(/usage:/iu);
  });

  it("keeps failed provisioning out of the published cache and never edits reviewed source", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-provision-"));
    const cacheRoot = join(root, "cache");
    const originalManifest = await readFile(manifestPath);
    const originalManifestStat = await stat(manifestPath);
    try {
      await expect(
        provisionRuntime("darwin-x64", {
          cacheRoot,
          fetchImpl: async () => new Response("not the approved archive"),
        }),
      ).rejects.toThrow(/SHA-256/iu);
      expect(existsSync(join(cacheRoot, "darwin-x64"))).toBe(false);
      expect(await readFile(manifestPath)).toEqual(originalManifest);
      expect((await stat(manifestPath)).mtimeMs).toBe(originalManifestStat.mtimeMs);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects an existing cache with a tampered canonical manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-ffmpeg-cache-manifest-"));
    const cacheRoot = join(root, "cache");
    const targetRoot = join(cacheRoot, "win32-x64");
    const candidateManifest = await readJson(manifestPath);
    const ffmpegBytes = Buffer.from("reviewed ffmpeg fixture");
    const ffprobeBytes = Buffer.from("reviewed ffprobe fixture");
    const ffmpegSha256 = sha256(ffmpegBytes);
    const ffprobeSha256 = sha256(ffprobeBytes);
    candidateManifest.targets["win32-x64"].executables.ffmpeg.sha256 = ffmpegSha256;
    candidateManifest.targets["win32-x64"].executables.ffprobe.sha256 = ffprobeSha256;
    candidateManifest.targets["win32-x64"].archiveExecutables[0].sha256 = ffmpegSha256;
    candidateManifest.targets["win32-x64"].archiveExecutables[2].sha256 = ffprobeSha256;
    const candidateManifestPath = join(root, "runtime-manifest.json");

    try {
      await mkdir(targetRoot, { recursive: true });
      await writeFile(candidateManifestPath, `${JSON.stringify(candidateManifest, null, 2)}\n`);
      await writeFile(join(targetRoot, "ffmpeg.exe"), ffmpegBytes);
      await writeFile(join(targetRoot, "ffprobe.exe"), ffprobeBytes);
      await writeFile(join(targetRoot, "manifest.json"), "{\"target\":\"darwin-x64\"}\n");

      await expect(
        provisionRuntime("win32-x64", {
          cacheRoot,
          manifestPath: candidateManifestPath,
        }),
      ).rejects.toThrow(/cache manifest.*canonical|canonical.*cache manifest/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps provisioning Node-only and preserves the approved package scripts/build allowlist", async () => {
    const packageJson = await readJson(packagePath);
    expect(packageJson.scripts).toMatchObject({
      "ffmpeg:adopt": "node scripts/adopt-ffmpeg-runtime.mjs",
      "ffmpeg:provision": "node scripts/provision-ffmpeg.mjs",
      "ffmpeg:verify": "node scripts/verify-ffmpeg-runtime.mjs",
    });
    expect(parse(await readFile(workspacePath, "utf8"))).toMatchObject({
      allowBuilds: {
        electron: true,
        "electron-winstaller": true,
        esbuild: true,
      },
    });

    for (const rootName of ["apps", "packages"]) {
      for (const path of await filesBelow(join(repositoryRoot, rootName))) {
        if (!/\.[cm]?[jt]sx?$/u.test(path)) {
          continue;
        }
        expect(await readFile(path, "utf8"), path).not.toMatch(
          /scripts\/(?:adopt-ffmpeg-runtime|ffmpeg-sources|provision-ffmpeg)/u,
        );
      }
    }

    const scriptUrls = [
      "scripts/ffmpeg-sources.mjs",
      "scripts/adopt-ffmpeg-runtime.mjs",
      "scripts/provision-ffmpeg.mjs",
    ];
    await Promise.all(
      scriptUrls.map((path) =>
        import(`${pathToFileURL(join(repositoryRoot, path)).href}?side-effect=${Date.now()}`),
      ),
    );
  });
});

async function filesBelow(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths = await Promise.all(
    entries.map(async (entry) => {
      const path = join(root, entry.name);
      return entry.isDirectory() ? filesBelow(path) : [path];
    }),
  );
  return paths.flat();
}
