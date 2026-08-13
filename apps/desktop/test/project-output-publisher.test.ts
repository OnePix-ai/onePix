import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  type ArtifactRecord,
  type RelativeArtifactPath,
} from "@onepix/domain";
import {
  FsProjectRepository,
  FsTaskWorkspaceStore,
  MAX_ARTIFACT_BYTES,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ProjectOutputPublisher,
  type ProjectOutputWarning,
} from "../src/utility/project-output-publisher.js";

const NOW = "2026-08-12T09:00:00.000Z";
const TASK_ID = `task_${"b".repeat(26)}` as const;
const PROJECT_ID = `project_${"a".repeat(26)}` as const;

describe("ProjectOutputPublisher", () => {
  let dataRoot = "";
  let projectRoot = "";
  let projects: FsProjectRepository;
  let workspaces: FsTaskWorkspaceStore;
  let records: ArtifactRecord[];
  let bytes: Map<RelativeArtifactPath, Uint8Array>;
  let listCalls = 0;
  let getCalls = 0;
  let warnings: ProjectOutputWarning[];

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-data-"));
    projectRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-root-"));
    projects = new FsProjectRepository(join(dataRoot, "projects"));
    workspaces = new FsTaskWorkspaceStore(join(dataRoot, "tasks"));
    records = [];
    bytes = new Map();
    listCalls = 0;
    getCalls = 0;
    warnings = [];
  });

  afterEach(async () => {
    await Promise.all([
      rm(dataRoot, { force: true, recursive: true }),
      rm(projectRoot, { force: true, recursive: true }),
    ]);
  });

  function artifacts(): ArtifactStore {
    return {
      async get(_taskId, path) {
        getCalls += 1;
        return bytes.get(path);
      },
      async list() {
        listCalls += 1;
        return records;
      },
      async put() {
        throw new Error("not used");
      },
    };
  }

  function publisher(store: ArtifactStore = artifacts()) {
    return new ProjectOutputPublisher({
      artifacts: store,
      projects,
      warning: (warning) => warnings.push(warning),
      workspaces,
    });
  }

  async function bind(outputPolicy: "global" | "project" = "project") {
    if (outputPolicy === "project") {
      await projects.create({
        created_at: NOW,
        display_name: "春季新品",
        project_id: PROJECT_ID,
        root_path: projectRoot,
        schema_version: 1,
        updated_at: NOW,
      });
    }
    await workspaces.create({
      created_at: NOW,
      display_title: "春季新品短片",
      output_policy: outputPolicy,
      ...(outputPolicy === "project" ? { project_id: PROJECT_ID } : {}),
      schema_version: 1,
      task_id: TASK_ID,
      updated_at: NOW,
    });
  }

  function addArtifact(path: string, value: string): void {
    const encoded = new TextEncoder().encode(value);
    const record = artifactRecordSchema.parse({
      created_at: NOW,
      kind: "test",
      path,
      schema_version: 1,
      sha256: createHash("sha256").update(encoded).digest("hex"),
      size: encoded.byteLength,
      task_id: TASK_ID,
    });
    records.push(record);
    bytes.set(record.path, encoded);
  }

  it("does no artifact or project work for a global task", async () => {
    await bind("global");

    await publisher().complete(TASK_ID);

    expect(listCalls).toBe(0);
    expect(getCalls).toBe(0);
    expect(warnings).toEqual([]);
    await expect(readdir(projectRoot)).resolves.toEqual([]);
  });

  it("publishes ordered repository artifacts only below 生成结果/<task_id>", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    addArtifact("captions/final.srt", "subtitle-bytes");
    records.reverse();

    await publisher().complete(TASK_ID);

    const output = join(projectRoot, "生成结果", TASK_ID);
    await expect(readFile(join(output, "video", "final.mp4"), "utf8"))
      .resolves.toBe("video-bytes");
    await expect(readFile(join(output, "captions", "final.srt"), "utf8"))
      .resolves.toBe("subtitle-bytes");
    expect(await readdir(projectRoot)).toEqual(["生成结果"]);
    expect((await lstat(output)).isDirectory()).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("treats an exact previously published task directory as idempotent", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const target = publisher();

    await target.complete(TASK_ID);
    await target.complete(TASK_ID);

    await expect(readFile(
      join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4"),
      "utf8",
    )).resolves.toBe("video-bytes");
    expect(warnings).toEqual([]);
  });

  it("rejects a same-size replacement in an existing task directory", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const target = publisher();
    const output = join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4");
    await target.complete(TASK_ID);
    await writeFile(output, "evil0-bytes");

    await expect(target.complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });

    await expect(readFile(output, "utf8")).resolves.toBe("evil0-bytes");
    expect(warnings).toEqual([{ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: TASK_ID }]);
  });

  it("rejects an unexpected entry in an existing task directory", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const target = publisher();
    const output = join(projectRoot, "生成结果", TASK_ID);
    await target.complete(TASK_ID);
    await writeFile(join(output, "unexpected.txt"), "unexpected");

    await expect(target.complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });

    expect(warnings).toEqual([{ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: TASK_ID }]);
  });

  it("rejects a symlinked managed directory without following it", async () => {
    await bind();
    addArtifact("final.mp4", "must-not-escape");
    const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-outside-"));
    try {
      await symlink(outside, join(projectRoot, "生成结果"), "dir");

      await expect(publisher().complete(TASK_ID)).rejects.toMatchObject({
        code: "PROJECT_OUTPUT_FAILED",
      });

      expect(await readdir(outside)).toEqual([]);
      expect(warnings).toEqual([{ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: TASK_ID }]);
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it("leaves no final task directory after a missing artifact", async () => {
    await bind();
    addArtifact("first.txt", "first");
    addArtifact("second.txt", "second");
    bytes.delete("second.txt");

    await expect(publisher().complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });

    await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(warnings).toHaveLength(1);
  });

  it("rejects an over-budget manifest before reading or publishing bytes", async () => {
    await bind();
    records.push(artifactRecordSchema.parse({
      created_at: NOW,
      kind: "test",
      path: "oversized.bin",
      schema_version: 1,
      sha256: "d".repeat(64),
      size: MAX_ARTIFACT_BYTES + 1,
      task_id: TASK_ID,
    }));

    await expect(publisher().complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });

    expect(getCalls).toBe(0);
    await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(warnings).toHaveLength(1);
  });

  it("emits one bounded warning when the bound project no longer resolves", async () => {
    await bind();
    await projects.remove(PROJECT_ID, 0);

    await expect(publisher().complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
      message: "Project output publication failed",
    });

    expect(listCalls).toBe(0);
    expect(warnings).toEqual([{ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: TASK_ID }]);
    expect(JSON.stringify(warnings)).not.toContain(projectRoot);
  });
});
