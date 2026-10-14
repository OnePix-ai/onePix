import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
const launch = promisify(execFile);
// Inspect the first native channel: the product duplicates mono sources into both
// channels; a default stereo-to-mono downmix would introduce an unrelated sqrt(2).

export async function inspectFullPipelineAudio(root: string, output: string) {
  const decode = async (path: string) => {
    const value = await launch(join(root, `.cache/ffmpeg/${process.platform}-${process.arch}/ffmpeg`), ["-v", "error", "-i", path, "-vn", "-af", "pan=mono|c0=c0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { encoding: "buffer", maxBuffer: 4 * 1024 * 1024 });
    const buffer = value.stdout as Buffer;
    return Array.from({ length: buffer.length / 4 }, (_, i) => buffer.readFloatLE(i * 4));
  };
  const amplitude = (samples: number[], frequency: number, from: number) => {
    const start = Math.round(from * 48000), count = 4800; let re = 0, im = 0;
    for (let i = 0; i < count; i++) { const angle = 2 * Math.PI * frequency * i / 48000; const value = samples[start + i] ?? 0; re += value * Math.cos(angle); im += value * Math.sin(angle); }
    return 2 * Math.hypot(re, im) / count;
  };
  const source = await decode(join(root, "tests/fixtures/media/input.mp4")), music = await decode(join(root, "tests/fixtures/media/bgm.wav"));
  const sourceBase = amplitude(source, 440, 0.1), musicBase = amplitude(music, 220, 0.1);
  const measure = (samples: number[], start: number) => ({ start, sourceRatio: amplitude(samples, 440, start) / sourceBase, musicRatio: amplitude(samples, 220, start) / musicBase });
  const standard = await decode(join(output, "standard.mp4")), asset = await decode(join(output, "asset-based.mp4"));
  const beforeRepair = await decode(join(output, "asset-direct.mp4")), repaired = await decode(join(output, "visual-repair.mp4"));
  if (beforeRepair.length !== repaired.length) throw Error("repair_audio_length_changed");
  const maxDifference = beforeRepair.reduce((maximum, value, index) => Math.max(maximum, Math.abs(value - repaired[index]!)), 0);
  return { repair: { maxDifference, samples: repaired.length }, sourceBase, musicBase, standard: { first: measure(standard, 0.1), loop: measure(standard, 0.7), second: measure(standard, 1.1) }, asset: { first: measure(asset, 0.1), afterTruncate: measure(asset, 0.7), second: measure(asset, 1.1) } };
}

export async function inspectIndependentTracks(root: string, output: string, name: string) {
  const decode = async (path: string) => {
    const result = await launch(join(root, `.cache/ffmpeg/${process.platform}-${process.arch}/ffmpeg`), ["-v", "error", "-i", path, "-vn", "-af", "pan=mono|c0=c0", "-ar", "48000", "-f", "f32le", "pipe:1"], { encoding: "buffer", maxBuffer: 4 * 1024 * 1024 });
    const bytes = result.stdout as Buffer; return Array.from({ length: bytes.length / 4 }, (_, index) => bytes.readFloatLE(index * 4));
  };
  const amplitude = (samples: number[], hz: number, start: number) => {
    let re = 0, im = 0;
    for (let i = 0; i < 4800; i++) { const value = samples[Math.round(start * 48000) + i] ?? 0, angle = 2 * Math.PI * hz * i / 48000; re += value * Math.cos(angle); im += value * Math.sin(angle); }
    return Math.hypot(re, im) / 2400;
  };
  const bases = { source: amplitude(await decode(join(root, "tests/fixtures/media/input.mp4")), 440, 0.1), music: amplitude(await decode(join(root, "tests/fixtures/media/bgm.wav")), 220, 0.1), narration: amplitude(await decode(join(output, "narration.wav")), 880, 0.1), effect: amplitude(await decode(join(output, "effect.wav")), 1320, 0.1) };
  const samples = await decode(join(output, `${name}.mp4`));
  return { bases, samples: samples.length, windows: [0.1, 0.4, 0.7, 1.1, 1.4, 1.7].map(start => ({ start, source: amplitude(samples, 440, start) / bases.source, music: amplitude(samples, 220, start) / bases.music, narration: amplitude(samples, 880, start) / bases.narration, effect: amplitude(samples, 1320, start) / bases.effect })) };
}
