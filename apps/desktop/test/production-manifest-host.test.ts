import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { productionManifestRequestSchema } from "@onepix/contracts";
import { createStandaloneCreationHost } from "@onepix/node-engine/standalone";
import { createDesktopManifestService } from "../src/main/production-manifest.js";

describe.sequential("desktop production with an active independent host", () => {
  let home: string;
  let host: Awaited<ReturnType<typeof createStandaloneCreationHost>>;
  let workspace: { output_policy: "project"; display_title: string; project_id: string };
  let resource: unknown;
  const target = process.platform + "-" + process.arch;
  const installation = () => ({
    schema_version: 1, onePixRoot: join(home, ".onepix"), repositoryRoot: resolve("."),
    resourcesRoot: resolve("resources"), nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", target),
    documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"), executionMode: "development",
  });
  const send = createDesktopManifestService(() => createStandaloneCreationHost(installation()));
  const request = (value: unknown) => send(productionManifestRequestSchema.parse(value));
  const task = (id: string) => "task_" + id.repeat(26);
  beforeAll(async () => {
    home = await mkdtemp(join(await realpath(tmpdir()), "onepix-ui-manifest-"));
    const project = join(home, "project");
    host = await createStandaloneCreationHost(installation());
    await mkdir(project);
    const { project_id } = (await host.execute({ command: "register-root", input: {
      schema_version: 1, path: project, display_name: "Film",
    } })).value as { project_id: string };
    workspace = { output_policy: "project", display_title: "Episode", project_id };
    execFileSync(resolve(".cache/ffmpeg", target, "ffmpeg"), ["-loglevel", "error", "-f", "lavfi", "-i",
      "color=blue:s=160x96:r=24", "-t", "1", "-c:v", "libx264", join(project, "take.mp4")]);
    const receipt = await host.execute({ command: "file-reference", input: {
      schema_version: 1, task_id: task("a"), kind: "pipeline", purpose: "compose", workspace,
      relative_path: "take.mp4", scope: { kind: "project", project_id },
    } });
    resource = (receipt.value as { resource: unknown }).resource;
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    if (home) await rm(home, { recursive: true, force: true });
  }, 120_000);

  it("preflights and assembles the referenced video from the same project", async () => {
    const cuts = { workspace, task_id: task("b"), pipeline_id: "creation.compose", input: {
      width: 160, height: 96, fps: { numerator: 24, denominator: 1 },
      clips: [{ shot_id: "S01", video: resource, source_start_frame: 6, duration_frames: 12, audio: "mute" }],
    } };
    expect(await request({ ...cuts, action: "preflight" })).toMatchObject({ status: "ready", render_frames: 12 });
    expect(await request({ ...cuts, action: "start" })).toMatchObject({ status: "completed", task_id: task("b") });
  }, 120_000);

  it("binds the same take to a series plan and restores its episode status after restart", async () => {
    const batch = { workspace, task_id: task("c"), pipeline_id: "series-production", input: {
      schema_version: 1, series_id: "series", requested_episode_ids: ["E01"], max_new_video_calls: 0,
      episodes: [{ episode_id: "E01", shots: [{ shot_id: "S01", take_id: "A", source: { kind: "locked", resource } }] }],
    } };
    const check = await request({ ...batch, action: "preflight" });
    expect(check).toMatchObject({ status: "ready", estimated_new_video_calls: 0 });
    expect(await request({ ...batch, action: "start", input: { ...batch.input, preflight_digest: check.preflight_digest } }))
      .toMatchObject({ status: "completed" });
    expect(await request({ action: "episode-status", project_id: workspace.project_id, series_id: "series", episode_id: "E01" }))
      .toMatchObject({ status: "ready", shots: [{ shot_id: "S01", status: "completed" }] });
  }, 120_000);
});
