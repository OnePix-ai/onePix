import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

// @ts-expect-error The executable Node script intentionally has no declaration file.
import { ffmpegSources } from "../../scripts/ffmpeg-sources.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import { adoptRuntime } from "../../scripts/adopt-ffmpeg-runtime.mjs";
import {
  MAX_DOWNLOAD_BYTES,
  downloadBounded,
  extractAuditedZip,
  ffmpegRuntimeManifestSchema,
  provisionRuntime,
// @ts-expect-error The executable Node script intentionally has no declaration file.
} from "../../scripts/provision-ffmpeg.mjs";
import {
  maliciousZipCases,
  writeZipFixture,
} from "./fixtures/ffmpeg/malicious-archives.mjs";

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

describe("M3 FFmpeg audited supply chain", () => {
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
            sha256: "e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673",
            url: "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-8.0.1-essentials_build.zip",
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
      expect(evidence.staticComponents.length).toBeGreaterThan(0);
      expect(evidence.staticComponents).toEqual([...evidence.staticComponents].sort());

      for (const componentName of evidence.staticComponents) {
        const component = components.get(componentName) as Record<string, unknown> | undefined;
        expect(component, `${target}:${componentName}`).toMatchObject({
          buildScript: expect.any(String),
          id: componentName,
          license: expect.any(String),
          name: expect.any(String),
          sourceSha256: expect.stringMatching(sha256Pattern),
          sourceUrl: expect.stringMatching(/^https:\/\//u),
          version: expect.any(String),
        });
        expect(JSON.stringify(component)).not.toMatch(/\b(?:TODO|TBD|placeholder|unknown)\b/iu);
      }
    }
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
      expect(MAX_DOWNLOAD_BYTES).toBe(512 * 1024 * 1024);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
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
