import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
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

interface TestPublicationPhase {
  readonly phase: string;
  readonly relative_path?: string;
  readonly temporary_path?: string;
}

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

  function publisher(
    store: ArtifactStore = artifacts(),
    lifecycle?: (event: TestPublicationPhase) => Promise<void> | void,
  ) {
    const dependencies = {
      artifacts: store,
      ...(lifecycle === undefined ? {} : { lifecycle }),
      projects,
      warning: (warning: ProjectOutputWarning) => warnings.push(warning),
      workspaces,
    };
    return new ProjectOutputPublisher(dependencies);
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

  it("rejects a hardlinked file in an existing task directory", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const target = publisher();
    const output = join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4");
    const outsideLink = join(dataRoot, "outside-hardlink.mp4");
    await target.complete(TASK_ID);
    await link(output, outsideLink);

    await expect(target.complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });

    await expect(readFile(outsideLink, "utf8")).resolves.toBe("video-bytes");
  });

  it.each(["project-root-pinned", "output-root-pinned"])(
    "does not escape when %s is replaced with a symlink before mutation",
    async (phase) => {
      await bind();
      addArtifact("video/final.mp4", "video-bytes");
      const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-race-outside-"));
      const displaced = await mkdtemp(join(tmpdir(), "onepix-project-output-race-displaced-"));
      await rm(displaced, { recursive: true });
      let replaced = false;
      try {
        await expect(publisher(artifacts(), async (event) => {
          if (event.phase !== phase || replaced) return;
          replaced = true;
          const target = phase === "project-root-pinned"
            ? projectRoot
            : join(projectRoot, "生成结果");
          await rename(target, displaced);
          await symlink(outside, target, "dir");
        }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

        expect(replaced).toBe(true);
        expect(await readdir(outside)).toEqual([]);
      } finally {
        await rm(displaced, { force: true, recursive: true });
        await rm(outside, { force: true, recursive: true });
      }
    },
  );

  it("does not follow a replaced nested temporary ancestor before artifact open", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-artifact-race-"));
    let replaced = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== "before-artifact-open" || replaced) return;
        replaced = true;
        const parent = join(projectRoot, "生成结果", event.temporary_path!, "video");
        await rename(parent, `${parent}-owned`);
        await symlink(outside, parent, "dir");
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(replaced).toBe(true);
      expect(await readdir(outside)).toEqual([]);
      await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it.each([
    "after-final-rename-before-parent-sync",
    "after-parent-sync-before-reopen",
    "after-reopen-before-tree-verify",
    "before-stability-check",
  ])("removes the exact final tree when %s fails", async (phase) => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");

    await expect(publisher(artifacts(), (event) => {
      if (event.phase === phase) throw new Error("injected post-rename failure");
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("preserves an unrelated replacement installed before final cleanup", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const final = join(projectRoot, "生成结果", TASK_ID);
    const moved = join(projectRoot, "生成结果", `${TASK_ID}-owned`);
    let replaced = false;

    await expect(publisher(artifacts(), async (event) => {
      if (event.phase === "before-stability-check") {
        throw new Error("force exact cleanup");
      }
      if (event.phase === "before-final-cleanup" && !replaced) {
        replaced = true;
        await rename(final, moved);
        await mkdir(final);
        await writeFile(join(final, "replacement.txt"), "replacement");
      }
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(replaced).toBe(true);
    await expect(readFile(join(final, "replacement.txt"), "utf8"))
      .resolves.toBe("replacement");
  });

  it.each(["before-artifact-rename", "before-final-rename"])(
    "does not escape when the output ancestor is replaced at %s",
    async (phase) => {
      await bind();
      addArtifact("video/final.mp4", "video-bytes");
      const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-late-race-"));
      const displaced = join(dataRoot, `displaced-${phase}`);
      let replaced = false;
      try {
        await expect(publisher(artifacts(), async (event) => {
          if (event.phase !== phase || replaced) return;
          replaced = true;
          const outputRoot = join(projectRoot, "生成结果");
          await rename(outputRoot, displaced);
          await symlink(outside, outputRoot, "dir");
        }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

        expect(replaced).toBe(true);
        expect(await readdir(outside)).toEqual([]);
      } finally {
        await rm(displaced, { force: true, recursive: true });
        await rm(outside, { force: true, recursive: true });
      }
    },
  );

  it.each(["before-artifact-rename", "after-reopen-before-tree-verify"])(
    "rejects hardlink insertion at %s",
    async (phase) => {
      await bind();
      addArtifact("video/final.mp4", "video-bytes");
      const outsideLink = join(dataRoot, `hardlink-${phase}.mp4`);
      let linked = false;

      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== phase || linked) return;
        linked = true;
        if (phase === "before-artifact-rename") {
          const parent = join(projectRoot, "生成结果", event.temporary_path!, "video");
          const candidate = (await readdir(parent)).find((name) => name.startsWith(".onepix-publish-"));
          if (candidate === undefined) throw new Error("missing candidate");
          await link(join(parent, candidate), outsideLink);
        } else {
          await link(
            join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4"),
            outsideLink,
          );
        }
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(linked).toBe(true);
      await expect(readFile(outsideLink, "utf8")).resolves.toBe("video-bytes");
      await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it.each(["before-final-rename", "before-project-postcheck"])(
    "fails and cleans the stale root when the project relocates at %s",
    async (phase) => {
      await bind();
      addArtifact("video/final.mp4", "video-bytes");
      const newRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-relocated-"));
      let relocated = false;
      try {
        await expect(publisher(artifacts(), async (event) => {
          if (event.phase !== phase || relocated) return;
          relocated = true;
          await projects.relocate(PROJECT_ID, newRoot, 0, NOW);
        }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

        expect(relocated).toBe(true);
        await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(await readdir(newRoot)).toEqual([]);
      } finally {
        await rm(newRoot, { force: true, recursive: true });
      }
    },
  );

  it.each(["before-commit-accept", "before-final-release"])(
    "cleans a project relocation that happens at %s",
    async (phase) => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const newRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-relocated-accept-"));
    let relocated = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== phase || relocated) return;
        relocated = true;
        await projects.relocate(PROJECT_ID, newRoot, 0, NOW);
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(relocated).toBe(true);
      await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await readdir(newRoot)).toEqual([]);
    } finally {
      await rm(newRoot, { force: true, recursive: true });
    }
    },
  );

  it("does not delete an exact pre-existing output when its final release becomes stale", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    await publisher().complete(TASK_ID);
    const newRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-existing-stale-"));
    let relocated = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== "before-final-release" || relocated) return;
        relocated = true;
        await projects.relocate(PROJECT_ID, newRoot, 0, NOW);
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(relocated).toBe(true);
      await expect(readFile(
        join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4"),
        "utf8",
      )).resolves.toBe("video-bytes");
    } finally {
      await rm(newRoot, { force: true, recursive: true });
    }
  });

  it("preserves a replaced artifact detected immediately before deletion", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const finalArtifact = join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4");
    const displaced = join(dataRoot, "owned-displaced.mp4");
    let replaced = false;

    await expect(publisher(artifacts(), async (event) => {
      if (event.phase === "before-stability-check") throw new Error("force cleanup");
      if (event.phase === "before-final-cleanup" && !replaced) {
        replaced = true;
        await rename(finalArtifact, displaced);
        await writeFile(finalArtifact, "unrelated-replacement");
      }
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(replaced).toBe(true);
    await expect(readFile(finalArtifact, "utf8")).resolves.toBe("unrelated-replacement");
  });

  it("preserves an unexpected replacement inserted before exact final cleanup", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const final = join(projectRoot, "生成结果", TASK_ID);
    let inserted = false;

    await expect(publisher(artifacts(), async (event) => {
      if (event.phase === "before-stability-check") throw new Error("force cleanup");
      if (event.phase === "before-final-cleanup" && !inserted) {
        inserted = true;
        await writeFile(join(final, "unexpected.txt"), "replacement");
      }
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(inserted).toBe(true);
    await expect(readFile(join(final, "unexpected.txt"), "utf8"))
      .resolves.toBe("replacement");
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
