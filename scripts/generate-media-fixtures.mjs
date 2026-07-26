import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const mediaSourceRoot = new URL("../packages/media/src/", import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(mediaSourceRoot.href) &&
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      specifier.endsWith(".js")
    ) {
      const sourceUrl = new URL(specifier.replace(/\.js$/u, ".ts"), context.parentURL);
      if (existsSync(sourceUrl)) return nextResolve(sourceUrl.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { FfmpegRuntimeResolver } = await import(
  "../packages/media/src/node/runtime-resolver.ts"
);
const { isRuntimeTarget } = await import(
  "../packages/media/src/node/runtime-manifest.ts"
);
const { normalizeProbe } = await import(
  "../packages/media/src/planning/probe.ts"
);
const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "media");
const mediaFiles = Object.freeze([
  "input.mp4",
  "square-input.mp4",
  "segment-1.mp4",
  "segment-2.mp4",
  "bgm.wav",
]);
const maxOutputBytes = 1024 * 1024;
const processTimeoutMs = 60_000;

export function normalizeManifestOutputPath(part, outputRoot) {
  const normalizedPart = posix.normalize(part.replace(/\\/gu, "/"));
  const normalizedOutputRoot = posix.normalize(outputRoot.replace(/\\/gu, "/"));
  if (normalizedPart === normalizedOutputRoot) return "$OUTPUT";
  if (normalizedPart.startsWith(`${normalizedOutputRoot}/`)) {
    return `$OUTPUT${normalizedPart.slice(normalizedOutputRoot.length)}`;
  }
  return part;
}

function videoCommand(
  ffmpegPath,
  output,
  color,
  frequency,
  duration,
  dimensions = "640x360",
) {
  return [
    ffmpegPath,
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=${dimensions}:r=30:d=${duration}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${frequency}:sample_rate=48000:duration=${duration}`,
    "-shortest",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "30",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "96k",
    "-metadata",
    "creation_time=1970-01-01T00:00:00Z",
    "-movflags",
    "+faststart",
    "-y",
    output,
  ];
}

async function run(argv, timeout = processTimeoutMs) {
  const [executable, ...args] = argv;
  await execFileAsync(executable, args, {
    encoding: "utf8",
    maxBuffer: maxOutputBytes,
    shell: false,
    timeout,
  });
}

async function digest(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function probe(path, ffprobePath) {
  const { stdout } = await execFileAsync(ffprobePath, [
    "-v",
    "error",
    "-show_entries",
    "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels",
    "-of",
    "json",
    path,
  ], {
    encoding: "utf8",
    maxBuffer: maxOutputBytes,
    shell: false,
    timeout: 10_000,
  });
  return normalizeProbe(JSON.parse(stdout));
}

async function generate(outputRoot, runtime, target) {
  await mkdir(outputRoot, { mode: 0o700, recursive: true });
  const commands = [
    videoCommand(runtime.ffmpegPath, join(outputRoot, "input.mp4"), "0x335577", 440, 1),
    videoCommand(
      runtime.ffmpegPath,
      join(outputRoot, "square-input.mp4"),
      "0x335577",
      440,
      1,
      "360x360",
    ),
    videoCommand(runtime.ffmpegPath, join(outputRoot, "segment-1.mp4"), "0x663344", 330, 0.5),
    videoCommand(runtime.ffmpegPath, join(outputRoot, "segment-2.mp4"), "0x336644", 550, 0.5),
    [
      runtime.ffmpegPath,
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:sample_rate=48000:duration=0.4",
      "-c:a",
      "pcm_s16le",
      "-y",
      join(outputRoot, "bgm.wav"),
    ],
  ];
  for (const command of commands) await run(command);

  const files = [];
  for (const name of mediaFiles) {
    const path = join(outputRoot, name);
    files.push({
      path: name,
      probe: await probe(path, runtime.ffprobePath),
      sha256: await digest(path),
      size: (await stat(path)).size,
    });
  }
  const manifest = {
    commands: commands.map((command) => [
      "$FFMPEG",
      ...command.slice(1).map((part) =>
        normalizeManifestOutputPath(part, outputRoot)),
    ]),
    ffmpeg_version: runtime.metadata.ffmpegVersion,
    ffprobe_version: runtime.metadata.ffprobeVersion,
    files,
    runtime_target: target,
    schema_version: 1,
  };
  await writeFile(
    join(outputRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return manifest;
}

async function compareCommitted(generatedRoot) {
  const expected = JSON.parse(await readFile(join(fixtureRoot, "manifest.json"), "utf8"));
  const actual = JSON.parse(await readFile(join(generatedRoot, "manifest.json"), "utf8"));
  for (const record of expected.files) {
    const path = join(fixtureRoot, record.path);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Committed media fixture is invalid: ${record.path}`);
    }
    if (metadata.size !== record.size || await digest(path) !== record.sha256) {
      throw new Error(`Committed media fixture digest differs: ${record.path}`);
    }
  }
  const comparison = [
    semanticManifest(expected),
    semanticManifest(actual),
  ];
  if (JSON.stringify(comparison[0]) !== JSON.stringify(comparison[1])) {
    throw new Error("Generated media fixture manifest differs from the committed manifest");
  }
}

export function semanticManifest(manifest) {
  return {
    commands: manifest.commands,
    ffmpeg_version: manifest.ffmpeg_version,
    ffprobe_version: manifest.ffprobe_version,
    files: manifest.files.map(({ path, probe: normalizedProbe }) => ({
      path,
      probe: normalizedProbe,
    })),
    schema_version: manifest.schema_version,
  };
}

async function updateCommitted(generatedRoot) {
  if (process.env.ONEPIX_ACCEPT_MEDIA_FIXTURES !== "1") {
    throw new Error("Set ONEPIX_ACCEPT_MEDIA_FIXTURES=1 to update reviewed media fixtures");
  }
  await mkdir(dirname(fixtureRoot), { recursive: true });
  const backup = `${fixtureRoot}.backup-${process.pid}`;
  let movedExisting = false;
  try {
    if (existsSync(fixtureRoot)) {
      await rename(fixtureRoot, backup);
      movedExisting = true;
    }
    await rename(generatedRoot, fixtureRoot);
    if (movedExisting) await rm(backup, { recursive: true });
  } catch (error) {
    if (!existsSync(fixtureRoot) && movedExisting) {
      await rename(backup, fixtureRoot);
    }
    throw error;
  }
}

export async function main(argv = process.argv.slice(2)) {
  const mode = argv[0];
  const target = argv[1] ?? `${process.platform}-${process.arch}`;
  if ((mode !== "--check" && mode !== "--update") || !isRuntimeTarget(target)) {
    throw new Error(
      "Usage: node scripts/generate-media-fixtures.mjs <--check|--update> [darwin-x64|darwin-arm64|win32-x64]",
    );
  }
  if (
    mode === "--update" &&
    process.env.ONEPIX_ACCEPT_MEDIA_FIXTURES !== "1"
  ) {
    throw new Error("Set ONEPIX_ACCEPT_MEDIA_FIXTURES=1 to update reviewed media fixtures");
  }
  const runtime = await new FfmpegRuntimeResolver().resolve({
    isPackaged: false,
    repositoryRoot,
    target,
  });
  await mkdir(dirname(fixtureRoot), { recursive: true });
  const temporaryRoot = await mkdtemp(
    join(dirname(fixtureRoot), ".media-fixtures-"),
  );
  let moved = false;
  try {
    await generate(temporaryRoot, runtime, target);
    if (mode === "--check") {
      await compareCommitted(temporaryRoot);
    } else {
      await updateCommitted(temporaryRoot);
      moved = true;
    }
  } finally {
    if (!moved) await rm(temporaryRoot, { force: true, recursive: true });
  }
  process.stdout.write(`Media fixtures ${mode === "--check" ? "verified" : "updated"} for ${target}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
