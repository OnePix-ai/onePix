import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

import type { HistoryVideoSaveGrantV1 } from "@onepix/contracts";
import {
  artifactRecordSchema,
  storyboardSchema,
  taskRunSchema,
  type ArtifactRecord,
  type TaskId,
} from "@onepix/domain";
import type { HistoryStoredBundle } from "@onepix/persistence";
import { afterEach, describe, expect, it } from "vitest";

import {
  HistoryVideoSaveService,
  type HistoryVideoSaveRepository,
} from "../src/utility/history/video-save-service.js";

const TASK_ID = "task_history_video_save" as TaskId;
const NOW = "2026-08-04T08:00:00.000Z";
const SIGNAL = new AbortController().signal;
const roots: string[] = [];

type MutableHistoryBundle = Omit<HistoryStoredBundle, "artifacts"> & {
  artifacts: ArtifactRecord[];
};

interface Harness {
  readonly bundle: MutableHistoryBundle;
  readonly destination: string;
  readonly destinationRoot: string;
  readonly grant: HistoryVideoSaveGrantV1;
  readonly service: HistoryVideoSaveService;
  readonly source: string;
  readonly sourceBytes: Buffer;
  readonly taskRoot: string;
  readonly tasksRoot: string;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function createHarness(
  status: "cancelled" | "completed" | "failed" | "interrupted" | "pending" |
    "running" = "completed",
  finalVideoPath = "final/video.mp4",
): Promise<Harness> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-video-save-")));
  roots.push(root);
  const tasksRoot = join(root, "tasks");
  const taskRoot = join(tasksRoot, TASK_ID);
  const destinationRoot = join(root, "exports");
  const source = join(taskRoot, ...finalVideoPath.split("/"));
  const destination = join(destinationRoot, "saved-video.mp4");
  const sourceBytes = Buffer.from("onePix verified final video bytes\n", "utf8");
  await mkdir(dirname(source), { recursive: true });
  await mkdir(destinationRoot);
  await writeFile(source, sourceBytes, { mode: 0o600 });
  const run = taskRunSchema.parse({
    created_at: NOW,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status,
    task_id: TASK_ID,
    updated_at: NOW,
  });
  const artifact = artifactRecordSchema.parse({
    created_at: NOW,
    kind: "video",
    path: finalVideoPath,
    schema_version: 1,
    sha256: createHash("sha256").update(sourceBytes).digest("hex"),
    size: sourceBytes.byteLength,
    task_id: TASK_ID,
  });
  const bundle: MutableHistoryBundle = {
    artifacts: [artifact],
    events: [],
    metadata: undefined,
    run,
    storyboard: finalVideoPath === "final/video.mp4"
      ? undefined
      : storyboardSchema.parse({
        completed_at: NOW,
        config: {
          media_height: 1080,
          media_width: 1920,
          task_id: TASK_ID,
        },
        final_video_path: finalVideoPath,
        frames: [],
        title: "Dynamic final video",
        total_duration: 0,
      }),
  };
  const repository: HistoryVideoSaveRepository = {
    async load(taskId) {
      return taskId === TASK_ID ? bundle : undefined;
    },
  };
  const grant: HistoryVideoSaveGrantV1 = {
    destination_path: destination,
    expires_at: "2026-08-04T08:05:00.000Z",
    grant_id: `history_grant_${"a".repeat(32)}`,
    replace: false,
    schema_version: 1,
    task_id: TASK_ID,
  };
  return {
    bundle,
    destination,
    destinationRoot,
    grant,
    service: new HistoryVideoSaveService(tasksRoot, repository),
    source,
    sourceBytes,
    taskRoot,
    tasksRoot,
  };
}

async function temporaryEntries(root: string): Promise<string[]> {
  return (await readdir(root)).filter((name) => name.includes(".onepix-") &&
    name.endsWith(".tmp"));
}

describe("HistoryVideoSaveService", () => {
  it("saves a verified MOV with its original extension and rejects a mismatching destination", async () => {
    const harness = await createHarness("completed", "video/final.mov");
    await expect(harness.service.save(harness.grant, SIGNAL)).rejects.toThrow();
    const path = join(harness.destinationRoot, "saved-video.mov");
    await expect(harness.service.save({ ...harness.grant, destination_path: path }, SIGNAL))
      .resolves.toMatchObject({ display_name: "saved-video.mov", status: "saved" });
    expect(await readFile(path)).toEqual(harness.sourceBytes);
  });
  it("publishes exact verified bytes through a private atomic file", async () => {
    const harness = await createHarness();

    await expect(harness.service.save(harness.grant, SIGNAL)).resolves.toEqual({
      display_name: "saved-video.mp4",
      schema_version: 1,
      status: "saved",
    });
    await expect(readFile(harness.destination)).resolves.toEqual(
      harness.sourceBytes,
    );
    expect((await lstat(harness.destination)).mode & 0o777).toBe(0o600);
    await expect(temporaryEntries(harness.destinationRoot)).resolves.toEqual([]);
  });

  it("saves the authoritative final video when its artifact path is dynamic", async () => {
    const harness = await createHarness(
      "completed",
      "media/generated-final-video.mp4",
    );

    await expect(harness.service.save(harness.grant, SIGNAL)).resolves.toMatchObject({
      status: "saved",
    });
    await expect(readFile(harness.destination)).resolves.toEqual(
      harness.sourceBytes,
    );
  });

  it("requires explicit replacement and preserves the old file on denial", async () => {
    const harness = await createHarness();
    await writeFile(harness.destination, "existing", { mode: 0o600 });

    await expect(harness.service.save(harness.grant, SIGNAL)).rejects.toThrow();
    await expect(readFile(harness.destination, "utf8")).resolves.toBe("existing");
    await expect(harness.service.save({
      ...harness.grant,
      replace: true,
    }, SIGNAL)).resolves.toMatchObject({ status: "saved" });
    await expect(readFile(harness.destination)).resolves.toEqual(
      harness.sourceBytes,
    );
  });

  it("rejects a source whose digest or size differs from its artifact", async () => {
    const harness = await createHarness();
    const artifact = harness.bundle.artifacts[0]!;
    harness.bundle.artifacts = [{ ...artifact, sha256: "f".repeat(64) }];
    await expect(harness.service.save(harness.grant, SIGNAL)).rejects.toThrow();
    await expect(readFile(harness.destination)).rejects.toThrow();

    harness.bundle.artifacts = [{
      ...artifact,
      size: artifact.size + 1,
    }];
    await expect(harness.service.save(harness.grant, SIGNAL)).rejects.toThrow();
    await expect(temporaryEntries(harness.destinationRoot)).resolves.toEqual([]);
  });

  it("rejects symlinked and hard-linked source files", async () => {
    const symlinked = await createHarness();
    const moved = join(symlinked.taskRoot, "final", "moved.mp4");
    await writeFile(moved, symlinked.sourceBytes);
    await rm(symlinked.source);
    await symlink(moved, symlinked.source);
    await expect(symlinked.service.save(symlinked.grant, SIGNAL))
      .rejects.toThrow();

    const hardLinked = await createHarness();
    await link(hardLinked.source, join(hardLinked.taskRoot, "final", "alias.mp4"));
    await expect(hardLinked.service.save(hardLinked.grant, SIGNAL))
      .rejects.toThrow();
  });

  it("rejects nonterminal tasks and missing final artifacts", async () => {
    for (const status of ["pending", "running"] as const) {
      const harness = await createHarness(status);
      await expect(harness.service.save(harness.grant, SIGNAL)).rejects.toThrow();
    }
    const missing = await createHarness();
    missing.bundle.artifacts = [];
    await expect(missing.service.save(missing.grant, SIGNAL)).rejects.toThrow();
  });

  it("rejects unsafe destination identities without following them", async () => {
    const directory = await createHarness();
    await mkdir(directory.destination);
    await expect(directory.service.save({
      ...directory.grant,
      replace: true,
    }, SIGNAL)).rejects.toThrow();

    const linked = await createHarness();
    const target = join(linked.destinationRoot, "target.mp4");
    await writeFile(target, "target");
    await symlink(target, linked.destination);
    await expect(linked.service.save({
      ...linked.grant,
      replace: true,
    }, SIGNAL)).rejects.toThrow();
    await expect(readFile(target, "utf8")).resolves.toBe("target");
  });

  it("honors cancellation and leaves no destination or temporary file", async () => {
    const harness = await createHarness();
    const controller = new AbortController();
    controller.abort();

    await expect(harness.service.save(harness.grant, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    await expect(readFile(harness.destination)).rejects.toThrow();
    await expect(temporaryEntries(harness.destinationRoot)).resolves.toEqual([]);
  });

  it("rejects noncanonical task roots at construction", async () => {
    const harness = await createHarness();
    const repository: HistoryVideoSaveRepository = { load: async () => undefined };
    expect(() => new HistoryVideoSaveService(
      `${harness.tasksRoot}${sep}..${sep}tasks`,
      repository,
    )).toThrow();
  });
});
