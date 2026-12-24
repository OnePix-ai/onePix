import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { artifactRefSchema, videoCreationDocumentSchema, type ArtifactRecord, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import { creationFixture } from "../../domain/test/creation-fixture.js";
import { FfmpegMediaExecutor } from "../src/node/media-executor.js";
import { FfmpegRuntimeResolver } from "../src/node/runtime-resolver.js";
import { MediaProcessSupervisor } from "../src/node/process-supervisor.js";
import { TaskMediaWorkspace } from "../src/node/workspace.js";
import { planComposition, type CompositionSourceBinding } from "../src/index.js";

export const taskId = "task_01k00000000000000000000000";
export const context = { taskId, correlationId: "correlation_01k00000000000000000000000", signal: new AbortController().signal };
export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const output = { schema_version: 1 as const, id: `art_${"z".repeat(26)}`, task_id: taskId, kind: "video" as const };
export function imageBytes(color: [number, number, number], width = 160, height = 90, marker = false): Uint8Array {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4;
    png.data.set(marker && x > width / 3 && x < width / 2 && y > height / 3 && y < height * 2 / 3 ? [255, 255, 255, 255] : [...color, 255], offset);
  }
  return PNG.sync.write(png);
}
export function rasterBytes(color: [number, number, number], rect: { x: number; y: number; width: number; height: number }): Uint8Array {
  const png = new PNG({ width: 160, height: 90 });
  for (let y = rect.y; y < rect.y + rect.height; y++) for (let x = rect.x; x < rect.x + rect.width; x++) png.data.set([...color, 255], (y * 160 + x) * 4);
  return PNG.sync.write(png);
}
export async function harness(ownerTaskId = taskId) {
  // Mirror the canonical home used in production. macOS temporary roots can start
  // with /var or /tmp, both symlinks that native asset storage correctly rejects.
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-composition-"));
  const repositoryRoot = new URL("../../..", import.meta.url).pathname;
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot });
  const values = new Map<string, Uint8Array>(); const published = new Map<string, Uint8Array>(); const capturedPcms = new Map<string, Buffer>(); const records: ArtifactRecord[] = [];
  const inputBytes = { resolve: async (ref: ArtifactRef | ResourceRef) => values.get(ref.digest) };
  const artifactStore = { get: async () => undefined, list: async () => records, put: async (request: { bytes: Uint8Array; kind: ArtifactRecord["kind"]; path: ArtifactRecord["path"]; task_id: string }) => {
    const record: ArtifactRecord = { schema_version: 1, task_id: request.task_id, path: request.path, kind: request.kind, created_at: "2026-09-08T00:00:00Z", sha256: digest(request.bytes), size: request.bytes.byteLength };
    for (const path of await readdir(root, { recursive: true })) if (path.endsWith(".f32")) { const bytes = await readFile(join(root, path)); capturedPcms.set(digest(bytes), bytes); }
    records.push(record); published.set(record.sha256, request.bytes); return record;
  } };
  const options = { runtime, inputBytes, artifactStore, utilityRoot: root };
  const executor = new FfmpegMediaExecutor(options);
  const workspace = await TaskMediaWorkspace.create(root, ownerTaskId);
  const runner = new MediaProcessSupervisor({ runtime, workspaceRoot: workspace.root });
  const run = async (argv: string[], extension: string) => {
    const candidate = await workspace.createCandidate(extension);
    const result = await runner.run({ executable: "ffmpeg", argv: ["-hide_banner", "-loglevel", "error", "-y", ...argv, candidate.path], candidateRoot: candidate.root, candidatePaths: [candidate.path], cwd: workspace.work, correlationId: context.correlationId, signal: context.signal, timeoutMs: 60_000, logBudgetBytes: 262144 });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostic));
    return { bytes: await readFile(candidate.path), path: candidate.path };
  };
  return { root, runtime, values, published, capturedPcms, records, executor, workspace, runner, run, options };
}
export function imagePlan(bytes: Uint8Array[], fps = { numerator: 30, denominator: 1 }) {
  const work = creationFixture(); work.brief.title = "";
  work.shots = work.shots.slice(0, bytes.length); work.timeline.clips = work.timeline.clips.slice(0, bytes.length); work.artifacts = work.artifacts.slice(0, bytes.length);
  work.shots.forEach(shot => { shot.candidates = shot.candidates.filter(ref => work.artifacts.some(artifact => artifact.id === ref.id)); });
  work.brief.output = { ...work.brief.output, width: 160, height: 90, fps, duration_frames: bytes.length * 30 };
  const sources: CompositionSourceBinding[] = bytes.map((bytes, i) => {
    const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${String(i).padStart(26, "0")}`, task_id: taskId, kind: "image", digest: digest(bytes) });
    const original = work.artifacts[i]!; original.kind = "image"; original.digest = artifact.digest; original.content = artifact;
    work.shots[i]!.duration_frames = 30;
    work.timeline.clips[i]!.start_frame = i * 30; work.timeline.clips[i]!.duration_frames = 30;
    const png = PNG.sync.read(Buffer.from(bytes));
    return { original: { id: original.id, revision: 0, digest: artifact.digest }, artifact, evidence: { kind: "image" as const, width: png.width, height: png.height, orientation: 1, pixel_digest: digest(png.data) } };
  });
  const document = videoCreationDocumentSchema.parse(work);
  return { document, sources, output, job: planComposition({ document, sources, output }) };
}
