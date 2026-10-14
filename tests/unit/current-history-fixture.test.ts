import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { FsHistoryRepository } from "@onepix/persistence";
import { projectHistoryBundle } from "../../packages/node-engine/src/internal/utility/history/project-history.js";
import { seedCurrentHistoryFixture } from "../support/current-history-fixture.js";

it("publishes final video and frame media from current indexed artifact kinds", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-current-history-fixture-")));
  try {
    const source = join(root, "source"), tasks = join(root, "tasks");
    await cp(resolve("tests/fixtures/compatibility/history/v1"), source, { recursive: true });
    await mkdir(join(source, "frames"));
    const video = await readFile(resolve("tests/fixtures/media/input.mp4"));
    await writeFile(join(source, "final.mp4"), video);
    await writeFile(join(source, "frames/01_composed.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    await seedCurrentHistoryFixture(tasks, source);
    const bundle = await new FsHistoryRepository(tasks).load("20250102_030405_abcd");
    expect(bundle).toBeDefined();
    const detail = projectHistoryBundle(bundle!);
    expect(detail.final_media?.media_type).toBe("video/mp4");
    expect(detail.frames.some(frame => frame.media?.media_type === "image/png")).toBe(true);
    expect(bundle!.artifacts.map(artifact => artifact.kind).sort()).toEqual(["image", "video"]);
    expect(await readFile(join(source, "final.mp4"))).toEqual(video);
  } finally { await rm(root, { recursive: true, force: true }); }
});
